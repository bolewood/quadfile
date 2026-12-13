"""The blank_template flag must not contradict the file it is on."""

from __future__ import annotations

import io
import logging
import sys
import unittest
import unittest.mock
from collections import Counter
from pathlib import Path

from openpyxl import Workbook, load_workbook
from pypdf import PdfReader, PdfWriter

sys.path.insert(0, str(Path(__file__).resolve().parent))

import blank_flag_check as check  # noqa: E402
import corpus_audit as audit  # noqa: E402

TEMPLATES = sorted(check.TEMPLATES_DIR.glob("cds_*_template.*"))


def workbook(sheets: dict[str, list[int]]) -> bytes:
    book = Workbook()
    book.remove(book.active)
    for title, values in sheets.items():
        sheet = book.create_sheet(title)
        for value in values:
            sheet.append(["a question", value])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


FORM = {"items": Counter(f"w{i}" for i in range(3000)), "numbers": set(), "pages": 10, "words": 3000}


def text(added: int = 0, *, words: int = 3000, pages: int = 10) -> dict:
    """A measured PDF: the form's words, plus `added` numbers it does not have."""
    extra = [str(1000 + i) for i in range(added)]
    items = Counter(f"w{i}" for i in range(words)) + Counter(extra)
    return {"items": items, "numbers": set(extra), "pages": pages, "words": words}


class BlankFormsAreConsistent(unittest.TestCase):
    def test_every_official_blank_form(self):
        self.assertGreaterEqual(len(TEMPLATES), 11)
        for path in TEMPLATES:
            with self.subTest(path.name):
                # Nothing left once the forms' own numbers are taken out.
                result = check.judge_bytes(path.read_bytes())
                self.assertEqual((result["verdict"], result["numbers"]), ("consistent", 0))

    def test_the_lookup_tab_numbers_do_not_count(self):
        data = workbook({"Answer Sheet": list(range(100, 1100))})
        self.assertEqual(check.judge_bytes(data)["numbers"], 0)


class FilledFilesContradictTheFlag(unittest.TestCase):
    def test_a_filled_workbook(self):
        result = check.judge_bytes(workbook({"CDS-C": [5000 + i for i in range(50)]}))
        self.assertEqual((result["verdict"], result["numbers"]), ("contradicts", 50))

    def test_small_counts_are_not_mistaken_for_the_lookup_tab_row_numbers(self):
        # The forms' Answer Sheet numbers rows from 1 past 1,000. Subtracting
        # those would erase most of a school's real counts.
        result = check.judge_bytes(workbook({"CDS-C": [101 + 7 * i for i in range(40)]}))
        self.assertEqual(result["verdict"], "contradicts")

    def test_an_official_workbook_once_filled_in(self):
        path = check.TEMPLATES_DIR / "cds_2025-26_template.xlsx"
        book = load_workbook(path)
        for i in range(30):
            book["CDS-C"].cell(row=400 + i, column=2, value=7001 + i)
        out = io.BytesIO()
        book.save(out)
        self.assertEqual(check.judge_bytes(out.getvalue())["verdict"], "contradicts")

    def test_answers_held_in_pdf_form_fields(self):
        path = check.TEMPLATES_DIR / "cds_2025-26_template.pdf"
        writer = PdfWriter(clone_from=PdfReader(path))
        names = [n for n, f in PdfReader(path).get_fields().items() if f.get("/FT") == "/Tx"][:40]
        answers = {name: str(8001 + i) for i, name in enumerate(names)}
        for page in writer.pages:
            writer.update_page_form_field_values(page, answers, auto_regenerate=False)
        out = io.BytesIO()
        writer.write(out)
        result = check.judge_bytes(out.getvalue())
        self.assertEqual(result["verdict"], "contradicts")
        self.assertGreaterEqual(result["numbers"], 40)

    def test_one_thing_the_form_lacks_is_enough(self):
        self.assertEqual(check.judge(text(0), [FORM])["verdict"], "consistent")
        self.assertEqual(check.judge(text(1), [FORM])["verdict"], "contradicts")

    def test_words_and_small_numbers_are_answers(self):
        path = check.TEMPLATES_DIR / "cds_2025-26_template.xlsx"
        for answer in ("Jane Doe", 7, "45%", "X"):
            with self.subTest(answer=answer):
                book = load_workbook(path)
                book["CDS-C"].cell(row=400, column=2, value=answer)
                out = io.BytesIO()
                book.save(out)
                self.assertEqual(check.judge_bytes(out.getvalue())["verdict"], "contradicts")

    def test_years_and_short_numbers_are_not_answers(self):
        self.assertEqual(check.numbers_in_text("Fall 2025, C1, 12 of 1,234 students, 98%"), {"1234"})


class UncheckableFilesAreReported(unittest.TestCase):
    def test_a_long_pdf_with_a_broken_text_layer(self):
        garbled = {**text(), "items": Counter({"/0/1": 2899}), "pages": 37, "words": 2899}
        self.assertEqual(check.judge(garbled, [FORM])["verdict"], "unreadable")
        # Nothing but the form's own words, and too few of them: not a blank form.
        thin = {**text(), "items": Counter(f"w{i}" for i in range(300)), "pages": 5, "words": 300}
        self.assertEqual(check.judge(thin, [FORM])["verdict"], "unreadable")
        # A full blank form is readable enough.
        self.assertEqual(check.judge(text(), [FORM])["verdict"], "consistent")

    def test_a_short_scan_has_no_text_to_count(self):
        self.assertEqual(check.judge(text(words=0, pages=1), [FORM])["verdict"], "unreadable")
        self.assertEqual(check.judge(text(words=79, pages=2), [FORM])["verdict"], "unreadable")
        self.assertEqual(check.judge(text(words=80, pages=2), [FORM])["verdict"], "consistent")

    def test_reading_a_pdf_leaves_the_pypdf_log_level_alone(self):
        logger = logging.getLogger("pypdf")
        logger.setLevel(logging.WARNING)
        check.judge_bytes(TEMPLATES[0].with_suffix(".pdf").read_bytes())
        self.assertEqual(logger.level, logging.WARNING)

    def test_corrupt_and_unsupported_files(self):
        self.assertEqual(check.judge_bytes(b"%PDF-1.7 not really")["verdict"], "unreadable")
        self.assertEqual(check.judge_bytes(b"\xd0\xcf\x11\xe0 an old .xls")["verdict"], "unsupported")


def flagged(n: int, path: str | None, year: str | None = "2025-26") -> dict:
    return {"document_id": f"d{n}", "school_id": f"s{n}", "canonical_year": year, "source_storage_path": path}


class ZeroFieldReviewList(unittest.TestCase):
    def test_low_coverage_documents_whose_newest_extraction_read_nothing(self):
        documents = [{"id": i, "school_id": i, "cds_year": "2025-26", "data_quality_flag": flag}
                     for i, flag in (("zero", "low_coverage"), ("reread", "low_coverage"), ("thin", "low_coverage"),
                                     ("hidden", "wrong_file"))]
        artifacts = [("zero", "2026-01-01", "0"), ("reread", "2026-01-01", "0"), ("reread", "2026-02-01", "400"),
                     ("thin", "2026-01-01", "12")]
        asked: list[list[str]] = []

        def fetch(ids):
            asked.append(ids)
            return [{"document_id": d, "created_at": at, "fields": n} for d, at, n in artifacts if d in ids]

        with unittest.mock.patch.object(audit, "ZERO_FIELD_CHUNK", 2):
            found = audit.zero_field_documents(documents, fetch, sleep=lambda _s: None)
        self.assertEqual([d["id"] for d in found], ["zero"])
        self.assertEqual(asked, [["reread", "thin"], ["zero"]])
        report = audit.build_report(
            documents=[], browser_rows=[], federal_rows=[], rule_field_rows=[], name_rows=[],
            parse_error_rows=[], accepted={}, zero_field_documents=found,
        )
        self.assertIn("zero 2025-26: listed, but no field was read", audit.render_markdown(report))


class FetchInputsReadsZeroFieldDocuments(unittest.TestCase):
    def test_a_zero_field_document_reaches_the_report(self):
        document = {"id": "d1", "school_id": "s1", "cds_year": "2025-26", "data_quality_flag": "low_coverage"}
        served = {
            "identity_documents": [document],
            "zero_field_artifacts": [{"id": "a1", "document_id": "d1", "created_at": "2026-01-01", "fields": "0"}],
        }

        class Client:
            def paginate(self, identifier, table, params, **kwargs):
                return served.get(identifier, []), {}

        with unittest.mock.patch.object(audit, "ZERO_FIELD_PAUSE", 0):
            inputs = audit.fetch_inputs(Client())
        report = audit.build_report(**inputs, accepted={})
        self.assertIn("zero_field_document:d1", [f["key"] for f in report["findings"]["new"]])


class AuditWiringTests(unittest.TestCase):
    def test_a_file_that_may_be_the_newest_year_is_listed_whatever_it_scores(self):
        # A section A or F page is filled in with hardly a number, and an
        # undated file can be the newest without saying so.
        rows = [
            {**flagged(1, "a"), "verdict": "consistent", "numbers": 1, "pages": 2},
            {**flagged(2, "b", "unknown"), "verdict": "consistent", "numbers": 0, "pages": 1},
            {**flagged(3, "c", "unknown"), "verdict": "contradicts", "numbers": 90, "pages": 4},
            {**flagged(4, "d", "2019-20"), "verdict": "consistent", "numbers": 0, "pages": 2},
        ]
        documents = [
            {"id": f"d{n}", "school_id": f"s{n}", "cds_year": row["canonical_year"], "data_quality_flag": "blank_template"}
            for n, row in enumerate(rows, 1)
        ] + [{"id": "newer", "school_id": "s4", "cds_year": "2024-25", "data_quality_flag": None}]
        contradicts, unverified = audit.blank_flag_findings(rows, documents, [])
        self.assertEqual([(f["schools"][0], f["newest"]) for f in contradicts], [("s3", "undated")])
        self.assertEqual([(f["schools"][0], f["newest"]) for f in unverified], [("s1", "dated"), ("s2", "undated")])
        self.assertIn("reads as a blank form, but check it once (hides the newest year)", audit._describe(unverified[0]))

    def test_every_flagged_file_is_accounted_for(self):
        files = {
            "filled": workbook({"CDS-C": [5000 + i for i in range(50)]}),
            "blank": (check.TEMPLATES_DIR / "cds_2025-26_template.xlsx").read_bytes(),
            "old": b"\xd0\xcf\x11\xe0",
        }

        def download(path: str) -> bytes:
            return files[path]  # "gone" raises

        rows = [flagged(1, "filled"), flagged(2, "blank"), flagged(3, "old"),
                flagged(4, "gone"), flagged(5, None), flagged(6, "filled", "2019-20")]
        measured = audit.measure_blank_documents(rows, download, sleep=lambda _s: None)
        documents = [
            {"id": "d1", "school_id": "s1", "cds_year": "2025-26", "data_quality_flag": "blank_template"},
            {"id": "d6", "school_id": "s6", "cds_year": "2019-20", "data_quality_flag": "blank_template"},
            {"id": "newer", "school_id": "s6", "cds_year": "2024-25", "data_quality_flag": None},
        ]
        report = audit.build_report(
            documents=[], browser_rows=[], federal_rows=[], rule_field_rows=[], name_rows=[],
            parse_error_rows=[], accepted={}, identity_documents=documents, blank_documents=measured,
        )
        self.assertEqual(report["summary"]["blank_files"],
                         {"flagged": 6, "contradicts": 2, "consistent": 1, "unsupported": 1, "download_failed": 2})
        by_check = {}
        for f in report["findings"]["new"]:
            by_check.setdefault(f["check"], []).append((f["key"].split(":")[1], f["newest"]))
        self.assertEqual(by_check["blank_flag_contradicts_file"], [("d1", "dated"), ("d6", None)])
        self.assertEqual(sorted(d for d, _ in by_check["blank_flag_unverified"]), ["d2", "d3", "d4", "d5"])
        markdown = audit.render_markdown(report)
        self.assertIn("6 flagged, 2 contradicts", markdown)
        self.assertIn("s1 2025-26: not a blank form (50 numbers no blank form has) (hides the newest year) `d1`", markdown)
        # An operator can explain one and it stops being new.
        accepted = audit.build_report(
            documents=[], browser_rows=[], federal_rows=[], rule_field_rows=[], name_rows=[],
            parse_error_rows=[], accepted={"blank_flag_contradicts_file:d1": "read it"},
            identity_documents=documents, blank_documents=measured,
        )
        self.assertEqual(accepted["summary"]["findings"]["blank_flag_contradicts_file"], {"new": 1, "accepted": 1})


if __name__ == "__main__":
    unittest.main()
