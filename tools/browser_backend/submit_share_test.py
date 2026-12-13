"""#736: the shared submit-share cases (the TypeScript copy runs them too) and each Python consumer."""

from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path
from unittest import mock

from tools.browser_backend import project_browser_data as projection
from tools.browser_backend.project_browser_data import build_projection_rows, load_schema_definitions
from tools.browser_backend.project_browser_data_test import artifact, defs, doc
from tools.browser_backend.submit_share import submit_share

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "ops"))
import cds_ipeds_crosscheck as crosscheck  # noqa: E402

CASES = json.loads((Path(__file__).with_name("fixtures") / "submit_share_cases.json").read_text())["cases"]


def project(values, producer="tier4_docling"):
    fields, browser = build_projection_rows(
        doc(), [artifact(producer=producer, values={k: {"value": v} for k, v in values.items()})], defs()
    )
    return {row["field_id"]: row for row in fields}, browser


class SharedCaseTests(unittest.TestCase):
    def test_shared_cases(self):
        for case in CASES:
            with self.subTest(case["name"]):
                share = submit_share(case["raw"], case["count"], case["enrolled"], case["producer"])
                if case["percent"] is None:
                    self.assertIsNone(share)
                else:
                    self.assertIsNotNone(share)
                    self.assertAlmostEqual(float(share) * 100, case["percent"], places=9)


class ProjectionTests(unittest.TestCase):
    # Ball State 2024-25: "1" and 37 ACT submitters in a class of 3,686.
    def test_bare_one_the_counts_read_as_one_percent(self):
        # AcroForm: without the count it would be withheld, so 1% comes from the count.
        fields, browser = project({"C.118": "3686", "C.902": "1", "C.904": "37"}, "tier2_acroform")
        self.assertEqual(browser["enrolled_first_year"], 3686)
        self.assertEqual(fields["C.902"]["value_num"], "0.01")
        self.assertEqual(fields["C.902"]["value_status"], "reported")
        self.assertEqual(browser["act_submit_rate"], "0.01")

    def test_unsettled_bare_one_is_withheld_from_both_tables(self):
        fields, browser = project({"C.118": "3686", "C.901": "1", "C.902": "43.3"}, "tier2_acroform")
        self.assertIsNone(fields["C.901"]["value_num"])
        self.assertEqual(fields["C.901"]["value_status"], "parse_error")
        self.assertEqual(fields["C.901"]["value_text"], "1")
        self.assertIsNone(browser["sat_submit_rate"])
        self.assertEqual(browser["act_submit_rate"], "0.433")

    def test_unsettled_bare_one_from_a_text_reader_is_one_percent(self):
        fields, browser = project({"C.118": "3686", "C.901": "1"})
        self.assertEqual(fields["C.901"]["value_num"], "0.01")
        self.assertEqual(browser["sat_submit_rate"], "0.01")

    def test_a_cell_the_generic_parser_rejects_is_settled_by_the_shared_rule(self):
        fields, browser = project({"C.118": "322", "C.901": "7% First-Time,", "C.902": "7."})
        self.assertEqual((fields["C.901"]["value_num"], fields["C.901"]["value_status"]), ("0.07", "reported"))
        self.assertEqual((fields["C.902"]["value_num"], fields["C.902"]["value_status"]), ("0.07", "reported"))
        self.assertEqual((browser["sat_submit_rate"], browser["act_submit_rate"]), ("0.07", "0.07"))

    def test_a_cell_neither_parser_reads_stays_a_parse_error(self):
        fields, browser = project({"C.118": "322", "C.901": "155"})
        self.assertEqual((fields["C.901"]["value_num"], fields["C.901"]["value_status"]), (None, "parse_error"))
        self.assertIsNone(browser["sat_submit_rate"])

    def test_a_share_a_sanity_rule_rejected_is_not_revived(self):
        # No rule flags a share today; this holds the guard for the one that does.
        with mock.patch.object(projection._sanity, "implausible_fields", return_value={"C.901": "test_rule"}):
            fields, browser = project({"C.118": "322", "C.901": "43"})
        self.assertEqual((fields["C.901"]["value_num"], fields["C.901"]["value_status"]), (None, "parse_error"))
        self.assertIsNone(browser["sat_submit_rate"])

    def test_a_class_that_fails_the_funnel_check_settles_nothing(self):
        # Enrolled above admitted is withheld from the browser row, so it cannot be the divisor.
        fields, browser = project({"C.117": "100", "C.118": "3686", "C.902": "1", "C.904": "37"})
        self.assertIsNone(browser["enrolled_first_year"])
        self.assertEqual(browser["act_submit_rate"], "0.01")  # unsettled, so the text reader's 1%
        _fields, acroform = project({"C.117": "100", "C.118": "3686", "C.902": "1", "C.904": "37"}, "tier2_acroform")
        self.assertIsNone(acroform["act_submit_rate"])


class CrosscheckTests(unittest.TestCase):
    def values(self, cells, producer="tier2_acroform"):
        notes = {"schema_version": "2025-26", "values": {k: {"value": v} for k, v in cells.items()}}
        out, _schema = crosscheck.artifact_values(notes, producer, 2025, load_schema_definitions())
        return out

    def test_older_year_artifact_uses_the_same_rule(self):
        self.assertEqual(self.values({"C.118": "3686", "C.902": "1", "C.904": "37"})["act_submit"], 1.0)
        self.assertNotIn("act_submit", self.values({"C.118": "3686", "C.902": "1"}))
        self.assertEqual(self.values({"C.118": "3686", "C.902": "1"}, "tier4_docling")["act_submit"], 1.0)


if __name__ == "__main__":
    unittest.main()
