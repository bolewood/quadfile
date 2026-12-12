"""``blank_template`` hides a document, so only an empty file may get it.

Zero extracted fields happens to filled files we could not read. Weber State's
2025-26 report and ten others were hidden that way (#709).
"""

from __future__ import annotations

import io
import logging
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from openpyxl import Workbook

import worker

TEMPLATES = Path(__file__).resolve().parents[2] / "schemas" / "templates"
ZERO = {"producer": "tier4_docling", "stats": {"schema_fields_populated": 0}, "values": {}, "markdown": ""}


def filled_workbook() -> bytes:
    book = Workbook()
    for i in range(50):
        book.active.append(["a question", 5000 + i])
    out = io.BytesIO()
    book.save(out)
    return out.getvalue()


def flag_for(data: bytes) -> str | None:
    return worker.served_quality_flag(None, "d1", ZERO, blank=lambda: worker.file_is_blank(data))


def _matches(row: dict, clause: str) -> bool:
    """One PostgREST filter, with SQL's NULL rules: NULL is not `neq` anything."""
    column, op, value = clause.split(".", 2)
    current = row.get(column)
    if op == "is":
        return current is None
    return current is not None and ((current == value) == (op == "eq"))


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
                self.tests.append(lambda row: any(_matches(row, c) for c in clauses.split(",")))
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

    def test_a_file_the_check_cannot_read_is_low_coverage(self):
        for data in (b"%PDF-1.7 broken", b"\xd0\xcf\x11\xe0 an old .xls", b"<html></html>"):
            self.assertEqual(flag_for(data), "low_coverage")

    def test_a_check_that_crashes_proves_nothing(self):
        with mock.patch("data_quality.blank_flag_check.judge_bytes", side_effect=RuntimeError("no templates")):
            self.assertFalse(worker.file_is_blank(b"%PDF-"))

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

    def test_wrong_file_stays(self):
        self.assertEqual(written("wrong_file", "low_coverage"), "wrong_file")
        self.assertEqual(written("wrong_file", "blank_template"), "wrong_file")


class LogLevels(unittest.TestCase):
    def test_the_check_leaves_the_workers_pypdf_warnings_alone(self):
        logger = logging.getLogger("pypdf")
        self.addCleanup(logger.setLevel, logger.level)
        logger.setLevel(logging.WARNING)
        worker.file_is_blank((TEMPLATES / "cds_2025-26_template.pdf").read_bytes())
        self.assertEqual(logger.level, logging.WARNING)


class ExtractOnePassesTheArchivedFile(unittest.TestCase):
    """Every tier gets the check, bound to the archived file and not a rendering."""

    def check_for(self, source_format: str, data: bytes, runner: str, **patches) -> bool:
        artifact = {"storage_path": "s/file", "sha256": "a" * 64}
        selection = SimpleNamespace(source_artifact=artifact, source_bytes=data, selection_note=None, needs_review=False)
        ran = mock.Mock(return_value=worker.extraction_success("ran"))
        resolution = SimpleNamespace(
            canonical_year="2025-26", schema_version="2025-26", schema_path=Path("x"),
            schema={}, fallback_used=False, fallback_reason=None,
        )
        names = {
            "fetch_latest_source_artifact": mock.Mock(return_value=artifact),
            "download_source": mock.Mock(return_value=data),
            "select_source_for_extraction": mock.Mock(return_value=selection),
            "detect_year_from_bytes": mock.Mock(return_value="2025-26"),
            "choose_source_format": mock.Mock(return_value=(source_format, False)),
            "resolve_schema_for_year": mock.Mock(return_value=resolution),
            "resolve_schema_for_form": mock.Mock(return_value=resolution),
            "write_source_metadata": mock.Mock(),
            runner: ran,
            **patches,
        }
        doc = {"id": "d1", "school_id": "s", "source_format": source_format, "cds_year": "2025-26"}
        with mock.patch.multiple(worker, **names), mock.patch("tier4_cleaner.SchemaIndex"):
            worker.extract_one(None, doc, {}, dry_run=True, cell_maps={"2025-26": {"a": ("b", "c")}})
        return ran.call_args.kwargs["blank"]()

    def test_pdf_html_and_workbook_routes(self):
        blank_pdf = (TEMPLATES / "cds_2025-26_template.pdf").read_bytes()
        self.assertTrue(self.check_for("pdf_flat", blank_pdf, "_run_tier4"))
        self.assertFalse(self.check_for("xlsx", filled_workbook(), "_run_tier1"))
        self.assertFalse(self.check_for("html", b"<html></html>", "_run_tier6"))

    def test_a_word_file_is_judged_as_archived_not_as_its_rendering(self):
        blank_pdf = (TEMPLATES / "cds_2025-26_template.pdf").read_bytes()
        rendered = SimpleNamespace(pdf_bytes=blank_pdf, note=lambda: {})
        with mock.patch("docx_to_pdf.convert_docx_to_pdf", return_value=rendered):
            self.assertFalse(self.check_for("docx", b"PK a word file", "_run_tier4"))


if __name__ == "__main__":
    unittest.main()
