"""#712: the audit lists served extractions of another file, with their pattern."""
from __future__ import annotations

import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.ops.extraction_source_audit import audit, main, summary  # noqa: E402


def _document(doc_id, sha):
    return {"id": doc_id, "school_id": doc_id, "cds_year": "2025-26", "source_sha256": sha,
            "extraction_status": "extracted", "removed_at": None}


def _artifact(artifact_id, doc_id, kind, at, sha=None, read=None):
    return {"id": artifact_id, "document_id": doc_id, "kind": kind, "created_at": at, "sha256": sha,
            "producer": "tier4_docling", "source_sha": read, "storage_path": f"{doc_id}/{sha}.pdf"}


def _fetch(documents, artifacts, browser_rows=(), trend_rows=()):
    def fetch(table, params):
        if table == "cds_documents":
            return documents
        if table == "school_browser_rows":
            return list(browser_rows)
        if table == "school_trend_years":
            return list(trend_rows)
        if "kind" in params:
            return [a for a in artifacts if f"eq.{a['kind']}" == params["kind"]]
        wanted = params["id"][4:-1].split(",")
        return [a for a in artifacts if a["id"] in wanted]

    return fetch


class AuditTests(unittest.TestCase):
    def test_only_mismatches_are_listed_and_classified(self):
        documents = [_document("ok", "a"), _document("moved", "new"), _document("unhashed", None)]
        artifacts = [
            _artifact("s1", "ok", "source", "2026-01-01T00:00:00+00:00", sha="a"),
            _artifact("c1", "ok", "canonical", "2026-02-01T00:00:00+00:00"),
            _artifact("s2", "moved", "source", "2026-01-01T00:00:00+00:00", sha="old"),
            _artifact("c2", "moved", "canonical", "2026-02-01T00:00:00+00:00"),
            _artifact("s3", "moved", "source", "2026-03-01T00:00:00+00:00", sha="new"),
            _artifact("s4", "unhashed", "source", "2026-01-01T00:00:00+00:00", sha="b"),
            _artifact("c4", "unhashed", "canonical", "2026-02-01T00:00:00+00:00", read="b"),
        ]
        report = audit(_fetch(documents, artifacts))
        found = {m["document_id"]: m for m in report["mismatches"]}
        self.assertEqual(sorted(found), ["moved", "unhashed"])
        self.assertEqual(found["moved"]["patterns"], ["several_files_for_one_year"])
        self.assertEqual(found["moved"]["hash_is"], "inferred")
        self.assertEqual(found["unhashed"]["patterns"], ["document_has_no_hash"])
        self.assertIn("2 of 3", summary(report))

    def test_stored_rows_from_another_file_are_listed_even_when_a_match_exists(self):
        documents = [_document("both", "new"), _document("moved", "new")]
        old = {**_artifact("c1", "both", "canonical", "2026-02-01T00:00:00+00:00", read="old"), "producer": "tier1_xlsx"}
        artifacts = [
            old,
            _artifact("c2", "both", "canonical", "2026-03-01T00:00:00+00:00", read="new"),
            _artifact("c3", "moved", "canonical", "2026-02-01T00:00:00+00:00", read="old"),
        ]
        report = audit(_fetch(
            documents, artifacts,
            browser_rows=[{"document_id": "both", "producer": "tier1_xlsx"}, {"document_id": "moved", "producer": "tier4_docling"}],
            trend_rows=[{"source_document_id": "moved"}, {"source_document_id": "both"}],
        ))
        self.assertEqual([m["document_id"] for m in report["mismatches"]], ["moved"])
        self.assertEqual(sorted((r["kind"], r["document_id"]) for r in report["stale_stored_rows"]),
                         [("browser_row", "both"), ("browser_row", "moved"), ("trend_years", "moved")])

    def test_a_browse_row_made_from_the_newest_read_is_listed_when_only_an_older_one_matches(self):
        # A -> B -> A: the older read of A keeps the document matching; the row is from the newer read of B.
        documents = [_document("back", "a")]
        artifacts = [
            {**_artifact("a1", "back", "canonical", "2026-01-01T00:00:00+00:00", read="a"), "producer_version": "1"},
            {**_artifact("b1", "back", "canonical", "2026-02-01T00:00:00+00:00", read="b"), "producer_version": "2"},
        ]
        row = {"document_id": "back", "producer": "tier4_docling", "producer_version": "2", "schema_version": None}
        report = audit(_fetch(documents, artifacts, browser_rows=[row]))
        self.assertEqual(report["mismatched_documents"], 0)
        self.assertEqual([(r["kind"], r["document_id"]) for r in report["stale_stored_rows"]], [("browser_row", "back")])

    def test_refreshed_documents_still_hidden_are_queued(self):
        pending = {"extraction_status": "extraction_pending"}
        documents = [
            {**_document("flagged", "new"), **pending, "removed_at": "2026-01-01", "data_quality_flag": "wrong_file"},
            {**_document("aged", "new"), **pending},
            {**_document("fresh", "new"), **pending},
        ]
        artifacts = []
        for doc, arrived in (("flagged", "2026-06-01"), ("aged", "2026-06-01"), ("fresh", "2026-06-28")):
            artifacts.append(_artifact(f"c-{doc}", doc, "canonical", "2026-05-01T00:00:00+00:00", read="old"))
            artifacts.append(_artifact(f"s-{doc}", doc, "source", f"{arrived}T00:00:00+00:00", sha="new"))
        report = audit(_fetch(documents, artifacts), now=datetime(2026, 7, 1, tzinfo=timezone.utc))
        self.assertEqual(sorted((w["kind"], w["document_id"]) for w in report["waiting"]),
                         [("aged_pending", "aged"), ("hidden_refreshed", "flagged")])

    def test_a_failure_is_not_reported_as_a_finding(self):
        argv = ["extraction_source_audit.py"]
        with patch.object(sys, "argv", argv), patch.dict("os.environ", {}, clear=True):
            self.assertEqual(main(), 2)


if __name__ == "__main__":
    unittest.main()
