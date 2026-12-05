"""Visual-only XLSX workbooks (#622).

1. A year with no schema of its own falls back to the newest schema; its
   template cell map points at the wrong cells of an older layout, so Tier 1
   gets no map unless the schema is the workbook's own form.
2. A workbook with no map that reads under MIN_TIER4_FIELDS is rendered to
   PDF by LibreOffice and read by Tier 4, as Word files are (#521).
"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

TOOLS_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_ROOT))
sys.path.insert(0, str(WORKER_DIR))

import worker  # noqa: E402
from docx_to_pdf import DocxConversion, DocxConversionError, convert_xlsx_to_pdf  # noqa: E402
from test_docx_route import _fake_soffice  # noqa: E402  (a function: no tests collected twice)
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
    def cell_map_for(self, resolution: SchemaResolution) -> dict:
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
                cell_maps={"2025-26": TEMPLATE_MAP},
            )
        run_tier1.assert_called_once()
        self.assertIn("source_selection", run_tier1.call_args.kwargs)
        return run_tier1.call_args.args[6]

    def test_an_older_year_does_not_get_the_fallback_schemas_map(self):
        resolution = _resolution("2025-26", fallback_reason="no_schema_for_2022-23", canonical_year="2022-23")
        self.assertEqual(self.cell_map_for(resolution), {})

    def test_an_unknown_year_does_not_get_the_fallback_schemas_map(self):
        resolution = _resolution("2025-26", fallback_reason="missing_canonical_year", canonical_year=None)
        self.assertEqual(self.cell_map_for(resolution), {})

    def test_the_form_found_in_the_workbook_keeps_its_map(self):
        resolution = _resolution("2025-26", fallback_reason="form_is_2025-26", canonical_year="2026-27")
        self.assertEqual(self.cell_map_for(resolution), TEMPLATE_MAP)

    def test_the_years_own_schema_keeps_its_map(self):
        resolution = _resolution("2025-26", fallback_reason=None, canonical_year="2025-26")
        self.assertEqual(self.cell_map_for(resolution), TEMPLATE_MAP)


RENDERED = DocxConversion(b"%PDF-1.7 rendered", "libreoffice", "LibreOffice 25.2", from_format="xlsx")
SELECTION = {"chosen_sha256": "abc", "latest_sha256": "abc"}


class Tier1FallbackTests(unittest.TestCase):
    RESOLUTION = _resolution("2023-24", fallback_reason=None, canonical_year="2023-24")

    def run_tier1(self, *, fields: int, cell_map: dict, convert, dry_run: bool = False):
        tier1_result = {
            "producer": "tier1_xlsx",
            "producer_version": "0.2.1",
            "stats": {"schema_fields_populated": fields},
            "values": {f"C.{100 + i}": {"value": "1"} for i in range(fields)},
        }
        tier4_done = ExtractionOutcome(action="tier4_extracted (421 fields)", refresh_projection=True)
        convert_kwargs = {"side_effect": convert} if isinstance(convert, Exception) else {"return_value": convert}
        with (
            patch.object(worker, "tier1_extract", return_value=tier1_result),
            patch("docx_to_pdf.convert_xlsx_to_pdf", **convert_kwargs) as converter,
            patch.object(worker, "_run_tier4", autospec=True, return_value=tier4_done) as tier4,
            patch.object(worker, "served_quality_flag", return_value=None),
            patch.object(worker, "artifact_already_extracted", return_value=False),
            patch.object(worker, "field_collapse_action", return_value=None),
            patch.object(worker, "insert_canonical_artifact") as insert,
            patch.object(worker, "apply_extraction_quality_flag"),
            patch.object(worker, "mark_extraction_status") as mark_status,
        ):
            outcome = worker._run_tier1(
                MagicMock(), "doc", "william-mary", b"PK\x03\x04xlsx", "xlsx", self.RESOLUTION,
                cell_map, {"sha256": "abc", "storage_path": "wm/2023-24/x.xlsx"}, dry_run,
                source_selection=SELECTION,
            )
        return outcome, dict(convert=converter, tier4=tier4, insert=insert, mark_status=mark_status)

    def test_a_visual_only_workbook_goes_to_tier4_with_the_rendered_pdf(self):
        outcome, calls = self.run_tier1(fields=0, cell_map={}, convert=RENDERED)
        calls["tier4"].assert_called_once()
        args, kwargs = calls["tier4"].call_args
        self.assertEqual(args[3], RENDERED.pdf_bytes)
        self.assertEqual(args[4], "xlsx")  # the stored format stays the archived file's
        self.assertEqual(kwargs["source_conversion"]["from_format"], "xlsx")
        self.assertEqual(kwargs["source_conversion"]["converter"], "libreoffice")
        self.assertEqual(kwargs["source_selection"], SELECTION)
        self.assertEqual(outcome.action, "tier1_xlsx_libreoffice_fallback_tier4_extracted (421 fields)")
        self.assertTrue(outcome.refresh_projection)
        calls["insert"].assert_not_called()

    def test_a_few_fields_still_go_to_tier4(self):
        outcome, calls = self.run_tier1(fields=7, cell_map={}, convert=RENDERED)
        calls["tier4"].assert_called_once()
        self.assertTrue(outcome.action.startswith("tier1_xlsx_libreoffice_fallback_"))

    def test_without_libreoffice_zero_fields_fail_as_before(self):
        outcome, calls = self.run_tier1(fields=0, cell_map={}, convert=None)
        calls["tier4"].assert_not_called()
        self.assertEqual(outcome.action, "tier1_low_fields (0 fields)")

    def test_without_libreoffice_a_few_fields_are_written_by_tier1(self):
        outcome, calls = self.run_tier1(fields=7, cell_map={}, convert=None)
        calls["tier4"].assert_not_called()
        calls["insert"].assert_called_once()
        self.assertEqual(outcome.action, "tier1_extracted (7 fields)")

    def test_a_failed_render_with_no_tier1_read_fails_the_document(self):
        outcome, calls = self.run_tier1(fields=0, cell_map={}, convert=DocxConversionError("exit 1"))
        calls["tier4"].assert_not_called()
        self.assertEqual(outcome.action, "xlsx_conversion_error: exit 1")
        calls["mark_status"].assert_called_once()
        self.assertEqual(calls["mark_status"].call_args.args[2], "failed")

    def test_a_failed_render_in_a_dry_run_writes_nothing(self):
        outcome, calls = self.run_tier1(fields=0, cell_map={}, convert=DocxConversionError("exit 1"), dry_run=True)
        self.assertEqual(outcome.action, "xlsx_conversion_error: exit 1")
        calls["mark_status"].assert_not_called()

    def test_a_failed_render_keeps_a_writable_tier1_read(self):
        outcome, calls = self.run_tier1(fields=7, cell_map={}, convert=DocxConversionError("exit 1"))
        calls["tier4"].assert_not_called()
        calls["insert"].assert_called_once()
        self.assertEqual(outcome.action, "tier1_extracted (7 fields)")

    def test_a_template_map_never_renders(self):
        outcome, calls = self.run_tier1(fields=7, cell_map=TEMPLATE_MAP, convert=RENDERED)
        calls["convert"].assert_not_called()
        calls["tier4"].assert_not_called()
        self.assertEqual(outcome.action, "tier1_extracted (7 fields)")

    def test_a_full_workbook_native_read_never_renders(self):
        outcome, calls = self.run_tier1(fields=worker.MIN_TIER4_FIELDS, cell_map={}, convert=RENDERED)
        calls["convert"].assert_not_called()
        calls["tier4"].assert_not_called()
        self.assertEqual(outcome.action, f"tier1_extracted ({worker.MIN_TIER4_FIELDS} fields)")


class ConversionNoteTests(unittest.TestCase):
    def test_a_word_rendering_still_says_docx(self):
        self.assertEqual(DocxConversion(b"%PDF", "libreoffice", None).note()["from_format"], "docx")

    def test_a_workbook_rendering_says_xlsx(self):
        self.assertEqual(RENDERED.note()["from_format"], "xlsx")

    def test_the_workbook_is_handed_to_libreoffice_as_xlsx(self):
        # LibreOffice picks its import filter partly by the file's extension.
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "args"
            binary = _fake_soffice(Path(tmp), (
                f'if [ "$1" = "--version" ]; then echo "LibreOffice 9.9"; exit 0; fi\n'
                f'echo "$@" > {log}\n'
                'while [ $# -gt 1 ]; do [ "$1" = "--outdir" ] && out="$2"; shift; done\n'
                'printf "%%PDF-1.4 x" > "$out/source.pdf"\n'
            ))
            got = convert_xlsx_to_pdf(b"PK", binary=binary)
            self.assertTrue(log.read_text().strip().endswith("source.xlsx"))
        self.assertEqual(got.pdf_bytes, b"%PDF-1.4 x")
        self.assertEqual(got.note(), {
            "from_format": "xlsx", "converter": "libreoffice", "converter_version": "LibreOffice 9.9",
        })


if __name__ == "__main__":
    unittest.main()
