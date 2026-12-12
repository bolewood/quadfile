"""Tests for the Scorecard data dictionary parser (PRD 050).

Run from repo root:
    python -m unittest tools.scorecard.test_dictionary
"""

from __future__ import annotations

import datetime as dt
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from tools.scorecard.columns import COLUMNS, source_variables  # noqa: E402
from tools.scorecard.dictionary import (  # noqa: E402
    DictionaryError, UnknownPhrase, parse_period, read_dictionary)
from tools.scorecard.scorecard_fixtures import cohort_map, write_dictionary  # noqa: E402

# One case per pattern row in PRD 050, in the June 2026 dictionary's own words.
CASES = (
    ("NPT4_PUB", "academic_year", "2023\u201324 school year"),
    ("INSTNM", "as_of", ""),
    ("PBI", "as_of", ""),
    ("UGDS", "fall_snapshot", "fall 2024"),
    ("C150_4", "fall_cohort", "students who started in fall 2018 or the 2018\u201319 year"),
    ("C200_4", "fall_cohort", "students who started in fall 2016 or the 2016\u201317 year"),
    ("RET_FT4", "fall_cohort", "students who started in fall 2023"),
    ("GRAD_DEBT_MDN", "aid_cohort",
     "borrowers who left school in federal fiscal years 2020 and 2021"),
    ("FEMALE", "aid_cohort", "federal-aid students in 2015\u201316 and 2016\u201317"),
    ("MD_EARN_WNE_P10", "entry_cohort_measured",
     "students who started in 2009\u201310 or 2010\u201311, earnings in 2020 and 2021 (2022 dollars)"),
    ("CDR3", "measured_cohort", "borrowers entering repayment in fiscal 2022, measured in fiscal 2024"),
    ("RPY_3YR_RT", "measured_cohort",
     "borrowers entering repayment in fiscal 2013 and 2014, measured in 2016 and 2017"),
    ("ENDOWEND", "fiscal_year", "fiscal year 2024"),
    ("INEXPFTE", "mixed", "fiscal 2024 spending per 2023\u201324 student"),
    ("AVGFACSAL", "academic_year", "2024\u201325 salaries"),
)


class ParsePeriodTests(unittest.TestCase):
    def test_each_june_pattern(self):
        cohorts = cohort_map()
        for variable, kind, label in CASES:
            with self.subTest(variable):
                period = parse_period(cohorts[variable][0], kind)
                self.assertEqual((period.kind, period.label), (kind, label))

    def test_every_loader_variable_parses(self):
        cohorts = cohort_map()
        self.assertEqual(len(source_variables()), 45)
        for column in COLUMNS:
            for variable in column.variables:
                with self.subTest(variable):
                    parse_period(cohorts[variable][0], column.kind)

    def test_dollar_year_only_for_real_dollars(self):
        cohorts = cohort_map()
        earnings = parse_period(cohorts["MD_EARN_WNE_P10"][0], "entry_cohort_measured")
        self.assertEqual(earnings.dollar_year, 2022)
        self.assertIsNone(parse_period(cohorts["NPT4_PUB"][0], "academic_year").dollar_year)

    def test_unknown_phrasing(self):
        with self.assertRaises(UnknownPhrase):
            parse_period("AcadYr 2023-24, restated", "academic_year")

    def test_a_partial_match_is_unknown(self):
        with self.assertRaises(UnknownPhrase):
            parse_period("OPE FY2025 and later", "as_of")

    def test_kind_must_match_the_column_config(self):
        with self.assertRaisesRegex(DictionaryError, "expects academic_year"):
            parse_period("OPE FY2025", "academic_year")


class ReadDictionaryTests(unittest.TestCase):
    def test_reads_release_date_and_cohort_map(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = write_dictionary(Path(tmp) / "d.xlsx", cohort_map(), dt.date(2026, 6, 10))
            dictionary = read_dictionary(path)
        self.assertEqual(dictionary.released, dt.date(2026, 6, 10))
        entry = dictionary.cohort_map["MD_EARN_WNE_P10"]
        self.assertEqual(entry.merged_file, "2020_21")
        self.assertIn("inflation adjusted to 2022 dollars", entry.text)


if __name__ == "__main__":
    unittest.main()
