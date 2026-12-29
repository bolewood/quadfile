#!/usr/bin/env python3
"""Project selected CDS extraction results into queryable browser tables.

This is the materialization worker for PRD 010:

  - cds_field_definitions
  - cds_metric_aliases
  - cds_fields
  - school_browser_rows

Approved observations take precedence for their exact source and artifact. This
script selects one extraction result per document using producer precedence,
merges the Tier 4 fallback cleaned overlay when applicable, parses typed
field values, and upserts the two public projection tables.

Usage:
    python tools/browser_backend/project_browser_data.py --full-rebuild --apply
    python tools/browser_backend/project_browser_data.py --document-id <uuid> --apply

Env:
    SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env at repo root.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import hashlib
import json
import re
import sys
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from functools import lru_cache
from pathlib import Path
from typing import Any, Optional, Tuple, Union


REPO_ROOT = Path(__file__).resolve().parents[2]

# Served-overlay rules (PRD 038 A2/A3/A13). Imported three ways because this file is run as a script,
# imported as `tools.browser_backend...` by the tests and as `browser_backend...` by the worker.
try:
    from . import overlay_serving as _overlay  # type: ignore[no-redef]
    from . import sanity_rules as _sanity  # type: ignore[no-redef]
    from .source_match import extraction_matches_source, fetch_artifact_rows
    from .submit_share import submit_share
    from . import source_checks as _checks  # type: ignore[no-redef]
except ImportError:  # pragma: no cover - script / sys.path layouts
    try:
        from browser_backend import overlay_serving as _overlay  # type: ignore[no-redef]
        from browser_backend import sanity_rules as _sanity  # type: ignore[no-redef]
        from browser_backend.source_match import extraction_matches_source, fetch_artifact_rows
        from browser_backend.submit_share import submit_share
        from browser_backend import source_checks as _checks  # type: ignore[no-redef]
    except ImportError:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import overlay_serving as _overlay  # type: ignore[no-redef]
        import sanity_rules as _sanity  # type: ignore[no-redef]
        from source_match import extraction_matches_source, fetch_artifact_rows
        from submit_share import submit_share
        import source_checks as _checks  # type: ignore[no-redef]
SCHEMA_DIR = REPO_ROOT / "schemas"
if str(REPO_ROOT) not in sys.path:  # run as a script, `tools` is not importable yet
    sys.path.insert(0, str(REPO_ROOT))
from tools.browser_backend import approved  # noqa: E402
from tools.common.site import SITE_ORIGIN as SITE_BASE_URL  # noqa: E402
from tools.scorecard.columns import is_retained  # noqa: E402
DEFAULT_SCHEMA_VERSION = "2025-26"
MIN_YEAR_START = 2024

BASE_PRODUCER_RANK = {
    "tier1_xlsx": 1,
    "tier2_acroform": 2,
    "tier6_html": 3,
    "tier4_docling": 4,
}
FALLBACK_PRODUCER = "tier4_llm_fallback"

NOT_APPLICABLE_VALUES = {
    "n/a",
    "na",
    "not applicable",
    "not-applicable",
    "not required",
    "not offered",
}


def _sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def _fallback_matches_base(
    base: dict[str, Any],
    base_notes: dict[str, Any],
    fallback: dict[str, Any],
) -> bool:
    fallback_notes = fallback.get("notes") or {}
    if not isinstance(fallback_notes, dict):
        return False
    if fallback.get("producer") != FALLBACK_PRODUCER:       # PRD 038: the overlay is `cleaned` too; never read it as a fallback
        return False

    base_schema_version = artifact_schema_version(base)
    fallback_schema_version = artifact_schema_version(fallback)
    if not base_schema_version or fallback_schema_version != base_schema_version:
        return False

    base_artifact_id = fallback_notes.get("base_artifact_id")
    if base_artifact_id:
        return (
            str(base_artifact_id) == str(base.get("id"))
            and (fallback_notes.get("base_producer_version") in (None, base.get("producer_version")))
        )

    markdown = base_notes.get("markdown")
    markdown_sha256 = fallback_notes.get("markdown_sha256")
    if not isinstance(markdown, str) or not markdown_sha256:
        return False

    return (
        str(markdown_sha256) == _sha256_text(markdown)
        and str(fallback_notes.get("cleaner_version") or "") == str(base.get("producer_version") or "")
    )


@dataclass(frozen=True)
class FieldDefinition:
    schema_version: str
    field_id: str
    field_label: str
    section: Optional[str]
    subsection: Optional[str]
    value_kind_hint: Optional[str]


@dataclass(frozen=True)
class DirectAlias:
    field_id: str


@dataclass(frozen=True)
class DerivedFormula:
    per_year_formulas: dict[str, Tuple[str, ...]]


SourceSpec = Union[DirectAlias, DerivedFormula]


@dataclass(frozen=True)
class MetricDefinition:
    canonical_metric: str
    source_spec: SourceSpec
    value_kind: str
    mvp_certified: bool
    notes: str
    browser_column: Optional[str] = None
    min_value: Optional[Decimal] = None
    max_value: Optional[Decimal] = None
    integer_only: bool = False


@dataclass(frozen=True)
class SelectedExtractionResult:
    document_id: str
    schema_version: str
    base_artifact_id: Optional[str]
    base_producer: str
    base_producer_version: Optional[str]
    fallback_artifact_id: Optional[str]
    fallback_producer_version: Optional[str]
    values: dict[str, Any]
    value_sources: dict[str, Tuple[str, Optional[str]]]
    # PRD 038 A13: set only when served overlay values were merged (never with the served set empty).
    overlay_artifact_id: Optional[str] = None
    overlay_producer_version: Optional[str] = None
    overlay_served_classes: Tuple[str, ...] = ()


@dataclass(frozen=True)
class ParsedValue:
    value_text: Optional[str]
    value_num: Optional[Decimal]
    value_bool: Optional[bool]
    value_kind: str
    value_status: str


DIRECT_METRIC_DEFINITIONS = {
    "applied": MetricDefinition(
        "applied",
        DerivedFormula({
            "2024-25": ("C.117",),
            "2025-26": ("C.116",),
            "2026-27": ("C.116",),
        }),
        "number",
        True,
        "PRD 014 derived admissions metric; uses printed C1 total (C.117 in 2024-25, C.116 in 2025-26+) with deduplicated by-sex fallback.",
        "applied",
    ),
    "admitted": MetricDefinition(
        "admitted",
        DerivedFormula({
            "2024-25": ("C.118",),
            "2025-26": ("C.117",),
            "2026-27": ("C.117",),
        }),
        "number",
        True,
        "PRD 014 derived admissions metric; uses printed C1 total (C.118 in 2024-25, C.117 in 2025-26+) with deduplicated by-sex fallback.",
        "admitted",
    ),
    "first_year_enrolled": MetricDefinition(
        "first_year_enrolled",
        DerivedFormula({
            "2024-25": ("C.119",),
            "2025-26": ("C.118",),
            "2026-27": ("C.118",),
        }),
        "number",
        True,
        "PRD 014 derived admissions metric; uses printed C1 total (C.119 in 2024-25, C.118 in 2025-26+) with deduplicated by-sex fallback.",
        "enrolled_first_year",
    ),
    "sat_submit_rate": MetricDefinition(
        "sat_submit_rate", DirectAlias("C.901"), "percent", True,
        "PRD 012 direct field alias; stored fractionally and paired with SAT score interpretation.",
        "sat_submit_rate",
    ),
    "act_submit_rate": MetricDefinition(
        "act_submit_rate", DirectAlias("C.902"), "percent", True,
        "PRD 012 direct field alias; stored fractionally and paired with ACT score interpretation.",
        "act_submit_rate",
    ),
    "sat_composite_p25": MetricDefinition(
        "sat_composite_p25", DirectAlias("C.905"), "number", True,
        "PRD 012 direct SAT Composite 25th percentile field.",
        "sat_composite_p25", Decimal("400"), Decimal("1600"),
    ),
    "sat_composite_p50": MetricDefinition(
        "sat_composite_p50", DirectAlias("C.906"), "number", True,
        "PRD 012 direct SAT Composite 50th percentile field.",
        "sat_composite_p50", Decimal("400"), Decimal("1600"),
    ),
    "sat_composite_p75": MetricDefinition(
        "sat_composite_p75", DirectAlias("C.907"), "number", True,
        "PRD 012 direct SAT Composite 75th percentile field.",
        "sat_composite_p75", Decimal("400"), Decimal("1600"),
    ),
    "sat_ebrw_p25": MetricDefinition(
        "sat_ebrw_p25", DirectAlias("C.908"), "number", True,
        "PRD 012 direct SAT EBRW 25th percentile field.",
        "sat_ebrw_p25", Decimal("200"), Decimal("800"),
    ),
    "sat_ebrw_p50": MetricDefinition(
        "sat_ebrw_p50", DirectAlias("C.909"), "number", True,
        "PRD 012 direct SAT EBRW 50th percentile field.",
        "sat_ebrw_p50", Decimal("200"), Decimal("800"),
    ),
    "sat_ebrw_p75": MetricDefinition(
        "sat_ebrw_p75", DirectAlias("C.910"), "number", True,
        "PRD 012 direct SAT EBRW 75th percentile field.",
        "sat_ebrw_p75", Decimal("200"), Decimal("800"),
    ),
    "sat_math_p25": MetricDefinition(
        "sat_math_p25", DirectAlias("C.911"), "number", True,
        "PRD 012 direct SAT Math 25th percentile field.",
        "sat_math_p25", Decimal("200"), Decimal("800"),
    ),
    "sat_math_p50": MetricDefinition(
        "sat_math_p50", DirectAlias("C.912"), "number", True,
        "PRD 012 direct SAT Math 50th percentile field.",
        "sat_math_p50", Decimal("200"), Decimal("800"),
    ),
    "sat_math_p75": MetricDefinition(
        "sat_math_p75", DirectAlias("C.913"), "number", True,
        "PRD 012 direct SAT Math 75th percentile field.",
        "sat_math_p75", Decimal("200"), Decimal("800"),
    ),
    "act_composite_p25": MetricDefinition(
        "act_composite_p25", DirectAlias("C.914"), "number", True,
        "PRD 012 direct ACT Composite 25th percentile field.",
        "act_composite_p25", Decimal("1"), Decimal("36"),
    ),
    "act_composite_p50": MetricDefinition(
        "act_composite_p50", DirectAlias("C.915"), "number", True,
        "PRD 012 direct ACT Composite 50th percentile field.",
        "act_composite_p50", Decimal("1"), Decimal("36"),
    ),
    "act_composite_p75": MetricDefinition(
        "act_composite_p75", DirectAlias("C.916"), "number", True,
        "PRD 012 direct ACT Composite 75th percentile field.",
        "act_composite_p75", Decimal("1"), Decimal("36"),
    ),
}

DIRECT_METRIC_ALIASES = {
    metric: definition.source_spec.field_id
    for metric, definition in DIRECT_METRIC_DEFINITIONS.items()
    if isinstance(definition.source_spec, DirectAlias)
}

DERIVED_METRIC_DEFINITIONS = {
    metric: definition
    for metric, definition in DIRECT_METRIC_DEFINITIONS.items()
    if isinstance(definition.source_spec, DerivedFormula)
}

# Template years whose C1 numbering is the 2025-26 one. 2026-27 keeps every
# 2025-26 question number and adds rows (schemas/README.md), so the two C1
# tables below are written once and keyed for each of these years.
_C1_NUMBERED_LIKE_2025_26 = ("2025-26", "2026-27")

DERIVED_COMPONENT_FALLBACK_FIELDS = {
    ("2024-25", "applied"): (("C.101", "C.102", "C.103", "C.104"),),
    ("2024-25", "admitted"): (("C.105", "C.106", "C.107", "C.108"),),
    ("2024-25", "first_year_enrolled"): (
        ("C.109", "C.110", "C.111", "C.112", "C.113", "C.114", "C.115", "C.116"),
    ),
    **{
        (year, metric): groups
        for year in _C1_NUMBERED_LIKE_2025_26
        for metric, groups in {
            "applied": (
                ("C.101", "C.102", "C.103"),
            ),
            "admitted": (
                ("C.104", "C.105", "C.106"),
            ),
            "first_year_enrolled": (
                ("C.107", "C.108", "C.109"),
                ("C.110", "C.111", "C.112", "C.113", "C.114", "C.115"),
            ),
        }.items()
    },
}

# The rows for men and for women behind each admissions metric. A sum that is
# standing in for a missing total has to include both: UPenn 2024-25 published
# its men's rows alone as first-year enrollment (1,108 of 2,395), and Marshall
# 2024-25 its men admitted as the admitted total (issue #363). The rule applies
# only when no total was read at all. When a total was read but is smaller
# than a row it should contain, the sum of the rows replaces it as before,
# which is what a men's or women's college with one empty row relies on.
C1_SEX_COMPONENT_FIELDS = {
    ("2024-25", "applied"): (("C.101",), ("C.102",)),
    ("2024-25", "admitted"): (("C.105",), ("C.106",)),
    ("2024-25", "first_year_enrolled"): (("C.109", "C.110"), ("C.111", "C.112")),
    **{
        (year, metric): rows
        for year in _C1_NUMBERED_LIKE_2025_26
        for metric, rows in {
            "applied": (("C.101",), ("C.102",)),
            "admitted": (("C.104",), ("C.105",)),
            "first_year_enrolled": (("C.107", "C.110", "C.111"), ("C.108", "C.112", "C.113")),
        }.items()
    },
}


def _sum_includes_both_sexes(schema_version: str, canonical_metric: str, reported_field_ids: set[str]) -> bool:
    """False when the reported rows behind a sum leave out men or women
    entirely. Metrics and years without a listing are not judged."""
    rows = C1_SEX_COMPONENT_FIELDS.get((schema_version, canonical_metric))
    if rows is None:
        return True
    men, women = rows
    return bool(reported_field_ids & set(men)) and bool(reported_field_ids & set(women))


# 2026-27 prints a Total row under the C1 table by sex. When the residency
# table's total (C.116-C.118) is blank, this printed total is used before the
# rows by sex are summed: a sum of the rows a file happens to report is not a
# total (UPenn 2024-25 published men only as enrolled, issue #363).
C1_BY_SEX_TOTAL_FIELDS = {
    ("2026-27", "applied"): "C.1T01",
    ("2026-27", "admitted"): "C.1T02",
    ("2026-27", "first_year_enrolled"): "C.1T03",
}

# Residency block: All, In-State, Out-of-State, Nonresidents, Unknown.
# Used to detect shifted rows, truncated synthesized totals, and uncorroborated
# mis-extractions that diverge from complete sex totals.
C1_RESIDENCY_SHIFT_FIELDS = {
    ("2024-25", "applied"): ("C.117", "C.120", "C.123", "C.126", "C.129"),
    ("2024-25", "admitted"): ("C.118", "C.121", "C.124", "C.127", "C.130"),
    ("2024-25", "first_year_enrolled"): ("C.119", "C.122", "C.125", "C.128", "C.131"),
    **{
        (year, metric): field_ids
        for year in _C1_NUMBERED_LIKE_2025_26
        for metric, field_ids in {
            "applied": ("C.116", "C.119", "C.122", "C.125", "C.128"),
            "admitted": ("C.117", "C.120", "C.123", "C.126", "C.129"),
            "first_year_enrolled": ("C.118", "C.121", "C.124", "C.127", "C.130"),
        }.items()
    },
}


def load_env(env_path: Path = REPO_ROOT / ".env") -> dict[str, str]:
    env: dict[str, str] = {}
    if not env_path.exists():
        return env
    for line in env_path.read_text().splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        key, value = stripped.split("=", 1)
        if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
            value = value[1:-1]
        env[key] = value
    return env


def parse_year_start(canonical_year: Optional[str]) -> Optional[int]:
    if not canonical_year:
        return None
    match = re.match(r"^((?:19|20)\d{2})-\d{2}$", canonical_year)
    if not match:
        return None
    return int(match.group(1))


def archive_url(school_id: str, canonical_year: str) -> str:
    return f"{SITE_BASE_URL}/schools/{school_id}/{canonical_year}"


def load_schema_definitions(schema_dir: Path = SCHEMA_DIR) -> dict[str, dict[str, FieldDefinition]]:
    definitions: dict[str, dict[str, FieldDefinition]] = {}
    for path in sorted(schema_dir.glob("cds_schema_*.json")):
        if "-to-" in path.name or path.name.endswith(".structural.json"):
            continue
        with path.open() as f:
            schema = json.load(f)
        schema_version = schema.get("schema_version")
        if not schema_version:
            continue
        by_field: dict[str, FieldDefinition] = {}
        for field in schema.get("fields", []):
            field_id = field.get("question_number")
            if not field_id:
                continue
            by_field[field_id] = FieldDefinition(
                schema_version=schema_version,
                field_id=field_id,
                field_label=field.get("question") or field_id,
                section=field.get("section"),
                subsection=field.get("subsection"),
                value_kind_hint=field.get("value_type"),
            )
        definitions[schema_version] = by_field
    return definitions


def field_definition_rows(definitions: dict[str, dict[str, FieldDefinition]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for fields in definitions.values():
        for definition in fields.values():
            rows.append({
                "schema_version": definition.schema_version,
                "field_id": definition.field_id,
                "field_label": definition.field_label,
                "section": definition.section,
                "subsection": definition.subsection,
                "value_kind_hint": definition.value_kind_hint,
            })
    return rows


def metric_alias_rows(definitions: dict[str, dict[str, FieldDefinition]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for schema_version, fields in definitions.items():
        for metric in DIRECT_METRIC_DEFINITIONS.values():
            if not isinstance(metric.source_spec, DirectAlias):
                continue
            if metric.source_spec.field_id not in fields:
                continue
            rows.append({
                "canonical_metric": metric.canonical_metric,
                "schema_version": schema_version,
                "field_id": metric.source_spec.field_id,
                "value_kind": metric.value_kind,
                "mvp_certified": metric.mvp_certified,
                "notes": metric.notes,
            })
    return rows


def canonical_field_equivalence_rows(
    definitions: dict[str, dict[str, FieldDefinition]],
) -> list[dict[str, Any]]:
    rows_by_key: dict[tuple[str, str], dict[str, Any]] = {}

    for schema_version, fields in definitions.items():
        for field_id in fields:
            rows_by_key[(schema_version, field_id)] = {
                "schema_version": schema_version,
                "field_id": field_id,
                "canonical_field_id": field_id,
                "equivalence_kind": "direct",
                "derivation_formula": None,
            }

    for (schema_version, field_id), (canonical_field_id, kind) in load_field_equivalences().items():
        rows_by_key[(schema_version, field_id)] = {
            "schema_version": schema_version,
            "field_id": field_id,
            "canonical_field_id": canonical_field_id,
            "equivalence_kind": kind,
            "derivation_formula": None,
        }

    for metric in DERIVED_METRIC_DEFINITIONS.values():
        assert isinstance(metric.source_spec, DerivedFormula)
        for schema_version, field_ids in metric.source_spec.per_year_formulas.items():
            rows_by_key[(schema_version, metric.canonical_metric)] = {
                "schema_version": schema_version,
                "field_id": metric.canonical_metric,
                "canonical_field_id": field_ids[0],
                "equivalence_kind": "derived",
                "derivation_formula": " + ".join(field_ids),
            }

    return list(rows_by_key.values())


def _created_at_key(row: dict[str, Any]) -> str:
    return str(row.get("created_at") or "")


def artifact_schema_version(row: dict[str, Any]) -> Optional[str]:
    notes = row.get("notes") or {}
    if not isinstance(notes, dict):
        notes = {}
    schema_version = row.get("schema_version") or notes.get("schema_version")
    return str(schema_version) if schema_version else None


def artifact_schema_fallback_used(row: dict[str, Any]) -> bool:
    notes = row.get("notes") or {}
    if not isinstance(notes, dict):
        return False
    return bool(notes.get("schema_fallback_used"))


# A Tier 2 read that maps fewer values than this is not a usable extraction:
# the form's tags are prompt labels (Austin Peay 2007-08, 262 fields, none
# mapped), or the PDF carries a stray form object with 0 to 3 fields and the
# values are printed text (Georgetown 2007-08 to 2010-11, Houston-Downtown,
# Baruch; #383 bucket 10). The worker sends such a file to Tier 4, and the
# projection ranks this read below the other candidates of the same schema
# year and schema-fallback state (the two keys sort_base_candidates applies
# after it). One test, used by both.
MIN_USABLE_TIER2_FIELDS = 5


def tier2_stats_unusable(stats: Any) -> bool:
    """True when a Tier 2 result's stats show fewer than MIN_USABLE_TIER2_FIELDS mapped values.
    Stats without a mapped count say nothing and are not judged unusable."""
    if not isinstance(stats, dict) or stats.get("schema_fields_populated") is None:
        return False
    if isinstance(stats.get("schema_fields_populated"), bool):
        return False
    try:
        mapped_fields = int(stats.get("schema_fields_populated"))
    except (TypeError, ValueError):
        return False
    return mapped_fields < MIN_USABLE_TIER2_FIELDS


def artifact_is_unusable_label_acroform(row: dict[str, Any]) -> bool:
    """Tier 2 can be worse than Tier 4: prompt-label tags, or an empty form.

    Keep the artifact for audit, but do not let producer precedence make it
    the browser projection source when a layout extraction exists for the
    same document. See ``tier2_stats_unusable``.
    """
    if row.get("producer") != "tier2_acroform":
        return False
    notes = row.get("notes") or {}
    if not isinstance(notes, dict):
        return False
    return tier2_stats_unusable(notes.get("stats"))


# A Tier 1 read is not usable when it had no template cell map and read fewer
# than this many fields: a visual-only workbook (2023-24 and older templates
# have no hidden lookup layer) with no Question Number / Answer columns. The
# worker renders such a workbook to PDF for Tier 4 (MIN_TIER4_FIELDS, #622),
# and the projection ranks the Tier 1 read below it. One test, used by both.
MIN_USABLE_TIER1_FIELDS = 25
# The first CDS year whose template ships the hidden lookup layer a cell map
# is built from. A workbook from an earlier year read with such a map was
# read at the wrong cells: the layouts differ.
FIRST_TEMPLATE_MAP_YEAR = 2024


def _year_start(value: Any) -> Optional[int]:
    match = re.match(r"^(\d{4})-\d{2}$", str(value or ""))
    return int(match.group(1)) if match else None


def tier1_xlsx_unusable(
    notes: Any,
    *,
    schema_version: Optional[str] = None,
    expected_schema_version: Optional[str] = None,
) -> bool:
    """True when a Tier 1 result is not a usable read of its workbook (#622).

    Either it had no template cell map and read fewer than
    MIN_USABLE_TIER1_FIELDS fields, or it read the workbook's cells with
    another year's template map:

    - the schema was a fallback (``schema_fallback_used``) other than the
      earlier form the worker found in the workbook itself (``form_is_*``); or
    - the document's year (``expected_schema_version``) is before
      FIRST_TEMPLATE_MAP_YEAR and the schema is a template-map year. The
      April 2026 reads (tier1_xlsx 0.1.0) used the 2025-26 map for every year
      and recorded no fallback.

    A read from the workbook's own Question Number / Answer columns
    (``embedded_answer_columns``) is a read by question number, not by cell,
    so only the field-count rule applies to it. Stats without a field count
    say nothing and are not judged unusable."""
    if not isinstance(notes, dict):
        return False
    stats = notes.get("stats")
    if not isinstance(stats, dict):
        stats = {}
    populated = stats.get("schema_fields_populated")
    if populated is not None and not isinstance(populated, bool):
        try:
            fields: Optional[int] = int(populated)
        except (TypeError, ValueError):
            fields = None
        if fields is not None and not stats.get("cell_map_fields_total") and fields < MIN_USABLE_TIER1_FIELDS:
            return True
    if stats.get("extraction_layout") == "embedded_answer_columns":
        return False
    if str(notes.get("schema_fallback_reason") or "").startswith("form_is_"):
        return False
    if notes.get("schema_fallback_used") is True:
        return True
    expected_start = _year_start(expected_schema_version)
    schema_start = _year_start(schema_version or notes.get("schema_version"))
    return (
        expected_start is not None
        and expected_start < FIRST_TEMPLATE_MAP_YEAR
        and schema_start is not None
        and schema_start >= FIRST_TEMPLATE_MAP_YEAR
    )


def artifact_is_unusable_tier1_xlsx(
    row: dict[str, Any],
    expected_schema_version: Optional[str] = None,
) -> bool:
    """Tier 1 can be worse than Tier 4: a visual-only workbook, or one read
    at another year's cells. Keep the artifact for audit, but rank it below
    the other candidates of the same schema year. See ``tier1_xlsx_unusable``.
    """
    if row.get("producer") != "tier1_xlsx":
        return False
    return tier1_xlsx_unusable(
        row.get("notes"),
        schema_version=artifact_schema_version(row),
        expected_schema_version=expected_schema_version,
    )


def sort_base_candidates(
    candidates: list[dict[str, Any]],
    expected_schema_version: Optional[str] = None,
) -> list[dict[str, Any]]:
    sorted_candidates = sorted(
        candidates,
        key=lambda row: (_created_at_key(row), str(row.get("id") or "")),
        reverse=True,
    )
    sorted_candidates = sorted(
        sorted_candidates,
        key=lambda row: BASE_PRODUCER_RANK.get(str(row.get("producer")), 99),
    )
    sorted_candidates = sorted(
        sorted_candidates,
        key=lambda row: 1 if artifact_is_unusable_label_acroform(row) else 0,
    )
    sorted_candidates = sorted(
        sorted_candidates,
        key=lambda row: 1 if artifact_schema_fallback_used(row) else 0,
    )
    # Above the fallback key: the April 2026 Tier 1 reads recorded no
    # fallback, while the Tier 4 read that replaces them does.
    sorted_candidates = sorted(
        sorted_candidates,
        key=lambda row: 1 if artifact_is_unusable_tier1_xlsx(row, expected_schema_version) else 0,
    )
    if expected_schema_version:
        sorted_candidates = sorted(
            sorted_candidates,
            key=lambda row: 0 if artifact_schema_version(row) == expected_schema_version else 1,
        )
    return sorted_candidates


def select_extraction_result(
    document_id: str,
    artifacts: list[dict[str, Any]],
    fallback_schema_version: str = DEFAULT_SCHEMA_VERSION,
    expected_schema_version: Optional[str] = None,
    overlay_serve_classes: Optional[frozenset[str]] = None,
) -> Optional[SelectedExtractionResult]:
    """`overlay_serve_classes` None reads `OVERLAY_SERVE_CLASSES` (default empty: no overlay code runs)."""
    if overlay_serve_classes is None:
        overlay_serve_classes = _overlay.served_classes()
    base_candidates = [
        artifact for artifact in artifacts
        if artifact.get("kind") == "canonical"
        and artifact.get("producer") in BASE_PRODUCER_RANK
    ]
    if not base_candidates:
        return None

    base = sort_base_candidates(base_candidates, expected_schema_version)[0]

    base_notes = base.get("notes") or {}
    if not isinstance(base_notes, dict):
        base_notes = {}
    base_values = _values_dict(base_notes)

    schema_version = artifact_schema_version(base) or fallback_schema_version

    merged_values: dict[str, Any] = dict(base_values)
    value_sources = {
        field_id: (str(base.get("producer")), base.get("producer_version"))
        for field_id in base_values
    }

    fallback_artifact: Optional[dict[str, Any]] = None
    if base.get("producer") == "tier4_docling":
        fallback_candidates = [
            artifact for artifact in artifacts
            if artifact.get("kind") == "cleaned"
            and artifact.get("producer") == FALLBACK_PRODUCER
        ]
        compatible_fallbacks = [
            artifact for artifact in fallback_candidates
            if _fallback_matches_base(base, base_notes, artifact)
        ]
        if compatible_fallbacks:
            fallback_artifact = sorted(
                compatible_fallbacks,
                key=lambda row: (_created_at_key(row), str(row.get("id") or "")),
                reverse=True,
            )[0]
            fallback_notes = fallback_artifact.get("notes") or {}
            if not isinstance(fallback_notes, dict):
                fallback_notes = {}
            for field_id, value in _values_dict(fallback_notes).items():
                if field_id in merged_values:
                    continue
                merged_values[field_id] = value
                value_sources[field_id] = (
                    str(fallback_artifact.get("producer")),
                    fallback_artifact.get("producer_version"),
                )

    # Overlay (PRD 038): merged last so it wins. With an empty served set this is skipped entirely, so the
    # result is byte-identical with or without overlay artifacts present.
    overlay_artifact: Optional[dict[str, Any]] = None
    if overlay_serve_classes:
        overlay_artifact, overlay_values = _overlay.served_overlay_for_base(base, artifacts, overlay_serve_classes)
        if overlay_artifact is not None:
            applied = _overlay.merge_served_values(merged_values, overlay_values)      # zero never replaces a positive base value
            for field_id in applied:
                value_sources[field_id] = (_overlay.OVERLAY_PRODUCER, overlay_artifact.get("producer_version"))
            if not applied:
                overlay_artifact = None                                                 # nothing merged: no overlay identity either

    return SelectedExtractionResult(
        document_id=document_id,
        schema_version=str(schema_version),
        base_artifact_id=str(base.get("id")),
        base_producer=str(base.get("producer")),
        base_producer_version=base.get("producer_version"),
        fallback_artifact_id=(
            str(fallback_artifact.get("id")) if fallback_artifact else None
        ),
        fallback_producer_version=(
            fallback_artifact.get("producer_version") if fallback_artifact else None
        ),
        values=merged_values,
        value_sources=value_sources,
        overlay_artifact_id=str(overlay_artifact.get("id")) if overlay_artifact else None,
        overlay_producer_version=overlay_artifact.get("producer_version") if overlay_artifact else None,
        overlay_served_classes=tuple(sorted(overlay_serve_classes)) if overlay_artifact else (),
    )


def _values_dict(notes: dict[str, Any]) -> dict[str, Any]:
    values = notes.get("values") or {}
    return values if isinstance(values, dict) else {}


def display_value(record: Any) -> Optional[str]:
    if isinstance(record, dict):
        raw = record.get("value_decoded")
        if raw is None:
            raw = record.get("value")
    else:
        raw = record
    if raw is None:
        return None
    text = str(raw).strip()
    return text if text else None


def _record_hint(record: Any, definition: Optional[FieldDefinition]) -> str:
    if isinstance(record, dict):
        value_type = record.get("value_type")
        question = record.get("question")
    else:
        value_type = None
        question = None
    parts = [
        str(value_type or ""),
        str(definition.value_kind_hint if definition else ""),
        str(question or ""),
        str(definition.field_label if definition else ""),
    ]
    return " ".join(parts).lower()


def infer_value_kind(record: Any, definition: Optional[FieldDefinition], text: Optional[str]) -> str:
    hint = _record_hint(record, definition)
    lower = (text or "").strip().lower()
    if lower in NOT_APPLICABLE_VALUES:
        return "not_applicable"
    # The schema's answer-format hints: "Nearest 1%" is a percent, "Nearest $1"
    # is a dollar amount, "Round to Nearest Hundredths" is a plain number.
    # Without these, values such as "76028" in an average-aid cell were stored
    # as text with no number.
    format_hint = (definition.value_kind_hint if definition else "") or ""
    format_hint = format_hint.strip().lower()
    # 2024-25 marks yes/no questions "YN". Without this a bare "Y" or "N" was
    # stored as text and template echoes ("YN", "Y Response 'Y' or 'N'", a
    # fraction) passed as answers. Only questions: the form also marks date
    # cells (C.8E, C.1402) and a clarification box (C.8F) YN.
    if (
        format_hint == "yn"
        and definition is not None
        and (
            _YES_NO_QUESTION.match(definition.field_label or "")
            or definition.field_id in _YES_NO_FIELD_IDS
        )
    ):
        return "yesno"
    if (
        re.search(r"\b(percent|percentage|rate)\b", hint)
        and "percentile" not in hint
    ) or (text and "%" in text) or format_hint == "nearest 1%":
        return "percent"
    if (
        "currency" in hint
        or "dollar" in hint
        or (text and text.strip().startswith("$"))
        or format_hint == "nearest $1"
    ):
        return "currency"
    if "yesno" in hint or "yes/no" in hint or lower in {"yes", "no", "true", "false"}:
        return "yesno"
    if lower in {"☒", "☑", "✓", "✔", "x", "/yes", "/x", "checked", "unchecked", "☐"}:
        return "checkbox"
    if "number" in hint or "nearest tenth" in hint or "nearest hundredths" in hint:
        return "number"
    if text is None:
        return "unknown"
    return "text"


_EXCEL_EPOCH = _dt.date(1899, 12, 30)
_FIVE_DIGITS = re.compile(r"\d{5}")
_ZIP_LIKE = re.compile(r"\d{5}(?:-\d{4})?")


def _is_date_field(definition: Optional[FieldDefinition]) -> bool:
    """The schema marks deadline and availability dates MM-DD; a few date
    questions carry another hint (C.8E, "Latest date by which SAT or ACT
    scores must be received", is typed YN; 2025-26 G.003 is Text), so the
    label is checked for those hints only. A numeric cell whose label mentions
    a date (2025-26 B.2202 "... as of the official enrollment date"), the
    split Month/Day cells of 2025-26 (MM, DD) and checkboxes are not dates.
    Swept over the 2023-24, 2024-25 and 2025-26 schemas: 38 MM-DD cells plus
    C.8E, C.1402, C.1403 (YN) and G.003 (Text) qualify.
    """
    if definition is None:
        return False
    if _YES_NO_QUESTION.match(definition.field_label or ""):
        return False
    hint = definition.value_kind_hint or ""
    if hint == "MM-DD":
        return True
    return hint in {"YN", "Text"} and bool(
        re.search(r"\bdate\b", definition.field_label or "", re.IGNORECASE)
    )


def _is_web_or_email_field(definition: Optional[FieldDefinition]) -> bool:
    if definition is None:
        return False
    label = definition.field_label or ""
    return (definition.value_kind_hint or "") in {"URL", "Email Address"} or bool(
        re.search(r"\b(?:www|url|web page|e-mail|email)\b", label, re.IGNORECASE)
    )


def _date_serial_value(
    text: str, definition: Optional[FieldDefinition], year_start: Optional[int]
) -> Optional[ParsedValue]:
    """A bare 5-digit number in a date field is an Excel serial (days since
    1899-12-30), as when a school prints its spreadsheet without date
    formatting (Austin Peay 2024-25: 45509 in C.8E, 45437 in D.904, 45869 in
    G.003, 45931 in H.901). It is converted when it lands between January of
    the year before the CDS year and December of the year after it (a 2024-25
    form carries early-decision deadlines in November 2023); any other 5-digit
    number is left as the school wrote it.
    """
    if not _is_date_field(definition) or not _FIVE_DIGITS.fullmatch(text):
        return None
    if year_start is None:
        return None
    day = _EXCEL_EPOCH + _dt.timedelta(days=int(text))
    if _dt.date(year_start - 1, 1, 1) <= day <= _dt.date(year_start + 1, 12, 31):
        return ParsedValue(day.isoformat(), None, None, "text", "reported")
    return None


# C7 "basis for selection" cells (C.701-C.718) hold one of four ratings, or a
# checkbox mark when the school ticked a column of the grid.
_C7_RATING_FIELD = re.compile(r"C\.7(?:0[1-9]|1[0-8])")
_C7_RATINGS = {
    "veryimportant": "Very Important",
    "important": "Important",
    "considered": "Considered",
    "notconsidered": "Not Considered",
}
# A school's own legend (Barnard, Eastern Oregon, Utah 2025-26; Aquinas
# 2024-25 beside spelled-out ratings in the same table).
_C7_ABBREVIATIONS = {"VI": "Very Important", "I": "Important", "C": "Considered", "NC": "Not Considered"}
_C7_CHECK_MARKS = {"x", "\u2713", "\u2714", "\u2612", "\u2611", "/yes", "/x", "checked"}
_C8_TEST_USE_FIELD = re.compile(r"C\.80[2-4]")
# C.802-C.804 radio buttons export their on-state names (schemas/field_maps:
# /ADMS_REQ, /ADMS_RFS, /ADMS_REC, /ADMS_CONSIDER, /ADMS_NOT_USED). RFS is left
# raw: the form's wording for it is not in the schema.
_C8_EXPORT_STATES = {
    "ADMS_REQ": "Required",
    "ADMS_REC": "Recommended",
    "ADMS_CONSIDER": "Considered",
    "ADMS_NOT_USED": "Not Used",
}
# Words the C7 grid and the C9 test-score table print as headings; when a value
# equals one of them the cell is the template, not an answer.
_TEMPLATE_ECHO = frozenset(
    {
        "text", "act composite", "sat composite", "25th percentile",
        "sat evidence-based reading and writing", "first-time,",
        "rigor of secondary school record", "class rank", "academic gpa",
        "standardized test scores", "application essay", "recommendation(s)",
        "interview", "extracurricular activities", "talent/ability",
        "character/personal qualities", "first generation", "alumni/ae relation",
        "geographical residence", "state residency", "religious affiliation/commitment",
        "volunteer work", "work experience", "level of applicant\u2019s interest",
    }
)
# B18/B19 two-year graduation cells ("2021 Cohort"): typed Number, but the
# template does not say whether a cell is a count or a rate, so they are not
# held to whole numbers.
_TWO_YEAR_GRADUATION_CELL = re.compile(r"B\.(?:18|19)\d\d")
# Number cells that are headcounts: every B cell typed Number (enrollment B1,
# race B2, degrees B3, graduation cohorts B4/B5; B18/B19 excluded above), the
# H2 "Number of students in line ..." cells, H.401 (class size) and H.501-H.505
# (borrowers). Other Number cells are not: H.1102/H.1103 are weeks of
# notification (2.5 is real) and H.604 is a dollar-or-count cell the schema does
# not describe.
_B_HEADCOUNT_CELL = re.compile(r"B\.\d+")
_H_HEADCOUNT_CELLS = frozenset(_sanity._H2_COUNT_FIELDS) | {
    "H.401", "H.501", "H.502", "H.503", "H.504", "H.505",
}


def _is_headcount_cell(field_id: str) -> bool:
    if field_id in _H_HEADCOUNT_CELLS:
        return True
    return bool(_B_HEADCOUNT_CELL.fullmatch(field_id)) and not _TWO_YEAR_GRADUATION_CELL.fullmatch(field_id)

# 2024-25 YN cells whose label is not phrased as a question.
_YES_NO_FIELD_IDS = frozenset({"D.1801", "D.1802", "D.1803", "H.1002"})
_YES_NO_QUESTION = re.compile(
    r"(?:(?:in addition|if yes|if no),?\s*)?(?:do|does|is|are|can|must|may)\b", re.IGNORECASE
)


def _c7_rating_value(text: str) -> ParsedValue:
    """Normalise a C7 rating cell to its label, keep a check mark, and
    refuse anything else (page text, a count, a fraction)."""
    stripped = text.strip()
    if stripped.lower() in _C7_CHECK_MARKS:
        # A bare mark says a column was ticked, not which rating it is.
        return ParsedValue(text, None, None, "checkbox", "parse_error")
    # The template's radio buttons export "/VI", "/I", "/C" and "/NC".
    label = _C7_ABBREVIATIONS.get(stripped.lstrip("/").upper())
    if label is None:
        squashed = re.sub(r"[^a-z]", "", stripped.lower())
        # A doubled cell is the same rating twice; "Not considered for
        # admission, even if submitted" is Not Considered with its note.
        for key, rating in _C7_RATINGS.items():
            if squashed in (key, key * 2):
                label = rating
        if label is None and squashed.startswith("notconsidered"):
            label = "Not Considered"
    if label is not None:
        return ParsedValue(label, None, None, "text", "reported")
    return ParsedValue(text, None, None, "text", "parse_error")


def parse_field_value(
    record: Any,
    definition: Optional[FieldDefinition] = None,
    metric: Optional[MetricDefinition] = None,
    year_start: Optional[int] = None,
) -> ParsedValue:
    text = display_value(record)
    if text is not None:
        serial = _date_serial_value(text, definition, year_start)
        if serial is not None:
            return serial
        # A web address or email cell holding a ZIP code: the 2025-26 numbering
        # of section A applied to a 2024-25 document (Kenyon 2024-25 A.010 =
        # 43022). The extractor no longer produces it; this covers rows
        # extracted before that fix.
        if _is_web_or_email_field(definition) and _ZIP_LIKE.fullmatch(text):
            return ParsedValue(text, None, None, "text", "parse_error")
    if text is not None and definition is not None:
        if _C7_RATING_FIELD.fullmatch(definition.field_id):
            if text.strip().lower() in NOT_APPLICABLE_VALUES:
                return ParsedValue(text, None, None, "not_applicable", "not_applicable")
            return _c7_rating_value(text)
        if _C8_TEST_USE_FIELD.fullmatch(definition.field_id):
            decoded = _C8_EXPORT_STATES.get(text.strip().lstrip("/").upper())
            if decoded is not None:
                return ParsedValue(decoded, None, None, "text", "reported")
        if _C8_TEST_USE_FIELD.fullmatch(definition.field_id) and (
            text.strip().lower() in _TEMPLATE_ECHO or parse_numeric(text) is not None
        ):
            return ParsedValue(text, None, None, "text", "parse_error")
    kind = infer_value_kind(record, definition, text)
    if metric and metric.value_kind == "percent":
        kind = "percent"
    elif metric and metric.value_kind == "number" and kind == "unknown":
        kind = "number"

    if text is None:
        return ParsedValue(None, None, None, kind, "missing")

    lower = text.strip().lower()
    if kind == "not_applicable" or lower in NOT_APPLICABLE_VALUES:
        return ParsedValue(text, None, None, "not_applicable", "not_applicable")

    if kind in {"yesno", "checkbox"}:
        bool_value = parse_bool(text)
        return ParsedValue(
            text,
            None,
            bool_value,
            kind,
            "reported" if bool_value is not None else "parse_error",
        )

    if kind in {"number", "percent", "currency"}:
        parsed = parse_numeric(text)
        if parsed is None:
            return ParsedValue(text, None, None, kind, "parse_error")
        if (
            kind == "number"
            and definition is not None
            and definition.value_kind_hint == "Number"
            and _is_headcount_cell(definition.field_id)
            and parsed != parsed.to_integral_value()
        ):
            # A headcount cannot have a fractional part. Seen as a ratio in an
            # enrollment cell (B.168 = 0.51 in 25 workbooks), a percent
            # (B.201 = 25.37) or dollars and cents (Worcester State 2025-26
            # H.204 = 3126429.42). Averages and percents carry other hints.
            return ParsedValue(text, None, None, kind, "parse_error")
        if kind == "percent":
            parsed = normalize_fractional_percent(parsed, text)
            if parsed < 0 or parsed > 1:
                return ParsedValue(text, None, None, kind, "parse_error")
        if metric and not metric_value_is_valid(parsed, metric):
            return ParsedValue(text, None, None, kind, "parse_error")
        return ParsedValue(text, parsed, None, kind, "reported")

    return ParsedValue(text, None, None, kind, "reported")


def metric_value_is_valid(value: Decimal, metric: MetricDefinition) -> bool:
    if metric.integer_only and value != value.to_integral_value():
        return False
    if metric.min_value is not None and value < metric.min_value:
        return False
    if metric.max_value is not None and value > metric.max_value:
        return False
    return True


def parse_bool(text: str) -> Optional[bool]:
    lower = text.strip().lower()
    if lower in {"yes", "true", "y", "☒", "☑", "✓", "✔", "x", "/yes", "/x", "checked"}:
        return True
    if lower in {"no", "false", "n", "☐", "/off", "unchecked"}:
        return False
    return None


def parse_numeric(text: str) -> Optional[Decimal]:
    stripped = text.strip()
    if re.search(r"\d\s*[-–—]\s*\d", stripped):
        return None
    if stripped.startswith("~"):
        return None
    cleaned = stripped.replace(",", "").replace("$", "").replace("%", "").strip()
    if not re.fullmatch(r"[+-]?(?:\d+(?:\.\d+)?|\.\d+)", cleaned):
        return None
    try:
        return Decimal(cleaned)
    except InvalidOperation:
        return None


def normalize_fractional_percent(value: Decimal, source_text: str) -> Decimal:
    # Percent/rate storage is always fractional 0..1. A source "58%" and a
    # schema-known percent cell containing "58" both become 0.58; already
    # fractional values like "0.58" remain unchanged.
    if "%" in source_text or value > 1:
        return value / Decimal("100")
    return value


def quantize_rate(value: Any) -> Optional[Decimal]:
    if value is None:
        return None
    decimal = Decimal(str(value))
    return decimal.quantize(Decimal("0.000001"), rounding=ROUND_HALF_UP)


def quantize_fractional_rate(value: Any) -> Optional[Decimal]:
    rate = quantize_rate(value)
    if rate is None or rate < 0 or rate > 1:
        return None
    return rate


def decimal_to_json(value: Optional[Decimal]) -> Optional[str]:
    if value is None:
        return None
    return format(value, "f")


def int_from_decimal(value: Optional[Decimal]) -> Optional[int]:
    if value is None:
        return None
    try:
        return int(value)
    except (ValueError, OverflowError):
        return None


def rounded_int_from_decimal(value: Optional[Decimal]) -> Optional[int]:
    if value is None:
        return None
    try:
        return int(value.quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except (InvalidOperation, ValueError, OverflowError):
        return None


def selected_parsed_value(
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    field_id: str,
) -> ParsedValue:
    if field_id not in selected.values:
        return ParsedValue(None, None, None, "unknown", "missing")
    return parse_field_value(selected.values[field_id], schema_defs.get(field_id))


def selected_int(
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    field_id: str,
) -> Optional[int]:
    parsed = selected_parsed_value(selected, schema_defs, field_id)
    if parsed.value_status != "reported":
        return None
    return int_from_decimal(parsed.value_num)


def selected_bool(
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    field_id: str,
) -> Optional[bool]:
    parsed = selected_parsed_value(selected, schema_defs, field_id)
    if parsed.value_status != "reported":
        return None
    return parsed.value_bool


def selected_text(
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    field_id: str,
) -> Optional[str]:
    parsed = selected_parsed_value(selected, schema_defs, field_id)
    if parsed.value_status != "reported":
        return None
    return parsed.value_text


_NA_PLACEHOLDERS = frozenset({
    "",
    "-",
    "--",
    "—",
    "–",
    "n/a",
    "na",
    "none",
    "not applicable",
    "no",
    "0",
    "false",
})


def has_reported_value(selected: SelectedExtractionResult, field_id: str) -> bool:
    raw = display_value(selected.values.get(field_id))
    if raw is None:
        return False
    return str(raw).strip().lower() not in _NA_PLACEHOLDERS


def early_decision_counts_inconsistent(
    ed_applicants: Optional[int],
    ed_admitted: Optional[int],
    applied: Optional[int],
    admitted: Optional[int],
) -> bool:
    """True when the C21 counts cannot be right, alone or against C1.

    Each bound needs only the values it compares, so a count is checked even
    when its partner is missing. Before #651 every check waited for both ED
    counts, and Cornell 2025-26 served 10,057 ED admits (its ED applications,
    read from a shifted row) against 6,077 total admits. A C1 total of 0 is a
    missing aggregate, not a class of none, so it bounds nothing.
    """
    if ed_applicants is not None and ed_applicants < 0:
        return True
    if ed_admitted is not None and ed_admitted < 0:
        return True
    if ed_applicants is not None and ed_admitted is not None and ed_admitted > ed_applicants:
        return True
    if ed_applicants is not None and applied is not None and applied > 0 and ed_applicants > applied:
        return True
    if ed_admitted is not None and admitted is not None and admitted > 0 and ed_admitted > admitted:
        return True
    return False


def admission_strategy_values(
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    applied: Optional[int],
    admitted: Optional[int],
    yield_rate: Optional[Decimal],
) -> dict[str, Any]:
    # The 2025-26 form split each C21 date into month and day, which moved the
    # two counts from C.2106/C.2107 to C.2110/C.2111. Every earlier form keeps
    # the old numbering (the Tier 4 cleaner writes 2023-24 counts there too).
    schema_start = _year_start(selected.schema_version)
    if schema_start is not None and schema_start < 2025:
        ed_applicants_field = "C.2106"
        ed_admitted_field = "C.2107"
        ed_second_deadline_fields = ("C.2104", "C.2105")
    else:
        ed_applicants_field = "C.2110"
        ed_admitted_field = "C.2111"
        ed_second_deadline_fields = ("C.2106", "C.2107", "C.2108", "C.2109")

    ed_offered = selected_bool(selected, schema_defs, "C.2101")
    ed_applicants = selected_int(selected, schema_defs, ed_applicants_field)
    ed_admitted = selected_int(selected, schema_defs, ed_admitted_field)
    ed_has_second_deadline = any(
        has_reported_value(selected, field_id) for field_id in ed_second_deadline_fields
    )
    ea_offered = selected_bool(selected, schema_defs, "C.2201")
    ea_restrictive = selected_bool(selected, schema_defs, "C.2206")

    wait_list_policy = selected_bool(selected, schema_defs, "C.201")
    wait_list_offered = selected_int(selected, schema_defs, "C.202")
    wait_list_accepted = selected_int(selected, schema_defs, "C.203")
    wait_list_admitted = selected_int(selected, schema_defs, "C.204")

    c711_first_gen_factor = selected_text(selected, schema_defs, "C.711")
    c712_legacy_factor = selected_text(selected, schema_defs, "C.712")
    c713_geography_factor = selected_text(selected, schema_defs, "C.713")
    c714_state_residency_factor = selected_text(selected, schema_defs, "C.714")
    c718_demonstrated_interest_factor = selected_text(selected, schema_defs, "C.718")

    app_fee_amount = selected_int(selected, schema_defs, "C.1302")
    app_fee_waiver_offered = selected_bool(selected, schema_defs, "C.1305")

    ed_math_inconsistent = early_decision_counts_inconsistent(
        ed_applicants, ed_admitted, applied, admitted
    )

    wait_list_math_inconsistent = any(
        value is not None and value < 0
        for value in (wait_list_offered, wait_list_accepted, wait_list_admitted)
    )
    if wait_list_offered is not None and wait_list_accepted is not None:
        wait_list_math_inconsistent = (
            wait_list_math_inconsistent or wait_list_accepted > wait_list_offered
        )
    if wait_list_accepted is not None and wait_list_admitted is not None:
        wait_list_math_inconsistent = (
            wait_list_math_inconsistent or wait_list_admitted > wait_list_accepted
        )

    has_valid_ed_counts = (
        ed_applicants is not None
        and ed_applicants > 0
        and ed_admitted is not None
        and not ed_math_inconsistent
    )
    # True when the school said Yes or printed usable counts; False only when
    # it answered No. A C21 answer the extractor never read is unknown (None),
    # not "no early decision": #651 found UChicago, NYU, Pomona, Bryn Mawr and
    # Denison 2025-26 published as having no ED because C.2101 was missed.
    if ed_offered is True or has_valid_ed_counts:
        ed_offered_effective: Optional[bool] = True
    elif ed_offered is False:
        ed_offered_effective = False
    else:
        ed_offered_effective = None
    wait_list_policy_effective = (
        wait_list_policy is True
        or (
            wait_list_offered is not None
            and wait_list_accepted is not None
            and wait_list_admitted is not None
            and not wait_list_math_inconsistent
        )
    )

    has_valid_ed_rate = bool(ed_offered_effective) and has_valid_ed_counts
    has_valid_wait_list = (
        wait_list_policy_effective
        and wait_list_offered is not None
        and wait_list_accepted is not None
        and wait_list_admitted is not None
        and not wait_list_math_inconsistent
    )
    important_factors = {
        (c711_first_gen_factor or "").lower(),
        (c712_legacy_factor or "").lower(),
        (c713_geography_factor or "").lower(),
        (c714_state_residency_factor or "").lower(),
        (c718_demonstrated_interest_factor or "").lower(),
    }
    has_important_factor = bool(important_factors.intersection({"important", "very important"}))

    if ed_math_inconsistent:
        quality = "ed_math_inconsistent"
    elif wait_list_math_inconsistent:
        quality = "wait_list_math_inconsistent"
    elif not any([has_valid_ed_rate, yield_rate is not None, has_valid_wait_list, has_important_factor, ea_offered is True]):
        quality = "insufficient_data"
    else:
        quality = "ok"

    return {
        "ed_offered": ed_offered_effective,
        # Counts that cannot be true are not published (the quality flag
        # still says why). Seen when a date such as 3/15 is read into the two
        # count cells, and when a workbook's rows shifted so the applications
        # count was read as admits (Cornell 2025-26: 10,057 "admitted" under
        # ED against 6,077 admitted in all).
        "ed_applicants": None if ed_math_inconsistent else ed_applicants,
        "ed_admitted": None if ed_math_inconsistent else ed_admitted,
        "ed_has_second_deadline": ed_has_second_deadline,
        "ea_offered": ea_offered,
        "ea_restrictive": ea_restrictive,
        "wait_list_policy": wait_list_policy_effective,
        "wait_list_offered": wait_list_offered,
        "wait_list_accepted": wait_list_accepted,
        "wait_list_admitted": wait_list_admitted,
        "c711_first_gen_factor": c711_first_gen_factor,
        "c712_legacy_factor": c712_legacy_factor,
        "c713_geography_factor": c713_geography_factor,
        "c714_state_residency_factor": c714_state_residency_factor,
        "c718_demonstrated_interest_factor": c718_demonstrated_interest_factor,
        "app_fee_amount": app_fee_amount,
        "app_fee_waiver_offered": app_fee_waiver_offered,
        "admission_strategy_card_quality": quality,
    }


@lru_cache(maxsize=1)
def load_field_equivalences(schema_dir: Path = SCHEMA_DIR) -> dict[tuple[str, str], tuple[Optional[str], str]]:
    equivalences: dict[tuple[str, str], tuple[Optional[str], str]] = {}

    # Identity mappings for canonical schemas in this checkout.
    for schema_version, fields in load_schema_definitions(schema_dir).items():
        for field_id in fields:
            equivalences[(schema_version, field_id)] = (field_id, "direct")

    for path in sorted(schema_dir.glob("cds_schema_*-to-*.diff.json")):
        try:
            diff = json.loads(path.read_text())
        except json.JSONDecodeError:
            continue
        source_version = diff.get("source_schema_version")
        if not source_version:
            continue
        for record in diff.get("fields", []):
            field_id = record.get("field_id")
            kind = record.get("equivalence_kind")
            if not field_id or not kind:
                continue
            equivalences[(str(source_version), str(field_id))] = (
                record.get("canonical_field_id"),
                str(kind),
            )

    return equivalences


def field_equivalence(
    schema_version: str,
    field_id: str,
) -> tuple[Optional[str], str]:
    return load_field_equivalences().get((schema_version, field_id), (field_id, "direct"))


def direct_metrics_by_canonical_field() -> dict[str, MetricDefinition]:
    out = {}
    for metric in DIRECT_METRIC_DEFINITIONS.values():
        if isinstance(metric.source_spec, DirectAlias):
            out[metric.source_spec.field_id] = metric
    return out


def metric_field_ids_for_year(metric: MetricDefinition, schema_version: str) -> Optional[Tuple[str, ...]]:
    if isinstance(metric.source_spec, DirectAlias):
        return (metric.source_spec.field_id,)
    return metric.source_spec.per_year_formulas.get(schema_version)


def parse_metric_component(
    field_id: str,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    metric: MetricDefinition,
) -> Optional[Decimal]:
    if field_id not in selected.values:
        return None
    definition = schema_defs.get(field_id)
    parsed = parse_field_value(selected.values[field_id], definition, metric)
    if parsed.value_status != "reported" or parsed.value_num is None:
        return None
    return parsed.value_num


def evaluate_metric(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
) -> Optional[Decimal]:
    if metric.canonical_metric == "first_year_enrolled" and any(
        isinstance(selected.values.get(key), dict) and selected.values[key].get("incomplete_enrollment")
        for group in DERIVED_COMPONENT_FALLBACK_FIELDS.get((selected.schema_version, metric.canonical_metric), ())
        for key in group
    ):
        return None
    field_ids = metric_field_ids_for_year(metric, selected.schema_version)
    if not field_ids:
        return None
    values = [
        parse_metric_component(field_id, selected, schema_defs, metric)
        for field_id in field_ids
    ]
    if isinstance(metric.source_spec, DerivedFormula):
        reported_values = [value for value in values if value is not None]
        component_fallback_value = evaluate_component_fallback_metric(
            metric,
            selected,
            schema_defs,
        )
        if not reported_values:
            # No total was read: only a sum that includes men and women stands in for it.
            return evaluate_component_fallback_metric(
                metric, selected, schema_defs, require_both_sexes=True,
            )
        total = sum(reported_values, Decimal("0"))
        if total == 0:
            if component_fallback_value is not None and component_fallback_value > 0:
                return component_fallback_value
            return None
        if component_fallback_value is not None:
            if _c1_total_impossible_vs_gender(total, selected, schema_defs, metric):
                return component_fallback_value
            if _c1_total_double_counted(total, selected, schema_defs, metric):
                return component_fallback_value
            if _c1_residency_total_incoherent(total, selected, schema_defs, metric):
                return component_fallback_value
        return total
    if any(value is None for value in values):
        return None
    return sum(values, Decimal("0"))


def _clean_gender_values_for_group(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    field_ids: tuple[str, ...],
) -> dict[str, Decimal]:
    """Parse C1 rows by sex for one group, dropping a third/unknown slot when it
    duplicates ``men + women`` (e.g. UMich 2024-25 Total in Another Gender)."""
    parsed = {
        field_id: value
        for field_id in field_ids
        if (value := parse_metric_component(field_id, selected, schema_defs, metric)) is not None
    }
    sex_rows = C1_SEX_COMPONENT_FIELDS.get((selected.schema_version, metric.canonical_metric))
    if not sex_rows:
        return parsed
    men_ids, women_ids = sex_rows
    men_present = [parsed[fid] for fid in men_ids if fid in parsed]
    women_present = [parsed[fid] for fid in women_ids if fid in parsed]
    if not men_present or not women_present:
        return parsed
    men_sum = sum(men_present, Decimal("0"))
    women_sum = sum(women_present, Decimal("0"))
    binary_sum = men_sum + women_sum
    if men_sum <= 0 or women_sum <= 0 or binary_sum < 20:
        return parsed
    known_sex_ids = set(men_ids) | set(women_ids)
    return {
        field_id: value
        for field_id, value in parsed.items()
        if field_id in known_sex_ids or abs(value - binary_sum) > 1
    }


def evaluate_component_fallback_metric(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    require_both_sexes: bool = False,
) -> Optional[Decimal]:
    fallback_groups = DERIVED_COMPONENT_FALLBACK_FIELDS.get(
        (selected.schema_version, metric.canonical_metric)
    )
    if not fallback_groups:
        return None
    by_sex_total = _c1_by_sex_total(metric, selected, schema_defs)
    if by_sex_total is not None:
        return by_sex_total
    for field_ids in fallback_groups:
        cleaned = _clean_gender_values_for_group(metric, selected, schema_defs, field_ids)
        if not cleaned:
            continue
        reported_sum = sum(cleaned.values(), Decimal("0"))
        if reported_sum == 0:
            # Only blank-as-0 cells (Montana 2025-26: the unknown-sex enrolled
            # row read 0 and hid the full-time and part-time rows below it).
            continue
        if require_both_sexes and not _sum_includes_both_sexes(
            selected.schema_version,
            metric.canonical_metric,
            set(cleaned.keys()),
        ):
            continue
        return reported_sum
    return None


def _c1_by_sex_total(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
) -> Optional[Decimal]:
    """The Total row printed under the C1 table by sex (2026-27 on).

    Ignored when it is 0 (the blank form's auto-sum prints 0) or smaller than
    one of the rows it totals."""
    field_id = C1_BY_SEX_TOTAL_FIELDS.get((selected.schema_version, metric.canonical_metric))
    if not field_id:
        return None
    total = parse_metric_component(field_id, selected, schema_defs, metric)
    if total is None or total <= 0:
        return None
    if _c1_total_impossible_vs_gender(total, selected, schema_defs, metric):
        return None
    return total


def _c1_gender_component_map(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
) -> dict[str, Decimal]:
    fallback_groups = DERIVED_COMPONENT_FALLBACK_FIELDS.get(
        (selected.schema_version, metric.canonical_metric)
    )
    if not fallback_groups:
        return {}
    return _clean_gender_values_for_group(metric, selected, schema_defs, fallback_groups[0])


def _c1_gender_component_values(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
) -> list[Decimal]:
    return list(_c1_gender_component_map(metric, selected, schema_defs).values())


def _c1_stage_rows(schema_version: str, canonical_metric: str) -> tuple[str, ...]:
    """Every C1 row by sex (men, women, another gender, unknown) behind an
    applied or admitted total."""
    groups = DERIVED_COMPONENT_FALLBACK_FIELDS.get((schema_version, canonical_metric))
    if groups:
        return groups[0]
    return ()


def _c1_total_corroborated(
    canonical_metric: str,
    total: Optional[int],
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
) -> bool:
    """True when ``total`` equals the sum of its own C1 rows by sex and those
    rows include both men and women."""
    if total is None:
        return False
    definition = DIRECT_METRIC_DEFINITIONS.get(canonical_metric)
    rows = _c1_stage_rows(selected.schema_version, canonical_metric)
    if definition is None or not rows:
        return False
    cleaned = _clean_gender_values_for_group(definition, selected, schema_defs, rows)
    if not _sum_includes_both_sexes(selected.schema_version, canonical_metric, set(cleaned.keys())):
        return False
    return sum(cleaned.values(), Decimal("0")) == Decimal(total)


def _c1_total_impossible_vs_gender(
    total: Decimal,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    metric: MetricDefinition,
) -> bool:
    """A published total cannot be smaller than any gender component."""
    components = _c1_gender_component_values(metric, selected, schema_defs)
    return any(total < component for component in components)


_PAIRED_C1_STAGES = {
    "applied": ("admitted",),
    "admitted": ("applied",),
    "first_year_enrolled": ("applied", "admitted"),
}


def _zero_sex_confirmed_single_sex(
    metric: MetricDefinition,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    zero_sex: str,
) -> bool:
    """True when at least one paired C1 stage also reports 0 for ``zero_sex``
    and > 0 for the opposite binary sex (genuine men's/women's college)."""
    for paired_name in _PAIRED_C1_STAGES.get(metric.canonical_metric, ()):
        paired_metric = DERIVED_METRIC_DEFINITIONS.get(paired_name)
        paired_sex_rows = C1_SEX_COMPONENT_FIELDS.get((selected.schema_version, paired_name))
        if not paired_metric or not paired_sex_rows:
            continue
        paired_cleaned = _c1_gender_component_map(paired_metric, selected, schema_defs)
        men_ids, women_ids = paired_sex_rows
        men_present = [fid for fid in men_ids if fid in paired_cleaned]
        women_present = [fid for fid in women_ids if fid in paired_cleaned]
        if not men_present or not women_present:
            continue
        men_sum = sum((paired_cleaned[f] for f in men_present), Decimal("0"))
        women_sum = sum((paired_cleaned[f] for f in women_present), Decimal("0"))
        if zero_sex == "men" and men_sum == 0 and women_sum > 0:
            return True
        if zero_sex == "women" and women_sum == 0 and men_sum > 0:
            return True
    return False


def _c1_total_double_counted(
    total: Decimal,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    metric: MetricDefinition,
) -> bool:
    """True when binary sexes are known and ``total`` is ~2x the clean gender
    sum (1.85x-2.15x for co-ed, or abs(total - 2*gender_sum) <= 1 for a paired-
    stage-confirmed single-sex college)."""
    cleaned = _c1_gender_component_map(metric, selected, schema_defs)
    if not cleaned:
        return False
    gender_sum = sum(cleaned.values(), Decimal("0"))
    if gender_sum <= 0:
        return False
    sex_rows = C1_SEX_COMPONENT_FIELDS.get((selected.schema_version, metric.canonical_metric))
    if sex_rows:
        men_ids, women_ids = sex_rows
        men_present = [f for f in men_ids if f in cleaned]
        women_present = [f for f in women_ids if f in cleaned]
        if not men_present or not women_present:
            return False
        men_sum = sum((cleaned[f] for f in men_present), Decimal("0"))
        women_sum = sum((cleaned[f] for f in women_present), Decimal("0"))
        if men_sum == 0 and women_sum > 0:
            return (
                _zero_sex_confirmed_single_sex(metric, selected, schema_defs, "men")
                and abs(total - Decimal("2") * gender_sum) <= 1
            )
        if women_sum == 0 and men_sum > 0:
            return (
                _zero_sex_confirmed_single_sex(metric, selected, schema_defs, "women")
                and abs(total - Decimal("2") * gender_sum) <= 1
            )
        if men_sum <= 0 or women_sum <= 0:
            return False
    elif not _sum_includes_both_sexes(selected.schema_version, metric.canonical_metric, set(cleaned.keys())):
        return False
    return Decimal("1.85") * gender_sum <= total <= Decimal("2.15") * gender_sum


def _c1_copied_cell_total_confirmed(
    total: Decimal,
    cleaned: dict[str, Decimal],
    sex_rows: tuple[tuple[str, ...], tuple[str, ...]],
    residency: list[Optional[Decimal]],
) -> bool:
    """True when a third-category cell holds a copy of a men's or women's cell
    and two separate sums say so: the other rows by sex, and in-state +
    out-of-state + nonresidents, each equal ``total`` exactly (#753).

    Notre Dame 2025-26 left unknown sex and unknown residency blank. The
    women's 1,579 was read into the first and the nonresidents' 288 into the
    second, so neither set of rows added up to the printed 3,320. Equal cells
    alone prove nothing: small groups can really be the same size."""
    *placed, unknown = residency
    if any(value is None for value in placed) or sum(placed, Decimal("0")) != total:
        return False
    if unknown and unknown not in placed:
        return False
    known = {field_id for ids in sex_rows for field_id in ids}
    by_sex = {value for field_id, value in cleaned.items() if field_id in known}
    copies = {f for f, value in cleaned.items() if f not in known and value > 0 and value in by_sex}
    return bool(copies) and sum((v for f, v in cleaned.items() if f not in copies), Decimal("0")) == total


def _c1_residency_total_incoherent(
    total: Decimal,
    selected: SelectedExtractionResult,
    schema_defs: dict[str, FieldDefinition],
    metric: MetricDefinition,
) -> bool:
    """Detect shifted residency rows, truncated synthesized totals, and
    uncorroborated residency totals diverging >15% from complete binary-sex sums."""
    field_ids = C1_RESIDENCY_SHIFT_FIELDS.get((selected.schema_version, metric.canonical_metric))
    if not field_ids:
        return False
    parsed = [
        parse_metric_component(field_id, selected, schema_defs, metric)
        for field_id in field_ids
    ]
    _tot_cell, in_state, out_of_state, nonresidents, unknown = parsed
    cleaned = _c1_gender_component_map(metric, selected, schema_defs)
    if not cleaned:
        return False
    gender_sum = sum(cleaned.values(), Decimal("0"))
    if (
        in_state is not None
        and out_of_state is not None
        and nonresidents is not None
        and abs((total + in_state + out_of_state) - nonresidents) <= 1
        and abs(nonresidents - gender_sum) <= 1
        and abs(total - nonresidents) > 1
    ):
        return True
    if (
        unknown is not None
        and abs(unknown - gender_sum) <= 1
        and total < unknown
    ):
        return True
    if in_state is not None and total == in_state and gender_sum > total + 1:
        return True
    res_parts = [v for v in (in_state, out_of_state, nonresidents, unknown) if v is not None]
    if len(res_parts) >= 2:
        res_parts_sum = sum(res_parts, Decimal("0"))
        if abs(res_parts_sum - gender_sum) <= 1 and total < res_parts_sum:
            return True
    sex_rows = C1_SEX_COMPONENT_FIELDS.get((selected.schema_version, metric.canonical_metric))
    both_positive = False
    if sex_rows:
        men_ids, women_ids = sex_rows
        men_sum = sum((cleaned[f] for f in men_ids if f in cleaned), Decimal("0"))
        women_sum = sum((cleaned[f] for f in women_ids if f in cleaned), Decimal("0"))
        both_positive = (
            any(f in cleaned for f in men_ids)
            and any(f in cleaned for f in women_ids)
            and men_sum > 0
            and women_sum > 0
        )
    if both_positive and gender_sum >= 50 and abs(total - gender_sum) > Decimal("0.15") * gender_sum:
        gsum_is_double_tot = Decimal("1.85") * total <= gender_sum <= Decimal("2.15") * total
        corrob = (
            len(res_parts) >= 2
            and abs(sum(res_parts, Decimal("0")) - total) <= max(Decimal("2"), Decimal("0.02") * total)
        )
        if (
            not corrob
            and not gsum_is_double_tot
            and not _c1_copied_cell_total_confirmed(
                total, cleaned, sex_rows, [in_state, out_of_state, nonresidents, unknown]
            )
        ):
            return True
    return False


def build_projection_rows(
    document: dict[str, Any],
    artifacts: list[dict[str, Any]],
    definitions: dict[str, dict[str, FieldDefinition]],
    scorecard: Optional[dict[str, Any]] = None,
) -> Tuple[list[dict[str, Any]], Optional[dict[str, Any]]]:
    # A removed document (taken down, or a copy filed under the wrong school)
    # publishes nothing. Replacing its projection with nothing also clears any
    # rows left from before it was removed.
    if document.get("removed_at"):
        return [], None

    canonical_year = document.get("canonical_year")
    year_start = parse_year_start(canonical_year)
    if year_start is None or year_start < MIN_YEAR_START:
        return [], None

    # #712: only extractions of the document's current file are candidates, so
    # an older one of another file cannot outrank them; with none, nothing is
    # published, which also clears rows written from another file.
    # document["source_sha256"] is required: a caller that does not read it
    # must fail loudly, not clear every projection.
    document_sha = document["source_sha256"]
    matching = [
        a for a in artifacts
        if a.get("kind") != "canonical" or extraction_matches_source(a, document_sha, artifacts)
    ]
    selected = select_extraction_result(
        str(document["document_id"]),
        matching,
        DEFAULT_SCHEMA_VERSION,
        expected_schema_version=str(canonical_year) if canonical_year else None,
    )
    item = approved.filing(document)
    decisions = dict(approved.cells(item)) if item else {}
    if selected is None:
        if not decisions:
            return [], None
        selected = SelectedExtractionResult(
            document_id=str(document["document_id"]), schema_version=item["schema"],
            base_artifact_id=None, base_producer="approved_history", base_producer_version=item["edition"],
            fallback_artifact_id=None, fallback_producer_version=None, values={}, value_sources={},
        )
    if decisions:
        values = dict(selected.values)
        for key, cell in decisions.items():
            values[key] = {"value": str(cell["value"]) if cell else None}
        selected = replace(selected, values=values)

    schema_defs = definitions.get(selected.schema_version) or definitions.get(DEFAULT_SCHEMA_VERSION) or {}
    direct_metrics = direct_metrics_by_canonical_field()
    derived_formula_single_fields = {}
    for metric in DERIVED_METRIC_DEFINITIONS.values():
        field_ids = metric_field_ids_for_year(metric, selected.schema_version)
        if field_ids and len(field_ids) == 1:
            derived_formula_single_fields[field_ids[0]] = metric

    # Cross-field sanity rules (sanity_rules.py). A field that fails one is
    # published in cds_fields as parse_error with no number. The browser row
    # has its own guards (see admission_strategy_values), so `selected` is
    # left intact and its quality flags keep working.
    reported_numbers: dict[str, Decimal] = {}
    for field_id, record in selected.values.items():
        probe = parse_field_value(record, schema_defs.get(field_id))
        if probe.value_status == "reported" and probe.value_num is not None:
            reported_numbers[field_id] = probe.value_num
    implausible = _sanity.implausible_fields(selected.schema_version, reported_numbers)
    no_borrowers = set(
        _sanity.averages_without_borrowers(
            selected.schema_version,
            # A borrower count that failed a rule is not evidence of "no borrowers".
            {k: v for k, v in reported_numbers.items() if k not in implausible},
        )
    )

    field_rows: list[dict[str, Any]] = []
    metric_values: dict[str, Decimal] = {}

    for field_id, record in sorted(selected.values.items()):
        definition = schema_defs.get(field_id)
        canonical_field_id, equivalence_kind = field_equivalence(selected.schema_version, field_id)
        metric = (
            direct_metrics.get(canonical_field_id or "")
            or derived_formula_single_fields.get(field_id)
        )
        parsed = parse_field_value(record, definition, metric, year_start)
        if field_id in implausible:
            parsed = ParsedValue(parsed.value_text, None, None, parsed.value_kind, "parse_error")
        elif field_id in no_borrowers:
            parsed = ParsedValue(parsed.value_text, None, None, "not_applicable", "not_applicable")
        source_producer, source_version = selected.value_sources.get(
            field_id,
            (selected.base_producer, selected.base_producer_version),
        )
        canonical_metric = metric.canonical_metric if metric else None
        row = {
            "document_id": document["document_id"],
            "school_id": document["school_id"],
            "school_name": document["school_name"],
            "sub_institutional": document.get("sub_institutional"),
            "ipeds_id": document.get("ipeds_id"),
            "canonical_year": canonical_year,
            "year_start": year_start,
            "schema_version": selected.schema_version,
            "field_id": field_id,
            "canonical_field_id": canonical_field_id,
            "equivalence_kind": equivalence_kind,
            "canonical_metric": canonical_metric,
            "value_text": parsed.value_text,
            "value_num": decimal_to_json(parsed.value_num),
            "value_bool": parsed.value_bool,
            "value_kind": parsed.value_kind,
            "value_status": parsed.value_status,
            "source_format": document.get("source_format"),
            "producer": source_producer,
            "producer_version": source_version,
            "data_quality_flag": document.get("data_quality_flag"),
            "archive_url": archive_url(str(document["school_id"]), str(canonical_year)),
        }
        if field_id in decisions:
            cell = decisions[field_id]
            # Raw fields cannot represent a calculated value as reported.
            if not cell or cell["status"] == "Calculated":
                row.update(value_text=None, value_num=None, value_bool=None,
                           value_status="parse_error" if cell else "missing")
            row.update(producer="approved_history", producer_version=item["edition"])
        field_rows.append(row)
        if canonical_metric and parsed.value_status == "reported" and parsed.value_num is not None:
            metric_values[canonical_metric] = parsed.value_num

    for metric in DERIVED_METRIC_DEFINITIONS.values():
        value = evaluate_metric(metric, selected, schema_defs)
        if value is not None:
            metric_values[metric.canonical_metric] = value

    if decisions:
        for topic in item["topics"]:
            if topic["topic"] == "C1" and topic["share"] is not None:
                for key, metric in (("applied", "applied"), ("admitted", "admitted"), ("enrolled", "first_year_enrolled")):
                    count = topic["fields"].get(key, {}).get("value")
                    if count is not None:
                        metric_values[metric] = Decimal(count)
    held = _checks.held_metrics(
        _checks.load_checks().get(str(document["document_id"]), ()),
        document.get("source_sha256"),
        f"{selected.base_producer}-{selected.base_producer_version}",
        {
            metric: int_from_decimal(metric_values.get(canonical))
            for metric, (canonical, _column) in _checks.METRICS.items()
        },
    )
    _withhold(held, field_rows, metric_values)

    browser_row = build_browser_row(document, selected, metric_values, schema_defs, scorecard)
    _settle_submit_shares(field_rows, browser_row, implausible)
    return field_rows, browser_row


SUBMIT_SHARE_COUNTS = {"sat_submit_rate": "C.903", "act_submit_rate": "C.904"}


def _settle_submit_shares(
    field_rows: list[dict[str, Any]], browser_row: Optional[dict[str, Any]], implausible: Any,
) -> None:
    """Put each C9 submit share on the scale its count and the class support (#736).

    Runs after the browser row is built, so the class size is the one that
    passed the funnel check. A share that cannot be settled loses its number.
    """
    by_id = {row["field_id"]: row for row in field_rows}
    enrolled = browser_row.get("enrolled_first_year") if browser_row else None
    for row in field_rows:
        column = row["canonical_metric"]
        # parse_error too: "7% First-Time," is one to the generic parser and 7% here.
        if (column not in SUBMIT_SHARE_COUNTS or row["field_id"] in implausible
                or row["value_status"] not in ("reported", "parse_error")):
            continue
        count_id = SUBMIT_SHARE_COUNTS[column]
        count = None if count_id in implausible else by_id.get(count_id, {}).get("value_text")
        share = submit_share(row["value_text"], count, enrolled, row["producer"])
        if share is None:
            row.update(value_num=None, value_status="parse_error")
        else:
            row.update(value_num=decimal_to_json(share), value_status="reported")
        if browser_row is not None:
            browser_row[column] = row["value_num"]


def _withhold(held: set[str], field_rows: list[dict[str, Any]], metric_values: dict[str, Decimal]) -> None:
    """Drop the counts a source check withholds; rates built from them follow."""
    canonical = {_checks.METRICS[metric][0] for metric in held}
    for name in canonical:
        metric_values.pop(name, None)
    for row in field_rows:
        if row["canonical_metric"] in canonical:
            row.update(value_num=None, value_text=None, value_status="parse_error")


def build_browser_row(
    document: dict[str, Any],
    selected: SelectedExtractionResult,
    metric_values: dict[str, Decimal],
    schema_defs: dict[str, FieldDefinition],
    scorecard: Optional[dict[str, Any]] = None,
) -> Optional[dict[str, Any]]:
    if document.get("data_quality_flag") == "wrong_file":
        return None

    canonical_year = str(document["canonical_year"])
    applied = int_from_decimal(metric_values.get("applied"))
    admitted = int_from_decimal(metric_values.get("admitted"))
    enrolled = int_from_decimal(metric_values.get("first_year_enrolled"))

    # An impossible funnel (admitted > applied, enrolled > admitted, a zero
    # class beside thousands of admits) is published as NULL: one side is
    # wrong and the rows cannot say which. See sanity_rules.implausible_funnel.
    funnel_flags = _sanity.implausible_funnel(applied, admitted, enrolled)
    if (
        funnel_flags.get("applied") == "admitted_exceeds_applied"
        and funnel_flags.get("admitted") == "admitted_exceeds_applied"
    ):
        # The rows can say which side is wrong when one total is the sum of
        # its own rows for men and women and the other is not. Missouri
        # 2024-25 printed its label in the men-applied cell and an applied
        # total of 14,068 (women plus unknown) beside 19,218 admitted, which
        # its admitted rows add up to exactly; only applied is dropped.
        applied_ok = _c1_total_corroborated("applied", applied, selected, schema_defs)
        admitted_ok = _c1_total_corroborated("admitted", admitted, selected, schema_defs)
        if admitted_ok and not applied_ok:
            del funnel_flags["admitted"]
        elif applied_ok and not admitted_ok:
            del funnel_flags["applied"]
    if "applied" in funnel_flags:
        applied = None
    if "admitted" in funnel_flags:
        admitted = None
    if "enrolled_first_year" in funnel_flags:
        enrolled = None

    acceptance_rate = None
    if (
        applied is not None
        and admitted is not None
        and applied > 0
        and admitted > 0
        and admitted <= applied
        and (enrolled is None or enrolled <= admitted)
    ):
        acceptance_rate = quantize_fractional_rate(Decimal(admitted) / Decimal(applied))

    yield_rate = None
    if (
        admitted is not None
        and enrolled is not None
        and admitted > 0
        and enrolled > 0
        and enrolled <= admitted
        and (applied is None or admitted <= applied)
    ):
        yield_rate = quantize_fractional_rate(Decimal(enrolled) / Decimal(admitted))

    admission_strategy = admission_strategy_values(
        selected,
        schema_defs,
        applied,
        admitted,
        yield_rate,
    )

    scorecard = scorecard or {}
    has_scorecard_values = any(
        scorecard.get(key) is not None
        for key in ("enrollment", "retention_rate_ft", "avg_net_price", "pell_grant_rate")
    )

    return {
        "document_id": document["document_id"],
        "school_id": document["school_id"],
        "school_name": document["school_name"],
        "sub_institutional": document.get("sub_institutional"),
        "ipeds_id": document.get("ipeds_id"),
        "canonical_year": canonical_year,
        "year_start": parse_year_start(canonical_year),
        "schema_version": selected.schema_version,
        "source_format": document.get("source_format"),
        "producer": selected.base_producer,
        # PRD 038 A15: `producer_version` is the plain base version; the overlay identity (overlay version and served classes)
        # lives in its own column. None when no overlay value was served.
        "producer_version": selected.base_producer_version,
        "overlay_producer_version": _overlay.overlay_identity_string(selected.overlay_producer_version, selected.overlay_served_classes),
        "data_quality_flag": document.get("data_quality_flag"),
        "archive_url": archive_url(str(document["school_id"]), canonical_year),
        "applied": applied,
        "admitted": admitted,
        "enrolled_first_year": enrolled,
        "acceptance_rate": decimal_to_json(acceptance_rate),
        "yield_rate": decimal_to_json(yield_rate),
        "undergrad_enrollment_scorecard": scorecard.get("enrollment"),
        "scorecard_data_year": scorecard.get("scorecard_data_year") if has_scorecard_values else None,
        "retention_rate": decimal_to_json(quantize_rate(scorecard.get("retention_rate_ft"))),
        "avg_net_price": scorecard.get("avg_net_price"),
        "pell_rate": decimal_to_json(quantize_rate(scorecard.get("pell_grant_rate"))),
        "sat_submit_rate": decimal_to_json(metric_values.get("sat_submit_rate")),
        "act_submit_rate": decimal_to_json(metric_values.get("act_submit_rate")),
        "sat_composite_p25": rounded_int_from_decimal(metric_values.get("sat_composite_p25")),
        "sat_composite_p50": rounded_int_from_decimal(metric_values.get("sat_composite_p50")),
        "sat_composite_p75": rounded_int_from_decimal(metric_values.get("sat_composite_p75")),
        "sat_ebrw_p25": rounded_int_from_decimal(metric_values.get("sat_ebrw_p25")),
        "sat_ebrw_p50": rounded_int_from_decimal(metric_values.get("sat_ebrw_p50")),
        "sat_ebrw_p75": rounded_int_from_decimal(metric_values.get("sat_ebrw_p75")),
        "sat_math_p25": rounded_int_from_decimal(metric_values.get("sat_math_p25")),
        "sat_math_p50": rounded_int_from_decimal(metric_values.get("sat_math_p50")),
        "sat_math_p75": rounded_int_from_decimal(metric_values.get("sat_math_p75")),
        "act_composite_p25": rounded_int_from_decimal(metric_values.get("act_composite_p25")),
        "act_composite_p50": rounded_int_from_decimal(metric_values.get("act_composite_p50")),
        "act_composite_p75": rounded_int_from_decimal(metric_values.get("act_composite_p75")),
        **admission_strategy,
    }


def seed_metadata(client: Any, definitions: dict[str, dict[str, FieldDefinition]], apply: bool) -> None:
    def_rows = field_definition_rows(definitions)
    alias_rows = metric_alias_rows(definitions)
    equivalence_rows = canonical_field_equivalence_rows(definitions)
    print(
        f"metadata: {len(def_rows)} field definitions, "
        f"{len(alias_rows)} metric aliases, "
        f"{len(equivalence_rows)} field equivalences"
    )
    if not apply:
        return
    _upsert_chunks(client, "cds_field_definitions", def_rows, "schema_version,field_id")
    _upsert_chunks(client, "cds_metric_aliases", alias_rows, "canonical_metric,schema_version,field_id")
    _upsert_chunks(
        client,
        "cds_canonical_field_equivalence",
        equivalence_rows,
        "schema_version,field_id",
    )


def project_document(
    client: Any,
    document: dict[str, Any],
    definitions: dict[str, dict[str, FieldDefinition]],
    apply: bool,
    baseline_cache: Optional[dict[str, bool]] = None,
    hold: Optional[Any] = None,
) -> Optional[tuple[int, bool]]:
    """``hold(field_rows, browser_row)`` true means write nothing and return None."""
    document_id = document["document_id"]
    artifacts = fetch_artifacts(client, str(document_id))
    scorecard = fetch_scorecard(client, document.get("ipeds_id"))
    field_rows, browser_row = build_projection_rows(document, artifacts, definitions, scorecard)
    if browser_row is not None:
        apply_federal_baseline_flags(
            browser_row,
            ipeds_id_has_current_facts(client, document.get("ipeds_id"), baseline_cache),
        )

    print(
        f"{document.get('school_id')} {document.get('canonical_year')} "
        f"{document_id}: {len(field_rows)} fields, browser_row={'yes' if browser_row else 'no'}"
    )

    if not apply:
        return len(field_rows), bool(browser_row)
    if hold and hold(field_rows, browser_row):
        print(f"{document_id}: held, the new projection drops stored values")
        return None

    replace_projection_rows(client, str(document_id), field_rows, browser_row)
    return len(field_rows), bool(browser_row)


def replace_projection_rows(
    client: Any,
    document_id: str,
    field_rows: list[dict[str, Any]],
    browser_row: Optional[dict[str, Any]],
) -> None:
    """Atomically replace the public projection rows for one document.

    `overlay_producer_version` is sent only when it has a value (PRD 038 A15). The RPC reads `p_browser_row` through an explicit
    column list, so even a database that does not have the column yet (the window between this code merging and the migration
    being applied) drops an extra key instead of failing; omitting a null key keeps the payload identical to today's.

    The RPC deletes and re-inserts the browser row, so every federal-baseline column falls back to its table default
    (false / cds_only) unless it is written again. The RPC's column list does not carry them, so they are taken out of the
    payload and written with one update on the new row straight after (issue #351)."""
    federal_flags: dict[str, Any] = {}
    if browser_row is not None:
        federal_flags = {k: browser_row[k] for k in FEDERAL_BASELINE_COLUMNS if k in browser_row}
        browser_row = {k: v for k, v in browser_row.items() if k not in FEDERAL_BASELINE_COLUMNS}
    if browser_row is not None and browser_row.get("overlay_producer_version") is None:
        browser_row = {k: v for k, v in browser_row.items() if k != "overlay_producer_version"}
    client.rpc(
        "replace_browser_projection_for_document",
        {
            "p_document_id": document_id,
            "p_field_rows": field_rows,
            "p_browser_row": browser_row,
        },
    ).execute()
    if federal_flags:
        client.table("school_browser_rows").update(federal_flags).eq("document_id", document_id).execute()


FEDERAL_BASELINE_COLUMNS = ("federal_baseline_available", "federal_source_mode")


def apply_federal_baseline_flags(browser_row: dict[str, Any], has_current_facts: bool) -> None:
    """Set the two federal-baseline columns the way public.refresh_ipeds_browser_source_modes() defines them."""
    browser_row["federal_baseline_available"] = has_current_facts
    browser_row["federal_source_mode"] = "cds_plus_ipeds_baseline" if has_current_facts else "cds_only"


def ipeds_id_has_current_facts(
    client: Any,
    ipeds_id: Optional[str],
    cache: Optional[dict[str, bool]] = None,
) -> bool:
    """True when ipeds_current_facts has at least one row for the UNITID. A NULL id has none.

    One indexed single-row lookup per distinct UNITID (ipeds_current_facts is indexed on ipeds_id, field_key), memoized in
    `cache` for a bulk run. Not a per-row query: a school with several documents is looked up once."""
    if not ipeds_id:
        return False
    key = str(ipeds_id)
    if cache is not None and key in cache:
        return cache[key]
    result = (
        client.table("ipeds_current_facts")
        .select("ipeds_id")
        .eq("ipeds_id", key)
        .limit(1)
        .execute()
    )
    found = bool(result.data)
    if cache is not None:
        cache[key] = found
    return found


def refresh_public_serving_caches(client: Any) -> None:
    """Refresh materialized public-serving caches after a bulk projection run."""
    client.rpc("refresh_public_serving_caches", {}).execute()


def project_document_id(
    client: Any,
    document_id: str,
    definitions: dict[str, dict[str, FieldDefinition]],
    apply: bool = True,
) -> tuple[int, bool]:
    """Refresh projection rows for one cds_documents row.

    This is the incremental API used by the extraction worker. It reuses the
    same selected-result and row-building logic as the full rebuild command so
    document-level refreshes cannot drift from batch projection semantics.
    """
    docs = fetch_documents(client, document_id)
    if not docs:
        print(f"{document_id}: no cds_manifest row found for projection")
        return 0, False
    return project_document(client, docs[0], definitions, apply)


def fetch_projected_document_ids(client: Any, table: str) -> set[str]:
    document_ids: set[str] = set()
    page_size = 1000
    offset = 0
    while True:
        result = (
            client.table(table)
            .select("document_id")
            .gte("year_start", MIN_YEAR_START)
            .range(offset, offset + page_size - 1)
            .execute()
        )
        batch = result.data or []
        for row in batch:
            document_id = row.get("document_id")
            if document_id:
                document_ids.add(str(document_id))
        if len(batch) < page_size:
            break
        offset += page_size
    return document_ids


# A rebuild refuses to clear more than this many documents' rows (or this
# share of the projected documents, whichever is larger) in one go. Orphans
# are normally a handful; a large number means the document list came back
# short, and clearing on it would empty live school pages.
MAX_ORPHANS_TO_CLEAR = 25
MAX_ORPHAN_SHARE = 0.05


def clear_orphaned_projection_rows(client: Any, keep_document_ids: set[str], allow_large: bool = False) -> int:
    """Clear projection rows for documents a rebuild no longer projects: ones
    removed, or no longer extracted, since their rows were written.

    A rebuild used to empty both tables first and refill them. For as long as
    that took, school pages had no figures, and a page regenerated in the gap
    cached it. Rows are now replaced one document at a time and only the
    leftovers are cleared, after everything else has been written.
    """
    projected = fetch_projected_document_ids(client, "school_browser_rows")
    projected.update(fetch_projected_document_ids(client, "cds_fields"))
    orphans = sorted(projected - keep_document_ids)
    limit = max(MAX_ORPHANS_TO_CLEAR, int(len(projected) * MAX_ORPHAN_SHARE))
    if len(orphans) > limit and not allow_large:
        raise SystemExit(
            f"refusing to clear projection rows for {len(orphans)} of {len(projected)} projected documents "
            f"(limit {limit}): the document list may be incomplete. Check it, then pass --allow-large-clear."
        )
    print(f"clearing projection rows for {len(orphans)} document(s) no longer projected")
    for document_id in orphans:
        replace_projection_rows(client, document_id, [], None)
    return len(orphans)


def fetch_artifacts(client: Any, document_id: str) -> list[dict[str, Any]]:
    # PRD 038: with the served set empty (the default) overlay artifacts are not fetched or carried at all.
    excluded = None if _overlay.served_classes() else _overlay.OVERLAY_PRODUCER
    # #712: the source rows are only compared by hash and time.
    return fetch_artifact_rows(client, document_id, "*", ["canonical", "cleaned"], excluded) + fetch_artifact_rows(
        client, document_id, "id,document_id,kind,sha256,created_at", ["source"]
    )


def fetch_scorecard(client: Any, ipeds_id: Optional[str]) -> Optional[dict[str, Any]]:
    if not ipeds_id:
        return None
    result = (
        client.table("scorecard_summary")
        .select("*")
        .eq("ipeds_id", ipeds_id)
        .limit(1)
        .execute()
    )
    rows = result.data or []
    # PRD 050: browser rows are filtered and compared as current figures and
    # cannot carry a marker, so a retained row projects no Scorecard values.
    return rows[0] if rows and not is_retained(rows[0]) else None


def fetch_documents(client: Any, document_id: Optional[str] = None) -> list[dict[str, Any]]:
    # removed_at is selected so a single-document refresh can tell a removed
    # document from a live one (build_projection_rows projects nothing for it).
    select_cols = (
        "document_id,school_id,school_name,sub_institutional,ipeds_id,"
        "canonical_year,source_format,extraction_status,data_quality_flag,removed_at,participation_status"
    )
    if document_id:
        result = (
            client.table("cds_manifest")
            .select(select_cols)
            .eq("document_id", document_id)
            .limit(1)
            .execute()
        )
        return attach_source_shas(client, result.data or [])

    page_size = 1000
    offset = 0
    rows: list[dict[str, Any]] = []
    while True:
        result = (
            client.table("cds_manifest")
            .select(select_cols)
            .eq("extraction_status", "extracted")
            .is_("removed_at", "null")
            .gte("canonical_year", "2024-25")
            .range(offset, offset + page_size - 1)
            .execute()
        )
        batch = result.data or []
        rows.extend(batch)
        if len(batch) < page_size:
            break
        offset += page_size
    return attach_source_shas(client, rows)


def attach_source_shas(client: Any, documents: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Add cds_documents.source_sha256 (#712), which cds_manifest lacks."""
    ids = [str(d["document_id"]) for d in documents]
    shas: dict[str, Optional[str]] = {}
    for start in range(0, len(ids), 100):
        rows = (
            client.table("cds_documents")
            .select("id,source_sha256")
            .in_("id", ids[start:start + 100])
            .execute()
            .data
            or []
        )
        shas.update({str(r["id"]): r.get("source_sha256") for r in rows})
    return [{**d, "source_sha256": shas.get(str(d["document_id"]))} for d in documents]


def _upsert_chunks(client: Any, table: str, rows: list[dict[str, Any]], on_conflict: str, size: int = 500) -> None:
    for start in range(0, len(rows), size):
        chunk = rows[start:start + size]
        if chunk:
            client.table(table).upsert(chunk, on_conflict=on_conflict).execute()


def make_client() -> Any:
    try:
        from supabase import create_client
    except ImportError as exc:
        raise SystemExit("Missing dependency: pip install supabase") from exc

    env = {**load_env(), **dict(__import__("os").environ)}
    url = env.get("SUPABASE_URL")
    key = env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required")
    return create_client(url, key)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.strip().split("\n\n")[0])
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--full-rebuild", action="store_true")
    group.add_argument("--document-id")
    parser.add_argument("--apply", action="store_true", help="Write to Supabase; default is dry-run")
    parser.add_argument(
        "--allow-large-clear",
        action="store_true",
        help="With --full-rebuild --apply: clear leftover rows even when there are unusually many",
    )
    parser.add_argument(
        "--skip-metadata",
        action="store_true",
        help="Do not upsert field definitions and metric aliases first",
    )
    args = parser.parse_args()

    definitions = load_schema_definitions()
    if not definitions:
        raise SystemExit(f"No schema definitions found under {SCHEMA_DIR}")

    client = make_client()
    if not args.skip_metadata:
        seed_metadata(client, definitions, args.apply)

    docs = fetch_documents(client, args.document_id)
    total_fields = 0
    total_browser_rows = 0
    baseline_cache: dict[str, bool] = {}
    for document in docs:
        count, has_browser_row = project_document(client, document, definitions, args.apply, baseline_cache)
        total_fields += count
        total_browser_rows += int(has_browser_row)

    if args.full_rebuild and args.apply:
        clear_orphaned_projection_rows(
            client, {str(document["document_id"]) for document in docs}, args.allow_large_clear,
        )
        print("refreshing public serving caches")
        refresh_public_serving_caches(client)

    mode = "applied" if args.apply else "dry-run"
    print(f"{mode}: projected {total_fields} fields and {total_browser_rows} browser rows from {len(docs)} documents")
    return 0


if __name__ == "__main__":
    sys.exit(main())
