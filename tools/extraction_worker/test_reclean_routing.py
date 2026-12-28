"""--reclean stays on Tier 4: a file that sniffs as another format is skipped,
never routed to Tier 1, Tier 2 or Tier 6, and nothing is written (#574)."""

from __future__ import annotations

import hashlib
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

TOOLS_ROOT = Path(__file__).resolve().parents[1]
WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(TOOLS_ROOT))
sys.path.insert(0, str(WORKER_DIR))

import worker  # noqa: E402
from worker import ExtractionOutcome, SchemaResolution, extract_one, is_reclean_skip  # noqa: E402

RESOLUTION = SchemaResolution(
    schema={"schema_version": "2024-25", "fields": []},
    schema_version="2024-25",
    canonical_year="2024-25",
    fallback_used=False,
    fallback_reason=None,
    schema_path=TOOLS_ROOT.parent / "schemas/cds_schema_2024_25.json",
)


class RecleanRoutingTests(unittest.TestCase):
    def run_extract(self, sniffed: str, *, reclean: bool, mismatch=""):
        data = b"example"
        sha = hashlib.sha256(data).hexdigest()
        doc = {
            "id": "doc-2024-25",
            "school_id": "example-university",
            "cds_year": "2024-25",
            # No year yet: a run that got as far as year detection would write one.
            "detected_year": None,
            "source_format": "pdf_flat",
            "source_sha256": "stale" if mismatch == "row" else sha,
        }
        done = ExtractionOutcome(action="tier_ran (100 fields)", refresh_projection=True)
        with (
            patch.object(worker, "RECLEAN", reclean),
            patch("worker.fetch_latest_source_artifact",
                  return_value={"storage_path": "sources/example.bin", "id": "art-1", "sha256": sha}),
            patch("worker.download_source", return_value=data if mismatch != "bytes" else b"other"),
            patch("worker.select_source_for_extraction",
                  side_effect=lambda _c, _d, art, data: worker.SourceSelectionResult(art, data)),
            patch("worker.detect_year_from_bytes", return_value="2024-25"),
            patch("worker.write_detected_year") as write_year,
            patch("worker.fallback_year_for_unfiled_document", return_value=None),
            patch("worker.canonical_year_for_doc", return_value="2024-25"),
            patch("worker.resolve_schema_for_year", return_value=RESOLUTION),
            patch("worker.resolve_schema_for_form", side_effect=lambda r, *_a: r),
            patch("worker.sniff_format_from_bytes", return_value=sniffed),
            patch("worker.choose_source_format", return_value=(sniffed, sniffed != "pdf_flat")),
            patch("worker.write_source_metadata") as write_metadata,
            patch("worker._run_tier1", return_value=done) as tier1,
            patch("worker._run_tier4", return_value=done) as tier4,
            patch("worker._run_tier6", return_value=done) as tier6,
            patch("worker.run_tier2") as tier2,
            patch("worker.mark_extraction_status") as mark_status,
        ):
            outcome = extract_one(client=MagicMock(), doc=doc, schema_registry={}, dry_run=False, cell_maps={})
        return outcome, doc, dict(tier1=tier1, tier2=tier2, tier4=tier4, tier6=tier6,
                                  write_metadata=write_metadata, mark_status=mark_status, write_year=write_year)

    def test_reclean_skips_a_file_that_is_not_a_pdf(self):
        for sniffed in ("xlsx", "html", "pdf_fillable", "docx"):
            outcome, doc, calls = self.run_extract(sniffed, reclean=True)
            self.assertTrue(is_reclean_skip(outcome.action), (sniffed, outcome.action))
            self.assertIn(sniffed, outcome.action)
            self.assertFalse(outcome.refresh_projection)
            for name, call in calls.items():
                call.assert_not_called()
            self.assertEqual(doc["source_format"], "pdf_flat")

    def test_reclean_of_a_flat_or_scanned_pdf_still_goes_to_tier4(self):
        for sniffed in ("pdf_flat", "pdf_scanned"):
            outcome, _doc, calls = self.run_extract(sniffed, reclean=True)
            calls["tier4"].assert_called_once()
            self.assertEqual(outcome.action, "tier_ran (100 fields)")

    def test_bad_replay_source_fails_before_any_write(self):
        for fmt, mismatch in (("other", ""), ("pdf_flat", "row"), ("pdf_scanned", "bytes")):
            outcome, _, calls = self.run_extract(fmt, reclean=True, mismatch=mismatch)
            self.assertTrue(worker.is_failure_action(outcome.action))
            for call in calls.values():
                call.assert_not_called()

    def test_without_reclean_no_format_reaches_tier4(self):
        for sniffed in ("pdf_flat", "pdf_scanned", "docx"):
            outcome, _doc, calls = self.run_extract(sniffed, reclean=False)
            self.assertEqual(outcome.action, f"unsupported_{sniffed}")
            calls["tier4"].assert_not_called()
            calls["mark_status"].assert_not_called()

    def test_without_reclean_a_workbook_still_goes_to_tier1(self):
        outcome, doc, calls = self.run_extract("xlsx", reclean=False)
        calls["tier1"].assert_called_once()
        self.assertEqual(doc["source_format"], "xlsx")


if __name__ == "__main__":
    unittest.main()
