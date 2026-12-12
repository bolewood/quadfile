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
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.scorecard.columns import is_retained  # noqa: E402
from tools.scorecard.postgrest_fake import get_all, project  # noqa: E402

OLD = {"release_id": "2026-03-23", "is_current_release": False}
CURRENT = {"release_id": "2026-06-10", "is_current_release": True}
BEFORE_LOAD = {"release_id": None, "is_current_release": False}


class IsRetainedTests(unittest.TestCase):
    def test_only_an_older_release_is_retained(self):
        self.assertTrue(is_retained(OLD))
        for row in (CURRENT, BEFORE_LOAD, {}):
            self.assertFalse(is_retained(row), row)


class Query:
    """Enough of the supabase-py builder for one read."""

    def __init__(self, rows):
        self.rows, self.columns = rows, "*"

    def table(self, _name):
        return self

    def select(self, columns):
        self.columns = columns
        return self

    def eq(self, *_):
        return self

    def limit(self, _):
        return self

    def execute(self):
        return SimpleNamespace(data=project(self.rows, self.columns))


class ProjectorTests(unittest.TestCase):
    def fetch(self, stamp):
        from tools.browser_backend import project_browser_data as projector

        return projector.fetch_scorecard(Query([{"ipeds_id": "100001", **stamp}]), "100001")

    def test_a_retained_row_projects_no_scorecard_values(self):
        self.assertIsNone(self.fetch(OLD))
        for stamp in (CURRENT, BEFORE_LOAD, {}):
            self.assertIsNotNone(self.fetch(stamp), stamp)


SCORECARD = [{"ipeds_id": "100001", **OLD}, {"ipeds_id": "100002", **CURRENT},
             {"ipeds_id": "100003", **BEFORE_LOAD}]


class PricingPowerTests(unittest.TestCase):
    def test_fetched_rows_leave_retained_schools_out(self):
        from tools.ipeds import build_pricing_power_recipe as builder

        with patch.object(builder, "postgrest_get_all", get_all({"scorecard_summary": SCORECARD})):
            rows = builder.fetch_recipe_inputs("u", "k")["scorecard_rows"]
        self.assertEqual(sorted(builder.index_scorecard(rows)), ["100002", "100003"])


class WaitlistTests(unittest.TestCase):
    def test_fetched_retained_rows_are_not_joined(self):
        from tools.scorecard import build_waitlist_recipe as builder

        with patch.object(builder, "postgrest_get_all", get_all({"scorecard_summary": SCORECARD})):
            inputs = builder.fetch_inputs("u", "k")

        class Joined(Exception):
            pass

        with patch.object(builder, "select_rows", side_effect=Joined) as select:
            with self.assertRaises(Joined):
                builder.build_artifact(inputs, generated_at="2026-12-12")
        self.assertEqual(sorted(select.call_args.args[2]), ["100002", "100003"])


class DiscoveryInputTests(unittest.TestCase):
    def test_load_inputs_leaves_retained_rows_out(self):
        from tools.discovery import data_spike

        with tempfile.TemporaryDirectory() as tmp:
            spike = Path(tmp)
            (spike / "directory.json").write_text("[]")
            (spike / "scorecard.json").write_text(json.dumps(
                [{"ipeds_id": "1", **OLD}, {"ipeds_id": "2", **CURRENT}]))
            with patch.object(data_spike, "SPIKE", spike), \
                    patch.object(data_spike.json, "load", side_effect=self.load()):
                self.assertEqual(list(data_spike.load_inputs()[1]), ["2"])

    @staticmethod
    def load():
        real = json.load

        def fake(handle):
            name = Path(handle.name).name
            return real(handle) if name in ("directory.json", "scorecard.json") else {}

        return fake


if __name__ == "__main__":
    unittest.main()
