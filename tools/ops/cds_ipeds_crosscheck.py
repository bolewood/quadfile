"""
Cross-check the CDS figures Quadfile serves against IPEDS for the same fall,
and rank the differences by where each figure is shown.

The school's CDS stays the record of what the school reported. IPEDS is an
independent check. A row in the worklist says "the school's CDS differs from
IPEDS"; it does not say which one is right.

Read-only. GET requests only, one at a time, a few seconds apart. Artifacts of
older years are read one by id and cached, and the run stops while the database
host is short of memory. Never run two copies at once.

Which stored value is compared, per consumer:

  summary    the value in the fact sheet behind a published school_insights
             paragraph, for the falls the paragraph's {fact} tags quote
  browse     school_browser_rows, the school's newest fall (Browse, Match,
             API and MCP facts)
  school_page  the other fields of the school's newest fall (B1, B22, I2,
             B4), from cds_fields (2024-25 on) or the artifact
  year_page  the same stored values for every earlier fall: cds_fields and
             school_browser_rows from 2024-25, and before that the newest
             canonical artifact, which is what the year page shows
  trends     school_trend_years rows that passed their gate

Exposure rank: 1 summary, 2 newest fall, 3 year page only, 4 trend chart only.

Year alignment. A CDS year Y-(Y+1) is fall Y. Each CDS field is paired with
the IPEDS `data_year` = Y + offset, offset 0 for every field:

  C1, C9     fall Y admissions (IPEDS ADM of year Y)
  B1         fall Y enrollment (DRVEF)
  B22        students who entered in fall Y-1 and returned in fall Y; IPEDS
             files that under the return year Y (EF..D RET_PCF)
  B4 total   B.432, the current cohort's six-year rate (entered fall Y-6);
             DRVGR of year Y. Compared with bachelor_6yr_grad_rate (GBA6RTT)
             because B4 covers the bachelor's-seeking cohort only, while
             graduation_rate_total_150pct also counts sub-baccalaureate
             students.
  I2         fall Y (EF..D STUFACR)

Every run re-measures this: the report prints, per field, the share of exact
matches at offsets -1, 0 and +1, and the run stops if another offset beats the
one used here.

Usage:
    python3 tools/ops/cds_ipeds_crosscheck.py                  # everything
    python3 tools/ops/cds_ipeds_crosscheck.py --no-artifacts   # 2024-25 on, plus trends and summaries
    python3 tools/ops/cds_ipeds_crosscheck.py --offline        # recompute from the saved inputs

Writes `worklist.jsonl`, `worklist.tsv` and `summary.md` to `scratch/ops/crosscheck/`.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import re
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Iterable, Optional

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools" / "extraction-validator"))
import scoreboard  # noqa: E402  (throttled read-only Api and the form readers)

projection = scoreboard.projection

DEFAULT_OUT_DIR = REPO_ROOT / "scratch" / "ops" / "crosscheck"
MIN_YEAR_START = 2019  # oldest CDS year read
PROJECTED_FROM = projection.MIN_YEAR_START  # cds_fields and school_browser_rows start here
C9_VERIFIED_FROM = 2022  # same floor as web/src/lib/trend-gates.ts
RELEASE_RANK = scoreboard.RELEASE_RANK
OFFSETS = (-1, 0, 1)

# field -> (IPEDS field_key, kind, label)
FIELDS: dict[str, tuple[str, str, str]] = {
    "applicants": ("applicants_total", "count", "C1 applicants"),
    "admitted": ("admissions_total", "count", "C1 admitted"),
    "enrolled": ("enrolled_total", "count", "C1 enrolled"),
    "sat_ebrw_p25": ("sat_ebrw_p25", "sat", "C9 SAT EBRW 25th"),
    "sat_ebrw_p75": ("sat_ebrw_p75", "sat", "C9 SAT EBRW 75th"),
    "sat_math_p25": ("sat_math_p25", "sat", "C9 SAT Math 25th"),
    "sat_math_p75": ("sat_math_p75", "sat", "C9 SAT Math 75th"),
    "act_p25": ("act_composite_p25", "act", "ACT composite 25th"),
    "act_p75": ("act_composite_p75", "act", "ACT composite 75th"),
    "sat_submit": ("sat_submit_rate", "rate", "C9 SAT submit share"),
    "act_submit": ("act_submit_rate", "rate", "C9 ACT submit share"),
    "retention": ("retention_rate_full_time", "rate", "B22 retention"),
    "grad_6yr": ("bachelor_6yr_grad_rate", "rate", "B4 six-year graduation rate"),
    "undergraduates": ("undergraduate_enrollment", "count", "B1 undergraduates"),
    "student_faculty": ("student_faculty_ratio", "ratio", "I2 student-faculty ratio"),
}
OFFSET = {field: 0 for field in FIELDS}
# Material when the gap is strictly larger. Counts: share of the IPEDS figure.
TOLERANCE = {"count": 0.10, "rate": 5.0, "sat": 30.0, "act": 2.0, "ratio": 2.0}
TOLERANCE_TEXT = {"count": "10%", "rate": "5 points", "sat": "30 points", "act": "2 points", "ratio": "2"}

BROWSER_COLUMNS = {
    "applicants": "applied", "admitted": "admitted", "enrolled": "enrolled_first_year",
    "sat_ebrw_p25": "sat_ebrw_p25", "sat_ebrw_p75": "sat_ebrw_p75",
    "sat_math_p25": "sat_math_p25", "sat_math_p75": "sat_math_p75",
    "act_p25": "act_composite_p25", "act_p75": "act_composite_p75",
    "sat_submit": "sat_submit_rate", "act_submit": "act_submit_rate",
}
C9_CELLS = {
    "sat_submit": "C.901", "act_submit": "C.902",
    "sat_ebrw_p25": "C.908", "sat_ebrw_p75": "C.910",
    "sat_math_p25": "C.911", "sat_math_p75": "C.913",
    "act_p25": "C.914", "act_p75": "C.916",
}
SUBMIT_COUNT_CELLS = {"sat_submit": "C.903", "act_submit": "C.904"}
# Forms whose B1, B22, B4 and I2 cell ids were checked against schemas/.
B1_CELL = {"2023-24": "B.193", "2024-25": "B.193", "2025-26": "B.176", "2026-27": "B.176"}
B22_CELL = {"2023-24": "B.2201", "2024-25": "B.2201", "2025-26": "B.2203", "2026-27": "B.2203"}
B4_CELL = "B.432"
I2_CELL = "I.201"
# cds_fields ids read for 2024-25 on (C1 and C9 come from school_browser_rows).
PROJECTED_FIELD_IDS = ("B.176", "B.193", "B.2201", "B.2203", B4_CELL, I2_CELL)

TREND_METRICS = {
    "applicants": "applicants", "admitted": "admitted", "enrolled": "enrolled",
    "sat_submit_rate": "sat_submit", "act_submit_rate": "act_submit",
    "act_25": "act_p25", "act_75": "act_p75", "retention_rate": "retention",
}
# Which fields a summary's {fact} tag rests on. SAT composite has no IPEDS pair.
TAG_FIELDS: dict[str, tuple[str, ...]] = {
    **{metric: (field,) for metric, field in TREND_METRICS.items()},
    "admit_rate": ("applicants", "admitted"),
    "enrolled_share": ("admitted", "enrolled"),
}
RECORD_METRICS = {"applied": "applicants", "admitted": "admitted", "enrolled": "enrolled"}


# ---------------------------------------------------------------------------
# Pure: reading values
# ---------------------------------------------------------------------------

def number(raw: Any) -> Optional[float]:
    if raw is None or isinstance(raw, bool):
        return None
    text = re.sub(r"[,%$\s]", "", str(raw))
    if not re.fullmatch(r"-?\d+(\.\d+)?", text):
        return None
    return float(text)


def percent(raw: Any, producer: Optional[str]) -> Optional[float]:
    """A percentage cell on 0 to 100; the rule of readPercent in trend-gates.ts."""
    value = number(raw)
    if value is None or value < 0:
        return None
    text = str(raw)
    if "%" not in text:
        if 0 < value < 1 and "." in text:
            value *= 100
        elif 0 < value <= 1 and producer in ("tier1_xlsx", "tier2_acroform"):
            value *= 100
    return value if value <= 100 else None


def ratio(raw: Any) -> Optional[float]:
    """"14", "14.2", "14 to 1" or "14:1"."""
    if raw is None:
        return None
    match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(?:(?::|to)\s*1)?\s*", str(raw), re.I)
    return float(match.group(1)) if match else None


def plausible(field: str, value: Optional[float]) -> Optional[float]:
    """None for a value outside the field's scale: it is a reading fault the
    site's own bounds already handle, not a figure to hold against IPEDS."""
    if value is None:
        return None
    kind = FIELDS[field][1]
    low, high = {"count": (1, 10**7), "rate": (0, 100), "sat": (200, 800),
                 "act": (1, 36), "ratio": (1, 100)}[kind]
    return value if low <= value <= high else None


def submit_percent(raw: Any, count: Any, enrolled: Any, producer: Optional[str]) -> Optional[float]:
    """A C9 submit share on 0 to 100, by the projection's rule (submit_share.py)."""
    share = projection.submit_share(raw, count, enrolled, producer)
    return None if share is None else float(share * 100)


def cell_values(cells: dict[str, Any], schema_version: Optional[str], producer: Optional[str],
                year_start: int, enrolled: Optional[int] = None) -> dict[str, float]:
    """B1, B22, B4, I2 and C9 from raw cells keyed by question number."""
    out: dict[str, Optional[float]] = {}
    if year_start >= C9_VERIFIED_FROM:
        for field, cell in C9_CELLS.items():
            if field in SUBMIT_COUNT_CELLS:
                out[field] = submit_percent(cells.get(cell), cells.get(SUBMIT_COUNT_CELLS[field]), enrolled, producer)
            else:
                out[field] = number(cells.get(cell))
    if schema_version in B1_CELL:
        out["undergraduates"] = number(cells.get(B1_CELL[schema_version]))
        out["retention"] = percent(cells.get(B22_CELL[schema_version]), producer)
        out["grad_6yr"] = percent(cells.get(B4_CELL), producer)
        out["student_faculty"] = ratio(cells.get(I2_CELL))
    return {f: v for f, v in ((f, plausible(f, v)) for f, v in out.items()) if v is not None}


def artifact_values(notes: dict[str, Any], producer: Optional[str], year_start: int,
                    definitions: dict[str, Any]) -> tuple[dict[str, float], Optional[str]]:
    """Every compared value in one artifact, and the schema it was read with."""
    row = {"notes": notes, "producer": producer}
    values = projection._values_dict(notes)
    schema = projection.artifact_schema_version(row) or projection.DEFAULT_SCHEMA_VERSION
    raw = {key: (cell.get("value_decoded") or cell.get("value"))
           for key, cell in values.items() if isinstance(cell, dict)}
    numbers = scoreboard.numbers_from_values(values, definitions.get(schema) or {}, schema)
    admissions = scoreboard.printed_admissions(schema, numbers)
    out = cell_values(raw, schema, producer, year_start, admissions.get("enrolled"))
    for metric, value in admissions.items():
        field = RECORD_METRICS[metric]
        if value is not None and plausible(field, float(value)) is not None:
            out[field] = float(value)
    return out, schema


def browser_values(row: dict[str, Any]) -> dict[str, float]:
    """The compared values in one school_browser_rows row (shares are fractions there)."""
    out: dict[str, float] = {}
    for field, column in BROWSER_COLUMNS.items():
        value = number(row.get(column))
        if value is None:
            continue
        if FIELDS[field][1] == "rate":
            value = round(value * 100, 4)
        if plausible(field, value) is not None:
            out[field] = value
    return out


def trend_value(field: str, value: Any) -> Optional[float]:
    """A school_trend_years value: rates are fractions there."""
    parsed = None if value is None else float(value)
    if parsed is None:
        return None
    if FIELDS[field][1] == "rate":
        parsed = round(parsed * 100, 4)
    return plausible(field, parsed)


# ---------------------------------------------------------------------------
# Pure: IPEDS, alignment, classification
# ---------------------------------------------------------------------------

def latest_facts(rows: Iterable[dict[str, Any]]) -> dict[tuple[str, str, int], dict[str, Any]]:
    """One fact per (ipeds_id, field_key, data_year): final over provisional
    over preliminary, then the newest load."""
    best: dict[tuple[str, str, int], dict[str, Any]] = {}
    for row in rows:
        if row.get("value_numeric") is None:
            continue
        key = (str(row["ipeds_id"]), row["field_key"], int(row["data_year"]))
        held = best.get(key)
        rank = RELEASE_RANK.get(str(row.get("release_type")), 9)
        if held is None:
            best[key] = row
            continue
        held_rank = RELEASE_RANK.get(str(held.get("release_type")), 9)
        if rank < held_rank or (rank == held_rank and str(row.get("created_at")) > str(held.get("created_at"))):
            best[key] = row
    return best


def pair_fact(facts: dict[tuple[str, str, int], dict[str, Any]], ipeds_id: Optional[str], field: str,
              fall: int, offset: Optional[int] = None) -> Optional[dict[str, Any]]:
    if not ipeds_id:
        return None
    data_year = fall + (OFFSET[field] if offset is None else offset)
    return facts.get((str(ipeds_id), FIELDS[field][0], data_year))


def is_exact(field: str, cds: float, ipeds: float) -> bool:
    """IPEDS rounds rates and ratios to whole numbers; a CDS figure that rounds to it matches."""
    if FIELDS[field][1] in ("rate", "ratio"):
        return abs(cds - ipeds) <= 0.5
    return cds == ipeds


def gap_of(field: str, cds: float, ipeds: float) -> float:
    """The gap in the unit the tolerance is set in (a share of IPEDS for counts)."""
    difference = abs(cds - ipeds)
    if FIELDS[field][1] == "count":
        return difference / ipeds if ipeds else float("inf")
    return difference


def classify(field: str, cds: float, ipeds: float) -> str:
    if is_exact(field, cds, ipeds):
        return "exact"
    return "material" if gap_of(field, cds, ipeds) > TOLERANCE[FIELDS[field][1]] + 1e-9 else "within"


def is_imputed(fact: dict[str, Any]) -> bool:
    return str(fact.get("quality_flag") or "reported") != "reported"


def alignment_table(values: Iterable[dict[str, Any]], facts: dict) -> dict[str, dict[int, tuple[int, int]]]:
    """field -> offset -> (exact matches, pairs), over the same values at every
    offset (only values with a fact at all three, so the shares compare)."""
    table: dict[str, dict[int, list[int]]] = defaultdict(lambda: {o: [0, 0] for o in OFFSETS})
    seen: set[tuple] = set()
    for v in values:
        key = (v["school_id"], v["document_id"], v["field"])
        if key in seen:
            continue
        found = {o: pair_fact(facts, v["ipeds_id"], v["field"], v["fall"], o) for o in OFFSETS}
        if any(f is None or is_imputed(f) for f in found.values()):
            continue
        seen.add(key)
        for offset, fact in found.items():
            cell = table[v["field"]][offset]
            cell[0] += is_exact(v["field"], v["value"], float(fact["value_numeric"]))
            cell[1] += 1
    return {field: {o: (c[0], c[1]) for o, c in by.items()} for field, by in table.items()}


def misaligned(table: dict[str, dict[int, tuple[int, int]]], min_pairs: int = 50) -> list[str]:
    """Fields where another offset matches exactly more often than the one used."""
    bad = []
    for field, by_offset in table.items():
        hits, pairs = by_offset[OFFSET[field]]
        if pairs >= min_pairs and any(c[0] > hits for o, c in by_offset.items() if o != OFFSET[field]):
            bad.append(field)
    return sorted(bad)


# ---------------------------------------------------------------------------
# Pure: summaries, verification records, exposure
# ---------------------------------------------------------------------------

TAG_RE = re.compile(r"([^\s{}]+)\{([a-z0-9_]+)\}")


def summary_citations(tagged_text: str, facts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """(tag, field, fall, value) the paragraph quotes. A token that is a series
    value cites that fall; a change figure cites both ends of the change."""
    by_id = {f.get("id"): f for f in facts}
    out: dict[tuple[str, str, int], Optional[float]] = {}
    for token, tag in TAG_RE.findall(tagged_text or ""):
        fact = by_id.get(tag)
        # The tag is the fact's id ("sat_submit"); the fields hang off its metric ("sat_submit_rate").
        metric = fact.get("metric") if fact else None
        if metric not in TAG_FIELDS or fact.get("source") != "cds":
            continue
        token = token.strip("().,;:")
        series = fact.get("series") or []
        falls = {p["yearStart"] for p in series if p.get("display") == token}
        change = fact.get("change") or {}
        if token.rstrip("%") in {str(change.get("display", "")).rstrip("%"),
                                 str(change.get("absoluteDisplay", "")).rstrip("%")} and not falls:
            falls = {change[end]["yearStart"] for end in ("from", "to") if change.get(end)}
        points = {p["yearStart"]: p.get("value") for p in series}
        for fall in falls:
            for field in TAG_FIELDS[metric]:
                # A derived tag (admit rate) has no count of its own in the sheet.
                direct = len(TAG_FIELDS[metric]) == 1
                out[(tag, field, fall)] = trend_value(field, points.get(fall)) if direct else None
    return [{"tag": t, "field": f, "fall": y, "value": v} for (t, f, y), v in sorted(out.items())]


def parse_records(lines: Iterable[str]) -> list[dict[str, Any]]:
    """Verification records, in either shape, as one record per document and
    field. `extraction_version` is None for docs/audits records, which do not
    carry it."""
    out: list[dict[str, Any]] = []
    for line in lines:
        if not line.strip():
            continue
        r = json.loads(line)
        if "metric" in r:  # tools/trends/verified_values.jsonl
            field = RECORD_METRICS.get(r["metric"], r["metric"])
            out.append({"document_id": r["document_id"], "field": field, "sha": r["source_sha256"],
                        "extraction_version": r["extraction_version"], "stored": r["stored_value"],
                        "verdict": r["verdict"]})
            continue
        verdicts = r.get("verdicts") or {}
        for metric, field in RECORD_METRICS.items():
            stored = r.get(f"{metric}_stored")
            if stored is None:
                continue
            said = (verdicts.get(field) or verdicts.get(metric) or {}).get("verdict")
            in_file = r.get(f"{metric}_file")
            verdict = said or ("file_matches_stored" if in_file == stored else "stored_wrong")
            out.append({"document_id": r["document_id"], "field": field, "sha": r.get("sha256_computed"),
                        "extraction_version": None, "stored": stored, "verdict": verdict})
    return out


def matching_record(records: list[dict[str, Any]], value: dict[str, Any]) -> Optional[dict[str, Any]]:
    """The record that still describes this value: same source file, same stored
    value, and the same extraction version when the record carries one. A
    record with a version wins over one without."""
    hits = [
        r for r in records
        if r["document_id"] == value["document_id"] and r["field"] == value["field"]
        and r["sha"] and r["sha"] == value.get("source_sha256")
        and float(r["stored"]) == value["value"]
        and r["extraction_version"] in (None, value.get("extraction"))
    ]
    hits.sort(key=lambda r: r["extraction_version"] is None)
    return hits[0] if hits else None


def handled_status(record: Optional[dict[str, Any]], held: bool) -> Optional[str]:
    """Why a material difference needs no new check, or None. A hold counts
    only while a record still describes the value. A figure a record found
    wrong and nobody held is not handled."""
    if record is None:
        return None
    if held:
        return "held"
    if record["verdict"] in ("file_matches_stored", "file_differs_from_ipeds"):
        return "verified"
    return None


def exposure_rank(consumers: Iterable[str]) -> int:
    found = set(consumers)
    if "summary" in found:
        return 1
    if found & {"browse", "school_page"}:
        return 2
    if "year_page" in found:
        return 3
    return 4


def merge_values(values: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """One entry per (school, document, fall, field, value) with every consumer
    of that value. Consumers holding different values stay apart."""
    merged: dict[tuple, dict[str, Any]] = {}
    for v in values:
        key = (v["school_id"], v["document_id"], v["fall"], v["field"], round(v["value"], 2))
        entry = merged.get(key)
        if entry is None:
            entry = merged[key] = {**v, "consumers": set(), "tags": set()}
        entry["consumers"].add(v["consumer"])
        if v.get("tag"):
            entry["tags"].add(v["tag"])
        for name in ("extraction", "schema_version", "trend_gate"):
            entry[name] = entry.get(name) or v.get(name)
        entry.pop("consumer", None)
        entry.pop("tag", None)
    return list(merged.values())


def suspect_cells(rows: list[dict[str, Any]], min_pairs: int = 20) -> set[tuple[str, str, str]]:
    """(field, fall, schema) groups read from artifacts where under half of the
    values come within tolerance: more likely the wrong cell than the schools."""
    counts: dict[tuple, list[int]] = defaultdict(lambda: [0, 0])
    for r in rows:
        if r["fall"] < PROJECTED_FROM:
            cell = counts[(r["field"], str(r["fall"]), str(r.get("schema_version")))]
            cell[0] += r["class"] != "material"
            cell[1] += 1
    return {key for key, (ok, n) in counts.items() if n >= min_pairs and ok * 2 < n}


def analyze(values: list[dict[str, Any]], facts: dict, records: list[dict[str, Any]],
            holds: set[tuple[str, str]], shared_ipeds: set[str], combined: set[str]) -> dict[str, Any]:
    """Pair, classify and rank. Returns every paired value and the worklist."""
    paired: list[dict[str, Any]] = []
    unpaired: Counter = Counter()
    for entry in merge_values(values):
        fact = pair_fact(facts, entry["ipeds_id"], entry["field"], entry["fall"])
        if fact is None:
            unpaired[entry["field"]] += 1
            continue
        ipeds = float(fact["value_numeric"])
        if FIELDS[entry["field"]][1] == "count" and ipeds <= 0:
            unpaired[entry["field"]] += 1
            continue
        paired.append({
            **entry, "ipeds": ipeds, "ipeds_release": fact.get("release_type"),
            "ipeds_data_year": int(fact["data_year"]), "imputed": is_imputed(fact),
            "class": classify(entry["field"], entry["value"], ipeds),
            "gap": gap_of(entry["field"], entry["value"], ipeds),
        })

    suspects = suspect_cells([p for p in paired if not p["imputed"]])
    worklist: list[dict[str, Any]] = []
    for p in paired:
        if p["class"] != "material":
            continue
        record = matching_record(records, p)
        held = (p["document_id"], p["field"]) in holds
        status = handled_status(record, held)
        if status is None:
            if p["imputed"]:
                status = "ipeds_imputed"
            elif (p["field"], str(p["fall"]), str(p.get("schema_version"))) in suspects:
                status = "cell_mapping_suspect"
            elif p["school_id"] in combined or str(p["ipeds_id"]) in shared_ipeds:
                status = "campus_scope"
            elif record and record["verdict"] == "stored_wrong":
                status = "open_known_stored_wrong"
            else:
                status = "open"
        worklist.append({**p, "status": status, "exposure": exposure_rank(p["consumers"]),
                         "severity": p["gap"] / TOLERANCE[FIELDS[p["field"]][1]]})
    order = {"open_known_stored_wrong": 0, "open": 0, "campus_scope": 1, "cell_mapping_suspect": 2,
             "ipeds_imputed": 3, "held": 4, "verified": 5}
    worklist.sort(key=lambda r: (order[r["status"]], r["exposure"], -r["severity"], r["school_id"], r["field"]))
    return {"paired": paired, "worklist": worklist, "unpaired": unpaired, "suspects": suspects}


def combined_campuses(source: str) -> set[str]:
    """School ids campus-filings.ts marks `combined`."""
    names = set(re.findall(r"const (\w+): CampusFiling = \{\s*kind: \"combined\"", source))
    found: set[str] = set()
    for name in names:
        found.update(re.findall(rf'"([a-z0-9-]+)": {name}\b', source))
    found.update(re.findall(r'"([a-z0-9-]+)": \{\s*kind: "combined"', source))
    return found


# ---------------------------------------------------------------------------
# Reading (GET only)
# ---------------------------------------------------------------------------

def read_inputs(api: "scoreboard.Api", pause: float, log: Callable[[str], None]) -> dict[str, Any]:
    """Everything except artifacts: one query at a time, `pause` seconds apart."""
    def get(table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        rows = api.get(table, params, pause=pause)
        log(f"  {table}: {len(rows)} rows")
        return rows

    api.check_page_size()
    api.wait_for_memory()
    manifest = get("cds_manifest", {
        "select": "document_id,school_id,school_name,ipeds_id,sub_institutional,canonical_year,"
                  "extraction_status,data_quality_flag,participation_status,removed_at",
        "removed_at": "is.null", "order": "document_id"})
    shas = get("cds_documents", {"select": "id,source_sha256", "removed_at": "is.null", "order": "id"})
    browser = get("school_browser_rows", {
        "select": "document_id,producer,producer_version,schema_version," + ",".join(sorted(BROWSER_COLUMNS.values())),
        "order": "document_id"})
    fields = get("cds_fields", {
        "select": "document_id,field_id,value_text,schema_version,producer,producer_version",
        "year_start": f"gte.{PROJECTED_FROM}", "value_status": "eq.reported",
        "field_id": f"in.({','.join(PROJECTED_FIELD_IDS)})", "order": "document_id,field_id,schema_version"})
    trends = get("school_trend_years", {
        "select": "school_id,metric_key,year_start,value_numeric,gate_status,gate_reason,source_document_id",
        "source": "eq.cds", "metric_key": f"in.({','.join(TREND_METRICS)})",
        "order": "school_id,metric_key,year_start"})
    insights = get("school_insights", {
        "select": "school_id,tagged_text,updated_with_cds_year", "public_visible": "is.true", "order": "school_id"})
    sheets: list[dict[str, Any]] = []
    for chunk in scoreboard.chunks([i["school_id"] for i in insights], 50):
        sheets += get("school_fact_sheets", {
            "select": "school_id,facts:fact_sheet_json->facts",
            "school_id": f"in.({','.join(chunk)})", "order": "school_id"})
    merit = get("school_merit_profile", {
        "select": "document_id,avg_non_need_grant_first_year_ft,non_need_aid_recipients_first_year_ft,"
                  "non_need_grants_total,avg_need_grant_first_year_ft,need_grants_total", "order": "document_id"})
    ids = sorted({str(d["ipeds_id"]) for d in manifest if d.get("ipeds_id")})
    keys = ",".join(sorted(key for key, _, _ in FIELDS.values()))
    years = ",".join(str(y) for y in range(MIN_YEAR_START - 1, dt.date.today().year + 1))
    ipeds: list[dict[str, Any]] = []
    for chunk in scoreboard.chunks(ids, 40):
        api.wait_for_memory()
        ipeds += get("ipeds_facts", {
            "select": "ipeds_id,field_key,data_year,value_numeric,release_type,quality_flag,created_at",
            "ipeds_id": f"in.({','.join(chunk)})", "field_key": f"in.({keys})", "data_year": f"in.({years})",
            "public_visible": "is.true",
            "order": "ipeds_id,field_key,data_year,release_type,created_at,release_id"})
    return {"read_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
            "manifest": manifest, "shas": shas, "browser": browser, "fields": fields, "trends": trends,
            "insights": insights, "sheets": sheets, "merit": merit, "ipeds": ipeds}


def listed_documents(inputs: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Published documents this check covers, by id."""
    out = {}
    for d in inputs["manifest"]:
        year = projection.parse_year_start(d.get("canonical_year") or "")
        if (d["extraction_status"] != "extracted" or d.get("removed_at") or d.get("sub_institutional")
                or d.get("data_quality_flag") in scoreboard.HIDDEN_FLAGS
                or d.get("participation_status") in ("withdrawn", "verified_absent")
                or year is None):
            continue
        out[d["document_id"]] = {**d, "fall": year}
    return out


def artifact_targets(docs: dict[str, dict[str, Any]]) -> list[str]:
    return sorted((i for i, d in docs.items() if MIN_YEAR_START <= d["fall"] < PROJECTED_FROM),
                  key=lambda i: (-docs[i]["fall"], i))


def read_artifacts(api: "scoreboard.Api", docs: dict[str, dict[str, Any]], cache_dir: Path,
                   interval: float, log: Callable[[str], None], fetch: bool) -> dict[str, dict[str, Any]]:
    """The newest canonical artifact of each older-year document (what its year
    page shows), cached by artifact id. `fetch=False` uses the cache only."""
    cache_dir.mkdir(parents=True, exist_ok=True)
    targets = artifact_targets(docs)
    index_path = cache_dir / "index.json"
    if fetch:
        newest: dict[str, dict[str, Any]] = {}
        for chunk in scoreboard.chunks(targets, 50):
            for row in api.get("cds_artifacts", {
                "select": "id,document_id,producer,producer_version,created_at", "kind": "eq.canonical",
                "document_id": f"in.({','.join(chunk)})", "order": "id"}, pause=interval):
                held = newest.get(row["document_id"])
                if held is None or str(row["created_at"]) > str(held["created_at"]):
                    newest[row["document_id"]] = row
        index_path.write_text(json.dumps(newest))
    newest = json.loads(index_path.read_text()) if index_path.exists() else {}
    out: dict[str, dict[str, Any]] = {}
    reads = 0
    for position, document_id in enumerate(targets, 1):
        row = newest.get(document_id)
        if row is None:
            continue
        cached = cache_dir / f"{row['id']}.json"
        if cached.exists():
            out[document_id] = {**row, "notes": json.loads(cached.read_text())["notes"]}
            continue
        if not fetch:
            continue
        if reads % 10 == 0:
            api.wait_for_memory()
        got = api.get("cds_artifacts", {
            "select": "notes_schema_version:notes->>schema_version,"
                      "schema_fallback_used:notes->schema_fallback_used,"
                      "schema_fallback_reason:notes->>schema_fallback_reason,"
                      "stats:notes->stats,values:notes->values",
            "id": f"eq.{row['id']}"})
        reads += 1
        time.sleep(interval)
        if not got:
            continue
        notes = {"schema_version": got[0].get("notes_schema_version"),
                 "schema_fallback_used": got[0].get("schema_fallback_used"),
                 "schema_fallback_reason": got[0].get("schema_fallback_reason"),
                 "stats": got[0].get("stats"), "values": got[0].get("values") or {}}
        partial = cached.with_suffix(".part")
        partial.write_text(json.dumps({**row, "notes": notes}))
        partial.replace(cached)
        out[document_id] = {**row, "notes": notes}
        if reads % 100 == 0:
            log(f"  artifacts: {position}/{len(targets)} ({reads} read this run)")
    return out


def stored_values(inputs: dict[str, Any], artifacts: dict[str, dict[str, Any]],
                  definitions: dict[str, Any]) -> list[dict[str, Any]]:
    """One entry per (consumer, document, field) value the site serves."""
    docs = listed_documents(inputs)
    shas = {r["id"]: r.get("source_sha256") for r in inputs["shas"]}
    newest_fall: dict[str, int] = {}
    for d in docs.values():
        newest_fall[d["school_id"]] = max(d["fall"], newest_fall.get(d["school_id"], 0))

    def extraction(producer: Any, version: Any) -> Optional[str]:
        return f"{producer}-{version}" if producer and version else None

    out: list[dict[str, Any]] = []
    known: dict[tuple[str, str], dict[str, Any]] = {}  # (document, field) -> page value

    def add(document_id: str, field: str, value: float, consumer: str, **more: Any) -> None:
        d = docs[document_id]
        entry = {"school_id": d["school_id"], "school_name": d.get("school_name"), "ipeds_id": d.get("ipeds_id"),
                 "document_id": document_id, "fall": d["fall"], "field": field, "value": value,
                 "source_sha256": shas.get(document_id), "consumer": consumer, **more}
        out.append(entry)

    def page(document_id: str, field: str, value: float, browse: bool, **more: Any) -> None:
        d = docs[document_id]
        newest = d["fall"] == newest_fall[d["school_id"]]
        consumer = ("browse" if browse else "school_page") if newest else "year_page"
        add(document_id, field, value, consumer, **more)
        known[(document_id, field)] = more

    for row in inputs["browser"]:
        document_id = row["document_id"]
        if document_id in docs and docs[document_id]["fall"] >= PROJECTED_FROM:
            for field, value in browser_values(row).items():
                page(document_id, field, value, True, schema_version=row.get("schema_version"),
                     extraction=extraction(row.get("producer"), row.get("producer_version")))

    # cds_fields: the newest schema read per (document, field id).
    cells: dict[str, dict[str, dict[str, Any]]] = defaultdict(dict)
    for row in inputs["fields"]:
        cells[row["document_id"]][row["field_id"]] = row  # ordered by schema_version
    for document_id, by_id in cells.items():
        if document_id not in docs or docs[document_id]["fall"] < PROJECTED_FROM:
            continue
        for field, cell_id in (("undergraduates", None), ("retention", None),
                               ("grad_6yr", B4_CELL), ("student_faculty", I2_CELL)):
            schemas = {r["schema_version"] for r in by_id.values()}
            schema = max(schemas)
            wanted = cell_id or (B1_CELL if field == "undergraduates" else B22_CELL).get(schema)
            row = by_id.get(wanted)
            if row is None:
                continue
            read = cell_values({wanted: row["value_text"]}, row["schema_version"], row["producer"],
                               docs[document_id]["fall"])
            if field in read:
                page(document_id, field, read[field], False, schema_version=row["schema_version"],
                     extraction=extraction(row["producer"], row["producer_version"]))

    for document_id, row in artifacts.items():
        if document_id not in docs:
            continue
        values, schema = artifact_values(row["notes"], row["producer"], docs[document_id]["fall"], definitions)
        for field, value in values.items():
            # Browse serves school_browser_rows only, which has no fall this old.
            page(document_id, field, value, False, schema_version=schema,
                 extraction=extraction(row["producer"], row.get("producer_version")))

    trend_rows: dict[tuple[str, str, int], dict[str, Any]] = {}
    for row in inputs["trends"]:
        field = TREND_METRICS.get(row["metric_key"])
        document_id = row.get("source_document_id")
        if field is None or document_id not in docs:
            continue
        trend_rows[(row["school_id"], field, row["year_start"])] = row
        value = trend_value(field, row.get("value_numeric")) if row["gate_status"] == "passed" else None
        if value is not None:
            add(document_id, field, value, "trends", trend_gate=row["gate_reason"],
                **{k: v for k, v in known.get((document_id, field), {}).items()})

    sheets = {s["school_id"]: s.get("facts") or [] for s in inputs["sheets"]}
    for insight in inputs["insights"]:
        school = insight["school_id"]
        for cite in summary_citations(insight["tagged_text"], sheets.get(school, [])):
            row = trend_rows.get((school, cite["field"], cite["fall"]))
            if row is None:
                continue
            document_id = row["source_document_id"]
            value = cite["value"]
            if value is None:
                value = trend_value(cite["field"], row.get("value_numeric"))
            if value is not None:
                add(document_id, cite["field"], value, "summary", tag=cite["tag"],
                    trend_gate=row["gate_reason"], **known.get((document_id, cite["field"]), {}))
    return out


def held_keys(inputs: dict[str, Any]) -> set[tuple[str, str]]:
    return {(r["source_document_id"], TREND_METRICS[r["metric_key"]]) for r in inputs["trends"]
            if str(r.get("gate_reason") or "").startswith("held_source_check") and r["metric_key"] in TREND_METRICS}


# ---------------------------------------------------------------------------
# Report
# ---------------------------------------------------------------------------

def show(field: str, value: float) -> str:
    kind = FIELDS[field][1]
    if kind == "rate":
        return f"{value:.0f}%" if value == round(value) else f"{value:.1f}%"
    return f"{value:,.0f}" if value == round(value) else f"{value:,.1f}"


def show_gap(field: str, gap: float) -> str:
    kind = FIELDS[field][1]
    if kind == "count":
        return f"{gap * 100:.0f}%"
    return f"{gap:.1f} pts" if kind == "rate" else f"{gap:g}"


def table(header: list[str], rows: list[list[Any]]) -> str:
    lines = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    lines += ["| " + " | ".join(str(c) for c in row) + " |" for row in rows]
    return "\n".join(lines)


EXPOSURE_NAMES = {1: "1 quoted in a public summary", 2: "2 newest fall", 3: "3 year page only",
                  4: "4 trend chart only"}


def render(result: dict[str, Any], alignment: dict, meta: dict[str, Any], top: int = 30) -> str:
    paired, worklist = result["paired"], result["worklist"]
    open_rows = [r for r in worklist if r["status"].startswith("open")]
    parts = ["# CDS and IPEDS cross-check", ""]
    parts.append(
        "Each line is a place where the school's CDS differs from IPEDS for the same fall. "
        "That is a reason to look at the source file, not a finding about which figure is right.")
    parts += ["", f"Read {meta['read_at']}. Documents covered: {meta['documents']:,} published, falls "
              f"{MIN_YEAR_START} on. Older-year artifacts read: {meta['artifacts_read']:,} of "
              f"{meta['artifacts_wanted']:,}. Published documents before fall {MIN_YEAR_START}, not compared: "
              f"{meta['too_old']:,}."]
    parts += ["", f"**Open: {len(open_rows):,} differences over tolerance**, at "
              f"{len({r['school_id'] for r in open_rows}):,} schools. "
              f"{len(paired):,} stored values were paired with an IPEDS fact; "
              f"{sum(result['unpaired'].values()):,} had none."]

    parts += ["", "## By field", "", "One count per stored value (a document field whose consumers hold "
              "different values counts once per value).", ""]
    rows = []
    for field, (_, kind, label) in FIELDS.items():
        mine = [p for p in paired if p["field"] == field]
        classes = Counter(p["class"] for p in mine)
        rows.append([label, f"{len(mine):,}", f"{classes['exact']:,}", f"{classes['within']:,}",
                     f"{classes['material']:,}", sum(r["field"] == field for r in open_rows),
                     result["unpaired"][field], TOLERANCE_TEXT[kind]])
    parts.append(table(["field", "paired", "exact", "within", "over", "open", "no IPEDS fact", "tolerance"], rows))

    parts += ["", "## Open differences by exposure", ""]
    parts.append(table(["exposure", "open", "schools"], [
        [EXPOSURE_NAMES[n], sum(r["exposure"] == n for r in open_rows),
         len({r["school_id"] for r in open_rows if r["exposure"] == n})] for n in (1, 2, 3, 4)]))

    parts += ["", "## Every difference over tolerance, by status", ""]
    status_text = {
        "open": "open", "open_known_stored_wrong": "open: a source check found the stored figure wrong",
        "campus_scope": "set aside: shared IPEDS id or a combined campus filing",
        "cell_mapping_suspect": "set aside: that field, fall and form mostly disagrees (likely wrong cell)",
        "ipeds_imputed": "set aside: IPEDS value is imputed",
        "held": "skipped: held (`held_source_check`)", "verified": "skipped: verified against the file"}
    counts = Counter(r["status"] for r in worklist)
    parts.append(table(["status", "rows"], [[text, counts[key]] for key, text in status_text.items()]))
    gates = Counter(r.get("trend_gate") or "no trend row" for r in open_rows)
    parts += ["", "Open differences by trend gate reason (what the trend chart does with the value):", ""]
    parts.append(table(["gate reason", "open"], [[k, v] for k, v in gates.most_common()]))
    held_rows = [r for r in worklist if r["status"] == "held"]
    on_browse = sum("browse" in r["consumers"] for r in held_rows)
    on_pages = sum("browse" not in r["consumers"] and bool(set(r["consumers"]) & {"school_page", "year_page"})
                   for r in held_rows)
    parts += ["", f"Held values still shown outside the trend chart: {on_browse} on Browse, "
              f"{on_pages} only on a school or year page."]
    if result["suspects"]:
        parts += ["", "Groups set aside as likely wrong cells (field, fall, form): "
                  + ", ".join(f"{f} {y} {s}" for f, y, s in sorted(result["suspects"])) + "."]

    parts += ["", "## Year alignment", "",
              "Share of exact matches with IPEDS `data_year` = fall + offset, over values that have a fact at "
              "all three offsets. The run uses offset 0.", ""]
    rows = []
    for field in FIELDS:
        by = alignment.get(field)
        if not by:
            continue
        rows.append([FIELDS[field][2], by[0][1]] + [f"{by[o][0] / by[o][1]:.0%}" if by[o][1] else "-" for o in OFFSETS])
    parts.append(table(["field", "values", "-1", "0", "+1"], rows))

    parts += ["", "## Gap distributions", "",
              "Absolute gap between the two figures over all paired values with a reported IPEDS value "
              "(a share of the IPEDS figure for counts).", ""]
    rows = []
    for field in FIELDS:
        gaps = sorted(p["gap"] for p in paired if p["field"] == field and not p["imputed"])
        if gaps:
            cut = lambda q: gaps[max(0, -(-len(gaps) * q // 100) - 1)]
            over = sum(g > TOLERANCE[FIELDS[field][1]] + 1e-9 for g in gaps)
            rows.append([FIELDS[field][2], len(gaps)] + [show_gap(field, cut(q)) for q in (50, 75, 90, 95, 99)]
                        + [f"{over / len(gaps):.1%}"])
    parts.append(table(["field", "values", "p50", "p75", "p90", "p95", "p99", "over tolerance"], rows))

    parts += ["", "## Not covered", "",
              "IPEDS has no counterpart for these scholarship and merit figures, so none was cross-checked:", ""]
    parts.append(table(["figure", "documents with a value"], [[k, f"{v:,}"] for k, v in meta["merit"].items()]))
    parts += ["", f"Named scholarship records in `data/scholarships/programs`: {meta['scholarship_records']:,}.",
              "", "Also not compared: SAT composite (IPEDS has no composite percentiles), B5 (the previous "
              "cohort), and B1, B22, B4 and I2 on forms other than 2023-24 to 2026-27. C9 is compared from fall "
              f"{C9_VERIFIED_FROM}. Year pages of 2024-25 on show the newest artifact; the values compared "
              "there are the projected ones (`cds_fields`, `school_browser_rows`)."]

    parts += ["", f"## Top {top} open differences", ""]
    parts.append(table(
        ["#", "rank", "school", "fall", "field", "CDS", "IPEDS", "gap", "shown in"],
        [[n, r["exposure"], r["school_id"], r["fall"], FIELDS[r["field"]][2], show(r["field"], r["value"]),
          show(r["field"], r["ipeds"]), show_gap(r["field"], r["gap"]),
          ", ".join(sorted(r["consumers"]) + [f"tag {t}" for t in sorted(r["tags"])])]
         for n, r in enumerate(open_rows[:top], 1)]))
    return "\n".join(parts) + "\n"


def worklist_line(rank: int, row: dict[str, Any]) -> dict[str, Any]:
    return {
        "rank": rank, "status": row["status"], "exposure_rank": row["exposure"],
        "school_id": row["school_id"], "document_id": row["document_id"], "fall": row["fall"],
        "field": row["field"], "consumers": sorted(row["consumers"]), "summary_tags": sorted(row["tags"]),
        "stored_value": row["value"], "source_sha256": row["source_sha256"],
        "extraction_version": row.get("extraction"), "schema_version": row.get("schema_version"),
        "ipeds_id": row["ipeds_id"], "ipeds_value": row["ipeds"], "ipeds_data_year": row["ipeds_data_year"],
        "ipeds_release": row["ipeds_release"], "gap": round(row["gap"], 4),
        "gap_unit": "share_of_ipeds" if FIELDS[row["field"]][1] == "count" else FIELDS[row["field"]][1],
        "trend_gate_reason": row.get("trend_gate"),
        "statement": "The school's CDS differs from IPEDS.",
    }


def worklist_tsv(lines: list[dict[str, Any]]) -> str:
    """The worklist as TSV, lists joined with ";". The checked-in copy uses this:
    a `.jsonl` under docs/audits/source-verification reads as a verification record."""
    def cell(value: Any) -> str:
        if isinstance(value, list):
            value = ";".join(value)
        return "" if value is None else re.sub(r"[\t\r\n]+", " ", str(value))

    header = list(lines[0]) if lines else []
    return "".join("\t".join(row) + "\n" for row in [header, *([cell(line[k]) for k in header] for line in lines)])


def load_env(path: Path) -> None:
    if path.exists():
        for line in path.read_text().splitlines():
            key, sep, value = line.strip().partition("=")
            if sep and not key.startswith("#"):
                os.environ.setdefault(key.removeprefix("export ").strip(), value.strip().strip("\"'"))


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out-dir", type=Path, default=DEFAULT_OUT_DIR)
    parser.add_argument("--env", type=Path, default=REPO_ROOT / ".env")
    parser.add_argument("--records", type=Path, action="append",
                        help="verification JSONL (repeatable); default: the checked-in files")
    parser.add_argument("--pause", type=float, default=2.0, help="seconds between table queries")
    parser.add_argument("--artifact-interval", type=float, default=5.0, help="seconds between artifact reads")
    parser.add_argument("--artifact-cache", type=Path, help="default: <out-dir>/cache")
    parser.add_argument("--min-free-mb", type=int, default=300)
    parser.add_argument("--no-artifacts", action="store_true", help="skip the older-year year pages")
    parser.add_argument("--offline", action="store_true", help="use the saved inputs and artifact cache only")
    args = parser.parse_args(argv)

    def log(message: str) -> None:
        print(message, file=sys.stderr, flush=True)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    inputs_path = args.out_dir / "inputs.json"
    cache_dir = args.artifact_cache or args.out_dir / "cache"
    api = None
    if not args.offline:
        load_env(args.env)
        url = os.environ.get("SUPABASE_URL")
        key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        if not url or not key:
            raise SystemExit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required (see --env)")
        api = scoreboard.Api(url, key, args.min_free_mb, log)
        inputs = read_inputs(api, args.pause, log)
        inputs_path.write_text(json.dumps(inputs))
    else:
        inputs = json.loads(inputs_path.read_text())

    docs = listed_documents(inputs)
    artifacts = {} if args.no_artifacts else read_artifacts(
        api, docs, cache_dir, args.artifact_interval, log, fetch=not args.offline)

    record_paths = args.records or [
        *sorted((REPO_ROOT / "docs" / "audits" / "source-verification").glob("*.jsonl")),
        *[p for p in [REPO_ROOT / "tools" / "trends" / "verified_values.jsonl"] if p.exists()],
    ]
    records = [r for p in record_paths for r in parse_records(p.read_text().splitlines())]

    values = stored_values(inputs, artifacts, projection.load_schema_definitions())
    facts = latest_facts(inputs["ipeds"])
    alignment = alignment_table(values, facts)
    wrong = misaligned(alignment)
    if wrong:
        raise SystemExit(f"Year alignment failed for {', '.join(wrong)}: {({f: alignment[f] for f in wrong})}")
    schools_by_ipeds: dict[str, set[str]] = defaultdict(set)
    for d in docs.values():
        if d.get("ipeds_id"):
            schools_by_ipeds[str(d["ipeds_id"])].add(d["school_id"])
    combined = combined_campuses((REPO_ROOT / "web" / "src" / "lib" / "campus-filings.ts").read_text())
    result = analyze(values, facts, records, held_keys(inputs),
                     {i for i, s in schools_by_ipeds.items() if len(s) > 1}, combined)

    merit_columns = [k for k in (inputs["merit"][0] if inputs["merit"] else {}) if k != "document_id"]
    meta = {
        "read_at": inputs["read_at"], "documents": sum(d["fall"] >= MIN_YEAR_START for d in docs.values()),
        "too_old": sum(d["fall"] < MIN_YEAR_START for d in docs.values()),
        "artifacts_read": len(artifacts), "artifacts_wanted": len(artifact_targets(docs)),
        "merit": {c: sum(r.get(c) is not None for r in inputs["merit"]) for c in merit_columns},
        "scholarship_records": len(list((REPO_ROOT / "data" / "scholarships" / "programs").rglob("*.y*ml"))),
    }
    lines = [worklist_line(rank, row) for rank, row in enumerate(result["worklist"], 1)]
    (args.out_dir / "worklist.jsonl").write_text("".join(json.dumps(line) + "\n" for line in lines))
    (args.out_dir / "worklist.tsv").write_text(worklist_tsv(lines))
    summary = render(result, alignment, meta)
    (args.out_dir / "summary.md").write_text(summary)
    print(summary)
    if api:
        log(f"{api.requests} requests")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
