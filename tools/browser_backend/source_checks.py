"""Source checks applied to the browser projection (#708).

tools/trends/verified_values.jsonl records what a person read in a school's
file. The trend builder applies it to school_trend_years; this module applies
the same rule to school_browser_rows and cds_fields, so Browse, Match and the
API cannot show a figure the trend table corrects or holds.

A check that says the stored figure is wrong withholds it (null), fresh or not,
unless a fresh "file matches" check covers the same count. Fresh means the source
sha, extraction version and stored value are all unchanged. The printed value in
a record is evidence only and is never served.
"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable, Optional

CHECKS_PATH = Path(__file__).resolve().parents[1] / "trends" / "verified_values.jsonl"

# check metric -> (canonical_metric in cds_fields, school_browser_rows column)
METRICS = {
    "applicants": ("applied", "applied"),
    "admitted": ("admitted", "admitted"),
    "enrolled": ("first_year_enrolled", "enrolled_first_year"),
}


@lru_cache(maxsize=1)
def load_checks() -> dict[str, tuple[dict[str, Any], ...]]:
    """Checks by document id. A missing or malformed file raises: projecting
    without it would publish the figures the checks withhold."""
    by_document: dict[str, list[dict[str, Any]]] = {}
    for line in CHECKS_PATH.read_text(encoding="utf-8").splitlines():
        if line.strip():
            check = json.loads(line)
            if check["metric"] not in METRICS:
                raise ValueError(f"unknown metric in {CHECKS_PATH.name}: {check['metric']}")
            by_document.setdefault(check["document_id"], []).append(check)
    return {document_id: tuple(checks) for document_id, checks in by_document.items()}


def held_metrics(
    checks: Iterable[dict[str, Any]],
    source_sha256: Optional[str],
    extraction_version: str,
    stored: dict[str, Optional[int]],
) -> set[str]:
    """The check metrics to withhold for one document.

    ``stored`` is the extraction's own reading, keyed by check metric. Mirrors
    decideSourceChecks in web/src/lib/source-checks.ts.
    """
    held: set[str] = set()
    fresh: dict[str, bool] = {}  # metric -> the fresh check says the file matches
    for check in checks:
        metric = check["metric"]
        matches_file = check["verdict"] == "file_matches_stored"
        if (
            source_sha256 == check["source_sha256"]
            and extraction_version == check["extraction_version"]
            and stored.get(metric) == check["stored_value"]
        ):
            fresh[metric] = matches_file
        elif not matches_file:
            held.add(metric)
    return (held - fresh.keys()) | {metric for metric, ok in fresh.items() if not ok}
