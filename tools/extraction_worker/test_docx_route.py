"""Word files are rendered to PDF by LibreOffice and read by Tier 4 (#521)."""

from __future__ import annotations

import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

WORKER_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(WORKER_DIR))

import docx_to_pdf  # noqa: E402
from docx_to_pdf import DocxConversion, DocxConversionError, convert_docx_to_pdf  # noqa: E402
import test_reclean_routing as _routing  # noqa: E402  (module import: its tests are not collected twice)

RENDERED = DocxConversion(b"%PDF-1.7 rendered", "libreoffice", "LibreOffice 25.2")


class DocxRoutingTests(unittest.TestCase):
    run_extract = _routing.RecleanRoutingTests.run_extract

    def test_docx_goes_to_tier4_with_the_rendered_pdf(self):
        with patch("docx_to_pdf.convert_docx_to_pdf", return_value=RENDERED):
            outcome, doc, calls = self.run_extract("docx", reclean=False)
        calls["tier4"].assert_called_once()
        args, kwargs = calls["tier4"].call_args
        self.assertEqual(args[3], RENDERED.pdf_bytes)
        self.assertEqual(args[4], "docx")  # the stored format stays the archived file's
        self.assertEqual(kwargs["source_conversion"]["converter"], "libreoffice")
        self.assertEqual(doc["source_format"], "docx")
        self.assertEqual(outcome.action, "tier_ran (100 fields)")

    def test_without_libreoffice_docx_fails_as_before(self):
        with patch("docx_to_pdf.convert_docx_to_pdf", return_value=None):
            outcome, _doc, calls = self.run_extract("docx", reclean=False)
        calls["tier4"].assert_not_called()
        self.assertEqual(outcome.action, "stub_docx")
        calls["mark_status"].assert_called_once()

    def test_a_failed_render_fails_the_document_with_its_reason(self):
        with patch("docx_to_pdf.convert_docx_to_pdf", side_effect=DocxConversionError("exit 1")):
            outcome, _doc, calls = self.run_extract("docx", reclean=False)
        calls["tier4"].assert_not_called()
        self.assertTrue(outcome.action.startswith("docx_conversion_error"))

    def test_reclean_still_skips_word_files(self):
        with patch("docx_to_pdf.convert_docx_to_pdf", return_value=RENDERED) as convert:
            _outcome, _doc, calls = self.run_extract("docx", reclean=True)
        convert.assert_not_called()
        calls["tier4"].assert_not_called()


def _fake_soffice(dir_: Path, body: str) -> str:
    path = dir_ / "soffice"
    path.write_text("#!/bin/sh\n" + body)
    path.chmod(path.stat().st_mode | stat.S_IEXEC)
    return str(path)


class ConvertTests(unittest.TestCase):
    def test_absent_converter_returns_none(self):
        with patch.object(docx_to_pdf, "find_converter", return_value=None):
            self.assertIsNone(convert_docx_to_pdf(b"PK"))

    def test_converter_output_is_returned_and_profile_is_private(self):
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "args"
            # Writes <outdir>/source.pdf; records its arguments.
            binary = _fake_soffice(Path(tmp), (
                f'if [ "$1" = "--version" ]; then echo "LibreOffice 9.9"; exit 0; fi\n'
                f'echo "$@" > {log}\n'
                'while [ $# -gt 1 ]; do [ "$1" = "--outdir" ] && out="$2"; shift; done\n'
                'printf "%%PDF-1.4 x" > "$out/source.pdf"\n'
            ))
            got = convert_docx_to_pdf(b"PK", binary=binary)
            self.assertEqual(got.pdf_bytes, b"%PDF-1.4 x")
            self.assertEqual(got.converter_version, "LibreOffice 9.9")
            self.assertIn("-env:UserInstallation=file://", log.read_text())

    def test_converter_failure_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = _fake_soffice(Path(tmp), 'echo boom >&2; exit 3\n')
            with self.assertRaises(DocxConversionError):
                convert_docx_to_pdf(b"PK", binary=binary)

    def test_hung_converter_times_out(self):
        with tempfile.TemporaryDirectory() as tmp:
            binary = _fake_soffice(Path(tmp), 'sleep 5\n')
            with self.assertRaises(DocxConversionError):
                convert_docx_to_pdf(b"PK", binary=binary, timeout=1)


if __name__ == "__main__":
    unittest.main()
