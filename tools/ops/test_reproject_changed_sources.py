"""#712 rollout: which documents are re-projected, resume, and the drop hold."""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from browser_backend import project_browser_data as projection  # noqa: E402
from tools.ops.reproject_changed_sources import candidates, drops, run, split_held, write_school_list  # noqa: E402


def _fetch(table, params):
    if table == "cds_documents":
        return [{"id": i, "school_id": f"s-{i}"} for i in ("fields", "browser", "one-file", "bare")]
    if table == "cds_artifacts":
        rows = [("fields", "a"), ("fields", "b"), ("browser", "a"), ("browser", "b"),
                ("one-file", "a"), ("one-file", "a"), ("bare", "a"), ("bare", "b")]
        return [{"id": str(n), "document_id": d, "sha256": s} for n, (d, s) in enumerate(rows)]
    if table == "school_browser_rows":
        return [{"document_id": "browser"}, {"document_id": "one-file"}]
    return [{"field_id": "C.101"}] if params["document_id"] == "eq.fields" else []


class ReprojectTests(unittest.TestCase):
    def test_only_multi_file_documents_with_a_stored_projection(self):
        self.assertEqual([(d["id"], d["fields"], d["browser_row"]) for d in candidates(_fetch)],
                         [("browser", 0, True), ("fields", 1, False)])

    def test_a_school_with_hand_held_trend_rows_is_left_for_the_owner(self):
        found = [{"id": "a", "school_id": "free"}, {"id": "b", "school_id": "held"}]
        self.assertEqual(split_held(found, {"held"}), (found[:1], found[1:]))

    def test_a_lost_browse_row_or_a_fifth_of_the_fields_is_a_drop(self):
        stored = {"fields": 100, "browser_row": True}
        self.assertFalse(drops(stored, 80, True))
        self.assertTrue(drops(stored, 79, True))
        self.assertTrue(drops(stored, 100, False))

    def test_the_projector_writes_nothing_for_a_held_document(self):
        document = {"document_id": "d", "school_id": "s", "canonical_year": "2025-26"}
        writes: list = []
        with patch.multiple(projection, fetch_artifacts=lambda *a: [], fetch_scorecard=lambda *a: None,
                            build_projection_rows=lambda *a: ([], None),
                            replace_projection_rows=lambda *a: writes.append(a)):
            self.assertIsNone(projection.project_document(None, document, {}, True, hold=lambda rows, row: True))
            self.assertEqual(writes, [])
            projection.project_document(None, document, {}, True, hold=lambda rows, row: False)
            self.assertEqual(len(writes), 1)

    def test_a_stopped_run_resumes_and_held_documents_stay_listed(self):
        found = [{"id": i, "school_id": f"s-{i}"} for i in ("one", "two", "three")]
        seen: list[str] = []

        def project(document, allow_drops):
            seen.append(document["id"])
            return None if document["id"] == "two" else (1, True)

        with tempfile.TemporaryDirectory() as temp:
            state = Path(temp)
            waits = iter([True, False])
            self.assertEqual(run(found, project, state, wait=lambda: next(waits), out=lambda _: None), 2)
            self.assertEqual(seen, ["one"])
            self.assertEqual(run(found, project, state, out=lambda _: None), 1)
            self.assertEqual(seen, ["one", "two", "three"])  # "one" is not repeated
            self.assertEqual((state / "held.tsv").read_text(), "s-two\ttwo\n")
            write_school_list(state)
            self.assertEqual((state / "schools.txt").read_text(), "s-one\ns-three\n")


if __name__ == "__main__":
    unittest.main()
