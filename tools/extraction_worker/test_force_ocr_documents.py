"""--force-ocr-document-ids: a named pdf_flat document gets full-page OCR, and
no other document does (Trinity University 2024-25 draws its text as shapes)."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

TOOLS_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_ROOT))
sys.path.insert(0, str(WORKER_DIR))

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


class StopAfterConvert(Exception):
    pass


class ForceOcrDocumentTests(unittest.TestCase):
    def force_ocr_used(self, document_id: str, source_format: str, named: frozenset[str]) -> bool:
        seen: dict[str, bool] = {}

        def fake_extract(_pdf_bytes, force_ocr=False, **_kwargs):
            seen["force_ocr"] = force_ocr
            raise StopAfterConvert()

        with (
            patch.object(worker, "FORCE_OCR_DOCUMENT_IDS", named),
            patch.object(worker, "RECLEAN", False),
            patch("tier4_extractor.extract_from_bytes", side_effect=fake_extract),
        ):
            outcome = worker._run_tier4(
                MagicMock(), document_id, "example-university", b"%PDF-1.7",
                source_format, RESOLUTION, None, {"sha256": "abc"}, dry_run=True, blank=lambda: False,
            )
        self.assertIn("tier4_error", outcome.action)
        return seen["force_ocr"]

    def test_named_flat_pdf_is_ocrd(self):
        self.assertTrue(self.force_ocr_used("doc-a", "pdf_flat", frozenset({"doc-a"})))

    def test_other_flat_pdf_is_not_ocrd(self):
        self.assertFalse(self.force_ocr_used("doc-b", "pdf_flat", frozenset({"doc-a"})))

    def test_scanned_pdf_is_still_ocrd_without_a_name(self):
        self.assertTrue(self.force_ocr_used("doc-b", "pdf_scanned", frozenset()))

    def test_flag_parses_into_the_named_set(self):
        argv = ["worker.py", "--force-ocr-document-ids", " doc-a, doc-b ,", "--dry-run", "--limit", "0"]
        with (
            patch.object(sys, "argv", argv),
            patch("dependency_check.check_environment", side_effect=SystemExit(0)),
            patch.object(worker, "FORCE_OCR_DOCUMENT_IDS", frozenset()),
        ):
            with self.assertRaises(SystemExit):
                worker.main()
            self.assertEqual(worker.FORCE_OCR_DOCUMENT_IDS, frozenset({"doc-a", "doc-b"}))


if __name__ == "__main__":
    unittest.main()
