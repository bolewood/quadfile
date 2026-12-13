"""``blank_template`` hides a document, so only an empty file may get it.

Zero extracted fields happens to filled files we could not read. Weber State's
2025-26 report and ten others were hidden that way (#709).
"""

from __future__ import annotations

import io
import logging
import re
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from openpyxl import Workbook, load_workbook
from pypdf import PdfReader, PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

import worker

TEMPLATES = Path(__file__).resolve().parents[2] / "schemas" / "templates"
def pdf_of_words(pages: list[list[str]]) -> bytes:
    """A PDF with these words as its text, one list a page."""
    writer = PdfWriter()
    font = writer._add_object(DictionaryObject({
        NameObject("/Type"): NameObject("/Font"), NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    }))
    for words in pages:
        page = writer.add_blank_page(612, 792)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})})
        stream = DecodedStreamObject()
        lines = "".join(f"({' '.join(words[i:i + 8])}) Tj T* " for i in range(0, len(words), 8))
        stream.set_data(f"BT /F1 10 Tf 14 TL 40 760 Td {lines}ET".encode())
        page[NameObject("/Contents")] = writer._add_object(stream)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()


ZERO = {"producer": "tier4_docling", "stats": {"schema_fields_populated": 0}, "values": {}, "markdown": ""}


def filled_workbook() -> bytes:
    book = Workbook()
    for i in range(50):
        book.active.append(["a question", 5000 + i])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def saved(book) -> bytes:
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def blank_form_with(answers: list) -> bytes:
    """An official workbook form with something typed into it."""
    book = load_workbook(TEMPLATES / "cds_2025-26_template.xlsx")
    for row, answer in enumerate(answers, start=400):
        book["CDS-C"].cell(row=row, column=2, value=answer)
    return saved(book)


def pdf_form_with(answers: list[str]) -> bytes:
    logger = logging.getLogger("pypdf")
    level = logger.level
    logger.setLevel(logging.ERROR)  # the pages with no fields each warn
    reader = PdfReader(TEMPLATES / "cds_2025-26_template.pdf")
    names = [n for n, f in reader.get_fields().items() if f.get("/FT") == "/Tx"]
    writer = PdfWriter(clone_from=reader)
    values = dict(zip(names, answers))
    for page in writer.pages:
        writer.update_page_form_field_values(page, values, auto_regenerate=False)
    out = io.BytesIO()
    writer.write(out)
    logger.setLevel(level)
    return out.getvalue()


ANSWERS = {
    "words only": ["Jane Doe", "Director of Institutional Research", "Yes", "X"],
    "small counts": list(range(1, 51)),
    "percentages only": ["45%", "12%", "0.5%"],
    "a few large numbers": [52000 + i for i in range(9)],
    "one tick": ["X"],
}


def flag_for(data: bytes) -> str | None:
    return worker.served_quality_flag(None, "d1", ZERO, blank=lambda: worker.file_is_blank(data))


def _matches(row: dict, clause: str) -> bool:
    """One PostgREST filter, with SQL's NULL rules: NULL is in no list."""
    column, op, value = clause.split(".", 2)
    current = row.get(column)
    if (op, value) == ("is", "null"):
        return current is None
    assert op == "in", clause
    return current in value.strip("()").split(",")


def _clauses(expression: str) -> list[str]:
    """Split an `or` expression at the commas outside `in.(...)`."""
    return re.findall(r"[^,(]+(?:\([^)]*\))?", expression)


class _Documents:
    """One cds_documents row that applies the filters of an update."""

    def __init__(self, flag: str | None):
        self.row = {"id": "d1", "data_quality_flag": flag}

    def table(self, _name):
        documents = self

        class Update:
            def __init__(self):
                self.values, self.tests = {}, []

            def update(self, values):
                self.values = values
                return self

            def eq(self, column, value):
                self.tests.append(lambda row: row.get(column) == value)
                return self

            def in_(self, column, values):
                self.tests.append(lambda row: row.get(column) in values)
                return self

            def or_(self, clauses):
                self.tests.append(lambda row: any(_matches(row, c) for c in _clauses(clauses)))
                return self

            def is_(self, column, value):
                self.tests.append(lambda row: value == "null" and row.get(column) is None)
                return self

            def execute(self):
                if all(test(documents.row) for test in self.tests):
                    documents.row.update(self.values)
                return SimpleNamespace(data=[])

        return Update()


def written(current: str | None, flag: str) -> str | None:
    documents = _Documents(current)
    worker.mark_document_quality_flag(documents, "d1", flag)
    return documents.row["data_quality_flag"]


class ZeroFieldsFlag(unittest.TestCase):
    def test_a_filled_workbook_is_low_coverage(self):
        self.assertEqual(flag_for(filled_workbook()), "low_coverage")

    def test_every_blank_official_form_is_blank_template(self):
        forms = sorted(TEMPLATES.glob("cds_*_template.*"))
        self.assertEqual({p.suffix for p in forms}, {".pdf", ".xlsx"})
        for path in forms:
            with self.subTest(path.name):
                self.assertEqual(flag_for(path.read_bytes()), "blank_template")

    def test_a_form_with_anything_typed_into_it_is_low_coverage(self):
        for name, answers in ANSWERS.items():
            with self.subTest(name, form="xlsx"):
                self.assertEqual(flag_for(blank_form_with(answers)), "low_coverage")
            with self.subTest(name, form="pdf"):
                self.assertEqual(flag_for(pdf_form_with([str(a) for a in answers])), "low_coverage")

    def test_a_form_saved_again_is_still_blank(self):
        self.assertEqual(flag_for(blank_form_with([])), "blank_template")
        self.assertEqual(flag_for(pdf_form_with([])), "blank_template")

    def test_an_empty_workbook_is_not_evidence_of_a_blank_form(self):
        self.assertEqual(flag_for(saved(Workbook())), "low_coverage")

    def test_a_file_the_check_cannot_read_is_low_coverage(self):
        for data in (b"%PDF-1.7 broken", b"\xd0\xcf\x11\xe0 an old .xls", b"<html></html>"):
            self.assertEqual(flag_for(data), "low_coverage")

    def test_a_check_that_crashes_proves_nothing(self):
        log = io.StringIO()
        with mock.patch("data_quality.blank_flag_check.judge_bytes", side_effect=RuntimeError("no templates")), \
                redirect_stderr(log):
            self.assertFalse(worker.file_is_blank(b"%PDF-"))
        self.assertIn("blank_check_error: RuntimeError: no templates", log.getvalue())

    def test_a_long_pdf_that_yields_only_a_few_form_words_a_page_is_not_blank(self):
        # A broken text layer: the form's labels come out, the answers do not.
        text = " ".join(page.extract_text() for page in PdfReader(TEMPLATES / "cds_2025-26_template.pdf").pages[:2])
        words = [w for w in text.split() if re.fullmatch(r"[A-Za-z]{3,}", w)][:180]
        self.assertEqual(len(words), 180)
        # The same words on two pages add nothing to the form.
        self.assertTrue(worker.file_is_blank(pdf_of_words([words[:90], words[90:]])))
        self.assertFalse(worker.file_is_blank(pdf_of_words([words[:60], words[60:120], words[120:]])))

    def test_the_file_is_not_opened_when_fields_were_read(self):
        looked = mock.Mock()
        worker.extraction_quality_flag({"stats": {"schema_fields_populated": 600}}, blank=looked)
        looked.assert_not_called()


class FlagWrite(unittest.TestCase):
    def test_a_re_extraction_never_turns_low_coverage_into_blank_template(self):
        self.assertEqual(written("low_coverage", "blank_template"), "low_coverage")
        documents = _Documents("low_coverage")
        worker.apply_extraction_quality_flag(documents, "d1", "blank_template")
        self.assertEqual(documents.row["data_quality_flag"], "low_coverage")

    def test_an_unflagged_document_can_still_be_flagged(self):
        self.assertEqual(written(None, "blank_template"), "blank_template")
        self.assertEqual(written(None, "low_coverage"), "low_coverage")

    def test_a_filled_file_is_unhidden(self):
        self.assertEqual(written("blank_template", "low_coverage"), "low_coverage")

    def test_wrong_file_and_flags_added_later_stay(self):
        for current in ("wrong_file", "operator_hold"):
            self.assertEqual(written(current, "low_coverage"), current)
            self.assertEqual(written(current, "blank_template"), current)


class LogLevels(unittest.TestCase):
    def test_the_check_leaves_the_workers_pypdf_warnings_alone(self):
        logger = logging.getLogger("pypdf")
        self.addCleanup(logger.setLevel, logger.level)
        logger.setLevel(logging.WARNING)
        worker.file_is_blank((TEMPLATES / "cds_2025-26_template.pdf").read_bytes())
        self.assertEqual(logger.level, logging.WARNING)


class TierPathsAskTheArchivedFile(unittest.TestCase):
    """The real tier runners, with extraction stubbed to read nothing, and the
    flag that lands on the row. A runner that lost the check, or judged a
    rendering, writes a different flag."""

    BLANK_PDF = (TEMPLATES / "cds_2025-26_template.pdf").read_bytes()
    BLANK_XLSX = (TEMPLATES / "cds_2025-26_template.xlsx").read_bytes()
    FILLED_PDF = pdf_form_with(["5001"] * 3)
    RENDERED_BLANK = SimpleNamespace(pdf_bytes=BLANK_PDF, note=lambda: {})

    def run_route(self, source_format: str, data: bytes, *, tier2: dict | None = None, **spies) -> str | None:
        artifact = {"storage_path": "s/file", "sha256": "a" * 64}
        selection = SimpleNamespace(source_artifact=artifact, source_bytes=data, selection_note=None, needs_review=False)
        resolution = SimpleNamespace(
            canonical_year="2025-26", schema_version="2025-26", schema_path=Path("x"),
            schema={}, fallback_used=False, fallback_reason=None,
        )
        documents = _Documents(None)
        nothing = lambda *args, **kwargs: None
        stubs = {
            "fetch_latest_source_artifact": mock.Mock(return_value=artifact),
            "download_source": mock.Mock(return_value=data),
            "select_source_for_extraction": mock.Mock(return_value=selection),
            "detect_year_from_bytes": mock.Mock(return_value="2025-26"),
            "choose_source_format": mock.Mock(return_value=(source_format, False)),
            "resolve_schema_for_year": mock.Mock(return_value=resolution),
            "resolve_schema_for_form": mock.Mock(return_value=resolution),
            "write_source_metadata": nothing,
            "tier1_extract": mock.Mock(return_value=dict(ZERO, producer="tier1_xlsx", producer_version="1")),
            "run_tier2": mock.Mock(return_value=tier2),
            "fetch_served_companions": mock.Mock(return_value=[]),
            "previous_canonical": mock.Mock(return_value=None),
            "artifact_already_extracted": mock.Mock(return_value=False),
            "field_collapse_action": nothing,
            "field_regression_action": nothing,
            "headline_regression_action": nothing,
            "table_regression_action": nothing,
            "insert_canonical_artifact": nothing,
            "mark_extraction_status": nothing,
        }
        stubs.update(spies)
        read = dict(ZERO, producer_version="1", source_sha256="a" * 64)
        doc = {"id": "d1", "school_id": "s", "source_format": source_format, "cds_year": "2025-26"}
        with mock.patch.multiple(worker, **stubs), mock.patch("tier4_cleaner.SchemaIndex"), \
                mock.patch("tier4_extractor.extract_from_bytes", return_value=read), \
                mock.patch("docx_to_pdf.convert_docx_to_pdf", return_value=self.RENDERED_BLANK), \
                mock.patch("docx_to_pdf.convert_xlsx_to_pdf", return_value=self.RENDERED_BLANK), \
                mock.patch("docx_to_pdf.convert_office_to_pdf", return_value=self.RENDERED_BLANK):
            worker.extract_one(documents, doc, {}, dry_run=False, cell_maps={})
        return documents.row["data_quality_flag"]

    def test_tier4(self):
        self.assertEqual(self.run_route("pdf_flat", self.BLANK_PDF), "blank_template")
        self.assertEqual(self.run_route("pdf_flat", self.FILLED_PDF), "low_coverage")

    def test_tier2_direct(self):
        read = dict(ZERO, producer="tier2_acroform", producer_version="1",
                    stats={"schema_fields_populated": 0, "acroform_fields_total": 900})
        with mock.patch.object(worker, "tier2_stats_unusable", return_value=False):
            self.assertEqual(self.run_route("pdf_fillable", self.BLANK_PDF, tier2=read), "blank_template")
            self.assertEqual(self.run_route("pdf_fillable", self.FILLED_PDF, tier2=read), "low_coverage")

    def test_tier2_label_fallback(self):
        read = dict(ZERO, producer="tier2_acroform", producer_version="1")
        with mock.patch.object(worker, "tier2_stats_unusable", return_value=True):
            self.assertEqual(self.run_route("pdf_fillable", self.BLANK_PDF, tier2=read), "blank_template")

    def test_a_workbook_rendered_by_libreoffice(self):
        self.assertEqual(self.run_route("xlsx", self.BLANK_XLSX), "blank_template")
        self.assertEqual(self.run_route("xlsx", filled_workbook()), "low_coverage")

    def test_a_web_page_that_reads_nothing_fails_without_a_flag(self):
        # Tier 6 stops under 5 fields, before any flag or artifact is written.
        inserted, status = mock.Mock(), mock.Mock()
        with mock.patch("tier4_cleaner.clean", return_value={}):
            flag = self.run_route("html", b"<html><body>Sign in</body></html>",
                                  insert_canonical_artifact=inserted, mark_extraction_status=status)
        self.assertIsNone(flag)
        inserted.assert_not_called()
        self.assertEqual(status.call_args.args[2], "failed")

    def test_word_and_old_excel_files_are_judged_as_archived(self):
        self.assertEqual(self.run_route("docx", b"PK a word file"), "low_coverage")
        self.assertEqual(self.run_route("xlsx", b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1 an old .xls"), "low_coverage")


if __name__ == "__main__":
    unittest.main()
