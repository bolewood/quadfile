"""Values read from label text or bare table syntax (#586).

Fixtures are verbatim Docling markdown of real files; expected values come
from each PDF's text layer.

- Austin Peay 2007-08 is a four-year school whose two-year block (B12-B21)
  is blank. Question codes ("B13") and "within 150 percent" were written as
  B.1201 = 13, B.1202 = 15, B.1601 = 150, B.1901 = 17, B.2002 = 18 (worker
  host) and B.1801 = 150 (Mac).
- Georgetown 2010-11: the blank C18 postponement period was written as
  C.1802 = "|       |      |".
"""
from __future__ import annotations

import unittest
from pathlib import Path
from unittest import mock

import tier4_cleaner

from tier4_cleaner import (
    SchemaIndex,
    _drop_table_fragments,
    _is_table_fragment,
    clean,
    resolve_b_two_year_rates,
    resolve_c13_application_fee,
    resolve_d_transfer,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA = SchemaIndex(REPO_ROOT / "schemas" / "cds_schema_2025_26.json")

# Worker-host markdown, Austin Peay State University 2007-08: the whole block.
AUSTIN_PEAY_2007_08_TWO_YEAR_BLOCK = (
    "## For Two-Year Institutions\n"
    "\n"
    "Please provide data for the 2004 cohort if available. If 2004 cohort data are not available, provide data for the 2003 cohort.\n"
    "\n"
    "## 2004 Cohort\n"
    "\n"
    "B12\n"
    "\n"
    "Initial 2004 cohort, total of first-time, full-time degree/certificate-seeking students:\n"
    "\n"
    "B13\n"
    "\n"
    "Of the initial 2004 cohort, how many did not persist and did not graduate for the following reasons: deceased, permanently disabled, service in the armed forces, foreign aid service of the federal government, or official church missions; total allowable exclusions:\n"
    "\n"
    "B14\n"
    "\n"
    "Final 2004 cohort, after adjusting for allowable exclusions (Subtract question B13 from question B12):\n"
    "\n"
    "B15\n"
    "\n"
    "Completers of programs of less than two years duration (total):\n"
    "\n"
    "B16\n"
    "\n"
    "Completers of programs of less than two years within 150 percent of normal time:\n"
    "\n"
    "B17\n"
    "\n"
    "Completers of programs of at least two but less than four years (total):\n"
    "\n"
    "B18\n"
    "\n"
    "Completers of programs of at least two but less than four-years within 150 percent of normal time:\n"
    "\n"
    "B19\n"
    "\n"
    "Total transfers-out (within three years) to other institutions:\n"
    "\n"
    "B20\n"
    "\n"
    "Total transfers to two-year institutions:\n"
    "\n"
    "B21\n"
    "\n"
    "Total transfers to four-year institutions:\n"
    "\n"
    "0\n"
    "\n"
    "## 2003 Cohort\n"
    "\n"
    "|                                                                                                                                                | B12                                           |\n"
    "|------------------------------------------------------------------------------------------------------------------------------------------------|-----------------------------------------------|\n"
    "| Initial 2003 cohort, total of first-time, full-time degree/certificate-seeking                                                                 |                                               |\n"
    "|                                                                                                                                                | students:                                     |\n"
    "| B13                                                                                                                                            |                                               |\n"
    "| Of the initial 2003 cohort, how many did not persist and did not graduate                                                                      |                                               |\n"
    "| the following reasons: deceased, permanently disabled, service in the armed forces, foreign aid service of the federal government, or official | for                                           |\n"
    "| of less than two years duration (total): B16 of less than two years within 150 percent of                                                      | Completers of programs Completers of programs |\n"
    "| church missions; total allowable exclusions: B14                                                                                               |                                               |\n"
    "| 2003 cohort, after adjusting for allowable exclusions (Subtract B12):                                                                          | Final question B13 from question B15          |\n"
    "| Completers of programs of at least two but less than four-years within 150                                                                     |                                               |\n"
    "| percent of normal time: B19                                                                                                                    | B17                                           |\n"
    "| Total transfers-out (within three years) to other institutions: B20 0                                                                          | of B18                                        |\n"
    "| Completers programs of at least two but less than four years (total):                                                                          | normal time:                                  |\n"
    "| B21                                                                                                                                            |                                               |\n"
    "| Total transfers to two-year institutions:                                                                                                      |                                               |\n"
    "\n"
    "Total transfers to four-year institutions:\n"
    "\n"
    "## Retention Rates\n"
    "\n"
    "Report for the cohort of all full-time, first-time bachelor's (or equivalent) degree-seeking undergraduate students who entered in Fall 2006 (or the preceding summer term). The initial cohort may be adjusted for students who departed for the following reasons: deceased, permanently disabled, service in the armed forces, foreign aid service of the federal government or official church missions. No other adjustments to the initial cohort should be made.\n"
    "\n"
    "B22\n"
)

# Mac markdown of the same file: the B18 label wraps before "percent".
AUSTIN_PEAY_2007_08_B18_MAC = (
    "## For Two-Year Institutions\n"
    "\n"
    "| B18 Completers of programs of at least two but less than four-years within 150 |\n"
    "\n"
    "B22 Retention\n"
)

# B18 label split across cells ("two within" | ... | "B17 150"); the PDF
# prints "C or t" (blank) in both columns.
SPLIT_WITHIN_B18 = (
    "## For Two-Year Institutions\n"
    "\n"
    "| B18 Completers of programs of at least but less than four-years                                                                                                                                          | two within                                                                                                                                                                                               | C or t        | B17 150 C or t                              |\n"
    "\n"
    "B22 Retention\n"
)

# A filled two-year block: the PDF prints B18 53 / 75 and B19 26 / 42.
FILLED_B18_B19 = (
    "## For Two-Year Institutions\n"
    "\n"
    "| B18 Completers of programs of at least two but less than four-years within 150 percent of normal                                                                                                                    | B18 Completers of programs of at least two but less than four-years within 150 percent of normal |            53 |            75 |\n"
    "| time: B19 Total transfers-out (within three years) to other                                                                                                                                                         | time: B19 Total transfers-out (within three years) to other                                      |            26 |            42 |\n"
    "\n"
    "B22 Retention\n"
)

# "Final 2005 cohort" in the label; the PDF prints 0.
YEAR_IN_B14_LABEL = (
    "## For Two-Year Institutions\n"
    "\n"
    "| B14 Final 2005 cohort, after adjusting for allowable exclusions (Subtract question B13 from    |  0 |\n"
    "\n"
    "B22 Retention\n"
)

# The B14 label repeated in a second cell; the row's value is 0.
REPEATED_B14_LABEL = (
    "## For Two-Year Institutions\n"
    "\n"
    "| B14 Final cohort, after adjusting for                                                                             | B14 Final cohort, after adjusting for                                                                                                                                                                                                  |             0 |               |\n"
    "\n"
    "B22 Retention\n"
)

# Worker-host markdown, Georgetown 2010-11, C18.
GEORGETOWN_2010_11_C18 = (
    "| C18                                                                              | Yes   | No   |\n"
    "|----------------------------------------------------------------------------------|-------|------|\n"
    "| C18 Does your institution allow students to postpone enrollment after admission? | X     |      |\n"
    "| C18 If yes, maximum period of postponement:                                      |       |      |\n"
    "\n"
    "## C19 Early admission of high school students\n"
)

# Mac markdown, Howard University 2019-20, D8 left blank: the reader took the
# separator row "| |------|---..." as the answer.
HOWARD_2019_20_D8 = (
    "## D. TRANSFER ADMISSION\n"
    "\n"
    "| D8   | List any other application requirements specific to transfer applicants:   |\n"
    "|------|----------------------------------------------------------------------------|\n"
    "\n"
    "D9 List application priority, closing, notification, and candidate reply dates for transfer students. If applications are reviewed on a continuous or rolling basis, place a check mark in the \"Rolling admission\" column.\n"
    "\n"
    "| D9        | Priority Date   | Closing Date   | Notification Date   | Reply Date   | Rolling Admission   |\n"
    "|-----------|-----------------|----------------|---------------------|--------------|---------------------|\n"
    "| D9 Fall   |                 |                |                     |              | x                   |\n"
    "| D9 Winter |                 |                |                     |              |                     |\n"
    "| D9 Spring |                 |                |                     |              |                     |\n"
    "| D9 Summer |                 |                |                     |              |                     |\n"
    "\n"
    "| D10   | Yes   | No   |\n"
)


def _wrap(rows: str) -> str:
    return "## For Two-Year Institutions\n\n" + rows + "\n\nB22 Retention"


def _two_year(markdown: str) -> dict[str, str]:
    return {k: v["value"] for k, v in resolve_b_two_year_rates([], markdown, SCHEMA).items()}


class TwoYearBlockLabelNumbersTest(unittest.TestCase):
    def test_question_codes_and_150_percent_are_not_values(self):
        values = _two_year(AUSTIN_PEAY_2007_08_TWO_YEAR_BLOCK)

        for qn in ("B.1201", "B.1202", "B.1601", "B.1901", "B.2002"):
            self.assertNotIn(qn, values)
        # "B20 0" reads like a code and its answer, so it stays.
        self.assertEqual(values, {"B.2001": "0"})

    def test_within_150_wrapped_before_percent_is_not_a_value(self):
        self.assertEqual(_two_year(AUSTIN_PEAY_2007_08_B18_MAC), {})

    def test_within_split_from_150_by_a_cell_boundary_is_not_a_value(self):
        self.assertEqual(_two_year(SPLIT_WITHIN_B18), {})

    def test_real_values_beside_the_label_are_kept(self):
        self.assertEqual(
            _two_year(FILLED_B18_B19),
            {"B.1801": "53", "B.1802": "75", "B.1901": "26", "B.1902": "42"},
        )

    def test_cohort_year_in_the_label_is_not_a_value(self):
        self.assertEqual(_two_year(YEAR_IN_B14_LABEL), {"B.1401": "0"})

    def test_code_in_a_repeated_label_cell_is_not_a_value(self):
        self.assertEqual(_two_year(REPEATED_B14_LABEL), {"B.1401": "0"})


class TwoYearRealValuesKeptTest(unittest.TestCase):
    # Rows of the shapes above with the block filled in: the answers stay.

    def test_a_real_150_alone_in_its_cell_is_kept(self):
        rows = _wrap(
            "| B18 Completers of programs of at least two but less than four-years within | 150 | 142 |"
        )
        self.assertEqual(_two_year(rows), {"B.1801": "150", "B.1802": "142"})

    def test_a_real_150_after_the_whole_label_is_kept(self):
        rows = _wrap(
            "| B16 Completers of programs of less than two years within 150 percent of normal time: | 150 | 120 |"
        )
        self.assertEqual(_two_year(rows), {"B.1601": "150", "B.1602": "120"})

    def test_a_number_after_within_that_is_not_150_is_kept(self):
        rows = _wrap("B16 Completers of programs of less than two years within    42    38")
        self.assertEqual(_two_year(rows), {"B.1601": "42", "B.1602": "38"})

    def test_an_academic_year_cohort_label_is_not_a_value(self):
        rows = _wrap(
            "| B12 Initial 2004-05 cohort, total of first-time, full-time degree/certificate-seeking students | 300 | 280 |"
        )
        self.assertEqual(_two_year(rows), {"B.1201": "300", "B.1202": "280"})


class TableFragmentValuesTest(unittest.TestCase):
    def test_the_c18_reader_rejects_a_fragment(self):
        values = resolve_c13_application_fee([], GEORGETOWN_2010_11_C18, SCHEMA)

        self.assertNotIn("C.1802", values)

    def test_the_d8_reader_rejects_a_fragment(self):
        values = resolve_d_transfer([], HOWARD_2019_20_D8, SCHEMA)

        self.assertNotIn("D.801", values)

    def test_the_backstop_drops_a_fragment_from_any_reader(self):
        values = {
            "C.1802": {"value": "|  \u2013  |  \u2014  |"},
            "D.801": {"value": "| ____ |"},
            "D.2202": {"value": "|:---|---:|"},
            "A.112": {"value": "| SUNY Oneonta |"},
        }

        _drop_table_fragments(values)

        self.assertEqual(list(values), ["A.112"])

    def test_clean_runs_the_backstop_on_its_result(self):
        real = tier4_cleaner._drop_table_fragments
        with mock.patch.object(tier4_cleaner, "_drop_table_fragments", wraps=real) as backstop:
            values = clean(GEORGETOWN_2010_11_C18, schema=SCHEMA)

        backstop.assert_called_once_with(values)

    def test_what_counts_as_a_fragment(self):
        for text, fragment in (
            ("|       |      |", True),
            ("| |------|------|", True),
            ("|  \u2013  |", True),
            ("-", False),  # no pipe: a lone dash is left to each reader
            ("| 1 year |", False),
            ("| x |", False),
        ):
            with self.subTest(text=text):
                self.assertEqual(_is_table_fragment(text), fragment)

    def test_separator_row_with_dashes_is_not_an_answer(self):
        values = clean(HOWARD_2019_20_D8, schema=SCHEMA)

        self.assertNotIn("D.801", values)

    def test_bare_cell_separators_are_not_an_answer(self):
        values = clean(GEORGETOWN_2010_11_C18, schema=SCHEMA)

        self.assertNotIn("C.1802", values)

    def test_an_answer_inside_pipes_is_kept(self):
        filled = GEORGETOWN_2010_11_C18.replace(
            "| C18 If yes, maximum period of postponement:                                      |       |      |",
            "| C18 If yes, maximum period of postponement:                                      | 1 year |      |",
        )

        values = clean(filled, schema=SCHEMA)

        self.assertIn("1 year", values["C.1802"]["value"])


if __name__ == "__main__":
    unittest.main()
