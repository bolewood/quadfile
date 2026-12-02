"""I3 class-size rows with merged or moved cells (cleaner 0.3.48).

Docling can put two counts in one size cell ("22 1084") or move one to another
cell. The header reading then put every count after the merge one size left:
Texas A&M Corpus Christi 2025-26 was written 30-39 = 123 for 186, and SUNY
Canton 2025-26 30-39 = 8 for 117. Fixtures are verbatim Docling markdown; the
expected values are each PDF's text layer.
"""
from __future__ import annotations

import unittest
from pathlib import Path

from tier4_cleaner import SchemaIndex, _i3_cell_counts, _i3_complete_counts, clean

REPO_ROOT = Path(__file__).resolve().parents[2]
SCHEMA = SchemaIndex(REPO_ROOT / "schemas" / "cds_schema_2025_26.json")

# Texas A&M Corpus Christi 2025-26. PDF: 71 192 312 186 123 172 22 1084 (the school's sizes add to 1078).
# Docling moved 186 to the total cell and merged "22 1084".
TAMU_CC_2025_26 = (
    "| Undergraduate   |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 | 50-99   | 100+    | Total        |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|---------|--------------|\n"
    "| CLASS           |    71 |     192 |     312 |     123 |     172 |         | 22 1084 | SECTIONS 186 |\n"
    "\n"
    "|   Undergraduate |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|---------------------|\n"
    "|              69 |   129 |     160 |      19 |       5 |       5 |       1 |    388 | CLASS SUB- SECTIONS |\n"
)

# SUNY Canton 2025-26. PDF: 78 174 229 117 8 4 0 610. 117 moved to the total cell.
SUNY_CANTON_2025_26 = (
    "| Undergraduate   |   2-9 | 10-19   | 20-29   |   30-39 | 40-49   |   50-99 | 100+   | Total        |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS           |    78 | 174 229 |         |       8 |         |       4 | 0 610  | SECTIONS 117 |\n"
    "\n"
    "|   Undergraduate |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|---------------------|\n"
    "|              27 |    47 |       7 |       1 |       0 |       0 |       0 |     82 | CLASS SUB- SECTIONS |\n"
)

# A school's 2023-24 sections row. PDF: 186 321 159 21 2 1 (100+ "C or t") 690.
# Each merge is followed by an empty cell, so the columns still hold.
MERGED_INTO_EMPTY_NEIGHBOURS = (
    "| Undergraduate   |   2-9 | 10-19   | 20-29   | 30-39   | 40-49   |   50-99 | 100+   |   Total |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS SECTIONS  |   186 | 321 159 |         | 21 2    |         |       1 | C or t |     690 |\n"
    "\n"
    "| Undergraduate       | 2-9   |   10-19 | 20-29   | 30-39 40-49   | 50-99    | 100+      | Total   |\n"
    "|---------------------|-------|---------|---------|---------------|----------|-----------|---------|\n"
    "| CLASS SUB- SECTIONS | 7 28  |       1 | C or    | t C or        | t C or t | C or t 36 |         |\n"
)

# A school's 2024-25 sections row. PDF: 98 141 29 8 1 (50-99 and 100+ blank) 277.
MERGE_PUSHES_NEXT_CELL = (
    "|       |   2-9 | 10-19   |   20-29 |   30-39 | 40-49   | 50-99   | 100+   | Total        |\n"
    "|-------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS |    98 | 141 29  |       8 |       1 |         |         |        | SECTIONS 277 |\n"
    "\n"
    "|   10-19 |   2-9 |    | 20-29   | 30-39   | 40-49   | 50-99   |   100+ | Total               |\n"
    "|---------|-------|----|---------|---------|---------|---------|--------|---------------------|\n"
    "|      35 |    40 |  2 |         |         |         |         |     77 | CLASS SUB- SECTIONS |\n"
)

# A school's 2024-25 sections row. PDF: 96 182 133 72 31 21 1 536 (100+ = 1, total = 536).
TOTAL_AND_100_SWAPPED = (
    "|                |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |\n"
    "|----------------|-------|---------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS SECTIONS |    96 |     182 |     133 |      72 |      31 |      21 |    536 |       1 |\n"
    "\n"
    "|            |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total        |\n"
    "|------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS SUB- |    41 |      61 |       9 |       1 |       0 |       0 |      0 | 112 SECTIONS |\n"
)

# A school's 2025-26 rows. The name moved into the total cell; no counts merged.
# PDF sections: 90 348 192 217 1 1 849.
LABEL_IN_TOTAL_CELL = (
    "|       |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 | 100+   | Total        |\n"
    "|-------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS |    90 |     348 |     192 |     217 |       1 |       1 |        | 849 SECTIONS |\n"
    "\n"
    "|            |   2-9 |   10-19 | 20-29   |   30-39 | 40-49   | 50-99   | 100+   | Total        |\n"
    "|------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS SUB- |    77 |     107 |         |       1 |         |         |        | 185 SECTIONS |\n"
)

# A school's 2023-24 rows: the size header repeated as a data row ("2-9" is not two counts).
# PDF sections: 465 1,198 549 315 345 324 270 3,466; sub-sections 26 164 348 71 11 9 5 634.
SIZE_HEADER_AS_ROWS = (
    "| CLASS SECTIONS   | 2-9         | 10-19   | 20-29   | 30-39   | 40-49   | 50-99   | 100+   | Total   |\n"
    "|------------------|-------------|---------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS SECTIONS   | 465         | 1,198   | 549     | 315     | 345     | 324     | 270    | 3,466   |\n"
    "| CLASS SECTIONS   | 13.4%       | 34.6%   | 15.8%   | 9.1%    | 10.0%   | 9.3%    | 7.8%   | 100.0%  |\n"
    "| CLASS SUB-       | 2-9         | 10-19   | 20-29   | 30-39   | 40-49   | 50-99   | 100+   | Total   |\n"
    "| CLASS SUB-       | 26 SECTIONS | 164     | 348     | 71      | 11      | 9       | 5      | 634     |\n"
    "| CLASS SUB-       | 4.1%        | 25.9%   | 54.9%   | 11.2%   | 1.7%    | 1.4%    | 0.8%   | 100.0%  |\n"
    "\n"
)

# A school's 2023-24 rows. PDF sections: 349 380 789 306 222 313 192 2,551 (789 moved to the total
# cell, "313 192" merged). The next row's label cell reads "Class sections" too.
UNREAD_ROW_CLAIMS_ITS_BASE = (
    "|                | 2 - 9   |   10-19 |   20-29 |   30-39 |   40-49 | 50-99   |   100+ | Total          |\n"
    "|----------------|---------|---------|---------|---------|---------|---------|--------|----------------|\n"
    "| Class Sections | 349     |     380 |         |     306 |     222 | 313 192 |  2,551 | 789            |\n"
    "| Sub-           | 134 434 |     666 |     161 |      42 |      23 | 9       |  1,469 | Class sections |\n"
)

# A school's 2024-25 sections row. PDF: 44 104 245 97 9 2 (100+ blank) 501. The nearest
# empty cell after the merge is 50-99, which would leave no total: the one reading
# that adds up puts 501 in Total.
ONLY_ONE_READING_ADDS_UP = (
    "| Undergraduate   |   2-9 | 10-19   |   20-29 |   30-39 |   40-49 | 50-99   | 100+       | Total    |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|------------|----------|\n"
    "| CLASS           |    44 | 104 245 |      97 |       9 |       2 |         | C or t 501 | SECTIONS |\n"
    "\n"
    "|   Undergraduate |   2-9 |   10-19 |   20-29 |   30-39 | 40-49   | 50-99    |   100+ | Total               |\n"
    "|-----------------|-------|---------|---------|---------|---------|----------|--------|---------------------|\n"
    "|               6 |     8 |      16 |       4 |       2 | C or    | t C or t |     36 | CLASS SUB- SECTIONS |\n"
)

# A school's 2023-24 rows: the sub-sections header merged "10-19 20-29", so a merged
# count cannot be given its column. PDF sub-sections: 8 23 5 (blank) total 36.
HEADER_WITH_MERGED_SIZES = (
    "|          | 2-9   | 10-19     |   20-29 | 30-39   |   40-49 | 50-99   | 100+   |   Total |\n"
    "|----------|-------|-----------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS    | 56    | 143 49.7% |      85 | 1 0.3%  |       3 |         |        |     288 |\n"
    "| SECTIONS | 19.4% | 29.5%     |         | 1.0%    |       3 |         |        |         |\n"
    "\n"
    "|            | 2-9   | 10-19 20-29   | 30-39   | 40-49   | 50-99   |   100+ | Total    |\n"
    "|------------|-------|---------------|---------|---------|---------|--------|----------|\n"
    "| CLASS SUB- | 8 23  | 5             |         |         |         |     36 |          |\n"
    "| 22.2%      | 63.9% | 13.9%         |         |         |         |     36 | SECTIONS |\n"
)

# West Chester 2025-26. PDF: 91 290 598 399 140 63 47 1,628. 399 moved to the total cell.
WEST_CHESTER_2025_26 = (
    "| Undergraduate   |   2-9 | 10-19   | 20-29   |   30-39 |   40-49 |   50-99 |   100+ | Total        |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS           |    91 | 290 598 |         |     140 |      63 |      47 |  1,628 | SECTIONS 399 |\n"
    "\n"
    "Table 49 Number of Class Sub-Sections with Undergraduates Enrolled by Class-Size\n"
    "\n"
    "|   Undergraduate |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|---------------------|\n"
    "|              10 |    53 |      50 |       5 |       0 |       0 |       0 |    118 | CLASS SUB- SECTIONS |\n"
)

# VMI 2025-26. PDF: 134 435 72 2 0 0 0 643. 2 moved to the total cell.
VMI_2025_26 = (
    "| Undergraduate   |   2-9 | 10-19   | 20-29   |   30-39 |   40-49 | 50-99   | 100+   | Total      |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|------------|\n"
    "| CLASS           |   134 | 435 72  |         |       0 |       0 |         | 0 643  | SECTIONS 2 |\n"
)

# Controls read right before and after: no merged cells.
# Saint Ambrose 2025-26. PDF: 92 177 163 24 5 0 0 461; sub-sections 6 16 0 0 0 0 0 22.
SAINT_AMBROSE_2025_26 = (
    "| Undergraduate   |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total        |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS           |    92 |     177 |     163 |      24 |       5 |       0 |      0 | SECTIONS 461 |\n"
    "\n"
    "|   Undergraduate 2-9 |   10-19 |    |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |\n"
    "|---------------------|---------|----|---------|---------|---------|---------|--------|---------------------|\n"
    "|                   6 |      16 |  0 |       0 |       0 |       0 |       0 |     22 | CLASS SUB- SECTIONS |\n"
)

# SUNY Canton 2024-25. PDF: 99 178 223 102 11 2 0 615; sub-sections 42 48 18 0 0 0 0 108.
SUNY_CANTON_2024_25 = (
    "| Undergraduate   |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total        |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|--------------|\n"
    "| CLASS           |    99 |     178 |     223 |     102 |      11 |       2 |      0 | SECTIONS 615 |\n"
    "\n"
    "|   Undergraduate |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |\n"
    "|-----------------|-------|---------|---------|---------|---------|---------|--------|---------------------|\n"
    "|              42 |    48 |      18 |       0 |       0 |       0 |       0 |    108 | CLASS SUB- SECTIONS |\n"
)

# A school's 2023-24 sub-sections. PDF: 7 35 9 0 1 0 (100+ blank) 52. The cell after "35 9"
# is not empty, and two choices of gap both add up: the row is left unread.
TWO_READINGS_ADD_UP = (
    "|                |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 | 100+   |   Total |\n"
    "|----------------|-------|---------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS SECTIONS |   104 |     307 |     196 |      22 |       2 |       5 |        |     636 |\n"
    "\n"
    "|                     |   2-9 | 10-19   |   20-29 | 30-39   |   40-49 |   50-99 | 100+   |   Total |\n"
    "|---------------------|-------|---------|---------|---------|---------|---------|--------|---------|\n"
    "| CLASS SUB- SECTIONS |     7 | 35 9    |       0 |         |       1 |       0 |        |      52 |\n"
)

SECTIONS = [f"I.{n}" for n in range(301, 309)]
SUB_SECTIONS = [f"I.{n}" for n in range(309, 317)]


def _i3(markdown: str) -> dict[str, str]:
    return {k: v["value"] for k, v in clean(markdown, schema=SCHEMA).items() if k in SECTIONS + SUB_SECTIONS}


def _row(values: dict[str, str], ids: list[str]) -> list[str | None]:
    return [values.get(qn) for qn in ids]


class MergedCellsTest(unittest.TestCase):
    def test_tamu_cc_sections_are_left_unread_not_shifted(self):
        values = _i3(TAMU_CC_2025_26)

        self.assertEqual(_row(values, SECTIONS), [None] * 8)
        self.assertEqual(_row(values, SUB_SECTIONS), ["69", "129", "160", "19", "5", "5", "1", "388"])

    def test_suny_canton_sections_are_left_unread_not_shifted(self):
        values = _i3(SUNY_CANTON_2025_26)

        self.assertEqual(_row(values, SECTIONS), [None] * 8)
        self.assertEqual(_row(values, SUB_SECTIONS), ["27", "47", "7", "1", "0", "0", "0", "82"])

    def test_a_merge_into_empty_neighbours_is_spread_back(self):
        values = _i3(MERGED_INTO_EMPTY_NEIGHBOURS)

        self.assertEqual(_row(values, SECTIONS), ["186", "321", "159", "21", "2", "1", None, "690"])

    def test_a_merge_that_pushed_the_next_cell_is_put_back(self):
        values = _i3(MERGE_PUSHES_NEXT_CELL)

        self.assertEqual(_row(values, SECTIONS), ["98", "141", "29", "8", "1", None, None, "277"])

    def test_when_the_nearest_gap_fails_the_one_reading_that_adds_up_is_used(self):
        values = _i3(ONLY_ONE_READING_ADDS_UP)

        self.assertEqual(_row(values, SECTIONS), ["44", "104", "245", "97", "9", "2", None, "501"])

    def test_a_merge_under_a_merged_header_is_not_spread(self):
        # Read by the header it put the total 36 in 100+.
        self.assertEqual(_row(_i3(HEADER_WITH_MERGED_SIZES), SUB_SECTIONS), [None] * 8)

    def test_a_merge_is_not_spread_across_an_unnamed_column(self):
        # Every size is named, but a column between 2-9 and 10-19 has no name
        # and holds a count: the cells are not in size order, so the merge is
        # not spread (spread, it would add up and drop the 9).
        rows = (
            "| | 2-9 | | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |\n"
            "|---|---|---|---|---|---|---|---|---|---|\n"
            "| CLASS SECTIONS | 1 2 | 9 | | 3 | 4 | 5 | 6 | 7 | 28 |\n"
        )
        self.assertEqual(_row(_i3(rows), SECTIONS), [None] * 8)

    def test_a_row_that_cannot_be_put_back_does_not_borrow_another_rows_counts(self):
        # The second row's label also reads "Class sections"; with the first
        # row unread it must not fill I.301-I.308.
        self.assertEqual(_row(_i3(UNREAD_ROW_CLAIMS_ITS_BASE), SECTIONS), [None] * 8)


class OtherShapesTest(unittest.TestCase):
    def test_swapped_100_plus_and_total_are_put_back(self):
        values = _i3(TOTAL_AND_100_SWAPPED)

        self.assertEqual(_row(values, SECTIONS), ["96", "182", "133", "72", "31", "21", "1", "536"])

    def test_the_name_in_the_total_cell_is_not_a_merge(self):
        values = _i3(LABEL_IN_TOTAL_CELL)

        self.assertEqual(_row(values, SECTIONS), ["90", "348", "192", "217", "1", "1", None, None])

    def test_a_repeated_size_header_is_not_a_merge(self):
        values = _i3(SIZE_HEADER_AS_ROWS)

        self.assertEqual(_row(values, SECTIONS), ["465", "1198", "549", "315", "345", "324", "270", "3466"])
        self.assertEqual(_row(values, SUB_SECTIONS), ["26", "164", "348", "71", "11", "9", "5", "634"])

    def test_the_swap_needs_a_row_without_merges(self):
        counts = ["96", "182", "133", "72", "31", "21", "536", "1"]

        self.assertEqual(_i3_complete_counts(counts, allow_swap=True), ["96", "182", "133", "72", "31", "21", "1", "536"])
        self.assertIsNone(_i3_complete_counts(counts, allow_swap=False))

class ReportedCasesTest(unittest.TestCase):
    def test_west_chester_sections_are_left_unread_not_shifted(self):
        values = _i3(WEST_CHESTER_2025_26)

        self.assertEqual(_row(values, SECTIONS), [None] * 8)
        self.assertEqual(_row(values, SUB_SECTIONS), ["10", "53", "50", "5", "0", "0", "0", "118"])

    def test_vmi_sections_are_left_unread_not_shifted(self):
        self.assertEqual(_row(_i3(VMI_2025_26), SECTIONS), [None] * 8)

    def test_controls_read_as_before(self):
        self.assertEqual(
            _row(_i3(SAINT_AMBROSE_2025_26), SECTIONS + SUB_SECTIONS),
            ["92", "177", "163", "24", "5", "0", "0", "461", "6", "16", "0", "0", "0", "0", "0", "22"],
        )
        self.assertEqual(
            _row(_i3(SUNY_CANTON_2024_25), SECTIONS + SUB_SECTIONS),
            ["99", "178", "223", "102", "11", "2", "0", "615", "42", "48", "18", "0", "0", "0", "0", "108"],
        )

    def test_two_readings_that_add_up_leave_the_row_unread(self):
        self.assertEqual(_row(_i3(TWO_READINGS_ADD_UP), SUB_SECTIONS), [None] * 8)


class ReviewShapesTest(unittest.TestCase):
    HEADER = (
        "| | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |\n"
        "|---|---|---|---|---|---|---|---|---|\n"
    )

    def test_a_count_equal_to_the_rest_is_only_a_total_in_the_100_plus_cell(self):
        # 20-29 = 25 equals the sum of the others, but the row is not a swap.
        self.assertIsNone(_i3_complete_counts(["0", "25", "25", "0", "0", "0", "0", "0"], allow_swap=True))

    def test_a_merge_that_vacated_the_cell_before_it_is_not_spread_right(self):
        # "| | 10 20 |": the counts could belong to 2-9 and 10-19, or to 10-19
        # and 20-29; both add up, so the row is left unread.
        row = "| CLASS SECTIONS | | 10 20 | 30 | 5 | | | | 65 |\n"
        self.assertEqual(_row(_i3(self.HEADER + row), SECTIONS), [None] * 8)

    def test_a_merge_after_an_empty_cell_is_not_spread_into_the_next_one(self):
        # "| | 10 20 | |": the counts may belong to 2-9 and 10-19 (moved right)
        # or to 10-19 and 20-29; both add up, so the row is left unread.
        row = "| CLASS SECTIONS | | 10 20 | | 5 | | | | 35 |\n"
        self.assertEqual(_row(_i3(self.HEADER + row), SECTIONS), [None] * 8)

    def test_a_header_that_does_not_name_each_size_once_stops_the_spread(self):
        # 100+ named twice and no Total: spreading would invent a total.
        header = (
            "| | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | 100+ |\n"
            "|---|---|---|---|---|---|---|---|---|\n"
        )
        # (a blank cell, so only the spread could read it; eight counts in
        # order that add up are read by the complete-row path instead)
        row = "| CLASS SECTIONS | 1 2 | | 3 | 4 | 5 | | 7 | 22 |\n"
        self.assertNotIn("I.308", _i3(header + row))

    def test_a_count_in_the_label_cell_stops_the_spread(self):
        row = "| CLASS SECTIONS 12 | 186 | 321 159 | | 21 | 2 | 1 | | 690 |\n"
        self.assertEqual(_row(_i3(self.HEADER + row), SECTIONS), [None] * 8)

    def test_a_merge_in_a_row_named_in_its_last_cell_is_not_read_by_position(self):
        row = "| 186 | 321 159 | 21 | 2 | 1 | | 695 | | CLASS SECTIONS |\n"
        header = "| 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total | |\n|---|---|---|---|---|---|---|---|---|\n"
        self.assertEqual(_row(_i3(header + row), SECTIONS), [None] * 8)

    def test_a_merged_row_claims_its_rows_even_when_read(self):
        # The first row is read with 100+ blank; the second row's label also
        # says "class sections" and must not fill 100+.
        rows = (
            "| CLASS SECTIONS | 186 | 321 159 | | 21 | 2 | 1 | | 690 |\n"
            "| Class sections | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 28 |\n"
        )
        values = _i3(self.HEADER + rows)
        self.assertEqual(_row(values, SECTIONS), ["186", "321", "159", "21", "2", "1", None, "690"])

    def test_footnote_markers_and_merged_size_labels_are_not_counts(self):
        self.assertEqual(_i3_cell_counts("186 (1)"), ["186"])
        self.assertEqual(_i3_cell_counts("40-49 50-99"), [])
        self.assertEqual(_i3_cell_counts("10-19 20-29"), [])
        self.assertEqual(_i3_cell_counts("2\u20139"), [])
        self.assertEqual(_i3_cell_counts("2 to 9"), [])
        self.assertEqual(_i3_cell_counts("22 1084"), ["22", "1084"])

    def test_a_repeated_header_with_worded_sizes_does_not_claim_the_data_row(self):
        rows = (
            "| CLASS SECTIONS | 2-9 students | 10-19 students | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |\n"
            "| CLASS SECTIONS | 465 | 1,198 | 549 | 315 | 345 | 324 | 270 | 3,466 |\n"
        )
        self.assertEqual(
            _row(_i3(self.HEADER + rows), SECTIONS),
            ["465", "1198", "549", "315", "345", "324", "270", "3466"],
        )


if __name__ == "__main__":
    unittest.main()
