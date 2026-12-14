"""The sweep window reaches back to the last complete scheduled run (never a manual or half-done one)."""

import unittest
from datetime import datetime, timezone
from unittest import mock

from tools.ops import sweep_window as sw

NOW = datetime(2026, 12, 14, 20, 0, 0, tzinfo=timezone.utc)


def t(day: int, hour: int, minute: int = 0) -> str:
    return f"2026-12-{day:02d}T{hour:02d}:{minute:02d}:00Z"


def run(run_id, started, event="schedule", status="completed"):
    return {"id": run_id, "event": event, "status": status, "run_started_at": started}


def jobs(discover="success", trends="success", insights="failure", pages="failure", conclusion="failure"):
    return [
        {
            "name": "sweep",
            "conclusion": conclusion,
            "steps": [
                {"name": sw.DISCOVER_STEP, "conclusion": discover},
                {"name": sw.TREND_STEP, "conclusion": trends},
                {"name": "Refresh school_insights", "conclusion": insights},
                {"name": "Refresh cached school pages", "conclusion": pages},
            ],
        }
    ]


def window(runs, jobs_by_run, floor=None):
    warnings = []
    hours, reason = sw.compute_window(runs, jobs_by_run.get, NOW, floor, warnings.append)
    return hours, reason, warnings


class ComputeWindowTest(unittest.TestCase):
    def test_late_start_reaches_back_past_26_hours(self) -> None:
        # Last run started 30 h ago: a fixed 26 h window would miss 4 h. 30 + 2 margin.
        hours, _, warnings = window([run(1, t(13, 14))], {1: jobs()})
        self.assertEqual(hours, 32)
        self.assertEqual(warnings, [])

    def test_trend_timeout_or_cancel_is_skipped_and_earlier_run_is_used(self) -> None:
        for bad in ("failure", "cancelled", None):
            hours, _, _ = window([run(2, t(13, 14)), run(1, t(12, 14))], {2: jobs(trends=bad), 1: jobs()})
            self.assertEqual(hours, 56, bad)  # run 1 started 54 h ago, +2

    def test_insight_and_page_failure_do_not_hold_the_watermark_back(self) -> None:
        hours, _, _ = window([run(2, t(13, 14)), run(1, t(12, 14))], {2: jobs(insights="failure", pages="failure"), 1: jobs()})
        self.assertEqual(hours, 32)

    def test_trend_skipped_counts_unless_the_job_was_cancelled(self) -> None:
        for conclusion in ("success", "failure"):
            hours, _, _ = window(
                [run(2, t(13, 14)), run(1, t(12, 14))], {2: jobs(trends="skipped", conclusion=conclusion), 1: jobs()}
            )
            self.assertEqual(hours, 32, conclusion)

    def test_cancelled_job_with_unreached_trend_step_is_not_complete(self) -> None:
        hours, _, _ = window(
            [run(2, t(13, 14)), run(1, t(12, 14))], {2: jobs(trends="skipped", conclusion="cancelled"), 1: jobs()}
        )
        self.assertEqual(hours, 56)

    def test_trend_success_counts_even_if_the_job_was_cancelled(self) -> None:
        hours, _, _ = window([run(1, t(13, 14))], {1: jobs(conclusion="cancelled")})
        self.assertEqual(hours, 32)

    def test_discover_not_success_does_not_count(self) -> None:
        for bad in ("failure", "skipped", "cancelled", None):
            hours, _, _ = window([run(2, t(13, 14)), run(1, t(12, 14))], {2: jobs(discover=bad, trends="skipped"), 1: jobs()})
            self.assertEqual(hours, 56, bad)

    def test_manual_and_unfinished_runs_are_ignored(self) -> None:
        runs = [
            run(3, t(14, 18), event="workflow_dispatch"),
            run(2, t(14, 10), status="in_progress"),
            run(1, t(13, 14)),
        ]
        hours, _, _ = window(runs, {3: jobs(), 2: jobs(), 1: jobs()})
        self.assertEqual(hours, 32)

    def test_only_the_sweep_job_counts(self) -> None:
        other = [{"name": "other", "steps": jobs()[0]["steps"]}]
        hours, _, _ = window([run(2, t(13, 14)), run(1, t(12, 14))], {2: other, 1: jobs()})
        self.assertEqual(hours, 56)

    def test_floor_later_than_watermark_wins_with_no_margin(self) -> None:
        floor = datetime(2026, 12, 14, 12, 0, 0, tzinfo=timezone.utc)
        hours, _, _ = window([run(1, t(12, 14))], {1: jobs()}, floor)
        self.assertEqual(hours, 8)  # exactly 20:00 - 12:00, not 10

    def test_floor_earlier_than_watermark_loses(self) -> None:
        floor = datetime(2026, 12, 1, tzinfo=timezone.utc)
        hours, _, _ = window([run(1, t(13, 14))], {1: jobs()}, floor)
        self.assertEqual(hours, 32)

    def test_no_eligible_run_uses_72_hours_with_warning(self) -> None:
        hours, _, warnings = window([run(1, t(13, 14))], {1: jobs(trends="failure")})
        self.assertEqual(hours, 72)
        self.assertEqual(len(warnings), 1)

    def test_no_eligible_run_uses_the_floor_when_set(self) -> None:
        floor = datetime(2026, 12, 14, 0, 0, 0, tzinfo=timezone.utc)
        hours, _, warnings = window([], {}, floor)
        self.assertEqual(hours, 20)
        self.assertEqual(len(warnings), 1)

    def test_only_the_newest_thirty_runs_are_read(self) -> None:
        runs = [run(i, t(13, 14)) for i in range(1, 31)] + [run(99, t(1, 0))]
        hours, _, warnings = window(runs, {99: jobs()})
        self.assertEqual(hours, 72)
        self.assertEqual(len(warnings), 1)

    def test_clamped_to_336_with_warning(self) -> None:
        hours, _, warnings = window([run(1, "2026-11-25T00:00:00Z")], {1: jobs()})
        self.assertEqual(hours, 336)
        self.assertEqual(len(warnings), 1)

    def test_ceil_rounding_and_minimum_of_one(self) -> None:
        # 2 h margin + 1 h 1 min since start = 3 h 1 min -> 4.
        started = datetime(2026, 12, 14, 18, 59, 0, tzinfo=timezone.utc)
        hours, _, _ = window([run(1, started.strftime("%Y-%m-%dT%H:%M:%SZ"))], {1: jobs()})
        self.assertEqual(hours, 4)
        future = datetime(2026, 12, 15, tzinfo=timezone.utc)
        hours, _, _ = window([run(1, t(14, 19))], {1: jobs()}, future)
        self.assertEqual(hours, 1)


class ChooseTest(unittest.TestCase):
    ENV = {"GITHUB_REPOSITORY": "o/r", "GITHUB_TOKEN": "x"}

    def test_api_error_falls_back_to_72_with_warning(self) -> None:
        warnings = []
        with mock.patch.object(sw, "api_get", side_effect=OSError("boom")):
            hours, _ = sw.choose(NOW, self.ENV, warnings.append)
        self.assertEqual(hours, 72)
        self.assertEqual(len(warnings), 1)

    def test_bad_json_falls_back(self) -> None:
        warnings = []
        with mock.patch.object(sw, "api_get", return_value={"unexpected": 1}):
            hours, _ = sw.choose(NOW, self.ENV, warnings.append)
        self.assertEqual(hours, 72)
        self.assertEqual(len(warnings), 1)

    def test_api_error_uses_a_later_floor(self) -> None:
        env = dict(self.ENV, PAGE_SWEEP_SINCE_FLOOR="2026-12-14T10:00:00Z")
        warnings = []
        with mock.patch.object(sw, "api_get", side_effect=OSError("boom")):
            hours, reason = sw.choose(NOW, env, warnings.append)
        self.assertEqual(hours, 10)
        self.assertIn("floor", reason)
        self.assertIn("the floor", warnings[0])
        self.assertNotIn("72 h", warnings[0])

    def test_parse_time_normalizes_offsets_to_utc(self) -> None:
        parsed = sw.parse_time("2026-12-14T05:00:00-05:00")
        self.assertEqual(parsed.utcoffset().total_seconds(), 0)
        self.assertEqual(parsed.hour, 10)

    def test_bad_floor_is_ignored_with_warning(self) -> None:
        warnings = []
        env = dict(self.ENV, PAGE_SWEEP_SINCE_FLOOR="last tuesday")
        with mock.patch.object(sw, "api_get", side_effect=OSError("boom")):
            hours, _ = sw.choose(NOW, env, warnings.append)
        self.assertEqual(hours, 72)
        self.assertTrue(any("PAGE_SWEEP_SINCE_FLOOR" in w for w in warnings))

    def test_reads_runs_then_jobs_through_the_api(self) -> None:
        def fake(path, token):
            if path.endswith("/jobs?per_page=100"):
                return {"jobs": jobs()}
            self.assertIn("workflows/ops-page-refresh.yml/runs?event=schedule&status=completed", path)
            return {"workflow_runs": [run(7, t(13, 14))]}

        with mock.patch.object(sw, "api_get", side_effect=fake):
            hours, reason = sw.choose(NOW, self.ENV, lambda m: None)
        self.assertEqual(hours, 32)
        self.assertIn("run 7", reason)


class MainTest(unittest.TestCase):
    def test_writes_exactly_one_hours_line_to_github_output(self) -> None:
        import os
        import tempfile

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "out")
            with open(path, "w", encoding="utf-8") as handle:
                handle.write("earlier=1\n")
            env = dict(os.environ, GITHUB_OUTPUT=path)
            with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
                sw, "choose", return_value=(37, "test")
            ), mock.patch("builtins.print"):
                self.assertEqual(sw.main(), 0)
            with open(path, encoding="utf-8") as handle:
                self.assertEqual(handle.read(), "earlier=1\nhours=37\n")


if __name__ == "__main__":
    unittest.main()
