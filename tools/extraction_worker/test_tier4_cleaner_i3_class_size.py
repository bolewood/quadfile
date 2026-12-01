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


    def test_count_joined_to_the_label_under_a_size_header(self):
        # A 2025-26 conversion: the label column's header is "2-9" and the
        # label cell holds the first count.
        markdown = HEADING + """
| 2-9                |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |
|--------------------|---------|---------|---------|---------|---------|--------|---------|
| CLASS SECTIONS 394 |     984 |    1110 |     559 |     201 |     221 |     44 |    3513 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["394", "984", "1110", "559", "201", "221", "44", "3513"])

    def test_count_joined_to_the_label_with_a_messy_header(self):
        markdown = HEADING + """
| 2-9                |       | 10-19 20-29   | 30-39   | 40-49   | 50-99   | 100+   | Total               |
|--------------------|-------|---------------|---------|---------|---------|--------|---------------------|
| CLASS SECTIONS 192 | 320   | 214           | 108     | 41      | 27      | 0 902  |                     |
| 2-9                | 10-19 | 20-29         | 30-39   | 40-49   | 50-99   | 100+   | Total               |
| 25                 | 32    | 24            | 16      | 11      | 5       | 0 113  | CLASS SUB- SECTIONS |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["192", "320", "214", "108", "41", "27", "0", "902"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["25", "32", "24", "16", "11", "5", "0", "113"])

    def test_size_header_the_form_names_differently(self):
        # Cal Poly 1999-2000: the first size is "Less than 10".
        markdown = HEADING + """
|                |   Less than 10 |   10-19 |   20-29 |   30-39 |   40-49 |   50-99 |   100+ |   Total |
|----------------|----------------|---------|---------|---------|---------|---------|--------|---------|
| CLASS SECTIONS |            122 |     317 |     416 |     407 |     191 |      77 |     19 |   1,549 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["122", "317", "416", "407", "191", "77", "19", "1549"])

class Tier4CleanerI3ReviewCasesTest(unittest.TestCase):
    """Inputs from the review of the first version (constructed, not seen in
    the saved conversions unless noted)."""

    def test_bare_class_with_sub_sections_in_the_total_cell(self):
        markdown = HEADING + """
|       | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total            |
|-------|-----|-------|-------|-------|-------|-------|------|------------------|
| CLASS |  69 |   168 |    89 |     5 |     1 |     1 |    0 | SUB-SECTIONS 333 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), [None] * 8)
        self.assertEqual(i3(values, SUB_SECTIONS), ["69", "168", "89", "5", "1", "1", "0", "333"])

    def test_bare_class_rows_with_the_second_line_below(self):
        markdown = HEADING + """
|              | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS        |  53 |   323 |   669 |   224 |    59 |     3 |      |  1331 |
| SECTIONS     |     |       |       |       |       |       |      |       |
| CLASS        |  10 |    20 |     5 |     0 |     0 |     0 |    0 |    35 |
| SUB-SECTIONS |     |       |       |       |       |       |      |       |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1331"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["10", "20", "5", "0", "0", "0", "0", "35"])

    def test_zero_to_one_column_with_a_blank_size(self):
        # Older forms have a 0-1 column; a blank 100+ must not let the sum
        # check slide every count one size.
        markdown = HEADING + """
|                | 0-1 | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|----------------|-----|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS |  12 |  53 |   323 |   669 |   224 |    59 |     3 |      |  1343 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1343"])

    def test_annotation_in_the_total_cell_of_an_incomplete_row(self):
        markdown = HEADING + """
|                | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total                |
|----------------|-----|-------|-------|-------|-------|-------|------|----------------------|
| CLASS SECTIONS |   0 |     2 |     5 |     6 |     2 |     0 |      | 15 mean=30 median=31 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["0", "2", "5", "6", "2", "0", None, "15"])

    def test_digits_in_the_label_are_not_counts(self):
        markdown = HEADING + """
|                        | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|------------------------|-----|-------|-------|-------|-------|-------|------|-------|
| I-3 CLASS SUB-SECTIONS |   2 |     3 |     0 |     0 |     0 |     0 |    8 |    13 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SUB_SECTIONS), ["2", "3", "0", "0", "0", "0", "8", "13"])

    def test_whole_number_percentages_are_not_counts(self):
        markdown = HEADING + """
|                | 2-9          | 10-19        | 20-29       | 30-39      | 40-49     | 50-99     | 100+    | Total       |
|----------------|--------------|--------------|-------------|------------|-----------|-----------|---------|-------------|
| CLASS SECTIONS | 139 (37.3 %) | 137 (36.7 %) | 64 (17.2 %) | 21 (5.6 %) | 7 (1.9 %) | 5 (1.3 %) | 0 (0 %) | 373 (100 %) |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["139", "137", "64", "21", "7", "5", "0", "373"])

    def test_no_header_row_with_a_trailing_empty_cell(self):
        markdown = HEADING + """
| CLASS SUB- - SECTIONS | 79 | 124 | 169 | 12 | 10 | 2 | 396 |   |
|-----------------------|----|-----|-----|----|----|---|-----|---|
|                       |    |     |     |    |    |   |   0 |   |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SUB_SECTIONS), [None, "79", "124", "169", "12", "10", "2", "396"])

    def test_label_with_a_prefix(self):
        markdown = HEADING + """
|                              | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|------------------------------|-----|-------|-------|-------|-------|-------|------|-------|
| Undergraduate Class Sections |  53 |   323 |   669 |   224 |    59 |     3 |      |  1331 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1331"])

    def test_banner_header_above_the_size_row(self):
        markdown = HEADING + """
| Class Size     | Undergraduate | Class | Sections | (provide | numbers) |       |      | Total |
|----------------|---------------|-------|----------|----------|----------|-------|------|-------|
|                | 2-9           | 10-19 | 20-29    | 30-39    | 40-49    | 50-99 | 100+ | Total |
| CLASS SECTIONS | 53            | 323   | 669      | 224      | 59       | 3     |      | 1331  |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1331"])

    def test_bare_class_row_in_a_table_of_totals_is_not_i3(self):
        markdown = """
|       | Men | Total | Women | Total | FT | Total | PT | Total |
|-------|-----|-------|-------|-------|----|-------|----|-------|
| CLASS |  10 |    20 |    30 |    40 |  5 |    15 | 10 |   130 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), [None] * 8)

    def test_sub_in_the_label_note_stays_sections(self):
        markdown = HEADING + """
|                                         | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|-----------------------------------------|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS (excluding sub-sections) | 307 |   778 |   381 |    93 |    20 |    14 |    1 |  1594 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["307", "778", "381", "93", "20", "14", "1", "1594"])

    def test_percentage_row_adds_nothing(self):
        markdown = HEADING + """
|                    | 2-9   | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------------|-------|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS     |    53 |   323 |   669 |   224 |    59 |     3 |      |  1331 |
| CLASS SECTIONS (%) |  4.0% | 24.3% | 50.3% | 16.8% |  4.4% |  0.2% | 0.0% |  100% |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "669", "224", "59", "3", None, "1331"])

    def test_spreadsheet_numbers_with_a_zero_fraction(self):
        # Saint Joseph's 2023-24 prints numbers from Excel as "3,721.0".
        markdown = HEADING + """
|                | 2-9   | 10-19   | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total   |
|----------------|-------|---------|-------|-------|-------|-------|------|---------|
| CLASS SECTIONS | 255.0 | 1,021.0 | 515.0 | 101.0 | 23.0  | 12.0  | 2.0  | 1,929.0 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["255", "1021", "515", "101", "23", "12", "2", "1929"])


class Tier4CleanerI3FollowUpCasesTest(unittest.TestCase):
    """Inputs from the follow-up review round (constructed)."""

    def test_bare_class_row_followed_by_the_sub_sections_data_row(self):
        markdown = HEADING + """
|                    | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------------|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS              |  53 |   323 |   190 |   120 |    80 |    50 |   15 |   831 |
| CLASS SUB-SECTIONS |  10 |    20 |    30 |     5 |     2 |     1 |    0 |    68 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["53", "323", "190", "120", "80", "50", "15", "831"])
        self.assertEqual(i3(values, SUB_SECTIONS), ["10", "20", "30", "5", "2", "1", "0", "68"])

    def test_count_in_the_label_without_a_size_over_it(self):
        markdown = HEADING + """
|                    | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------------|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS 394 | 100 |   200 |    50 |    30 |    20 |     5 |  799 |       |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["394", "100", "200", "50", "30", "20", "5", "799"])

    def test_footnote_in_the_label_is_not_a_count(self):
        markdown = HEADING + """
| 2-9                | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------------|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS (1) |   100 |   200 |    50 |    30 |    20 |    5 |   405 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), [None, "100", "200", "50", "30", "20", "5", "405"])

    def test_dash_for_a_blank_size_with_a_zero_to_one_column(self):
        markdown = HEADING + """
|                | 0-1 | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|----------------|-----|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS |   5 |  10 |    20 |    30 |    40 |    50 |    60 |    - |   215 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["10", "20", "30", "40", "50", "60", None, "215"])

    def test_total_written_as_n_equals(self):
        markdown = HEADING + """
|                | 2-9 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|----------------|-----|-------|-------|-------|-------|-------|------|-------|
| CLASS SECTIONS |  10 |    20 |    30 |    40 |    50 |    60 |    5 | N=215 |
"""
        values = clean(markdown)
        self.assertEqual(i3(values, SECTIONS), ["10", "20", "30", "40", "50", "60", "5", "215"])

    def test_lowercase_dotted_item_code(self):
        markdown = HEADING + """
|                    | Less than 10 | 10-19 | 20-29 | 30-39 | 40-49 | 50-99 | 100+ | Total |
|--------------------|--------------|-------|-------|-------|-------|-------|------|-------|
| i.3 CLASS SECTIONS |           10 |    20 |    30 |    40 |    50 |    60 |      |   210 |
"""
        values = clean(markdown)
        # The item code is not a count. "Less than 10" on an incomplete row
        # has no safe mapping, so I.301 stays empty.
        self.assertEqual(i3(values, SECTIONS), [None, "20", "30", "40", "50", "60", None, "210"])

if __name__ == "__main__":
    unittest.main()
