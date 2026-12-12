"""Offline readers of scorecard_summary skip rows the current release dropped
(PRD 050), and keep rows from before the first load (null release_id).

Run from repo root:
    python -m unittest tools.scorecard.test_retained_readers
"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.scorecard.columns import is_retained  # noqa: E402

OLD = {"release_id": "2026-03-23", "is_current_release": False}
CURRENT = {"release_id": "2026-06-10", "is_current_release": True}
BEFORE_LOAD = {"release_id": None, "is_current_release": False}


class IsRetainedTests(unittest.TestCase):
    def test_only_an_older_release_is_retained(self):
        self.assertTrue(is_retained(OLD))
        for row in (CURRENT, BEFORE_LOAD, {}):
            self.assertFalse(is_retained(row), row)


class ProjectorTests(unittest.TestCase):
    def fetch(self, stamp):
        from tools.browser_backend import project_browser_data as projector

        client = MagicMock()
        query = client.table.return_value.select.return_value.eq.return_value.limit.return_value
        query.execute.return_value.data = [{"ipeds_id": "100001", **stamp}]
        return projector.fetch_scorecard(client, "100001")

    def test_a_retained_row_projects_no_scorecard_values(self):
        self.assertIsNone(self.fetch(OLD))
        for stamp in (CURRENT, BEFORE_LOAD, {}):
            self.assertIsNotNone(self.fetch(stamp), stamp)


class PricingPowerTests(unittest.TestCase):
    def test_index_leaves_retained_rows_out(self):
        from tools.ipeds import build_pricing_power_recipe as builder

        rows = [{"ipeds_id": "100001", **OLD}, {"ipeds_id": "100002", **CURRENT},
                {"ipeds_id": "100003", **BEFORE_LOAD}]
        self.assertEqual(sorted(builder.index_scorecard(rows)), ["100002", "100003"])


class WaitlistTests(unittest.TestCase):
    def test_retained_rows_are_not_joined(self):
        from tools.scorecard import build_waitlist_recipe as builder

        inputs = {"browser": [], "directory": [], "scorecard": [
            {"ipeds_id": "100001", **OLD}, {"ipeds_id": "100002", **CURRENT}]}
        with patch.object(builder, "select_rows", side_effect=KeyboardInterrupt) as select:
            with self.assertRaises(KeyboardInterrupt):
                builder.build_artifact(inputs, generated_at="2026-12-12")
        self.assertEqual(list(select.call_args.args[2]), ["100002"])


class DiscoveryInputTests(unittest.TestCase):
    def test_load_inputs_leaves_retained_rows_out(self):
        from tools.discovery import data_spike

        with tempfile.TemporaryDirectory() as tmp:
            spike = Path(tmp)
            (spike / "directory.json").write_text("[]")
            (spike / "scorecard.json").write_text(json.dumps(
                [{"ipeds_id": "1", **OLD}, {"ipeds_id": "2", **CURRENT}]))
            ontology = spike / "data" / "discovery"
            with patch.object(data_spike, "SPIKE", spike), \
                    patch.object(data_spike.json, "load", side_effect=self.load(ontology)):
                self.assertEqual(list(data_spike.load_inputs()[1]), ["2"])

    @staticmethod
    def load(_):
        real = json.load

        def fake(handle):
            name = Path(handle.name).name
            return real(handle) if name in ("directory.json", "scorecard.json") else {}

        return fake


if __name__ == "__main__":
    unittest.main()
