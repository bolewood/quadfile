import argparse
import json
import tempfile
import unittest
from pathlib import Path

from tools.ipeds import load_release
from tools.ipeds.revisions import (
    PAGE_SIZE,
    ROW_DIGEST_ALGO,
    RevisionSafetyError,
    TableState,
    diff_digests,
    file_row_digests,
    plan_release,
    plan_table,
    record_evidence,
)

SHA_A, SHA_B, SHA_C = "a" * 64, "b" * 64, "c" * 64
COMMON = {"metadata_sha256": "m" * 64, "release_type": "provisional"}
ROWS = [{"UNITID": "1", "X": "a"}, {"UNITID": "2", "X": "b"}]
FILE = file_row_digests(ROWS)


def obs(seq, source, baseline=None, kind="initial"):
    return {"seq": seq, "id": f"o{seq}", "source_sha256": source, "baseline_source_sha256": baseline,
            "observation_kind": kind, "row_digest_algo": ROW_DIGEST_ALGO}


def plan(state, sha=SHA_B, allow=False, file=FILE):
    return plan_table(state, source_sha256=sha, file=file, allow_source_revision=allow, common=COMMON)


class DigestTests(unittest.TestCase):
    def test_last_row_wins_like_raw_row_dedupe(self):
        d = file_row_digests([{"UNITID": "100", "X": "1"}, {"UNITID": "100.0", "X": "2"}])
        self.assertEqual(d.multi_row_unitids, 1)
        self.assertEqual(d.digests, file_row_digests([{"UNITID": "100.0", "X": "2"}]).digests)

    def test_rows_without_unitid_are_counted(self):
        self.assertEqual(file_row_digests([{"UNITID": "", "X": "1"}]).rows_without_unitid, 1)

    def test_diff_counts(self):
        diff = diff_digests({"1": "a", "2": "b", "3": "c"}, {"1": "a", "2": "z", "4": "d"})
        self.assertEqual((diff["added"], diff["removed"], diff["changed"], diff["unchanged"]), (1, 1, 1, 1))


class PlanTests(unittest.TestCase):
    def test_no_empty_or_ambiguous_sources(self):
        for rows in ([], ROWS + ROWS):
            self.assertEqual(plan(TableState("HD2024"), file=file_row_digests(rows)).status, "blocked")

    def test_metadata_only_row_is_initial_not_loaded(self):
        # ipeds_tables row with NULL sha and no raw rows is unloaded.
        p = plan(TableState("HD2024", committed_sha=None, raw_row_count=0))
        self.assertEqual((p.status, p.kind), ("ok", "initial"))
        self.assertIsNone(p.evidence["baseline_source_sha256"])

    def test_populated_blank_sha_requires_exact_live_match(self):
        state = TableState("HD2024", raw_row_count=2)
        self.assertEqual(plan(state).status, "blocked")  # no live digests, no bypass
        state.live_digests = dict(FILE.digests)
        p = plan(state)
        self.assertEqual((p.status, p.kind), ("ok", "legacy_verified"))
        state.live_digests = {**FILE.digests, "2": "different"}
        p = plan(state, allow=True)  # --allow-source-revision is not a legacy bypass
        self.assertEqual(p.status, "blocked")
        self.assertEqual(p.live_comparison["changed"], 1)

    def test_blocked_revision_report_carries_deltas(self):
        state = TableState("HD2024", committed_sha=SHA_A, raw_row_count=2,
                           observations=[obs(1, SHA_A)], baseline_digests={**FILE.digests, "1": "old", "9": "x"})
        p = plan(state)
        self.assertEqual(p.status, "blocked")
        self.assertIn("--allow-source-revision", p.reason)
        self.assertEqual((p.change_summary["changed"], p.change_summary["removed"]), (1, 1))
        ok = plan(state, allow=True)
        self.assertEqual((ok.status, ok.kind, ok.baseline_source_sha256), ("ok", "revised", SHA_A))

    def test_revision_of_pre_tracking_sha_needs_live_baseline(self):
        state = TableState("HD2024", committed_sha=SHA_A, raw_row_count=2)
        self.assertEqual(plan(state, allow=True).status, "blocked")
        state.live_digests = {"1": "old"}
        p = plan(state, allow=True)
        self.assertEqual((p.status, p.change_summary["added"]), ("ok", 1))

    def test_interrupted_initial_retries_same_file_only(self):
        # evidence written, commit marker never set, raw rows partial.
        state = TableState("HD2024", raw_row_count=1, observations=[obs(1, SHA_B)])
        p = plan(state)
        self.assertEqual((p.status, p.retry), ("ok", True))
        self.assertEqual(plan(state, sha=SHA_C).status, "blocked")
        # No raw rows written yet: a different file is a clean initial load.
        state.raw_row_count = 0
        self.assertEqual(plan(state, sha=SHA_C).status, "ok")

    def test_interrupted_revision_retries_same_file_with_flag(self):
        state = TableState("HD2024", committed_sha=SHA_A, raw_row_count=2,
                           observations=[obs(1, SHA_A), obs(2, SHA_B, SHA_A, "revised")])
        self.assertEqual(plan(state).status, "blocked")
        p = plan(state, allow=True)
        self.assertEqual((p.status, p.retry), ("ok", True))
        self.assertEqual(plan(state, sha=SHA_A, allow=True).status, "blocked")
        self.assertEqual(plan(state, sha=SHA_C, allow=True).status, "blocked")

    def test_latest_uses_seq_not_timestamps(self):
        state = TableState("HD2024", committed_sha=SHA_B, raw_row_count=2,
                           observations=[obs(1, SHA_A), obs(2, SHA_B, SHA_A, "revised")])
        self.assertEqual(plan(state, sha=SHA_B).kind, "unchanged")

    def test_rollback_and_drift_fail_closed(self):
        state = TableState("HD2024", committed_sha=SHA_C, raw_row_count=2, baseline_digests={},
                           observations=[obs(1, SHA_A), obs(2, SHA_C, SHA_A, "revised")])
        self.assertIn("rollback", plan(state, sha=SHA_A, allow=True).reason)
        drift = TableState("HD2024", committed_sha=SHA_A, raw_row_count=2,
                           observations=[obs(1, SHA_C, SHA_B, "revised")])
        self.assertIn("disagrees", plan(drift, allow=True).reason)

    def test_missing_unitid_and_case_ambiguity_fail_closed(self):
        bad = file_row_digests(ROWS + [{"UNITID": "", "X": "z"}])
        self.assertEqual(plan(TableState("HD2024"), file=bad).status, "blocked")
        self.assertEqual(plan(TableState("HD2024", ambiguous="2 rows")).status, "blocked")

    def test_record_evidence_refuses_blocked_plans(self):
        p = plan(TableState("HD2024", raw_row_count=2))
        with self.assertRaises(RevisionSafetyError):
            record_evidence(FakeClient({}), [p], release_id="r1")


class FakeQuery:
    def __init__(self, client, table):
        self.client, self.table = client, table
        self.filters, self.op, self.payload, self.kwargs, self.window, self.want_count = [], "select", None, {}, None, False

    def select(self, *_, count=None):
        self.want_count = count == "exact"
        return self

    def eq(self, col, val):
        self.filters.append(lambda r: r.get(col) == val)
        return self

    def in_(self, col, vals):
        self.filters.append(lambda r: r.get(col) in vals)
        return self

    def order(self, *_, **__):
        return self

    def limit(self, n):
        self.window = (0, n - 1)
        return self

    def range(self, start, end):
        self.window = (start, end)
        return self

    def upsert(self, payload, **kwargs):
        self.op, self.payload, self.kwargs = "upsert", payload, kwargs
        return self

    def execute(self):
        self.client.calls.append((self.table, self.op, self.payload, self.kwargs))
        rows = [r for r in self.client.data.get(self.table, []) if all(f(r) for f in self.filters)]
        page = rows[self.window[0]:self.window[1] + 1] if self.window else rows
        return type("R", (), {"data": page, "count": len(rows) if self.want_count else None})()


class FakeClient:
    def __init__(self, data):
        self.data, self.calls = data, []

    def table(self, name):
        return FakeQuery(self, name)

    def writes(self):
        return [c for c in self.calls if c[1] != "select"]


class ReleasePlanTests(unittest.TestCase):
    def test_lowercase_inputs_and_paginated_history(self):
        # names normalized; >1000 evidence rows still seen.
        history = [{**obs(i, f"{i:012x}".ljust(64, "0"), None), "release_id": "r1", "table_name": "HD2024"}
                   for i in range(1, PAGE_SIZE + 3)]
        client = FakeClient({
            "ipeds_tables": [{"release_id": "r1", "table_name": "HD2024", "source_sha256": None}],
            "ipeds_raw_rows": [{"release_id": "r1", "table_name": "HD2024", "unitid": 1, "row_data": ROWS[0]}],
            "ipeds_source_revisions": history,
        })
        plans = plan_release(client, release_id="r1", table_sources={"hd2024": {"sha256": SHA_B}},
                             rows_by_table={"hd2024": ROWS}, common=COMMON,
                             allow_source_revision=False, compare_live=False)
        self.assertEqual(plans[0].table_name, "HD2024")
        self.assertEqual(plans[0].status, "blocked")  # latest (seq 1002) is an interrupted other file
        self.assertIn(f"{PAGE_SIZE + 2:012x}", plans[0].reason)
        self.assertEqual(client.writes(), [])

    def test_compare_live_dry_run_is_read_only_and_reports_deltas(self):
        client = FakeClient({
            "ipeds_tables": [{"release_id": "r1", "table_name": "HD2024", "source_sha256": SHA_A}],
            "ipeds_raw_rows": [{"release_id": "r1", "table_name": "HD2024", "unitid": 1,
                                "row_data": {"UNITID": "1", "X": "old"}}],
        })
        args = argparse.Namespace(collection_year="2024-25", release_type="provisional",
                                  allow_source_revision=False, compare_live=True)
        with tempfile.TemporaryDirectory() as tmp:
            args.out_dir = Path(tmp)
            with self.assertRaises(RevisionSafetyError):
                load_release.plan_and_report_revisions(
                    args, client, existing_release_id="r1", rows_by_table={"HD2024": ROWS},
                    table_sources={"HD2024": {"sha256": SHA_B}}, metadata_sha256="m" * 64)
            report = json.loads((Path(tmp) / "ipeds-2024-25-provisional-changes.json").read_text())
        table = report["tables"]["HD2024"]
        self.assertTrue(report["blocked"])
        self.assertEqual((table["live_comparison"]["changed"], table["live_comparison"]["added"]), (1, 1))
        self.assertEqual(client.writes(), [])

    def test_changed_sources_cannot_commit_only_one_display_group(self):
        client = FakeClient({"ipeds_tables": [
            {"release_id": "r1", "table_name": "HD2024", "source_sha256": SHA_A}]})
        with tempfile.TemporaryDirectory() as tmp:
            args = argparse.Namespace(collection_year="2024-25", release_type="provisional",
                                      out_dir=Path(tmp), display_groups=["Costs"],
                                      allow_source_revision=True)
            with self.assertRaisesRegex(RevisionSafetyError, "omit --display-groups"):
                load_release.plan_and_report_revisions(
                    args, client, existing_release_id="r1", rows_by_table={"HD2024": ROWS},
                    table_sources={"HD2024": {"sha256": SHA_B}}, metadata_sha256=SHA_A)
        self.assertEqual(client.writes(), [])

    def test_bad_metadata_never_loads(self):
        for name, sha in [("Hd2024", None), ("HD2024", "malformed")]:
            client = FakeClient({"ipeds_tables": [
                {"release_id": "r1", "table_name": name, "source_sha256": sha}]})
            plans = plan_release(client, release_id="r1", table_sources={"HD2024": {"sha256": SHA_B}},
                                 rows_by_table={"HD2024": ROWS}, common=COMMON,
                                 allow_source_revision=True, compare_live=False)
            self.assertEqual(plans[0].status, "blocked")

    def test_evidence_upsert_ignores_duplicates_for_retry(self):
        client = FakeClient({})
        plans = plan_release(client, release_id=None, table_sources={"HD2024": {"sha256": SHA_B}},
                             rows_by_table={"HD2024": ROWS}, common=COMMON,
                             allow_source_revision=False, compare_live=False)
        record_evidence(client, plans, release_id="r9")
        (table, op, payload, kwargs), = client.writes()
        self.assertEqual((table, payload["release_id"], kwargs["ignore_duplicates"]),
                         ("ipeds_source_revisions", "r9", True))
        self.assertEqual(kwargs["on_conflict"], "release_id,table_name,source_sha256,baseline_key")

    def test_table_commit_columns_split_out(self):
        meta, commit = load_release.split_table_commit_payloads([
            {"release_id": "r", "table_name": "HD2024", "table_title": "t",
             "row_count": 2, "source_sha256": SHA_B, "loaded_at": "now"}])
        self.assertNotIn("source_sha256", meta[0])
        self.assertNotIn("row_count", meta[0])
        self.assertEqual(set(commit[0]), {"release_id", "table_name", "row_count", "source_sha256", "loaded_at"})


if __name__ == "__main__":
    unittest.main()
