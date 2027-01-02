from __future__ import annotations

import unittest
from pathlib import Path
from unittest import mock

import tier4_extractor
from tier4_cleaner import _get_schema, c7_levels_from_word_positions, c7_unplaced_fields, clean

LEVELS = ["Very Important", "Important", "Considered", "Not Considered"]


def c7_values(markdown: str) -> dict[str, str]:
    return {qn: record["value"] for qn, record in clean(markdown).items() if qn.startswith("C.7")}


def grid(*rows: tuple[str, ...], headings: list[str] | None = LEVELS) -> str:
    """A fictional C7 table. ``headings=None`` is a page-split continuation,
    whose first data row stands where the heading would."""
    lines = [("",  *headings), *rows] if headings else list(rows)
    lines.insert(1, ("---",) * len(lines[0]))
    return "## C6-C7: Basis for Selection\n\n" + "\n".join(f"| {' | '.join(cells)} |" for cells in lines) + "\n"


FACTORS = (
    ("Rigor of secondary school record", "C.701"), ("Class rank", "C.702"), ("Academic GPA", "C.703"),
    ("Standardized test scores", "C.704"), ("Application Essay", "C.705"), ("Interview", "C.707"),
    ("First generation", "C.711"), ("Work experience", "C.717"),
)


def full_grid(check: str, box: str = "", columns=(0, 1, 2, 3, 3, 2, 1, 0)) -> tuple[str, dict[str, str]]:
    """Eight rows with one check each, and the answers they print."""
    rows = [
        (label, *(check if i == column else box for i in range(4)))
        for (label, _), column in zip(FACTORS, columns)
    ]
    return grid(*rows), {qn: LEVELS[column] for (_, qn), column in zip(FACTORS, columns)}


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
            for check in ("✔", "✓", "✔\ufe0e"):
                with self.subTest(box=box, check=check):
                    values = c7_values(grid(
                        ("Class rank", box, box, f"{box} {check}", box),
                        ("Interview", "", box, box, f"{box * 6} {box} {check}"),
                        ("Work experience", box, check, box, box),
                    ))
                    self.assertEqual(values, {
                        "C.702": "Considered", "C.707": "Not Considered", "C.717": "Important",
                    })

    def test_recognized_checks_and_their_notes(self):
        for check in ("X", "x.", "☒", "√", "\uf0fc", "checked", "X*", "X†", "X¹", "X 1", "X (see note)"):
            with self.subTest(check=check):
                values = c7_values(grid(("Class rank", "", "", check, ""), ("Interview", "--", "--", "--", check)))
                self.assertEqual(values, {"C.702": "Considered", "C.707": "Not Considered"})

    def test_an_unknown_symbol_is_a_check_only_when_the_whole_grid_says_so(self):
        for check, box in (("\ue259", ""), ("*", ""), ("・", "☐"), ("4", "☐")):
            with self.subTest(check=check):
                markdown, answers = full_grid(check, box)
                self.assertEqual(c7_values(markdown), answers)
        for check in ("?", "!", "*", "1", "N", "\ue259"):
            with self.subTest(stray=check):
                values = c7_values(grid(
                    ("Class rank", check, "", "", ""), ("Academic GPA", "X", "", "", ""), ("Interview", "", "X", "", ""),
                ))
                self.assertEqual(values, {"C.703": "Very Important", "C.707": "Important"})
        # No box beside the digits; no ordinary check, but only one column.
        self.assertEqual(c7_values(full_grid("4")[0]), {})
        self.assertEqual(c7_values(full_grid("?", columns=(0,) * 8)[0]), {})

    def test_a_second_or_unexplained_mark_withholds_the_row(self):
        for cells in (
            ("X†", "X", "", ""), ("X", "☒", "", ""), ("X", "X¹", "", ""), ("X", "", "checked", ""),
            ("X", "?", "", ""), ("X", "", "", "1"), ("X", "\ue259", "", ""),
        ):
            with self.subTest(cells=cells):
                values = c7_values(grid(("Class rank", *cells), ("Interview", "", "X", "", "")))
                self.assertEqual(values, {"C.707": "Important"})
        # A footnote sign in its own cell is not a check.
        self.assertEqual(c7_values(grid(("Class rank", "X", "*", "", ""))), {"C.702": "Very Important"})

    def test_repeated_factor_rows(self):
        self.assertEqual(c7_values(grid(
            ("Class rank", "X", "", "", ""), ("Class rank", "", "X", "", ""),
            ("Interview", "", "X", "", ""), ("Interview", "", "X", "", ""),
            ("Academic GPA", "", "", "", ""), ("Academic GPA", "X", "", "", ""),
            ("Work experience", "X", "X", "", ""), ("Work experience", "X", "", "", ""),
        )), {"C.707": "Important", "C.703": "Very Important"})

    def test_a_column_without_a_certain_heading_still_counts(self):
        rows = (("Class rank", "X", "X", "", ""), ("Interview", "", "X", "", ""), ("Academic GPA", "", "", "X", ""))
        self.assertEqual(
            c7_values(grid(*rows, headings=["Very Important", "", "Considered", "Not Considered"])),
            {"C.703": "Considered"},
        )

    def test_headings_out_of_form_order_are_not_repaired(self):
        rows = (("Class rank", "X", "", "", ""), ("Interview", "", "X", "", ""), ("Academic GPA", "", "", "X", ""))
        self.assertEqual(
            c7_values(grid(*rows, headings=["Important", "Considered", "Important", "Not Considered"])),
            {"C.707": "Considered"},
        )
        self.assertEqual(
            c7_values(grid(*rows, headings=["Important", "Important", "Considered", "Considered"])),
            {"C.702": "Very Important", "C.707": "Important", "C.703": "Considered"},
        )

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
            ("Interview Talent or ability", "X", "", "", ""),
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

    def test_continuation_rows_of_mixed_widths_are_not_read(self):
        self.assertEqual(c7_values(grid(
            ("Class rank", "X", "", "", ""), ("Interview", "", "X", ""), ("Academic GPA", "", "", "X"), headings=None,
        )), {})

    def test_question_title_spread_over_the_columns_is_no_heading(self):
        title = "Relative importance of each of the following factors"
        values = c7_values(grid(
            ("Class rank", "X", "", "", ""), ("Interview", "", "", "X", ""), ("Work experience", "", "", "", "X"),
            headings=[title] * 4,
        ))
        self.assertEqual(values, {"C.702": "Very Important", "C.707": "Considered", "C.717": "Not Considered"})


MIDDLES = (300.0, 380.0, 460.0, 540.0)


def words(text: str, left: float, top: float) -> list[tuple[float, float, float, float, str]]:
    out = []
    for word in text.split():
        out.append((left, top, left + 5 * len(word), top + 10, word))
        left += 5 * len(word) + 3
    return out


def page(*rows: tuple[str, tuple[float, ...]], headed: bool, left: float = 100) -> list:
    """Words of a fictional C7 page: (label, middles of its checks) per row."""
    out = []
    if headed:
        for level, middle in zip(LEVELS, MIDDLES):
            out += words(level, middle - (5 * len(level.replace(" ", "")) + 3 * level.count(" ")) / 2, 80)
    for i, (label, checks) in enumerate(rows):
        out += words(label, left, 100 + 15 * i)
        out += [(x - 2.5, 100 + 15 * i, x + 2.5, 110 + 15 * i, "X") for x in checks]
    return out


class C7WordPositionsTest(unittest.TestCase):
    FIRST = (("Class rank", (300.0,)), ("Interview", (541.0,)))
    REST = (("First generation", (380.0,)), ("Volunteer work", (460.0,)), ("Work experience", (540.0,)))

    def read(self, *pages: list) -> dict[str, str]:
        found = c7_levels_from_word_positions(list(pages), _get_schema(None))
        return {qn: record["value"] for qn, record in found.items()}

    def test_reads_the_heading_over_each_check_and_over_the_page_break(self):
        self.assertEqual(self.read(page(*self.FIRST, headed=True), page(*self.REST, headed=False)), {
            "C.702": "Very Important", "C.707": "Not Considered",
            "C.711": "Important", "C.716": "Considered", "C.717": "Not Considered",
        })

    def test_page_that_is_not_aligned_with_the_headings_is_not_read(self):
        first = page(*self.FIRST, headed=True)
        only_first = {"C.702": "Very Important", "C.707": "Not Considered"}
        self.assertEqual(self.read(first, page(*self.REST, headed=False, left=140)), only_first)
        self.assertEqual(self.read(first, words("Other text", 100, 100), page(*self.REST, headed=False)), only_first)
        self.assertEqual(self.read(page(*self.REST, headed=False)), {})

    def test_check_between_columns_or_two_checks_is_no_answer(self):
        self.assertEqual(self.read(page(
            ("Class rank", (340.0,)), ("Interview", (300.0, 460.0)), ("Work experience", ()),
            ("State residency", (460.0,)), headed=True,
        )), {"C.714": "Considered"})

    def test_worker_fills_only_the_rows_the_table_could_not_place(self):
        markdown = grid(("Class rank", "", "X", "", "")) + "\n<!-- image -->\n\n" + grid(
            ("First generation", "X", "", ""), ("Volunteer work", "", "X", ""), ("Work experience", "", "", "X"),
            headings=None,
        )
        schema = _get_schema(None)
        self.assertEqual(c7_unplaced_fields(markdown, schema), {"C.711", "C.716", "C.717"})
        pages = [page(*self.FIRST, headed=True), page(*self.REST, headed=False)]
        values = clean(markdown)
        with mock.patch.object(tier4_extractor, "_extract_word_positions", return_value=pages):
            filled = tier4_extractor._fill_unplaced_c7_rows(values, markdown, Path("unused.pdf"), None)
        self.assertEqual(filled, ["C.711", "C.716", "C.717"])
        # The table's own reading of Class rank stands, and Interview, which
        # the table does not print, is not added.
        self.assertEqual({qn: record["value"] for qn, record in values.items() if qn.startswith("C.7")}, {
            "C.702": "Important", "C.711": "Important", "C.716": "Considered", "C.717": "Not Considered",
        })
        with mock.patch.object(tier4_extractor, "_extract_word_positions", side_effect=AssertionError):
            complete = grid(("Class rank", "", "X", "", ""))
            self.assertEqual(tier4_extractor._fill_unplaced_c7_rows(clean(complete), complete, Path("x"), None), [])


if __name__ == "__main__":
    unittest.main()
