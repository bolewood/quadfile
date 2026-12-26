"""C1 counts put in a cell the school left blank, or read off a line that is
not a C1 row (#753). Synthetic rows include regression counts from the cited filings."""
from __future__ import annotations

import unittest

from tier4_cleaner import clean

ROW = "Total first-time, first-year "


def values(markdown: str, year: str = "2025-26", text: str | None = None) -> dict[str, str]:
    result = clean(markdown, canonical_year=year, supplemental_text=text)
    return {qn: rec["value"] for qn, rec in result.items() if qn.startswith("C.1")}


def table(rows: list[tuple], header: tuple = ("Admits", "Total")) -> str:
    lines = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    return "\n".join(lines + ["| " + " | ".join(row) + " |" for row in rows]) + "\n"


class AnswerSheetLineTest(unittest.TestCase):
    RESIDENCY = table(
        [(ROW + "(degree-seeking) who applied", "400", "300"),
         (ROW + "(degree-seeking) who were admitted", "200", "100"),
         (ROW + "(degree-seeking) who enrolled", "80", "70")],
        ("Applicants", "In-State", "Out-of-State"),
    )
    SHEET = (
        "\nC2. Wait list\n\nSort Order Question Number 267 C.101 " + ROW + "students who enrolled "
        "Undergraduate degree-seeking All 176 B.305 Master's degrees 1093 "
        "Enrollment All Number Common Data Set 2025-2026\n"
    )

    def test_numbers_scattered_through_a_line_are_not_counts(self):
        got = values(self.RESIDENCY + self.SHEET)
        self.assertEqual(got["C.121"], "80")
        self.assertEqual(got["C.124"], "70")
        for qn in ("C.118", "C.127", "C.130"):
            self.assertNotIn(qn, got)
        # C.119-C.124 are all the table gives; the sheet adds nothing.
        self.assertEqual(got, values(self.RESIDENCY))

    def test_counts_after_other_words_on_the_line_are_not_the_rows(self):
        flat = self.SHEET.split("\n")[3]
        for extra in (" Unrelated Notes 17 23 57 70 167", " 17 23 57 70 167", " 17 23 57 70 167 9",
                      " " + ROW + "(degree-seeking) who enrolled 17 23 57 70 167"):
            for sheet in (flat + extra + "\n",
                          flat.replace("2025-2026", "2025-2026" + extra + " Sort Order") + "\n"):
                # Directly under the table, and after another question.
                for gap in ("", "\nC2. Wait list\n\n"):
                    with self.subTest(sheet=sheet[-60:], gap=gap):
                        self.assertEqual(values(self.RESIDENCY + gap + sheet), values(self.RESIDENCY))
                with self.subTest(text=sheet[-60:]):
                    self.assertEqual(values(self.RESIDENCY, text=sheet), values(self.RESIDENCY))

    def test_a_row_with_more_counts_than_columns_is_not_read(self):
        label = ROW + "(degree-seeking) who enrolled"
        self.assertEqual(values(f"{label} 17 23 57 70 167 9\n"), {})
        self.assertEqual(values(f"{label} Unrelated Notes 17 23 57 70 167\n"), {})
        self.assertEqual(values(f"{label} 17 23 57 70 167\n")["C.118"], "167")

    def test_sheet_in_the_text_layer(self):
        self.assertEqual(values(self.RESIDENCY, text=self.SHEET), values(self.RESIDENCY))

    def test_year_like_counts_in_a_real_row_are_kept(self):
        got = values(ROW + "(degree-seeking) who enrolled 1,000 600 300 126 2,026\n")
        self.assertEqual(
            [got.get(q) for q in ("C.121", "C.124", "C.127", "C.130", "C.118")],
            ["1000", "600", "300", "126", "2026"],
        )

    def test_shifted_font_header_is_not_a_row_of_counts(self):
        got = values("| STUDENT $33/,&$176 - " + ROW + "(degree-seeking) who applied "
                     "| ,1-67$7( | 287-2)- | ,17(51$7,21$/ | 81.12:1 | 727$/ - 0 0 |\n|--|--|--|--|--|--|\n"
                     "| x | 1 | 2 | 3 | 4 | 5 |\n")
        self.assertEqual(got, {})


class ActiveHeaderTest(unittest.TestCase):
    """Rows under a residency header, with and without table pipes."""

    HEADER = "In-State   Out-of-State   Nonresidents   Unknown   Total\n"
    LABEL = "First-time, first-year (degree-seeking) enrolled"
    QNS = ("C.121", "C.124", "C.127", "C.130", "C.118")

    def row(self, line: str) -> list[str | None]:
        got = values(self.HEADER + line + "\n")
        return [got.get(qn) for qn in self.QNS]

    def test_prose_under_the_header_is_not_a_row(self):
        for line in (
            "Notes on degree-seeking students who enrolled. See unrelated items 17 23 57 70 167",
            "Notes on degree-seeking students who enrolled 17 23 57 70 167",
            "Sort Order Question Number Total " + self.LABEL + " 17 23 57 70 167",
            "Notes on degree-seeking students who enrolled 2025-2026 Notes 17 23 57 70 167",
            "Of 12 degree-seeking students who enrolled 17 23 57 70",
            self.LABEL + " 17 23 57 70 167 9",
        ):
            with self.subTest(line):
                self.assertEqual(self.row(line), [None] * 5)

    def test_a_pipe_table_still_needs_a_row_label(self):
        header = "| Applicants | In-State | Out-of-State | International | Unknown | Total |\n|---|---|---|---|---|---|\n"
        for label in ("Notes on degree-seeking students who enrolled", "Sort Order Question Number " + self.LABEL):
            with self.subTest(label):
                got = values(header + f"| {label} | 17 | 23 | 57 | 70 | 167 |\n")
                self.assertEqual([got.get(qn) for qn in self.QNS], [None] * 5)

    def test_row_starts_the_form_prints(self):
        for start in ("", "Total ", "C1 Total ", "- Total ", "| Total "):
            with self.subTest(start):
                self.assertEqual(self.row(f"{start}{self.LABEL} 17 23 57 70 167"),
                                 ["17", "23", "57", "70", "167"])

    def test_the_term_in_the_label_is_not_a_count(self):
        for term in (" in Fall 2025", " (Fall 2025)", " in 2025", " Fall 2025:"):
            with self.subTest(term):
                self.assertEqual(self.row(f"{self.LABEL}{term} 100 200 30 330"),
                                 ["100", "200", "30", None, "330"])
                self.assertEqual(self.row(f"{self.LABEL}{term} 100 200 30 5 335"),
                                 ["100", "200", "30", "5", "335"])

    def test_counts_that_look_like_years_are_counts(self):
        self.assertEqual(self.row(f"{self.LABEL} 2010 600 40 5 2655"),
                         ["2010", "600", "40", "5", "2655"])
        self.assertEqual(self.row(f"{self.LABEL} in Fall 2006 900 1000 100 6 2006"),
                         ["900", "1000", "100", "6", "2006"])

    def test_sparse_rows_are_kept(self):
        for blank in ("-", "N/A"):
            with self.subTest(blank):
                self.assertEqual(self.row(f"{self.LABEL} 100 {blank} 30 5 135"),
                                 ["100", None, "30", "5", "135"])
        pad = " " * 62
        placed = values(
            pad + "In-State   Out-of-State   International   Unknown   Total\n"
            + f"{self.LABEL} in Fall 2025".ljust(62) + "   100" + " " * 25 + "30" + " " * 19 + "130\n"
        )
        self.assertEqual([placed.get(qn) for qn in self.QNS], ["100", None, "30", None, "130"])


class SexColumnTest(unittest.TestCase):
    def markdown(self, third: str) -> str:
        return "C1 Applications\n\n" + table(
            [(ROW + "who applied", "100", "200", "3", "303"),
             (ROW + "who were admitted", "50", "80", "1", "131")],
            ("", "Men", "Women", third, "Total"),
        )

    def text(self, header: str) -> str:
        return f"{header}\n\n{ROW}who applied   100   200   3   303\n\n{ROW}who were admitted   50   80   1   131\n"

    def test_unknown_column_is_written_once(self):
        for header in ("Men   Women   Unknown Gender   Total",
                       "   Men     Women     Unknown     Total\n                       Gender"):
            with self.subTest(header):
                got = values(self.markdown("Unknown Gender"), "2024-25", self.text(header))
                self.assertEqual((got["C.104"], got["C.108"]), ("3", "1"))
                self.assertNotIn("C.103", got)
                self.assertNotIn("C.107", got)
                self.assertEqual((got["C.117"], got["C.118"]), ("303", "131"))

    def test_another_gender_column_stays_there(self):
        got = values(self.markdown("Another Gender"), "2024-25",
                     self.text("Men   Women   Another Gender   Total"))
        self.assertEqual((got["C.103"], got["C.107"]), ("3", "1"))
        self.assertNotIn("C.104", got)
        self.assertNotIn("C.108", got)

    def test_mens_column_is_not_the_total(self):
        got = values(self.markdown("Unknown"))
        self.assertEqual((got["C.101"], got["C.116"], got["C.117"]), ("100", "303", "131"))


class CopiedCountTest(unittest.TestCase):
    UNKNOWN = ROW + "students of unknown sex who were admitted"

    def markdown(self, unknown: str) -> str:
        return table([(ROW + "males who were admitted", "50", "130"),
                      (ROW + "females who were admitted", "80", "130"),
                      (self.UNKNOWN, unknown, "130")], ("Admits", "Total", ""))

    def text(self, unknown: str) -> str:
        return (f"{ROW}males who were admitted      50\n"
                f"{ROW}females who were admitted    80     130\n"
                f"{self.UNKNOWN}     {unknown}\n\nEnrollees\n")

    def test_count_copied_into_a_row_the_text_shows_blank_is_dropped(self):
        got = values(self.markdown("80"), text=self.text(""))
        self.assertEqual((got["C.104"], got["C.105"]), ("50", "80"))
        self.assertNotIn("C.106", got)

    def test_printed_counts_are_kept(self):
        # Equal to the women's count, a zero, and another number.
        for printed in ("80", "0", "7"):
            with self.subTest(printed):
                got = values(self.markdown(printed), text=self.text(printed))
                self.assertEqual(got["C.106"], printed)

    def test_blank_row_with_a_wrapped_label(self):
        for unknown in ("students of unknown\n    sex", "students of\n    unknown sex"):
            text = (f"{ROW}males who were admitted     50\n{ROW}females who were admitted   80\n"
                    f"{ROW}{unknown} who were admitted")
            with self.subTest(unknown):
                self.assertNotIn("C.106", values(self.markdown("80"), text=text + "\n\nEnrollees\n"))
                # The row's own count: at its end, below, above, or on its first line.
                for printed in (text + "   80\n", text + "\n      80\n",
                                text.replace(f"{ROW}students", f"      80\n{ROW}students") + "\n",
                                text.replace("\n    ", "     80\n    ") + "\n"):
                    self.assertEqual(values(self.markdown("80"), text=printed)["C.106"], "80")

    def small(self, total: str) -> str:
        return table([(ROW + "males who were admitted", "5"), (ROW + "females who were admitted", "3"),
                      (self.UNKNOWN, "3"), (ROW + "students who were admitted", total)])

    def test_a_blank_layout_row_does_not_disprove_an_equal_load_count(self):
        for load, qn in (("full", "C.114"), ("part", "C.115")):
            prefix = f"Total {load}-time, first-time, first-year "
            rows = [(prefix + "males who enrolled", "5"), (prefix + "females who enrolled", "3"),
                    (prefix + "students of unknown sex who enrolled", "3"), (ROW + "students who enrolled", "11")]
            text = "\n".join(label + "  " + ("" if "unknown" in label else n) for label, n in rows)
            with self.subTest(load):
                self.assertEqual(values(table(rows), text=text)[qn], "3")

    def test_small_counts_go_by_the_printed_total(self):
        text = self.text("").replace("  50\n", "  5\n").replace("80     130", "3")
        self.assertNotIn("C.106", values(self.small("8"), text=text))
        self.assertEqual(values(self.small("11"), text=text)["C.106"], "3")

    def test_no_text_layer_or_a_different_count_is_no_evidence_of_a_copy(self):
        self.assertEqual(values(self.markdown("80"))["C.106"], "80")
        self.assertEqual(values(self.markdown("7"), text=self.text(""))["C.106"], "7")
        self.assertEqual(values(self.markdown("0"), text=self.text(""))["C.106"], "0")


class BlankResidencyCellTest(unittest.TestCase):
    LABEL = ROW + "(degree-seeking) who were admitted"

    def check(self, got: dict[str, str]) -> None:
        self.assertEqual([got.get(q) for q in ("C.120", "C.123", "C.126", "C.129", "C.117")],
                         ["219", "2813", "288", None, "3320"])

    def test_markdown_blank_unknown_cell(self):
        for blank in ("-", ""):
            with self.subTest(blank):
                self.check(values(
                    f"| {'Applicants'.ljust(len(self.LABEL))} |   In-State |   Out-of-State |   International | Unknown   |   Total |\n"
                    "|---|---|---|---|---|---|\n"
                    f"| {self.LABEL} |        219 |          2,813 |             288 | {blank:<9} |   3,320 |\n"))

    def test_dash_outside_a_table_keeps_its_column(self):
        got = values(f"{self.LABEL} 219 - 288 12 519\n")
        self.assertEqual([got.get(q) for q in ("C.120", "C.123", "C.126", "C.129", "C.117")],
                         ["219", None, "288", "12", "519"])

    def test_text_layer_dash(self):
        self.check(values("", text=(
            f"{' ' * 66}In-State      Out-of-State     International   Unknown   Total\n"
            f"{self.LABEL}      219          2,813             288       -     3,320\n")))


class SummedTotalTest(unittest.TestCase):
    TEXT = f"{ROW}men who applied      40\n{ROW}women who applied    60\n"

    def residency(self, total: str) -> str:
        # Plain lines, which only the line reader takes a total from.
        return ("Applicants   In-State   Out-of-State   International   Unknown   Total\n"
                f"{ROW}(degree-seeking) who applied   50   30   20   5   {total}\n")

    def test_printed_total_beats_the_sum(self):
        for printed in ("105", "95"):
            self.assertEqual(values(self.residency(printed), text=self.TEXT)["C.116"], printed)

    LOST = (
        "Total first-time, first-year            who applied    3\n",
        # Split inside its words, the sex in a shifted font.
        "Total first-ti      me, f    irst-ye   ar XQNQRZQ VH[who applied 3\n",
    )

    def test_no_sum_above_a_counted_row_whose_sex_is_lost(self):
        for lost in self.LOST:
            with self.subTest(lost):
                for text in (self.TEXT + lost, self.TEXT + "     60\n\n" + lost):
                    got = values("", text=text)
                    self.assertEqual((got["C.101"], got["C.102"]), ("40", "60"))
                    self.assertNotIn("C.103", got)
                    self.assertNotIn("C.116", got)
                got = values(self.residency("103"), text=self.TEXT + lost)
                self.assertEqual(got["C.116"], "103")

    def test_other_rows_leave_the_sum(self):
        lost = self.LOST[1]
        for row in (
            lost.replace("applied", "were admitted"),
            lost.replace("3", "0"),
            lost.replace("3", "100"),
            "Applicants by residency\n" + lost,
            f"{ROW}who applied   103\n",
            f"{ROW}students who applied   103\n",
            f"{ROW}(degree-seeking) who applied   103\n",
            "Applicants from in state\nTotal first-time, first-year in-state who applied   30\n",
            "Of these, 3 who applied\n",
            f"{ROW}XQNQRZQ who applied\n",
        ):
            with self.subTest(row):
                self.assertEqual(values("", text=self.TEXT + row)["C.116"], "100")

    def test_readable_third_row_is_added(self):
        text = self.TEXT + f"{ROW}students of unknown sex who applied   3\n"
        self.assertEqual(values("", text=text)["C.116"], "103")

    def test_printed_zero_does_not_replace_the_sum(self):
        self.assertEqual(values(self.residency("0"), text=self.TEXT)["C.116"], "100")


if __name__ == "__main__":
    unittest.main()
