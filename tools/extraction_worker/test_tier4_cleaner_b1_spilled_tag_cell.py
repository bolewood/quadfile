"""B1 tables whose margin tag column swallowed the start of one row label.

The two B1 tables below are verbatim Docling output from the Linux worker
(2026-12-01) for Houston-Downtown 2016-17 and UT Tyler 2002-03. Docling put
the cell boundary of the last row after "B1 GRAND TOTAL ALL" instead of after
"B1", so the tag column was not dropped and every B1 value was lost. The same
files converted on macOS split that row as "| B1 | GRAND TOTAL ALL STUDENTS |".
Expected values are read from each PDF's text layer.
"""
from __future__ import annotations

import unittest
from pathlib import Path

from tier4_cleaner import SchemaIndex, _strip_question_tag_column, clean

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA = SchemaIndex(REPO_ROOT / "schemas" / "cds_schema_2025_26.json")

HOUSTON_DOWNTOWN_2016_17_B1 = """
| B1                 |                                                     |   FULL-TIME - Men |   FULL-TIME - Women |   PART-TIME - Men |   PART-TIME - Women |
|--------------------|-----------------------------------------------------|-------------------|---------------------|-------------------|---------------------|
| B1                 | Undergraduates                                      |                   |                     |                   |                     |
| B1                 | Degree-seeking, first-time freshmen                 |               363 |                 466 |                53 |                  57 |
| B1                 | Other first-year, degree-seeking                    |               144 |                 187 |               122 |                 123 |
| B1                 | All other degree-seeking                            |             2,064 |               3,099 |             2,313 |               3,767 |
| B1                 | Total degree-seeking                                |             2,571 |               3,752 |             2,488 |               3,947 |
| B1                 | All other undergraduates enrolled in credit courses |                 3 |                   3 |                41 |                  60 |
| B1                 | Total undergraduates                                |             2,574 |               3,755 |             2,529 |               4,007 |
| B1                 | Graduate                                            |                   |                     |                   |                     |
| B1                 | Degree-seeking, first-time                          |                17 |                  25 |               201 |                 298 |
| B1                 | All other degree-seeking                            |                17 |                  27 |               361 |                 440 |
| B1                 | All other graduates enrolled in credit courses      |                 0 |                   0 |                 0 |                   0 |
| B1                 | Total graduate                                      |                34 |                  52 |               562 |                 738 |
| B1                 | Total all undergraduates                            |                   |                     |                   |              12,865 |
| B1                 | Total all graduate                                  |                   |                     |                   |               1,386 |
| B1 GRAND TOTAL ALL | STUDENTS                                            |                   |                     |                   |              14,251 |
"""

UT_TYLER_2002_03_B1 = """
| B1                 |                                                     |   FULL-TIME - Men |   FULL-TIME - Women |   PART-TIME - Men |   PART-TIME - Women |
|--------------------|-----------------------------------------------------|-------------------|---------------------|-------------------|---------------------|
| B1                 | Undergraduates                                      |                   |                     |                   |                     |
| B1                 | Degree-seeking, first-time freshmen                 |               129 |                 163 |                 2 |                   3 |
| B1                 | Other first-year, degree-seeking                    |                68 |                  76 |                11 |                  12 |
| B1                 | All other degree-seeking                            |               603 |               1,038 |               300 |                 568 |
| B1                 | Total degree-seeking                                |               800 |               1,277 |               313 |                 583 |
| B1                 | All other undergraduates enrolled in credit courses |                10 |                   8 |                14 |                  21 |
| B1                 | Total undergraduates                                |               810 |               1,285 |               327 |                 604 |
| B1                 | First-Professional                                  |                   |                     |                   |                     |
| B1                 | First-time, first-professional students             |                   |                     |                   |                     |
| B1                 | All other first-professionals                       |                   |                     |                   |                     |
| B1                 | Total first-professional                            |                 0 |                   0 |                 0 |                   0 |
| B1                 | Graduate                                            |                   |                     |                   |                     |
| B1                 | Degree-seeking, first-time                          |                17 |                  31 |                50 |                  60 |
| B1                 | All other degree-seeking                            |                73 |                 108 |               248 |                 509 |
| B1                 | All other graduates enrolled in credit courses      |                 0 |                   5 |                40 |                  74 |
| B1                 | Total graduate                                      |                90 |                 144 |               338 |                 643 |
| B1                 | Total all undergraduates                            |                   |                     |                   |               3,026 |
| B1                 | Total all graduate and professional students        |                   |                     |                   |               1,215 |
| B1 GRAND TOTAL ALL | STUDENTS                                            |                   |                     |                   |               4,241 |
"""


def _lines(table: str) -> list[str]:
    return [ln.strip() for ln in table.strip().splitlines()]


def _cells(line: str) -> list[str]:
    return [c.strip() for c in line.split("|")[1:-1]]


class SpilledTagCellTest(unittest.TestCase):
    def test_tag_column_is_dropped_and_the_label_rejoined(self):
        out, tag = _strip_question_tag_column(_lines(HOUSTON_DOWNTOWN_2016_17_B1))

        self.assertEqual(tag, "B1")
        self.assertEqual(_cells(out[-1]), ["GRAND TOTAL ALL STUDENTS", "", "", "", "14,251"])
        self.assertEqual(_cells(out[3]), ["Degree-seeking, first-time freshmen", "363", "466", "53", "57"])
        self.assertTrue(all(len(_cells(ln)) == 6 - 1 for ln in out))

    def test_houston_downtown_2016_17_b1_is_read(self):
        values = clean(HOUSTON_DOWNTOWN_2016_17_B1, schema=SCHEMA)
        got = {k: v["value"] for k, v in values.items() if k.startswith("B.1")}

        self.assertEqual(len(got), 49)
        # First-time freshmen, full-time men and full-time women.
        self.assertEqual(got["B.101"], "363")
        self.assertEqual(got["B.126"], "466")
        self.assertEqual(got["B.176"], "12865")
        self.assertEqual(got["B.177"], "1386")
        self.assertEqual(got["B.178"], "14251")

    def test_ut_tyler_2002_03_b1_is_read(self):
        values = clean(UT_TYLER_2002_03_B1, schema=SCHEMA)
        got = {k: v["value"] for k, v in values.items() if k.startswith("B.1")}

        self.assertEqual(len(got), 49)
        self.assertEqual(got["B.101"], "129")
        self.assertEqual(got["B.126"], "163")
        self.assertEqual(got["B.176"], "3026")
        self.assertEqual(got["B.177"], "1215")
        self.assertEqual(got["B.178"], "4241")

    def test_merged_tag_runs_are_not_labels(self):
        # "B15 B16 ..." is two merged graduation-rate rows, not a label start,
        # even though B15 is one of the column's tags.
        lines = _lines(
            """
| B15 | Completed in four years | 324 |
| B15 | Completed in five years | 420 |
| B15 B16 Completed | in six years | 450 |
"""
        )

        self.assertIs(_strip_question_tag_column(lines)[0], lines)

    def test_repeated_tag_before_the_label_is_dropped(self):
        lines = _lines(
            """
| B1 | Total undergraduates | 2,574 |
| B1 | Total graduate | 34 |
| B1 B1 GRAND TOTAL ALL | STUDENTS | 14,251 |
"""
        )

        out, tag = _strip_question_tag_column(lines)

        self.assertEqual(tag, "B1")
        self.assertEqual(_cells(out[-1]), ["GRAND TOTAL ALL STUDENTS", "14,251"])

    def test_spilled_cell_needs_a_text_label_cell(self):
        # A number, a blank or an answer beside the cell is not the rest of
        # a label.
        for beside in ("14,251", "STUDENTS 14,251", "", "Yes", "X"):
            with self.subTest(beside=beside):
                lines = _lines(
                    f"""
| B1 | Total undergraduates | 2,574 |
| B1 | Total graduate | 34 |
| B1 | Total all graduate | 1,386 |
| B1 GRAND TOTAL ALL STUDENTS | {beside} | |
"""
                )

                self.assertIs(_strip_question_tag_column(lines)[0], lines)

    def test_spilled_cell_needs_the_same_tag(self):
        lines = _lines(
            """
| B1 | Total undergraduates | 2,574 |
| B1 | Total graduate | 34 |
| B2 GRAND TOTAL ALL | STUDENTS | 14,251 |
"""
        )

        self.assertIs(_strip_question_tag_column(lines)[0], lines)

    def test_header_row_is_never_a_split_label(self):
        # Rewriting a header would move every column name one place left.
        lines = _lines(
            """
| J1 Category | Associate | Bachelor's |
|-------------|-----------|------------|
| J1 | Agriculture | 0.01 |
| J1 | Architecture | 0.02 |
| J1 | Biology | 0.03 |
"""
        )

        self.assertIs(_strip_question_tag_column(lines)[0], lines)

    def test_bare_tags_must_outnumber_split_rows_two_to_one(self):
        rows = {
            "B1 Degree-seeking | first-time freshmen | 363 |": "split",
            "B1 | Other first-year, degree-seeking | 144 |": "bare",
        }
        cases = [
            # (bare rows, split rows, column dropped)
            (2, 1, True),
            (3, 2, False),
            (4, 2, True),
            # The same split text on two rows counts as two rows.
            (2, 2, False),
        ]
        for bare, split, dropped in cases:
            with self.subTest(bare=bare, split=split):
                lines = [
                    "| " + text
                    for text, kind in rows.items()
                    for _ in range(bare if kind == "bare" else split)
                ]
                out, _ = _strip_question_tag_column(lines)
                self.assertEqual(out is not lines, dropped)

    def test_mostly_fused_labels_are_left_to_the_fused_tag_pass(self):
        lines = _lines(
            """
| B1 | | Men | Women |
| B1 Degree-seeking | first-time freshmen | | |
| B1 Other first-year | degree-seeking | | |
"""
        )

        self.assertIs(_strip_question_tag_column(lines)[0], lines)


if __name__ == "__main__":
    unittest.main()
