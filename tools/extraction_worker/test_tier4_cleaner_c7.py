from __future__ import annotations

import unittest

from tier4_cleaner import clean

LEVELS = ["Very Important", "Important", "Considered", "Not Considered"]


def c7_values(markdown: str) -> dict[str, str]:
    return {qn: record["value"] for qn, record in clean(markdown).items() if qn.startswith("C.7")}


def grid(*rows: tuple[str, ...], headings: list[str] | None = LEVELS) -> str:
    """A fictional C7 table. ``headings=None`` is a page-split continuation,
    whose first data row stands where the heading would."""
    lines = [("",  *headings), *rows] if headings else list(rows)
    lines.insert(1, ("---",) * len(lines[0]))
    return "## C6-C7: Basis for Selection\n\n" + "\n".join(f"| {' | '.join(cells)} |" for cells in lines) + "\n"


class Tier4CleanerC7Test(unittest.TestCase):
    def test_reads_the_checked_box_and_not_the_first_box(self):
        values = c7_values(grid(
            ("Rigor of secondary school record", "☒", "☐", "☐", "☐"),
            ("Class rank", "☐", "☒", "☐", "☐"),
            ("Standardized test scores", "☐", "☐", "☒", "☐"),
            ("Level of applicant's interest", "☐", "☐", "☐", "☒"),
        ))
        self.assertEqual(values, {
            "C.701": "Very Important",
            "C.702": "Important",
            "C.704": "Considered",
            "C.718": "Not Considered",
        })

    def test_every_factor_checked_very_important_is_kept(self):
        values = c7_values(grid(
            ("Rigor of secondary school record", "☒", "☐", "☐", "☐"),
            ("Class rank", "☒", "☐", "☐", "☐"),
            ("Academic GPA", "☒", "☐", "☐", "☐"),
        ))
        self.assertEqual(set(values.values()), {"Very Important"})
        self.assertEqual(len(values), 3)

    def test_box_and_check_printed_in_the_same_cell(self):
        for box in ("☐", "□", "\u057f", "\u4869"):  # the last two: boxes under a form font
            for check in ("✔", "✓", "・", "4", "✔\ufe0e"):
                with self.subTest(box=box, check=check):
                    values = c7_values(grid(
                        ("Class rank", box, box, f"{box} {check}", box),
                        ("Interview", "", "", box, f"{box * 6} {box} {check}"),
                        ("Work experience", box, check, box, box),
                    ))
                    self.assertEqual(values, {
                        "C.702": "Considered", "C.707": "Not Considered", "C.717": "Important",
                    })

    def test_checks_drawn_with_an_unrelated_symbol(self):
        for check in ("\ue259", "*", "0", "\uf0fc", "√", "x.", "X*", "X (see note)"):
            with self.subTest(check=check):
                values = c7_values(grid(("Class rank", "", "", check, ""), ("Interview", "--", "--", "--", check)))
                self.assertEqual(values, {"C.702": "Considered", "C.707": "Not Considered"})

    def test_no_check_or_two_checks_is_no_answer(self):
        values = c7_values(grid(
            ("Rigor of secondary school record", "☐", "☐", "☐", "☐"),
            ("Class rank", "", "", "", "☐"),
            ("Academic GPA", "--", "--", "--", "--"),
            ("Interview", "X", "", "", "X"),
            ("Work experience", "X X", "", "", ""),
            ("Volunteer work", "Not", "N/A", "28%", ""),
            ("First generation", "", "x", "", ""),
        ))
        self.assertEqual(values, {"C.711": "Important"})

    def test_words_beside_the_check_are_not_checks(self):
        values = c7_values(grid(
            ("Class rank", "Class rank", "", "", "X"),
            ("Academic GPA x", "Academic GPA x", "", "", ""),
            ("Interview", "X", "", "", "Considered"),
        ))
        self.assertEqual(values, {"C.702": "Not Considered", "C.707": "Very Important"})

    def test_two_printed_rows_in_one_table_row_are_not_read(self):
        values = c7_values(grid(
            ("Religious affiliation/commitment Racial/ethnic status", "X", "", "", ""),
            ("Interview Extracurricular activities", "", "X", "", ""),
            ("Work experience", "", "", "X", ""),
        ))
        self.assertEqual(values, {"C.717": "Considered"})

    def test_heading_that_lost_its_first_line(self):
        rows = (
            ("Rigor of secondary school record", "X", "", "", ""),
            ("Class rank", "", "X", "", ""),
            ("Interview", "", "", "X", ""),
            ("State residency", "", "", "", "X"),
        )
        expected = dict(zip(("C.701", "C.702", "C.707", "C.714"), LEVELS))
        self.assertEqual(c7_values(grid(*rows, headings=[*LEVELS[:3], "Considered"])), expected)
        self.assertEqual(c7_values(grid(*rows, headings=["Important", *LEVELS[1:]])), expected)

    def test_page_split_continuation_without_header(self):
        first_page = grid(("Rigor of secondary school record", "", "x", "", ""))
        rest = (
            ("Talent/ability", "x", "", "", ""),
            ("First generation", "", "", "x", ""),
            ("Work experience", "", "", "", "x"),
        )
        self.assertEqual(c7_values(first_page + "\n<!-- image -->\n\n" + grid(*rest, headings=None)), {
            "C.701": "Important",
            "C.709": "Very Important",
            "C.711": "Considered",
            "C.717": "Not Considered",
        })

    def test_continuation_that_lost_a_column_is_not_read(self):
        # Any of the four columns can be the missing one, so the position of
        # a check among the other three does not say its level.
        first_page = grid(("Rigor of secondary school record", "", "x", "", ""))
        rest = (
            ("Character/personal qualities", "x", "", ""),
            ("First generation", "", "x", ""),
            ("Work experience", "", "", "x"),
        )
        self.assertEqual(
            c7_values(first_page + "\n<!-- image -->\n\n" + grid(*rest, headings=None)), {"C.701": "Important"},
        )


if __name__ == "__main__":
    unittest.main()
