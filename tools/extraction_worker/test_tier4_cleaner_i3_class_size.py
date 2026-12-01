"""I3 class size on the older two-line "CLASS / SECTIONS" layout.

The tables are Docling output for real PDFs, on macOS and on Linux with
different fonts. Expected values are read from the PDFs, not from an earlier
extraction: the earlier reading shifted every value one column late.
"""
from __future__ import annotations

import unittest

from tier4_cleaner import clean

SECTIONS = ["I.301", "I.302", "I.303", "I.304", "I.305", "I.306", "I.307", "I.308"]
SUB_SECTIONS = ["I.309", "I.310", "I.311", "I.312", "I.313", "I.314", "I.315", "I.316"]

HEADING = "## Undergraduate Class Size (provide numbers)\n\n"


def i3(values: dict, qns: list[str]) -> list[str | None]:
    return [values[q]["value"] if q in values else None for q in qns]


class Tier4CleanerI3ClassSizeTest(unittest.TestCase):
    def test_label_in_label_cell_is_not_read_as_a_column(self):
        # Fairleigh Dickinson 2014-15, macOS. The PDF prints
        # 307 778 381 93 20 14 1 / 1594.
        markdown = HEADING + """
|                |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |
|----------------|-------|---------|---------|---------|---------|---------|--------|---------|
| CLASS SECTIONS |   307 |     778 |     381 |      93 |      20 |      14 |      1 |    1594 |

| 2-9   | 10-19   | 20-29   | 30-39   | 40-49   | 50-99   | 100+   | Total - CLASS SUB- SECTIONS   |
|-------|---------|---------|---------|---------|---------|--------|-------------------------------|
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["307", "778", "381", "93", "20", "14", "1", "1594"])
        self.assertEqual(i3(values, SUB_SECTIONS), [None] * 8)

    def test_bare_class_label_under_size_headers(self):
        # Fairleigh Dickinson 2014-15, Linux with the Microsoft core fonts:
        # "SECTIONS" is dropped from the label.
        markdown = HEADING + """
|       |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |
|-------|-------|---------|---------|---------|---------|---------|--------|---------|
| CLASS |   307 |     778 |     381 |      93 |      20 |      14 |      1 |    1594 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["307", "778", "381", "93", "20", "14", "1", "1594"])

    def test_label_split_into_the_total_cell(self):
        # UMass Amherst 2008-09, Linux with the Microsoft core fonts. The PDF
        # prints 297 262 389 275 143 42 28 / 1436 and sub-sections
        # 69 168 89 5 1 1 0 / 333.
        markdown = HEADING + """
|       |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total         |
|-------|-------|---------|---------|---------|---------|---------|--------|---------------|
| CLASS |   297 |     262 |     389 |     275 |     143 |      42 |     28 | SECTIONS 1436 |

|    |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total               |
|----|-------|---------|---------|---------|---------|---------|--------|---------------------|
| 69 |   168 |      89 |       5 |       1 |       1 |       0 |    333 | CLASS SUB- SECTIONS |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["297", "262", "389", "275", "143", "42", "28", "1436"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["69", "168", "89", "5", "1", "1", "0", "333"])

    def test_merged_cells_and_inserted_empty_column(self):
        # Northeastern State 2018-19, Linux with the Microsoft core fonts. The
        # PDF prints 392 401 456 173 58 30 0 / 1510 and sub-sections
        # 15 24 18 0 0 0 0 / 57.
        markdown = HEADING + """
|     | 2-9   | 10-19   |   20-29 | 30-39   | 40-49   | 50-99      | 100+   | Total               |
|-----|-------|---------|---------|---------|---------|------------|--------|---------------------|
| 392 | 401   | 456     |     173 |         | 58      | 30 0       | 1510   | CLASS SECTIONS      |
| 2-9 | 10-19 | 20-29   |         | 30-39   | 40-49   | 50-99 100+ | Total  |                     |
| 15  | 24    | 18      |       0 |         | 0       | 0          | 0 57   | CLASS SUB- SECTIONS |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["392", "401", "456", "173", "58", "30", "0", "1510"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["15", "24", "18", "0", "0", "0", "0", "57"])

    def test_two_counts_merged_in_the_first_cell(self):
        # Northeastern State 2018-19, macOS.
        markdown = HEADING + """
|       | 2-9     |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ | Total    |
|-------|---------|---------|---------|---------|---------|---------|--------|----------|
| CLASS | 392 401 |     456 |     173 |      58 |      30 |       0 |   1510 | SECTIONS |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["392", "401", "456", "173", "58", "30", "0", "1510"])

    def test_label_first_row_with_a_blank_size_keeps_header_positions(self):
        # Not a complete row (100+ is blank), so the header mapping places
        # each count; nothing shifts.
        markdown = HEADING + """
|                |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |
|----------------|-------|---------|---------|---------|---------|---------|--------|---------|
| CLASS SECTIONS |    53 |     323 |     669 |     224 |      59 |       3 |        |    1331 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1331"])

    def test_extra_numbers_in_the_total_cell(self):
        # Williams 2025-26: the header cells carry other text and the total
        # cell adds a mean and a median.
        markdown = """
## Number of Class Sections with Undergraduates Enrolled

| Undergraduate       | 2-9 Size   | 10-19 (provide   | 20-29 numbers)   | 30-39   | 40-49   | 50-99   | 100+   | Total                 |
|---------------------|------------|------------------|------------------|---------|---------|---------|--------|-----------------------|
| CLASS SECTIONS      | 198        | 200              | 61               | 31      | 26      | 11      | 1      | 528 mean=15 median=13 |
|                     | 2-9        | 10-19            | 20-29            | 30-39   | 40-49   | 50-99   | 100+   | Total                 |
| CLASS SUB- SECTIONS | 33         | 62               | 19               | 0       | 0       | 0       | 0      | 114 mean=14 median=14 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["198", "200", "61", "31", "26", "11", "1", "528"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["33", "62", "19", "0", "0", "0", "0", "114"])

    def test_row_without_size_headers_aligns_to_the_total(self):
        # A 2023-24 conversion: the sub-sections row is its own table's
        # header line with the blank 2-9 cell dropped; the PDF has
        # 10-19 = 79 through 100+ = 2 and a total of 396.
        markdown = HEADING + """
| CLASS SUB- - SECTIONS   | 79   | 124   | 169   | 12   | 10   | 2   |   396 |
|-------------------------|------|-------|-------|------|------|-----|-------|
|                         |      |       |       |      |      |     |     0 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SUB_SECTIONS), [None, "79", "124", "169", "12", "10", "2", "396"])

    def test_percentages_beside_counts_are_not_counts(self):
        # A 2007-08 conversion: each count has its share printed under it.
        markdown = HEADING + """
|          | 2-9      | 10-19   | 20-29   | 30-39   | 40-49   | 50-99   | 100+   | Total   |
|----------|----------|---------|---------|---------|---------|---------|--------|---------|
| CLASS    | 139      | 137     | 64      | 21      | 7       | 5       | 1      | 374     |
| SECTIONS | (37.2 %) | (36.6%) | (17.1%) | (5.6%)  | (1.9%)  | (1.3%)  | (0.3%) | (100%)  |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["139", "137", "64", "21", "7", "5", "1", "374"])

    def test_sub_pushed_into_the_total_cell_is_sub_sections(self):
        # A 2016-17 conversion: the second row's label lost "SUB-" to the
        # total cell. Its numbers are sub-sections, not sections.
        markdown = HEADING + """
|                |   2-9 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 | 100+   | Total   |
|----------------|-------|---------|---------|---------|---------|---------|--------|---------|
| CLASS SECTIONS |     9 |      29 |       6 |       5 |       0 |       0 | 0 49   | SUB-    |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), [None] * 8)
        self.assertEqual(i3(values, SUB_SECTIONS), ["9", "29", "6", "5", "0", "0", "0", "49"])

    def test_bare_class_row_without_size_headers_is_not_i3(self):
        markdown = """
| Item  | Value |
|-------|-------|
| CLASS | 120   |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), [None] * 8)


if __name__ == "__main__":
    unittest.main()
