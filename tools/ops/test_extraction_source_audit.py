"""#712: the audit lists served extractions of another file, with their pattern."""
from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.ops.extraction_source_audit import audit, summary  # noqa: E402


def _document(doc_id, sha):
    return {"id": doc_id, "school_id": doc_id, "cds_year": "2025-26", "source_sha256": sha}


def _artifact(artifact_id, doc_id, kind, at, sha=None, read=None):
    return {"id": artifact_id, "document_id": doc_id, "kind": kind, "created_at": at, "sha256": sha,
            "producer": "tier4_docling", "source_sha": read, "storage_path": f"{doc_id}/{sha}.pdf"}


def _fetch(documents, artifacts):
    def fetch(table, params):
        if table == "cds_documents":
            return documents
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


if __name__ == "__main__":
    unittest.main()
