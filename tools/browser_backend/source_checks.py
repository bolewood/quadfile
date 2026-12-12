"""Source checks applied to the browser projection (#708).

tools/trends/verified_values.jsonl records what a person read in a school's
file. The trend builder applies it to school_trend_years; this module applies
the same rule to school_browser_rows and cds_fields, so Browse, Match and the
API cannot show a figure the trend table corrects or holds.

A check that says the stored figure is wrong:
- shows the printed total, when the file prints one and the source sha,
  extraction version and stored value all still match;
- otherwise holds the value (null), including when any of those has changed.
A check that says the file matches changes nothing here.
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
CORRECTED = "corrected_from_source"
HELD = "held_source_check"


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


def decide(
    checks: Iterable[dict[str, Any]],
    source_sha256: Optional[str],
    extraction_version: str,
    stored: dict[str, Optional[int]],
) -> dict[str, tuple[str, Optional[int]]]:
    """What the checks for one document change: metric -> (CORRECTED or HELD, value).

    ``stored`` is the extraction's own reading, keyed by check metric.
    """
    applying: dict[str, dict[str, Any]] = {}
    negative: set[str] = set()
    for check in checks:
        metric = check["metric"]
        if check["verdict"] != "file_matches_stored":
            negative.add(metric)
        if (
            source_sha256 == check["source_sha256"]
            and extraction_version == check["extraction_version"]
            and stored.get(metric) == check["stored_value"]
        ):
            applying[metric] = check
    out: dict[str, tuple[str, Optional[int]]] = {}
    for metric, check in applying.items():
        if check["verdict"] == "file_matches_stored":
            continue
        if check["verdict"] == "stored_wrong" and check.get("file_value_basis") == "printed_total":
            out[metric] = (CORRECTED, int(check["file_value"]))
        else:
            out[metric] = (HELD, None)
    for metric in negative - applying.keys():
        out[metric] = (HELD, None)
    return out
