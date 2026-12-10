"""Validate data/early-rounds/schools.json (PRD 042).

    python3 tools/early_rounds/validate.py          # check; exit 1 on any error
    python3 tools/early_rounds/validate.py --sync   # also refresh the web copy

Checks the JSON Schema, canonical school ids (never an alias slug), plan/route
agreement, primary-source-only URLs, count sanity, and that every calculated
rate equals admitted / applications. The web app reads a byte-identical copy at
web/src/data/early-rounds.json (Next builds from web/, so it cannot import
files above it); --sync writes that copy and the check fails if it drifts.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path
from typing import Any, Iterator
from urllib.parse import urlparse

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from tools.common.site import API_ORIGIN  # noqa: E402

REPO = Path(__file__).resolve().parents[2]
DATA = REPO / "data" / "early-rounds" / "schools.json"
SCHEMA = REPO / "data" / "early-rounds" / "schema" / "early-rounds.schema.json"
WEB_COPY = REPO / "web" / "src" / "data" / "early-rounds.json"
# PRD 042 trend chart: the hand-checked 2019-20 baseline, synced the same way.
BASELINE = REPO / "data" / "early-rounds" / "baseline-2019-20.json"
BASELINE_WEB_COPY = REPO / "web" / "src" / "data" / "early-index-baseline-2019-20.json"
# Quadfile's stored copy of a source file, as shown to readers.
ARCHIVE_PREFIX = f"{API_ORIGIN}/storage/v1/object/public/sources/"
PLAN_TYPES = {"ED I only", "ED I+II", "ED+EA", "ED I+II+EA"}
ALIASES = REPO / "web" / "src" / "data" / "searchable-slug-aliases.json"

EA_ONLY_CODES = {"EA", "REA", "SCEA"}
ED_CODES = {"ED", "ED_I_II", "ED_EA"}
RATE_TOLERANCE = 1e-4

DEC_2026_TEXT_KEYS = ("footnote", "scheduled_or_released", "plan_round", "source_name")
EARLY_DECISION_RE = re.compile(r"early[\s-]+decision", re.I)
SCHEDULE_FORMATS = (
    re.compile(r"^by\s", re.I),
    re.compile(r"^(mid|early|late)[-\s]", re.I),
    re.compile(r"^[A-Z][a-z]+\.?\s+\d{1,2}\b"),
    re.compile(r"^[A-Z][a-z]+\s+\d{4}$"),
)

# Statuses that publish a figure, so they must cite the school's own page.
SOURCED_STATUSES = {
    "dec_2025": ("Full figures", "Partial figures", "Rate only", "Combined rounds only"),
    "dec_2026": ("Released", "Partial"),
}

# Consultants and aggregators: never a source for a published figure.
BANNED_DOMAINS = (
    "collegetransitions.com", "admissionsight.com", "ivywise.com", "ivycoach.com",
    "crimsoneducation.org", "orieladmissions.com", "usnews.com", "niche.com",
    "collegevine.com", "prepscholar.com", "collegeconfidential.com", "princetonreview.com",
    "collegesimply.com", "shemmassianconsulting.com", "admitreport.com", "toptieradmissions.com",
    "collegekickstart.com", "unigo.com", "cappex.com", "forbes.com", "reddit.com",
)


def walk_strings(value: Any, path: str = "") -> Iterator[tuple[str, str]]:
    if isinstance(value, str):
        yield path, value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from walk_strings(item, f"{path}.{key}" if path else key)
    elif isinstance(value, list):
        for i, item in enumerate(value):
            yield from walk_strings(item, f"{path}[{i}]")


def banned_domain(url: str) -> str | None:
    host = (urlparse(url).hostname or "").lower()
    for domain in BANNED_DOMAINS:
        if host == domain or host.endswith("." + domain):
            return domain
    return None


def alias_slugs(path: Path = ALIASES) -> set[str]:
    rows = json.loads(path.read_text(encoding="utf-8"))
    return {row["alias"] for row in rows if isinstance(row, dict) and row.get("alias")}


def schema_errors(data: Any, schema_path: Path = SCHEMA) -> list[str]:
    try:
        import jsonschema
    except ImportError:  # pragma: no cover - CI installs jsonschema
        return [] if isinstance(data, dict) and isinstance(data.get("schools"), list) else [
            "schema: top level must be an object with a schools list"
        ]
    schema = json.loads(schema_path.read_text(encoding="utf-8"))
    validator = jsonschema.Draft202012Validator(schema)
    return [
        f"schema: {'/'.join(str(p) for p in error.absolute_path) or '(root)'}: {error.message}"
        for error in sorted(validator.iter_errors(data), key=lambda e: list(e.absolute_path))
    ]


def check_round(sid: str, label: str, block: dict) -> list[str]:
    errors: list[str] = []
    apps, admitted = block.get("applications"), block.get("admitted")
    calc = block.get("calculated_rate")
    if apps is not None and admitted is not None and admitted > apps:
        errors.append(f"{sid}.{label}: admitted {admitted} exceeds applications {apps}")
    if calc is not None:
        if not apps or not admitted:
            errors.append(f"{sid}.{label}: calculated_rate needs both applications and admitted")
        elif abs(calc - admitted / apps) > RATE_TOLERANCE:
            errors.append(
                f"{sid}.{label}: calculated_rate {calc} != admitted/applications {admitted / apps:.6f}"
            )
    elif apps and admitted:
        errors.append(f"{sid}.{label}: applications and admitted are set but calculated_rate is missing")
    if label == "dec_2025":
        rate_label = block.get("rate_label")
        if calc is not None and not (rate_label or "").startswith("Calculated by Quadfile"):
            errors.append(f"{sid}.{label}: a calculated rate must be labeled Calculated by Quadfile")
        if calc is None and block.get("published_rate") is not None and rate_label != "School-reported":
            errors.append(f"{sid}.{label}: a school's own rate must be labeled School-reported")
    for key in ("released_date", "last_checked"):
        errors.extend(date_errors(f"{sid}.{label}.{key}", block.get(key)))
    if block.get("source_url") and not block.get("source_type"):
        errors.append(f"{sid}.{label}: a source link needs a source_type badge")
    if block.get("status") in SOURCED_STATUSES.get(label, ()) and not (block.get("source_url") or "").startswith("https://"):
        errors.append(f"{sid}.{label}: a {block['status']!r} figure needs its primary https source link")
    if label == "dec_2026":
        for key in DEC_2026_TEXT_KEYS:
            value = block.get(key)
            if isinstance(value, str) and "—" in value:
                errors.append(f"{sid}.dec_2026.{key}: avoid em dashes (VOICE.md)")
        sched = block.get("scheduled_or_released")
        if block.get("status") == "Pending" and isinstance(sched, str) and sched:
            cleaned = re.sub(r"\s*\(scheduled\)\s*$", "", sched, flags=re.I).strip()
            if not any(pattern.match(cleaned) for pattern in SCHEDULE_FORMATS):
                errors.append(
                    f"{sid}.dec_2026.scheduled_or_released: {sched!r} must use a supported schedule format "
                    "(e.g. 'Dec 15, 2026 (scheduled)', 'By Dec 15, 2026 (scheduled)', or 'Mid-December 2026 (scheduled)')"
                )
    return errors


def date_errors(path: str, value: Any) -> list[str]:
    """A YYYY-MM-DD string passes the schema pattern even when the day doesn't exist (2026-02-30)."""
    if not value:
        return []
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        return [f"{path}: {value!r} is not a real date"]
    return []


def validate(data: Any, aliases: set[str] | None = None) -> list[str]:
    errors = schema_errors(data)
    if errors:
        return errors
    errors.extend(date_errors("last_verified", data.get("last_verified")))
    aliases = alias_slugs() if aliases is None else aliases
    seen: set[str] = set()
    for school in data["schools"]:
        sid = school["school_id"]
        if sid in seen:
            errors.append(f"{sid}: duplicate school_id")
        seen.add(sid)
        if sid in aliases:
            errors.append(f"{sid}: is an alias slug; use the canonical school_id")
        code, route = school["early_plan_code"], school["route_kind"]
        plan_type = school.get("plan_type")
        if code in EA_ONLY_CODES and route != "early-action":
            errors.append(f"{sid}: {code}-only schools must use route_kind early-action")
        if code in ED_CODES and route != "early-decision":
            errors.append(f"{sid}: binding ED schools must use route_kind early-decision")
        if route == "early-action" and plan_type is not None:
            errors.append(f"{sid}: early-action schools must have plan_type null")
        if route == "early-decision":
            if plan_type is None:
                errors.append(f"{sid}: binding ED schools must set plan_type")
            elif plan_type == "ED I only" and code != "ED":
                errors.append(f"{sid}: plan_type 'ED I only' requires early_plan_code 'ED'")
            elif plan_type == "ED I+II" and (code != "ED_I_II" or school["index_audit"]["ea_in_non_ed_pool"]):
                errors.append(f"{sid}: plan_type 'ED I+II' conflicts with early_plan_code/ea_in_non_ed_pool")
            elif code == "ED_EA" and plan_type not in ("ED+EA", "ED I+II+EA"):
                errors.append(f"{sid}: early_plan_code 'ED_EA' requires plan_type 'ED+EA' or 'ED I+II+EA'")
        if route == "early-action" and school.get("qb_in_c21") is not None:
            errors.append(f"{sid}: early-action schools must have qb_in_c21 null")
        if school["index_audit"]["ea_in_non_ed_pool"] and code != "ED_EA":
            errors.append(f"{sid}: ea_in_non_ed_pool is set but the plan is not ED_EA")
        errors.extend(check_round(sid, "dec_2025", school["dec_2025"]))
        errors.extend(check_round(sid, "dec_2026", school["dec_2026"]))
        if route == "early-action":
            for key, value in school["dec_2026"].items():
                if isinstance(value, str) and EARLY_DECISION_RE.search(value):
                    errors.append(f"{sid}.dec_2026.{key}: early-action-only schools must not mention early decision")
        if school["ed_first_entry_fall"] is not None and route != "early-decision":
            errors.append(f"{sid}: ed_first_entry_fall is only for binding early decision schools")
        audit = school["index_audit"]
        errors.extend(date_errors(f"{sid}.index_audit.verified_date", audit["verified_date"]))
        if (audit["verified_date"] is None) != (audit["verified_cds_year"] is None):
            errors.append(
                f"{sid}.index_audit: verified_date and verified_cds_year must both be set or both be null"
            )
    for path, value in walk_strings(data):
        if value.startswith(("http://", "https://")) or "://" in value:
            domain = banned_domain(value)
            if domain:
                errors.append(f"{path}: {domain} is a consultant or aggregator site, never a source")
            if value.startswith("http://"):
                errors.append(f"{path}: use https")
    return errors


def validate_baseline(baseline: dict[str, Any], schools: dict[str, Any]) -> list[str]:
    """The 2019-20 baseline: binding-ED schools only, known plan types, counts that fit together."""
    errors: list[str] = []
    ed_ids = {s["school_id"] for s in schools["schools"] if s["route_kind"] == "early-decision"}
    seen: set[str] = set()
    for plan_id, override in baseline.get("plan_2025_26_overrides", {}).items():
        if plan_id not in ed_ids:
            errors.append(f"baseline override {plan_id}: not a binding-ED school in schools.json")
        if override.get("plan_type") not in PLAN_TYPES:
            errors.append(f"baseline override {plan_id}: unknown plan type {override.get('plan_type')!r}")
    for record in baseline.get("schools", []):
        sid = record.get("school_id")
        where = f"baseline {sid}"
        if sid not in ed_ids:
            errors.append(f"{where}: not a binding-ED school in schools.json")
        if sid in seen:
            errors.append(f"{where}: listed twice")
        seen.add(sid)
        if record.get("plan_type") is not None and record["plan_type"] not in PLAN_TYPES:
            errors.append(f"{where}: unknown plan type {record['plan_type']!r}")
        if record.get("status") == "reported":
            if not record.get("document_id") or not str(record.get("source_url") or "").startswith("http"):
                errors.append(f"{where}: a reported year needs its document id and source URL")
            if not str(record.get("archive_url") or "").startswith(ARCHIVE_PREFIX):
                errors.append(f"{where}: a reported year needs Quadfile's archived copy (archive_url)")
            c1 = record.get("c1") or {}
            applied, admitted, enrolled = c1.get("applied"), c1.get("admitted"), c1.get("enrolled")
            if not (isinstance(applied, int) and isinstance(admitted, int) and 0 < admitted <= applied):
                errors.append(f"{where}: C1 applied/admitted must be integers with 0 < admitted <= applied")
            elif not (isinstance(enrolled, int) and 0 < enrolled <= admitted):
                errors.append(f"{where}: C1 enrolled must be an integer with 0 < enrolled <= admitted")
            c21 = record.get("c21") or {}
            ed_a, ed_m = c21.get("ed_applicants"), c21.get("ed_admitted")
            if (ed_a is None) != (ed_m is None):
                errors.append(f"{where}: C21 applicants and admits are both given or both blank")
            elif ed_a is not None and isinstance(admitted, int) and not (0 < ed_m <= ed_a and ed_m <= admitted):
                errors.append(f"{where}: C21 counts must fit inside each other and inside C1")
        elif record.get("status") != "not_on_file":
            errors.append(f"{where}: status must be reported or not_on_file")
        elif not record.get("status_note"):
            errors.append(f"{where}: say why no 2019-20 report is on file")
    return errors


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--sync", action="store_true", help="write web/src/data/early-rounds.json")
    args = parser.parse_args(argv)

    raw = DATA.read_text(encoding="utf-8")
    try:
        data = json.loads(raw)
    except json.JSONDecodeError as error:
        print(f"{DATA}: invalid JSON: {error}", file=sys.stderr)
        return 1
    errors = validate(data)
    if args.sync and not errors:
        WEB_COPY.write_text(raw, encoding="utf-8")
    if not WEB_COPY.exists() or WEB_COPY.read_text(encoding="utf-8") != raw:
        errors.append(
            f"{WEB_COPY} differs from {DATA}; "
            "run python3 tools/early_rounds/validate.py --sync"
        )
    baseline_raw = BASELINE.read_text(encoding="utf-8")
    try:
        errors += validate_baseline(json.loads(baseline_raw), data)
    except json.JSONDecodeError as error:
        errors.append(f"{BASELINE}: invalid JSON: {error}")
    if args.sync and not errors:
        BASELINE_WEB_COPY.write_text(baseline_raw, encoding="utf-8")
    if not BASELINE_WEB_COPY.exists() or BASELINE_WEB_COPY.read_text(encoding="utf-8") != baseline_raw:
        errors.append(f"{BASELINE_WEB_COPY} differs from {BASELINE}; run python3 tools/early_rounds/validate.py --sync")
    if errors:
        for error in errors:
            print(f"error: {error}", file=sys.stderr)
        print(f"{len(errors)} error(s) in {DATA}", file=sys.stderr)
        return 1
    schools = data["schools"]
    ea = sum(1 for s in schools if s["route_kind"] == "early-action")
    print(
        f"ok: {len(schools)} schools ({len(schools) - ea} early decision, {ea} early action), "
        f"last verified {data['last_verified']}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
