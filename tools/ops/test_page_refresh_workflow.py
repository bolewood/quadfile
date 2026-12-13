"""The daily refresh must not regenerate summary paragraphs while PAUSE_INSIGHTS is set."""

import re
import unittest
from pathlib import Path

WORKFLOW = Path(__file__).resolve().parents[2] / ".github" / "workflows" / "ops-page-refresh.yml"


def step_block(text: str, name: str) -> str:
    match = re.search(rf"^      - name: {re.escape(name)}\n(.*?)(?=^      - name: |\Z)", text, re.M | re.S)
    if not match:
        raise AssertionError(f"step {name!r} not found")
    # Comments above the next step belong to it, not to this one.
    return "\n".join(line for line in match.group(1).splitlines() if not line.lstrip().startswith("#"))


class PauseInsightsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.text = WORKFLOW.read_text(encoding="utf-8")

    def test_insight_step_is_gated_by_the_pause_variable(self) -> None:
        block = step_block(self.text, "Refresh school_insights")
        condition = re.search(r"^        if: \$\{\{(.*)\}\}$", block, re.M).group(1)
        self.assertIn("vars.PAUSE_INSIGHTS != 'true'", condition)
        # Joined with && so the pause wins over every other condition.
        self.assertNotIn("||", condition)

    def test_a_paused_run_says_so(self) -> None:
        block = step_block(self.text, "Summary regeneration paused")
        self.assertIn("vars.PAUSE_INSIGHTS == 'true'", block)

    def test_trends_and_pages_do_not_read_the_pause(self) -> None:
        for name in ("Refresh school_trend_years", "Refresh cached school pages", "Refresh every school page"):
            self.assertNotIn("PAUSE_INSIGHTS", step_block(self.text, name), name)


if __name__ == "__main__":
    unittest.main()
