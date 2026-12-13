import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import prd014_validation as prd014  # noqa: E402


class SubmitPercentExpectations(unittest.TestCase):
    def test_ground_truth_submit_shares_are_percents(self) -> None:
        kind = prd014.METRIC_ASSERTIONS["c9_sat_submit_pct"][1]
        self.assertEqual(prd014.METRIC_ASSERTIONS["c9_act_submit_pct"][1], kind)
        self.assertTrue(prd014.assertion_passes("0.01", "1", kind))
        self.assertTrue(prd014.assertion_passes("0.54", "54", kind))
        self.assertFalse(prd014.assertion_passes("1", "1", kind))


if __name__ == "__main__":
    unittest.main()
