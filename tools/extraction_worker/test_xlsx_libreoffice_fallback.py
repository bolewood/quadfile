"""Visual-only XLSX workbooks (#622).

1. A year with no schema of its own falls back to the newest schema; its
   template cell map points at the wrong cells of an older layout, so Tier 1
   gets no map unless the schema is the workbook's own form.
2. A workbook with no map that reads under MIN_TIER4_FIELDS has no reader and
   is left pending. The PDF rendering that once read it is retired; stored
   artifacts from it are still ranked and guarded.
"""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

TOOLS_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_ROOT))
sys.path.insert(0, str(WORKER_DIR))

import worker  # noqa: E402
from worker import ExtractionOutcome, SchemaResolution, extract_one  # noqa: E402

TEMPLATE_MAP = {"C.101": ("CDS-C", "C10")}


def _resolution(schema_version: str, *, fallback_reason: str | None, canonical_year: str | None):
    return SchemaResolution(
        schema={"schema_version": schema_version, "fields": []},
        schema_version=schema_version,
        canonical_year=canonical_year,
        fallback_used=fallback_reason is not None,
        fallback_reason=fallback_reason,
        schema_path=TOOLS_ROOT.parent / f"schemas/cds_schema_{schema_version.replace('-', '_')}.json",
    )


class CellMapChoiceTests(unittest.TestCase):
    def cell_map_for(self, resolution: SchemaResolution, cell_maps: dict | None = None) -> dict:
        doc = {
            "id": "doc-xlsx",
            "school_id": "example-university",
            "cds_year": resolution.canonical_year,
            "detected_year": None,
            "source_format": "xlsx",
        }
        done = ExtractionOutcome(action="tier1_extracted (100 fields)", refresh_projection=True)
        with (
            patch("worker.fetch_latest_source_artifact",
                  return_value={"storage_path": "sources/example.xlsx", "id": "art-1", "sha256": "abc"}),
            patch("worker.download_source", return_value=b"PK\x03\x04fake-xlsx"),
            patch("worker.select_source_for_extraction",
                  side_effect=lambda _c, _d, art, data: worker.SourceSelectionResult(art, data)),
            patch("worker.detect_year_from_bytes", return_value=resolution.canonical_year),
            patch("worker.write_detected_year"),
            patch("worker.fallback_year_for_unfiled_document", return_value=None),
            patch("worker.canonical_year_for_doc", return_value=resolution.canonical_year),
            patch("worker.resolve_schema_for_year", return_value=resolution),
            patch("worker.resolve_schema_for_form", side_effect=lambda r, *_a: r),
            patch("worker.choose_source_format", return_value=("xlsx", False)),
            patch("worker.write_source_metadata"),
            patch("worker._run_tier1", return_value=done) as run_tier1,
        ):
            extract_one(
                client=MagicMock(), doc=doc, schema_registry={}, dry_run=False,
                cell_maps=cell_maps or {"2025-26": TEMPLATE_MAP},
            )
        run_tier1.assert_called_once()
        return run_tier1.call_args.args[6]

    def test_an_older_year_does_not_get_the_fallback_schemas_map(self):
        resolution = _resolution("2025-26", fallback_reason="no_schema_for_2022-23", canonical_year="2022-23")
        self.assertEqual(self.cell_map_for(resolution), {})

    def test_an_unknown_year_does_not_get_the_fallback_schemas_map(self):
        resolution = _resolution("2025-26", fallback_reason="missing_canonical_year", canonical_year=None)
        self.assertEqual(self.cell_map_for(resolution), {})

    def test_a_year_newer_than_the_newest_schema_does_not_get_its_map(self):
        # A future template may move cells; its own Question Number / Answer
        # columns read it instead.
        resolution = _resolution("2026-27", fallback_reason="no_schema_for_2027-28", canonical_year="2027-28")
        self.assertEqual(self.cell_map_for(resolution, cell_maps={"2026-27": TEMPLATE_MAP}), {})

    def test_the_form_found_in_the_workbook_keeps_its_map(self):
        resolution = _resolution("2025-26", fallback_reason="form_is_2025-26", canonical_year="2026-27")
        self.assertEqual(self.cell_map_for(resolution), TEMPLATE_MAP)

    def test_the_years_own_schema_keeps_its_map(self):
        resolution = _resolution("2025-26", fallback_reason=None, canonical_year="2025-26")
        self.assertEqual(self.cell_map_for(resolution), TEMPLATE_MAP)


class Tier1RouteTests(unittest.TestCase):
    RESOLUTION = _resolution("2023-24", fallback_reason=None, canonical_year="2023-24")

    def run_tier1(self, *, fields: int, cell_map: dict):
        read = {
            "producer": "tier1_xlsx",
            "producer_version": "0.2.1",
            "stats": {"schema_fields_populated": fields},
            "values": {f"C.{100 + i}": {"value": "1"} for i in range(fields)},
        }
        extract = {"side_effect": ValueError("not a zip file")} if fields < 0 else {"return_value": read}
        with (
            patch.object(worker, "tier1_extract", **extract),
            patch.object(worker, "_run_tier4") as tier4,
            patch.object(worker, "served_quality_flag", return_value=None),
            patch.object(worker, "artifact_already_extracted", return_value=False),
            patch.object(worker, "field_collapse_action", return_value=None) as guard,
            patch.object(worker, "insert_canonical_artifact") as insert,
            patch.object(worker, "apply_extraction_quality_flag"),
            patch.object(worker, "mark_extraction_status") as mark_status,
        ):
            outcome = worker._run_tier1(
                MagicMock(), "doc", "william-mary", b"PK\x03\x04xlsx", "xlsx", self.RESOLUTION,
                cell_map, {"sha256": "abc", "storage_path": "wm/2023-24/x.xlsx"}, False,
            )
        tier4.assert_not_called()
        return outcome, dict(guard=guard, insert=insert, mark_status=mark_status)

    def test_a_visual_only_workbook_is_unsupported_and_writes_nothing(self):
        for fields in (0, 7, worker.MIN_TIER4_FIELDS - 1):
            with self.subTest(fields=fields):
                outcome, calls = self.run_tier1(fields=fields, cell_map={})
                self.assertTrue(outcome.action.startswith("unsupported_visual_workbook"), outcome.action)
                self.assertFalse(outcome.refresh_projection)
                for call in calls.values():
                    call.assert_not_called()

    def test_a_workbook_tier1_cannot_open_still_fails(self):
        outcome, calls = self.run_tier1(fields=-1, cell_map={})
        self.assertEqual(outcome.action, "tier1_error: not a zip file")
        self.assertEqual(calls["mark_status"].call_args.args[2], "failed")

    def test_a_template_map_read_is_written_or_fails_as_before(self):
        outcome, calls = self.run_tier1(fields=7, cell_map=TEMPLATE_MAP)
        self.assertEqual(outcome.action, "tier1_extracted (7 fields)")
        calls["insert"].assert_called_once()
        outcome, calls = self.run_tier1(fields=0, cell_map=TEMPLATE_MAP)
        self.assertEqual(outcome.action, "tier1_low_fields (0 fields)")
        self.assertEqual(calls["mark_status"].call_args.args[2], "failed")

    def test_a_full_workbook_native_read_is_written(self):
        outcome, calls = self.run_tier1(fields=worker.MIN_TIER4_FIELDS, cell_map={})
        self.assertEqual(outcome.action, f"tier1_extracted ({worker.MIN_TIER4_FIELDS} fields)")
        calls["insert"].assert_called_once()


class _Rows:
    """A cds_artifacts query that returns fixed rows whatever the filters."""

    def __init__(self, rows):
        self.rows = rows

    def table(self, _name):
        return self

    def select(self, _columns):
        return self

    def eq(self, _column, _value):
        return self

    def order(self, _column, desc=False):
        return self

    def limit(self, _count):
        return self

    def execute(self):
        return SimpleNamespace(data=list(self.rows))


def _previous(producer: str, values: dict, schema_version: str = "2025-26"):
    previous = worker.PreviousCanonical((schema_version, values))
    previous.producer = producer
    return previous


class CrossTierGuardTests(unittest.TestCase):
    """The Tier 4 read of a workbook's PDF rendering replaces the Tier 1 read
    of the same file at another year's cells (William & Mary 2018-19: 284
    real fields against 297 read at the 2025-26 cells). The same-file guards
    compare Tier 4 with Tier 4 only; field_collapse_action guards across tiers."""

    NEW = {"producer": "tier4_docling", "source_sha256": "file"}

    def count_row(self, producer):
        return {"producer": producer, "schema_version": "2025-26", "schema_fields_populated": 297,
                "source_sha256": "file"}

    def test_the_field_count_guard_skips_a_tier1_read(self):
        client = _Rows([self.count_row("tier1_xlsx")])
        self.assertIsNone(worker.previous_canonical_field_count(client, "doc", "file", "2025-26"))
        self.assertIsNone(worker.field_regression_action(client, "doc", self.NEW, "2025-26", 284))

    def test_the_field_count_guard_still_holds_a_tier4_loss(self):
        client = _Rows([self.count_row("tier4_docling")])
        self.assertEqual(worker.previous_canonical_field_count(client, "doc", "file", "2025-26"), 297)
        action = worker.field_regression_action(client, "doc", self.NEW, "2025-26", 284)
        self.assertTrue(action.startswith("tier4_field_regression (284 < 297 fields"))

    HEADLINE = {"C.101": {"value": "14527"}, "C.102": {"value": "22035"}, "C.104": {"value": "5320"}}

    def test_the_headline_guard_skips_a_tier1_read(self):
        new = dict(self.NEW, values={}, markdown="")
        self.assertIsNone(worker.headline_regression_action(
            None, "doc", new, "2025-26", previous=_previous("tier1_xlsx", self.HEADLINE)))
        held = worker.headline_regression_action(
            None, "doc", new, "2025-26", previous=_previous("tier4_docling", self.HEADLINE))
        self.assertTrue(held.startswith("tier4_headline_field_regression (lost C.101, C.102, C.104"))

    TABLE = {f"H.2{n:02d}": {"value": str(7000 + n)} for n in range(1, 13)}

    def test_the_table_guard_skips_a_tier1_read(self):
        new = dict(self.NEW, values={})
        self.assertIsNone(worker.table_regression_action(_previous("tier1_xlsx", self.TABLE), new))
        held = worker.table_regression_action(_previous("tier4_docling", self.TABLE), new)
        self.assertTrue(held.startswith("tier4_table_field_regression (H2 lost 12 of 12"))
        # A previous read that names no producer is compared, as before.
        self.assertIsNotNone(worker.table_regression_action(("2025-26", self.TABLE), new))


class WrappedHoldTests(unittest.TestCase):
    def test_a_hold_inside_a_fallback_is_a_hold(self):
        for prefix in ("", "tier1_xlsx_libreoffice_fallback_", "tier2_label_acroform_fallback_"):
            for hold in ("tier4_field_regression (284 < 297 fields; the previous extraction of this file is kept)",
                         "tier4_headline_field_regression (lost C.101, C.102; the previous extraction is kept)",
                         "tier4_table_field_regression (H2 lost 12 of 12; the previous extraction is kept)"):
                with self.subTest(action=prefix + hold):
                    self.assertTrue(worker.is_failure_action(prefix + hold))
                    self.assertTrue(worker.is_guard_hold(prefix + hold))

    def test_errors_are_not_holds(self):
        for action in ("worker_error: tier4_field_regression (from a log line)",
                       "tier4_error: boom",
                       "xlsx_conversion_error: LibreOffice exit 1",
                       "tier1_xlsx_libreoffice_fallback_tier4_error: boom",
                       "tier1_low_fields (0 fields)"):
            with self.subTest(action=action):
                self.assertTrue(worker.is_failure_action(action))
                self.assertFalse(worker.is_guard_hold(action))

    def test_a_run_with_only_wrapped_holds_exits_zero(self):
        actions = ["tier1_xlsx_libreoffice_fallback_tier4_field_regression (284 < 297 fields; kept)"]
        failures = sum(worker.is_failure_action(a) for a in actions)
        holds = sum(worker.is_guard_hold(a) for a in actions)
        self.assertEqual(worker.extraction_run_exit_code(failures, holds), 0)


class LedgerTierTests(unittest.TestCase):
    def test_every_action_a_fallback_wraps_is_its_tier4_run(self):
        for source_format, prefix in (("xlsx", "tier1_xlsx_libreoffice_fallback_"),
                                      ("pdf_fillable", "tier2_label_acroform_fallback_")):
            for action in ("tier4_extracted (421 fields)", "already_extracted", "tier4_error: boom"):
                with self.subTest(action=prefix + action):
                    self.assertEqual(worker.extraction_ledger_tier(source_format, prefix + action), "tier4_fallback")
        self.assertEqual(worker.extraction_ledger_tier("xlsx", "tier1_extracted (500 fields)"), "tier1")
        self.assertEqual(worker.extraction_ledger_tier("xlsx", "xlsx_conversion_error: exit 1"), "tier1")


class ServedArtifactTests(unittest.TestCase):
    """field_collapse_action ranks stored artifacts as the projection does,
    so it needs the Tier 1 facts that rank a read as unusable."""

    def test_a_tier4_read_replacing_a_visual_only_tier1_read_is_judged_against_tier4(self):
        rows = [
            {"id": "t1", "producer": "tier1_xlsx", "created_at": "2026-12-03T00:00:00+00:00",
             "schema_version": "2023-24", "fields": 7, "schema_fallback_used": False,
             "cell_map_fields_total": 0, "extraction_layout": "template_cell_map"},
            {"id": "t4", "producer": "tier4_docling", "created_at": "2026-06-01T00:00:00+00:00",
             "schema_version": "2023-24", "fields": 600, "schema_fallback_used": False},
        ]
        incoming = {"producer": "tier4_docling", "schema_version": "2023-24", "schema_fallback_used": False,
                    "stats": {"schema_fields_populated": 200}}
        # The 600-field Tier 4 read is what is served, not the 7-field Tier 1 one.
        action = worker.field_collapse_action(_Rows(rows), "doc", "tier4", incoming, "2023-24")
        self.assertTrue(action.startswith("tier4_field_regression (200 < 600 fields"), action)

    def test_a_count_read_at_another_years_cells_does_not_hold_the_rendering(self):
        # A 2020-21 workbook: the April 2026 read at the 2025-26 cells is the
        # only read, so it is served; the Tier 4 read of its rendering may
        # have fewer than half its fields and still replace it.
        rows = [{"id": "t1", "producer": "tier1_xlsx", "created_at": "2026-04-20T00:00:00+00:00",
                 "schema_version": "2025-26", "notes_schema_version": "2025-26", "fields": 435,
                 "schema_fallback_used": None, "cell_map_fields_total": 1105}]
        incoming = {"producer": "tier4_docling", "schema_version": "2025-26", "schema_fallback_used": True,
                    "schema_fallback_reason": "no_schema_for_2020-21",
                    "stats": {"schema_fields_populated": 200}}
        self.assertIsNone(worker.field_collapse_action(_Rows(rows), "doc", "tier4", incoming, "2020-21"))
        # A Tier 4 read served the same way still guards its replacement.
        tier4_rows = [dict(rows[0], producer="tier4_docling", schema_fallback_used=True)]
        self.assertIsNotNone(worker.field_collapse_action(_Rows(tier4_rows), "doc", "tier4", incoming, "2020-21"))

    def test_a_visual_only_tier1_read_beside_a_full_read_is_still_held(self):
        # Without LibreOffice. Mary Washington 2023-24: 8 fields with no map,
        # beside the 733 being served. Written, it would not be served, but it
        # would flag the document low_coverage; it is held, as before.
        rows = [{"id": "t4", "producer": "tier4_docling", "created_at": "2026-06-01T00:00:00+00:00",
                 "schema_version": "2023-24", "fields": 733, "schema_fallback_used": False}]
        incoming = {"producer": "tier1_xlsx", "schema_version": "2023-24", "schema_fallback_used": False,
                    "stats": {"schema_fields_populated": 8, "cell_map_fields_total": 0}}
        action = worker.field_collapse_action(_Rows(rows), "doc", "tier1", incoming, "2023-24")
        self.assertTrue(action.startswith("tier1_field_regression (8 < 733 fields"), action)

    def test_the_candidate_carries_the_tier1_facts(self):
        candidate = worker._projection_candidate({
            "producer": "tier1_xlsx", "schema_fallback_reason": "form_is_2025-26",
            "cell_map_fields_total": 1105, "extraction_layout": "embedded_answer_columns", "fields": 400,
        })
        self.assertEqual(candidate["notes"]["schema_fallback_reason"], "form_is_2025-26")
        self.assertEqual(candidate["notes"]["stats"]["cell_map_fields_total"], 1105)
        self.assertEqual(candidate["notes"]["stats"]["extraction_layout"], "embedded_answer_columns")

    def test_worker_and_projection_share_one_threshold(self):
        from browser_backend.project_browser_data import MIN_USABLE_TIER1_FIELDS
        self.assertEqual(worker.MIN_TIER4_FIELDS, MIN_USABLE_TIER1_FIELDS)


if __name__ == "__main__":
    unittest.main()
