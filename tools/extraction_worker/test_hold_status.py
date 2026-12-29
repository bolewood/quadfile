"""A held result marks the document extracted only when the served extraction read the same file (#368, #425).

Mary Washington 2023-24 (2026-11-25): the archiver moved the document to a new workbook, Tier 1 read it, the
field-collapse guard held the 8-field result against the 733-field Tier 2 read of the April PDF, and the worker
marked the document extracted. Nothing had read the workbook.
"""

from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest import mock

import worker
from test_tier4_reclean import _Client

PDF_SHA = "p" * 64
XLSX_SHA = "x" * 64


def _source(sha, created_at):
    return {"id": f"src-{sha[0]}-{created_at}", "document_id": "doc", "kind": "source", "producer": "archiver",
            "sha256": sha, "created_at": created_at, "notes": {}}


def _canonical_row(created_at, source_sha=None):
    notes = {"stats": {"schema_fields_populated": 733}}
    if source_sha:
        notes["source_sha256"] = source_sha
    return {"id": "c1", "document_id": "doc", "kind": "canonical", "producer": "tier2_acroform",
            "producer_version": "0.2.0", "schema_version": "2023-24", "created_at": created_at, "notes": notes}


MARY_WASHINGTON = [
    _source(PDF_SHA, "2026-04-15T05:44:18+00:00"),
    _canonical_row("2026-04-17T17:29:27+00:00"),          # records no file: attributed to the PDF
    _source(XLSX_SHA, "2026-11-24T23:45:45+00:00"),
]


def _status_writes(client):
    return [w[2] for w in client.writes if w[0] == "cds_documents" and w[1] == "update" and "extraction_status" in w[2]]


class MarkStatusAfterHold(unittest.TestCase):
    def test_held_read_of_a_file_nothing_extracted_leaves_the_status(self):
        client = _Client(MARY_WASHINGTON)
        worker.mark_status_after_hold(client, "doc", {"source_sha256": XLSX_SHA})
        self.assertEqual(_status_writes(client), [])

    def test_held_reextraction_of_the_served_file_marks_extracted(self):
        client = _Client(MARY_WASHINGTON)
        worker.mark_status_after_hold(client, "doc", {"source_sha256": PDF_SHA})
        self.assertEqual(_status_writes(client), [{"extraction_status": "extracted"}])

    def test_a_recorded_hash_is_used_before_attribution(self):
        rows = [_source(PDF_SHA, "2026-04-15T00:00:00+00:00"), _source(XLSX_SHA, "2026-04-16T00:00:00+00:00"),
                _canonical_row("2026-04-17T00:00:00+00:00", source_sha=PDF_SHA)]
        client = _Client(rows)
        worker.mark_status_after_hold(client, "doc", {"source_sha256": XLSX_SHA})
        self.assertEqual(_status_writes(client), [])


class Tier1HoldPath(unittest.TestCase):
    RESOLUTION = SimpleNamespace(schema={}, schema_version="2023-24", canonical_year="2023-24",
                                 fallback_used=False, fallback_reason=None)

    def run_tier1(self, rows, source_sha):
        client = _Client(rows)
        result = {"producer": "tier1_xlsx", "producer_version": "0.2.1", "stats": {"schema_fields_populated": 8},
                  "values": {f"C.{100 + i}": {"value": "1"} for i in range(8)}}
        held = "tier1_field_regression (8 < 733 fields, under half of the extraction being served; that extraction is kept)"
        # With a template map: without one, a read this small is unsupported before any guard (#622).
        with mock.patch.object(worker, "tier1_extract", return_value=result), \
                mock.patch.object(worker, "artifact_already_extracted", return_value=False), \
                mock.patch.object(worker, "field_collapse_action", return_value=held):
            outcome = worker._run_tier1(client, "doc", "umw", b"PK", "xlsx", self.RESOLUTION, {"C.101": ("CDS-C", "C10")},
                                        {"sha256": source_sha, "storage_path": "umw/2023-24/x.xlsx"}, dry_run=False)
        return outcome, client

    def test_mary_washington_shape_stays_pending(self):
        outcome, client = self.run_tier1(MARY_WASHINGTON, XLSX_SHA)
        self.assertTrue(outcome.action.startswith("tier1_field_regression"))
        self.assertEqual(_status_writes(client), [])
        self.assertEqual([w for w in client.writes if w[1] == "insert"], [])

    def test_held_reextraction_of_the_same_workbook_marks_extracted(self):
        rows = [_source(XLSX_SHA, "2026-04-15T00:00:00+00:00"), _canonical_row("2026-04-17T00:00:00+00:00", XLSX_SHA)]
        outcome, client = self.run_tier1(rows, XLSX_SHA)
        self.assertEqual(_status_writes(client), [{"extraction_status": "extracted"}])



class Tier4HoldPath(unittest.TestCase):
    RESOLUTION = SimpleNamespace(schema_version="2023-24", fallback_used=False, fallback_reason=None,
                                 canonical_year="2023-24", schema_path=None)

    def run_tier4(self, rows, source_sha, held_by):
        import tier4_extractor
        client = _Client(rows)
        new = {"producer": "tier4_docling", "producer_version": "9.9.9", "schema_version": "2023-24",
               "schema_fallback_used": False, "stats": {"schema_fields_populated": 40, "page_count": 30},
               "values": {f"C.{100 + i}": {"value": "1"} for i in range(40)}, "markdown": "m"}
        held = "tier4_field_regression (40 < 733 fields; kept)"
        guards = {name: mock.Mock(return_value=None) for name in (
            "field_collapse_action", "field_regression_action", "headline_regression_action", "table_regression_action")}
        guards[held_by] = mock.Mock(return_value=held)
        with mock.patch.multiple(worker, artifact_already_extracted=mock.Mock(return_value=False),
                                 extraction_quality_flag=mock.Mock(return_value=None),
                                 previous_canonical=mock.Mock(return_value=None), **guards), \
                mock.patch.object(worker, "stored_tier4_conversion", return_value={}), \
                mock.patch.object(worker, "reclean_blocker", return_value=None), \
                mock.patch.object(tier4_extractor, "reclean_from_bytes", return_value=new):
            outcome = worker._run_tier4(client, "doc", "umw", b"%PDF", "pdf_flat", self.RESOLUTION, None,
                                        {"sha256": source_sha, "storage_path": "umw/2023-24/a.pdf"}, dry_run=False, blank=lambda: False)
        return outcome, client

    def test_both_tier4_hold_paths_leave_a_new_file_pending(self):
        rows = [_source(PDF_SHA, "2026-04-15T05:44:18+00:00"), _canonical_row("2026-04-17T17:29:27+00:00"),
                _source(XLSX_SHA, "2026-11-24T23:45:45+00:00")]
        for held_by in ("field_collapse_action", "headline_regression_action"):
            with self.subTest(held_by=held_by):
                outcome, client = self.run_tier4(rows, XLSX_SHA, held_by)
                self.assertIn("field_regression", outcome.action)
                self.assertEqual(_status_writes(client), [])

    def test_a_held_tier4_reread_of_the_served_file_is_extracted_without_a_format_change(self):
        rows = [_source(PDF_SHA, "2026-04-15T05:44:18+00:00"), _canonical_row("2026-04-17T17:29:27+00:00", PDF_SHA)]
        outcome, client = self.run_tier4(rows, PDF_SHA, "field_collapse_action")
        self.assertEqual(_status_writes(client), [{"extraction_status": "extracted"}])

if __name__ == "__main__":
    unittest.main()
