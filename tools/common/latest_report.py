"""A school's latest valid report (issue #709), for pipeline tools.

Mirror of the SQL views in
supabase/migrations/20261215000000_latest_valid_report.sql (the definition:
docs/latest-valid-report.md). tests/fixtures/latest_report_cases.json runs
against this module, the SQL and the school page, so change all three
together.

Rows are `cds_manifest` or `cds_documents` rows: school_id, document_id (or
id), ipeds_id, sub_institutional, canonical_year (or detected_year and
cds_year), extraction_status, participation_status, removed_at,
data_quality_flag.
"""

from __future__ import annotations

import json
import re
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable, Iterable

RETIRED_ALIASES_PATH = Path(__file__).resolve().parents[2] / "web/src/data/school-redirects.json"
CROSSWALK_COLUMNS = "ipeds_id,school_id,alias,is_primary"
YEAR_RE = re.compile(r"^\d{4}-\d{2}$")
HIDDEN_STATUSES = ("withdrawn", "verified_absent")
# web/src/lib/public-documents.ts PUBLIC_LISTED_QUALITY_FLAGS; a test compares them.
LISTED_QUALITY_FLAGS = ("low_coverage",)


def retired_aliases() -> set[str]:
    return {e["alias"] for e in json.loads(RETIRED_ALIASES_PATH.read_text())}


def canonical_year(row: dict[str, Any]) -> str | None:
    """`coalesce(detected_year, cds_year)`, as cds_manifest serves it."""
    if "canonical_year" in row:
        return row["canonical_year"]
    detected = row.get("detected_year")
    return detected if detected is not None else row.get("cds_year")


def report_year(row: dict[str, Any]) -> str | None:
    year = canonical_year(row)
    return year if isinstance(year, str) and YEAR_RE.match(year) else None


def is_valid_report(row: dict[str, Any]) -> bool:
    """A report with no flag or low_coverage, which describes our extraction,
    not what the school published. Any other flag, unknown ones included,
    excludes the document."""
    flag = row.get("data_quality_flag")
    return not flag or flag in LISTED_QUALITY_FLAGS


def _doc_id(row: dict[str, Any]) -> str:
    return str(row.get("document_id") or row.get("id") or "")


def report_documents(
    rows: Iterable[dict[str, Any]],
    crosswalk: Iterable[dict[str, Any]],
    retired: set[str] | None = None,
) -> list[dict[str, Any]]:
    """Public documents re-keyed to the school that serves them, alias slugs
    merged as the school page merges them. A merged alias row carries the
    serving `school_id` and keeps its own slug in `source_school_id`."""
    retired = retired_aliases() if retired is None else retired

    targets: dict[str, list[dict[str, Any]]] = defaultdict(list)
    ipeds_rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for x in crosswalk:
        targets[x["alias"]].append(x)
        ipeds_rows[x["school_id"]].append(x)

    canonical: dict[str, str] = {}
    for alias, matches in targets.items():
        primary = {m["school_id"] for m in matches if m["is_primary"]}
        ids = primary or {m["school_id"] for m in matches}
        if len(ids) == 1:
            canonical[alias] = next(iter(ids))

    school_ipeds: dict[str, str] = {}
    for school_id, matches in ipeds_rows.items():
        ids = [m["ipeds_id"] for m in matches if m["is_primary"] and m.get("ipeds_id")]
        ids = ids or [m["ipeds_id"] for m in matches if m.get("ipeds_id")]
        if ids:
            school_ipeds[school_id] = min(ids)

    by_school: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in rows:
        school_id = row.get("school_id")
        if (
            not school_id
            or row.get("removed_at")
            or (row.get("participation_status") or "") in HIDDEN_STATUSES
            or school_id in retired
        ):
            continue
        by_school[canonical.get(school_id, school_id)].append(row)

    out: list[dict[str, Any]] = []
    for served, docs in by_school.items():
        own_ids = [d["ipeds_id"] for d in docs if d["school_id"] == served and d.get("ipeds_id")]
        ipeds = school_ipeds.get(served) or (min(own_ids) if own_ids else None)
        slots: dict[tuple, tuple[list, list]] = defaultdict(lambda: ([], []))
        for d in docs:
            own = d["school_id"] == served
            if not own and d.get("ipeds_id") and ipeds and d["ipeds_id"] != ipeds:
                continue
            slots[(canonical_year(d), d.get("sub_institutional") or "")][0 if own else 1].append(d)
        for own_docs, alias_docs in slots.values():
            alias_sorted = sorted(alias_docs, key=lambda d: (d["school_id"], _doc_id(d)))
            extracted = [d for d in alias_sorted if d.get("extraction_status") == "extracted"]
            own_extracted = any(d.get("extraction_status") == "extracted" for d in own_docs)
            if own_docs and (own_extracted or not extracted):
                chosen = own_docs
            else:
                chosen = (extracted or alias_sorted)[:1]
            out.extend(
                {**d, "school_id": served, "source_school_id": d["school_id"]} for d in chosen
            )
    return out


def latest_valid_reports(documents: Iterable[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """school_id -> its latest valid report, from `report_documents` output.
    The newest year; within a year the whole-institution filing wins."""
    ordered = sorted(
        (d for d in documents if is_valid_report(d) and report_year(d)),
        key=lambda d: _doc_id(d),
    )
    ordered.sort(key=lambda d: d.get("extraction_status") != "extracted")
    ordered.sort(key=lambda d: d.get("sub_institutional") is not None)
    ordered.sort(key=lambda d: report_year(d), reverse=True)
    out: dict[str, dict[str, Any]] = {}
    for d in ordered:
        out.setdefault(d["school_id"], d)
    return out


def fetch_crosswalk(
    api_url: str, anon_key: str, *, opener: Callable[..., Any] = urllib.request.urlopen, page: int = 1000
) -> list[dict[str, Any]]:
    """Every slug crosswalk row. Raises unless every row arrived: a short
    crosswalk would silently stop merging aliases."""
    rows: list[dict[str, Any]] = []
    total: int | None = None
    while total is None or len(rows) < total:
        request = urllib.request.Request(
            f"{api_url.rstrip('/')}/rest/v1/institution_slug_crosswalk"
            f"?select={CROSSWALK_COLUMNS}&order=ipeds_id.asc,alias.asc&limit={page}&offset={len(rows)}",
            headers={
                "apikey": anon_key,
                "Authorization": f"Bearer {anon_key}",
                "Accept": "application/json",
                "User-Agent": "quadfile-pipeline/latest-report",
                "Prefer": "count=exact",
            },
        )
        with opener(request, timeout=60) as response:
            content_range = response.headers.get("Content-Range") or ""
            chunk = json.loads(response.read().decode("utf-8"))
        count = content_range.rsplit("/", 1)[-1]
        if not count.isdigit() or int(count) == 0:
            raise RuntimeError(f"slug crosswalk: no usable row count ({content_range!r})")
        total = int(count)
        if not chunk:
            break
        rows.extend(chunk)
    if len(rows) != total:
        raise RuntimeError(f"slug crosswalk short read: {len(rows)} of {total}")
    return rows
