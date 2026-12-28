"""--force-ocr-document-ids: --reclean accepts a named pdf_flat document's stored
full-page OCR conversion (Trinity University 2024-25 draws its text as shapes).
The flag starts no OCR."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

TOOLS_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_ROOT))
sys.path.insert(0, str(WORKER_DIR))

import tier4_extractor  # noqa: E402
import worker  # noqa: E402
from worker import SchemaResolution  # noqa: E402

RESOLUTION = SchemaResolution(
    schema={"schema_version": "2024-25", "fields": []},
    schema_version="2024-25",
    canonical_year="2024-25",
    fallback_used=False,
    fallback_reason=None,
    schema_path=TOOLS_ROOT.parent / "schemas/cds_schema_2024_25.json",
)


class ForceOcrDocumentTests(unittest.TestCase):
    def action(self, document_id: str, source_format: str, named: frozenset[str]) -> str:
        """What --reclean does with a stored full-page OCR conversion."""
        stored = {"markdown": "m", "docling_config": {"name": tier4_extractor.DOCLING_CONFIG_NAME, "force_ocr": True}}
        with (
            patch.object(worker, "FORCE_OCR_DOCUMENT_IDS", named),
            patch.object(worker, "stored_tier4_conversion", return_value=stored),
            patch("tier4_extractor.reclean_from_bytes", side_effect=RuntimeError("recleaned")),
        ):
            return worker._run_tier4(
                MagicMock(), document_id, "example-university", b"%PDF-1.7",
                source_format, RESOLUTION, None, {"sha256": "abc"}, dry_run=True, blank=lambda: False,
            ).action

    def test_only_a_named_flat_pdf_may_reuse_its_full_page_ocr_conversion(self):
        self.assertEqual(self.action("doc-a", "pdf_flat", frozenset({"doc-a"})), "tier4_error: recleaned")
        self.assertTrue(worker.is_reclean_skip(self.action("doc-b", "pdf_flat", frozenset({"doc-a"}))))
        self.assertEqual(self.action("doc-b", "pdf_scanned", frozenset()), "tier4_error: recleaned")

    def run_main(self, *extra: str):
        argv = ["worker.py", "--force-ocr-document-ids", " doc-a, doc-b ,", "--document-ids", "doc-a", *extra]
        with (
            patch.object(sys, "argv", argv),
            patch("sys.stderr"),
            patch("dependency_check.check_environment", side_effect=SystemExit(0)),
            patch.object(worker, "RECLEAN", False),
            patch.object(worker, "FORCE_OCR_DOCUMENT_IDS", frozenset()),
        ):
            with self.assertRaises(SystemExit) as stop:
                worker.main()
            return stop.exception.code, worker.FORCE_OCR_DOCUMENT_IDS

    def test_flag_parses_into_the_named_set(self):
        self.assertEqual(self.run_main("--reclean"), (0, frozenset({"doc-a", "doc-b"})))

    def test_flag_without_reclean_is_refused(self):
        self.assertEqual(self.run_main()[0], 2)


if __name__ == "__main__":
    unittest.main()
