"""Workflow guards: summaries need ENABLE_INSIGHTS == 'true' (fail closed); the sweep window stays wired."""

import unittest
from pathlib import Path

import yaml

from tools.ops import sweep_window

WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ops-page-refresh.yml"
GATE = "vars.ENABLE_INSIGHTS == 'true'"


def steps() -> list:
    doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
    return [step for job in doc["jobs"].values() for step in job["steps"]]


def by_name(name: str) -> dict:
    found = [s for s in steps() if s.get("name") == name]
    if len(found) != 1:
        raise AssertionError(f"expected one step named {name!r}, found {len(found)}")
    return found[0]


def top_level_and_terms(condition: str) -> list:
    """Split a ${{ }} expression on && outside parentheses."""
    body = condition.strip()
    if body.startswith("${{") and body.endswith("}}"):
        body = body[3:-2]
    terms, depth, current = [], 0, ""
    i = 0
    while i < len(body):
        ch = body[i]
        depth += ch == "("
        depth -= ch == ")"
        if depth == 0 and body.startswith("&&", i):
            terms.append(current.strip())
            current, i = "", i + 2
            continue
        current += ch
        i += 1
    terms.append(current.strip())
    return terms


class EnableInsightsGateTest(unittest.TestCase):
    def test_insight_step_requires_the_opt_in(self) -> None:
        condition = by_name("Refresh school_insights")["if"]
        # A top-level && term, so it cannot be bypassed by any other input.
        self.assertIn(GATE, top_level_and_terms(condition))
        self.assertNotIn("||", condition)

    def test_unset_variable_keeps_it_paused(self) -> None:
        # GitHub evaluates an unset variable to ''. Only an equality test
        # against 'true' is closed by default; a != 'false' style check is not.
        condition = by_name("Refresh school_insights")["if"]
        self.assertNotIn("ENABLE_INSIGHTS !=", condition)

    def test_no_other_step_runs_the_insight_tool_ungated(self) -> None:
        for step in steps():
            if "run_insights" in str(step.get("run", "")):
                self.assertIn(GATE, top_level_and_terms(step.get("if", "")), step.get("name"))

    def test_a_paused_run_says_so_only_when_paragraphs_were_due(self) -> None:
        terms = top_level_and_terms(by_name("Summary regeneration paused")["if"])
        self.assertIn("vars.ENABLE_INSIGHTS != 'true'", terms)
        self.assertIn("steps.discover.outputs.has_cds_changes == 'true'", terms)

    def test_trends_and_pages_do_not_read_the_gate(self) -> None:
        for name in ("Refresh school_trend_years", "Refresh cached school pages", "Refresh every school page"):
            step = by_name(name)
            self.assertNotIn("ENABLE_INSIGHTS", str(step.get("if", "")) + str(step.get("env", "")), name)


class SweepWindowWiringTest(unittest.TestCase):
    def test_script_step_names_exist_exactly_once(self) -> None:
        # Renaming either step would make sweep_window.py find no complete run
        # (72 h fallback every day).
        for name in (sweep_window.DISCOVER_STEP, sweep_window.TREND_STEP):
            by_name(name)
        self.assertEqual(by_name(sweep_window.DISCOVER_STEP)["id"], "discover")
        self.assertEqual(by_name(sweep_window.TREND_STEP)["id"], "trends")

    def test_job_name_matches_the_script(self) -> None:
        doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.assertIn(sweep_window.JOB_NAME, doc["jobs"])
        self.assertIn(sweep_window.WORKFLOW_FILE, str(WORKFLOW))

    def test_token_can_read_actions(self) -> None:
        doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        self.assertEqual(doc["permissions"].get("actions"), "read")
        self.assertEqual(doc["permissions"].get("contents"), "read")

    def test_window_step_runs_the_script_for_schedule_and_auto_only(self) -> None:
        step = by_name("Choose the lookback window")
        self.assertEqual(step["id"], "window")
        self.assertIn("tools/ops/sweep_window.py", step["run"])
        self.assertIn("inputs.all_pages != true", step["if"])
        self.assertIn("inputs.hours == 'auto'", step["if"])
        self.assertIn("inputs.hours == ''", step["if"])
        self.assertIn("vars.PAGE_SWEEP_SINCE_FLOOR", str(step["env"]))

    def test_discover_and_revalidate_read_the_same_hours(self) -> None:
        # A different window in the two steps would rebuild trends for one set
        # of schools and refresh pages for another.
        discover = by_name("Find schools whose CDS data changed")["env"]["SWEEP_HOURS"]
        revalidate = by_name("Refresh cached school pages")["env"]["SWEEP_HOURS"]
        self.assertEqual(revalidate, discover)
        # window output, else a numeric manual input, else 72: never empty.
        self.assertTrue(discover.startswith("${{ steps.window.outputs.hours ||"), discover)
        self.assertTrue(discover.endswith("|| '72' }}"), discover)
        self.assertIn("inputs.hours != 'auto'", discover)
        self.assertIs(by_name("Choose the lookback window").get("continue-on-error"), True)
        self.assertIn('--changed-since-hours "${SWEEP_HOURS}"', by_name("Find schools whose CDS data changed")["run"])

    def test_revalidate_widens_the_window_by_3_h_through_the_environment(self) -> None:
        run = by_name("Refresh cached school pages")["run"]
        self.assertIn("float(os.environ['SWEEP_HOURS']) + 3", run)
        self.assertIn("min(336,", run)
        self.assertIn('--changed-since-hours "${REVALIDATE_HOURS}"', run)
        self.assertNotIn('--changed-since-hours "${SWEEP_HOURS}"', run)
        self.assertNotIn("${SWEEP_HOURS}", run)  # never interpolated into code

    def test_a_failed_window_step_is_reported(self) -> None:
        step = by_name("Find schools whose CDS data changed")
        self.assertEqual(step["env"]["WINDOW_OUTCOME"], "${{ steps.window.outcome }}")
        self.assertIn('"${WINDOW_OUTCOME}" = "failure"', step["run"])
        self.assertIn("::warning::the window step failed", step["run"])

    def test_window_step_has_its_token(self) -> None:
        self.assertEqual(by_name("Choose the lookback window")["env"]["GITHUB_TOKEN"], "${{ github.token }}")

    def test_job_name_is_default_or_matches_the_script(self) -> None:
        job = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["sweep"]
        self.assertIn(job.get("name", sweep_window.JOB_NAME), (sweep_window.JOB_NAME,))

    def test_trend_step_directly_follows_discover(self) -> None:
        # A step between them could fail and leave trends skipped in a job that
        # was not cancelled, which the script would count as complete.
        names = [s.get("name") for s in steps()]
        self.assertEqual(names.index(sweep_window.TREND_STEP), names.index(sweep_window.DISCOVER_STEP) + 1)

    def test_hours_input_defaults_to_auto(self) -> None:
        doc = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))
        # PyYAML reads the bare key `on` as True.
        inputs = (doc.get("on") or doc[True])["workflow_dispatch"]["inputs"]
        self.assertEqual(inputs["hours"]["default"], "auto")

    def test_trend_budget_fits_a_backlog_and_the_job_outlasts_it(self) -> None:
        trend = by_name(sweep_window.TREND_STEP)["timeout-minutes"]
        job = yaml.safe_load(WORKFLOW.read_text(encoding="utf-8"))["jobs"]["sweep"]["timeout-minutes"]
        self.assertGreaterEqual(trend, 150)
        self.assertGreater(job, trend + 20)

    def test_big_backlog_warning_prints_a_count_only(self) -> None:
        run = by_name("Find schools whose CDS data changed")["run"]
        self.assertIn("-gt 90", run)
        self.assertIn("::warning::${changed} schools changed", run)


if __name__ == "__main__":
    unittest.main()
