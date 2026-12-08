"""C21 early decision reads that #651 found missing (2026-12-08).

Excerpts are verbatim from the archived source PDFs (poppler or pypdf
layout text, or the stored Docling markdown), trimmed to the C21 block.
"""
from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
sys.path.insert(0, str(HERE))

import tier4_extractor  # noqa: E402
from tier4_cleaner import (  # noqa: E402
    SchemaIndex,
    _extract_c21_inline_answer,
    c21_count_qns,
    c21_counts_from_text_layer,
    clean,
)

SCHEMA_2024 = SchemaIndex(REPO / "schemas" / "cds_schema_2024_25.json")
SCHEMA_2025 = SchemaIndex(REPO / "schemas" / "cds_schema_2025_26.json")

# Middlebury 2025-26, stored Docling markdown.
MIDDLEBURY_MARKDOWN = """
## C21 Early Decision

| Does your institution offer an early decision plan (an admission plan that    | Yes            |
|-------------------------------------------------------------------------------|----------------|
| If "yes," please complete the following:                                      |                |
| First or only early decision plan closing date                                | 11/1           |
| First or only early decision plan notification date                           | Mid December   |
| Other early decision plan closing date                                        | 1/1            |
| Other early decision plan notification date                                   | Early February |
| For the Fall 2025 entering class:                                             |                |
| Number of early decision applications received by your institution            | 1179           |
| Number of applicants admitted under early decision plan (excludes Feb admits) | 460            |
| Please provide significant details about your early decision plan:            |                |

## C22 Early action
"""

# UChicago 2025-26, pypdf layout text (the answer ends the prompt's line).
UCHICAGO_LAYOUT = """
C21  Early Decision
                                                                                          Yes or No
     Does your institution offer an early decision plan (an admission plan that             Yes
     If "yes," please complete the following:
     First or only early decision plan closing date
     First or only early decision plan notification date
     Other early decision plan closing date
     Other early decision plan notification date

C22 Early action
"""

# UPenn 2024-25, poppler layout text. Docling read this C21 as an image and
# pypdf fused each count into its label ("8,683Number of early ...").
UPENN_POPPLER = """
C21   Early Decision
C21                                                                                                             Yes        No
C21     Does your institution offer an early decision plan (an admission plan that permits
        students to apply and be notified of an admission decision well in advance of the regular
        notification date and that asks students to commit to attending if accepted) for first-time,              x
        first-year (freshman) applicants for fall enrollment?
C21     If "yes," please complete the following:
C21     First or only early decision plan closing date                                                          11/1
C21     First or only early decision plan notification date                                                    12/15
C21     Other early decision plan closing date
C21     Other early decision plan notification date
C21
      For the Fall 2024 entering class:
C21     Number of early decision applications received by your institution                                       8,683
C21     Number of applicants admitted under early decision plan                                                  1,235
C21     Please provide significant details about your early decision plan:
C22   Early action
"""

# Denison 2025-26, poppler layout text. Docling printed these values after
# the C22 header; pypdf dropped them.
DENISON_POPPLER = """
C21. Early decision: Does your institution offer an early decision plan (an admission plan that permits students to
   apply and be notified of an admission decision well in advance of the regular notification date and that asks
   students to commit to attending if accepted) for first-time, first-year applicants for fall enrollment?
    ☐ Yes ☐ No
    ✔                N/A
    If "yes," please complete the following:                     Month       Day
         First or only early decision plan closing date:        11        15
         First or only early decision plan notification date:   12        15
         Other early decision plan closing date:                1         15
         Other early decision plan notification date:           2         15

    For the Fall 2025 entering class:
        Number of early decision applications received by your institution:            1,589

        Number of applicants admitted under early decision plan:                       394

        Please provide significant details about your early decision plan:

C22. Early action: Do you have a nonbinding early action plan whereby students are notified of an admission
"""

# Wake Forest 2025-26, poppler layout text: ED offered, counts left blank,
# and a date row "1  1" that a value-only reader would take for two counts.
WAKE_POPPLER = """
C21. Early decision: Does your institution offer an early decision plan (an admission plan that permits students to
   students to commit to attending if accepted) for first-time, first-year applicants for fall enrollment?
    ☐ Yes ☐ No
    ✔                N/A
    If "yes," please complete the following:                     Month        Day
         First or only early decision plan closing date:        11        15
         First or only early decision plan notification date:
         Other early decision plan closing date:                1         1
         Other early decision plan notification date:
    For the Fall 2024 entering class:
        Number of early decision applications received by your institution:
        Number of applicants admitted under early decision plan:
        Please provide significant details about your early decision plan:
C22. Early action: Do you have a nonbinding early action plan whereby students are notified of an admission
"""


class C21LabelReadTest(unittest.TestCase):
    def test_admitted_label_with_a_note_still_reads_its_count(self):
        values = clean(MIDDLEBURY_MARKDOWN, schema=SCHEMA_2025)
        self.assertEqual(values["C.2110"]["value"], "1179")
        self.assertEqual(values["C.2111"]["value"], "460")

    def test_note_with_a_digit_is_not_read_as_the_count(self):
        markdown = MIDDLEBURY_MARKDOWN.replace("(excludes Feb admits) | 460", "(excludes 2 rounds) |    ")
        values = clean(markdown, schema=SCHEMA_2025)
        self.assertNotEqual(values.get("C.2111", {}).get("value"), "2")

    def test_answer_at_the_end_of_the_prompt_line(self):
        values = clean("", schema=SCHEMA_2025, supplemental_text=UCHICAGO_LAYOUT)
        self.assertEqual(values["C.2101"]["value"], "Yes")

    def test_yes_or_no_header_is_not_an_answer(self):
        self.assertIsNone(
            _extract_c21_inline_answer(
                "     Does your institution offer an early decision plan (an admission plan that     Yes or No\n"
            )
        )
        self.assertEqual(
            _extract_c21_inline_answer(
                "     Does your institution offer an early decision plan (an admission plan that     No\n"
            ),
            "No",
        )


class C21TextLayerCountsTest(unittest.TestCase):
    def test_reads_labelled_counts_into_the_schema_years_fields(self):
        self.assertEqual(c21_count_qns(SCHEMA_2024), ("C.2106", "C.2107"))
        self.assertEqual(c21_count_qns(SCHEMA_2025), ("C.2110", "C.2111"))
        upenn = c21_counts_from_text_layer(UPENN_POPPLER, SCHEMA_2024)
        self.assertEqual(
            {qn: rec["value"] for qn, rec in upenn.items()},
            {"C.2101": "Yes", "C.2106": "8683", "C.2107": "1235"},
        )
        denison = c21_counts_from_text_layer(DENISON_POPPLER, SCHEMA_2025)
        self.assertEqual(
            {qn: rec["value"] for qn, rec in denison.items()},
            {"C.2101": "Yes", "C.2110": "1589", "C.2111": "394"},
        )

    def test_blank_counts_and_date_cells_read_nothing(self):
        self.assertEqual(c21_counts_from_text_layer(WAKE_POPPLER, SCHEMA_2025), {})

    def test_impossible_pair_is_refused(self):
        swapped = DENISON_POPPLER.replace("1,589", "300")
        self.assertEqual(c21_counts_from_text_layer(swapped, SCHEMA_2025), {})

    def test_no_c21_section_reads_nothing(self):
        self.assertEqual(c21_counts_from_text_layer("C1. First-time students\n 1,589\n", SCHEMA_2025), {})


class PopplerFallbackTest(unittest.TestCase):
    def _fill(self, values: dict, text: str, schema=SCHEMA_2025) -> list[str]:
        with mock.patch.object(tier4_extractor, "_extract_poppler_layout_text", return_value=text):
            return tier4_extractor._fill_c21_counts_from_poppler(values, Path("unused.pdf"), schema)

    def test_fills_missing_counts_and_the_answer(self):
        values: dict = {}
        filled = self._fill(values, DENISON_POPPLER)
        self.assertEqual(filled, ["C.2110", "C.2111", "C.2101"])
        self.assertEqual(values["C.2111"]["value"], "394")

    def test_does_not_run_when_both_counts_were_read(self):
        values = {"C.2110": {"value": "10"}, "C.2111": {"value": "5"}}
        with mock.patch.object(tier4_extractor, "_extract_poppler_layout_text") as poppler:
            self.assertEqual(
                tier4_extractor._fill_c21_counts_from_poppler(values, Path("unused.pdf"), SCHEMA_2025),
                [],
            )
            poppler.assert_not_called()
        self.assertEqual(values["C.2110"]["value"], "10")

    def test_never_replaces_a_count_that_disagrees(self):
        values = {"C.2110": {"value": "1600"}}
        self.assertEqual(self._fill(values, DENISON_POPPLER), [])
        self.assertEqual(values, {"C.2110": {"value": "1600"}})

    def test_fills_the_partner_of_a_count_that_agrees(self):
        values = {"C.2101": {"value": "Yes"}, "C.2110": {"value": "1589"}}
        self.assertEqual(self._fill(values, DENISON_POPPLER), ["C.2111"])
        self.assertEqual(values["C.2111"]["value"], "394")

    # Bennington 2025-26, poppler layout text (verbatim). The markdown put
    # the month and day of the "Other early decision plan notification date"
    # (2, 15) into the count fields.
    BENNINGTON_POPPLER = (
        "         Other early decision plan closing date:                1         10\n"
        "         Other early decision plan notification date:           2         15\n"
        "\n"
        "    For the Fall 2024 entering class:\n"
        "        Number of early decision applications received by your institution:            272\n"
        "\n"
        "        Number of applicants admitted under early decision plan:                        47\n"
        "\n"
        "        Please provide significant details about your early decision plan:\n"
    )

    def test_replaces_an_impossible_pair(self):
        values = {"C.2101": {"value": "Yes"}, "C.2110": {"value": "2"}, "C.2111": {"value": "15"}}
        self.assertEqual(
            self._fill(values, "C21 Early decision\n" + self.BENNINGTON_POPPLER + "C22 Early action\n"),
            ["C.2110", "C.2111"],
        )
        self.assertEqual((values["C.2110"]["value"], values["C.2111"]["value"]), ("272", "47"))

    def test_keeps_an_impossible_pair_when_poppler_reads_nothing(self):
        values = {"C.2110": {"value": "2"}, "C.2111": {"value": "15"}}
        self.assertEqual(self._fill(values, ""), [])
        self.assertEqual(values, {"C.2110": {"value": "2"}, "C.2111": {"value": "15"}})

    def test_possible_pair_is_never_replaced(self):
        values = {"C.2110": {"value": "300"}, "C.2111": {"value": "47"}}
        self.assertEqual(self._fill(values, "C21 Early decision\n" + self.BENNINGTON_POPPLER + "C22 Early action\n"), [])
        self.assertEqual(values["C.2110"]["value"], "300")

    def test_missing_pdftotext_reads_nothing(self):
        with mock.patch.object(tier4_extractor.shutil, "which", return_value=None):
            self.assertEqual(tier4_extractor._extract_poppler_layout_text(Path("unused.pdf")), "")

    def test_falls_back_to_pypdf_layout_text_when_poppler_misses_c21(self):
        values = {}
        with mock.patch.object(tier4_extractor, "_extract_poppler_layout_text", return_value=""):
            filled = tier4_extractor._fill_c21_counts_from_poppler(
                values,
                Path("unused.pdf"),
                SCHEMA_2025,
                pdf_layout_text=DENISON_POPPLER,
            )
        self.assertEqual(filled, ["C.2110", "C.2111", "C.2101"])
        self.assertEqual((values["C.2110"]["value"], values["C.2111"]["value"]), ("1589", "394"))

    @unittest.skipUnless(tier4_extractor.shutil.which("pdftotext"), "poppler not installed")
    def test_real_pdftotext_runs(self):
        # An empty file is not a PDF: the reader returns "" rather than raise.
        with tempfile.NamedTemporaryFile(suffix=".pdf") as tmp:
            self.assertEqual(tier4_extractor._extract_poppler_layout_text(Path(tmp.name)), "")


if __name__ == "__main__":
    unittest.main()
