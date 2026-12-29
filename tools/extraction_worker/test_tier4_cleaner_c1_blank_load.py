"""A blank part-time row is not a printed 0 (#753): full-time counts alone never
become a count of everyone who enrolled. All rows here are invented."""
from __future__ import annotations

import unittest

from tier4_cleaner import _c1_row_load, clean

FT = "Total full-time, first-time, first-year "
PT = "Total part-time, first-time, first-year "
ALL = "Total first-time, first-year "
MEN, WOMEN, UNKNOWN = "men who enrolled", "women who enrolled", "students of unknown sex who enrolled"
# (men, women, everyone) who enrolled, whatever their load.
EVERYONE = ("C.107", "C.108", "C.118")


def values(markdown: str = "", text: str | None = None, year: str = "2025-26") -> dict[str, str]:
    result = clean(markdown, canonical_year=year, supplemental_text=text)
    return {qn: str(rec["value"]) for qn, rec in result.items() if qn.startswith("C.1")}


def lines(*rows: tuple[str, str]) -> str:
    return "".join(f"{label}     {value}\n" for label, value in rows)


def table(*rows: tuple[str, ...], header: tuple[str, ...] = ("Enrollees", "Total")) -> str:
    out = ["| " + " | ".join(header) + " |", "|" + "---|" * len(header)]
    return "\n".join(out + ["| " + " | ".join(row) + " |" for row in rows]) + "\n\n"


def by_load(men_pt: str, women_pt: str) -> list[tuple[str, str]]:
    return [(FT + MEN, "100"), (PT + MEN, men_pt), (FT + WOMEN, "120"), (PT + WOMEN, women_pt)]


class BlankLoadCase(unittest.TestCase):
    def everyone(self, got: dict[str, str], *expected: str | None) -> None:
        self.assertEqual(tuple(got.get(qn) for qn in EVERYONE), expected)


class LayoutRowsTest(BlankLoadCase):
    def test_a_blank_part_time_row_leaves_no_total(self):
        for men, women in (("", ""), ("5", ""), ("", "6"), ("0", ""), ("-", "-")):
            with self.subTest(men=men, women=women):
                got = values(text=lines(*by_load(men, women)))
                self.assertNotIn("C.118", got)
                self.assertEqual((got["C.110"], got["C.112"]), ("100", "120"))
                self.assertNotIn("C.119", values(text=lines(*by_load(men, women)), year="2024-25"))

    def test_unmapped_category_blocks_partial_sum_only(self):
        for year, label, total in [("2025-26", "students of another gender who enrolled", "C.118"),
                                   ("2023-24", UNKNOWN, "C.119")]:
            for pt, expected in [("", None), ("2", "236")]:
                text = lines(*by_load("5", "6"), (FT + label, "3"), (PT + label, pt))
                got = clean("", canonical_year=year, supplemental_text=text)
                self.assertEqual(got.get(total, {}).get("value"), expected)
                if year == "2023-24":
                    self.assertEqual(got["C.109"]["labelSchema"], "2024-25")
                self.assertEqual(any(v.get("incomplete_enrollment") for v in got.values()), expected is None)

    def test_unmapped_count_visible_only_in_markdown(self):
        label = "students of another gender who enrolled"
        rows = by_load("5", "6")
        md = table(*rows, (FT + label, "3"), (PT + label, ""))
        for layout in (None, lines(*rows)):
            got = clean(md, canonical_year="2025-26", supplemental_text=layout)
            self.assertNotIn("C.118", got)
            self.assertTrue(any(v.get("incomplete_enrollment") for v in got.values()))

    def test_a_missing_part_time_row_leaves_no_total(self):
        rows = by_load("5", "6")
        for kept in (rows[:3], rows[::2]):
            self.assertNotIn("C.118", values(text=lines(*kept)))

    def test_printed_counts_and_zeros_are_summed(self):
        self.everyone(values(text=lines(*by_load("0", "0"))), "100", "120", "220")
        self.everyone(values(text=lines(*by_load("5", "6"))), "105", "126", "231")

    def test_a_zero_only_the_table_prints_completes_the_rows(self):
        text = lines(*by_load("", ""))
        self.everyone(values(table(*by_load("0", "0")), text), "100", "120", "220")
        self.assertNotIn("C.118", values(table(*by_load("", "")), text))
        self.assertNotIn("C.118", values(table(*by_load("0", "")), text))

    def test_further_categories(self):
        rows = by_load("5", "6")
        for full, part, total in (("3", "1", "235"), ("0", "0", "231"), ("", "", "231"), ("3", "", None)):
            with self.subTest(full=full, part=part):
                got = values(text=lines(*rows, (FT + UNKNOWN, full), (PT + UNKNOWN, part)))
                self.assertEqual(got.get("C.118"), total)

    def test_direct_rows_for_everyone(self):
        direct = [(ALL + MEN, "105"), (ALL + WOMEN, "126")]
        self.assertEqual(values(text=lines(*direct))["C.118"], "231")
        self.assertEqual(values(text=lines(*direct, *by_load("", "")))["C.118"], "231")
        # One of them blank: neither it nor the full-time rows make a total.
        mixed = [direct[0], (ALL + WOMEN, ""), *by_load("", "")]
        self.assertNotIn("C.118", values(text=lines(*mixed)))

    def test_a_sex_blank_at_every_stage_has_no_students(self):
        stages = [(ALL + sex + " who " + stage, n) for stage, n in (("applied", "900"), ("were admitted", "400"))
                  for sex, n in (("men", ""), ("women", n))]
        men = [(FT + MEN, ""), (PT + MEN, "")]
        women = [(FT + WOMEN, "120")]
        self.assertEqual(values(text=lines(*stages, *men, *women, (PT + WOMEN, "6")))["C.118"], "126")
        self.assertNotIn("C.118", values(text=lines(*stages, *men, *women, (PT + WOMEN, ""))))
        # Men applied, so their blank enrolled rows are unknown.
        applied = [(ALL + "men who applied", "50"), *stages[1:]]
        self.assertNotIn("C.118", values(text=lines(*applied, *men, *women, (PT + WOMEN, "6"))))


class PrintedTotalTest(BlankLoadCase):
    RESIDENCY = table((ALL + "(degree-seeking) who enrolled", "100", "90", "30", "10", "230"),
                      header=("Enrollees", "In-State", "Out-of-State", "International", "Unknown", "Total"))

    def test_printed_total_in_older_numbering(self):
        for year in ("2023-24", "2024-25"):
            self.assertEqual(values(self.RESIDENCY, lines(*by_load("6", "6")), year)["C.119"], "230")

    def test_a_printed_total_stands_beside_blank_or_counted_rows(self):
        for part in ("", "0", "6"):
            text = lines(*by_load(part, part))
            with self.subTest(part):
                self.assertEqual(values(self.RESIDENCY, text)["C.118"], "230")
                self.assertEqual(values("", text + self.RESIDENCY.replace("|", "  "))["C.118"], "230")
                # On a row in a table of its own.
                self.assertEqual(values(table((ALL + "who enrolled", "230")), text)["C.118"], "230")


class OtherLayoutsTest(BlankLoadCase):
    SEXES = ("", "Men", "Women", "Unknown", "Total")

    def compact(self, *rows: tuple[str, ...]) -> str:
        return table(("Applied", "900", "800", "3", "1703"), ("Admitted", "400", "380", "1", "781"),
                     ("Full-time enrolled", "100", "120", "0", "220"), *rows, header=self.SEXES)

    def test_one_column_per_sex(self):
        for part in ([("Part-time enrolled", "", "", "", "")], []):
            self.everyone(values(self.compact(*part)), None, None, None)
        self.everyone(values(self.compact(("Part-time enrolled", "5", "6", "", ""))), "105", "126", None)
        self.everyone(values(self.compact(("Part-time enrolled", "0", "0", "0", "0"))), "100", "120", "220")

    def test_a_residency_total_beats_the_column_sum(self):
        residency = table(("Applied", "1000", "700", "3", "1703"), ("Admitted", "500", "280", "1", "781"),
                          ("Enrolled", "150", "79", "3", "232"),
                          header=("Category", "In-state", "Out-of-state", "International", "Total"))
        got = values(self.compact(("Part-time enrolled", "5", "6", "0", "11")) + residency)
        self.assertEqual(got["C.118"], "232")

    def test_tableau_export(self):
        block = ("C1. Applications\n\nCategory   Unit load   Males   Females   Unknown\n"
                 "Applied   All   900   800   3\nAdmitted   All   400   380   1\n"
                 "Enrolled   Full-Time   100   120   0\n           Part-Time{}\n\nC2. Wait list\n")
        self.everyone(values(block.format("")), None, None, None)
        self.everyone(values(block.format("   5")), None, None, None)
        self.everyone(values(block.format("   0   0   0")), "100", "120", "220")
        self.everyone(values(block.format("\n   All   105   126   0")), "105", "126", "231")

    def test_stacked_lines(self):
        def stack(enrolled: str, part: str) -> str:
            return ("Application Data by Sex\nMen\nWomen\nTotal\nApplications\n900\n800\n1,700\n"
                    f"Admits\n400\n380\n780\nEnrolled\n{enrolled}Full-time\n100\n120\n220\nPart-time\n{part}"
                    "\nApplication Data by Residency\nIn-State\nOut-of-State\nInternational\nTotal\n"
                    "Applications\n1,000\n600\n100\n1,700\n")
        got = values(stack("", ""))
        self.everyone(got, None, None, None)
        self.assertNotIn("C.111", got)  # not the residency table's counts
        self.everyone(values(stack("105\n126\n231\n", "5\n6\n11\n")), "105", "126", "231")

    def test_a_full_time_row_is_not_the_row_for_everyone(self):
        header = ("Enrollees", "In-State", "Out-of-State", "International", "Unknown", "Total")
        row = (FT + "(degree-seeking) who enrolled", "100", "90", "20", "10", "220")
        self.assertEqual(values(table(row, header=header)), {})
        self.assertEqual(values(text="   ".join(header[1:]) + "\n" + "   ".join(row) + "\n"), {})
        for label in ("Full-time first-time, first-year students enrolled", FT + "enrolled"):
            self.assertNotIn("C.118", values(text=f"{label} 100 120 220\n"))
        joined = [(label.replace("full-time", "fulltime"), n) for label, n in by_load("", "")]
        self.everyone(values(table(*joined)), None, None, None)

    def test_row_load(self):
        for label, load in ((FT, "FT"), (PT, "PT"), ("Total fulltime, first-time", "FT"), (ALL, None),
                            ("who enrolled (full- or part-time)", None),
                            ("full- and/or part-time", None),
                            ("who enrolled (full-time or part-time)", None)):
            self.assertEqual(_c1_row_load(label), load, label)


class RunTogetherTest(BlankLoadCase):
    """The text layer runs the men's applied count into the total beside it."""

    APPLIED = [(ALL + "men who applied", "9000"), (ALL + "women who applied", "8000")]

    def read(self, enrolled: list[tuple[str, str]], extra: str = "", unread: str = "") -> dict[str, str]:
        text = [(ALL + "men who applied", "900017000"), self.APPLIED[1], *enrolled]
        got = values(table(*self.APPLIED, *enrolled) + extra, lines(*text) + unread, "2019-20")
        self.assertEqual((got["C.101"], got["C.116"]), ("9000", "17000"))
        return got

    def test_rebuilt_totals(self):
        self.everyone(self.read(by_load("", "")), None, None, None)
        self.everyone(self.read(by_load("0", "0")), "100", "120", "220")
        unknown = [(FT + UNKNOWN, "3"), (PT + UNKNOWN, "1")]
        self.assertEqual(self.read(by_load("5", "6") + unknown)["C.118"], "235")
        self.assertNotIn("C.118", self.read(by_load("5", "6") + unknown[:1]))
        # This numbering has no field for another gender's count.
        another = [(FT + "another gender who enrolled", "3"), (PT + "another gender who enrolled", "0")]
        self.assertNotIn("C.118", self.read(by_load("5", "6") + another))

    def test_direct_rows_and_printed_totals(self):
        direct = [(ALL + MEN, "105"), (ALL + WOMEN, "126")]
        self.everyone(self.read(direct), "105", "126", "231")
        self.assertEqual(self.read(by_load("", ""), PrintedTotalTest.RESIDENCY)["C.118"], "230")


if __name__ == "__main__":
    unittest.main()
