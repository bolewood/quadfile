"""The two log filters for noise in batch logs: pypdf's per-page "Rotated text"
warning and torch's pin_memory warning. Other warnings must still print."""
from __future__ import annotations

import io
import logging
import unittest
import warnings
from pathlib import Path
from unittest import mock

import pdf_text
import tier4_extractor


class RotatedTextTest(unittest.TestCase):
    def setUp(self):
        self.stream = io.StringIO()
        self.handler = logging.StreamHandler(self.stream)
        self.logger = logging.getLogger(pdf_text.ROTATED_TEXT_LOGGER)
        self.logger.addHandler(self.handler)

    def tearDown(self):
        self.logger.removeHandler(self.handler)

    def test_rotated_text_is_counted_not_printed(self):
        before = pdf_text.ROTATED_TEXT.count
        self.logger.warning("Rotated text discovered. Output will be incomplete.")
        self.logger.warning("Rotated text discovered. Layout will be degraded.")
        self.assertEqual(pdf_text.ROTATED_TEXT.count - before, 2)
        self.assertEqual(self.stream.getvalue(), "")

    def test_the_filter_sits_on_the_logger_pypdf_uses(self):
        from pypdf._text_extraction._layout_mode import _fixed_width_page

        self.assertEqual(_fixed_width_page.__name__, pdf_text.ROTATED_TEXT_LOGGER)
        # pypdf logs it under this module's name (keyword or positional,
        # depending on the release), so the filter must sit on that logger.
        source = Path(_fixed_width_page.__file__).read_text(encoding="utf-8")
        self.assertIn("Rotated text discovered.", source)
        self.assertIn(pdf_text.ROTATED_TEXT, logging.getLogger(pdf_text.ROTATED_TEXT_LOGGER).filters)

    def test_other_pypdf_warnings_still_print(self):
        self.logger.warning("Font %s is not interpretable.", "F1")
        self.assertIn("Font F1 is not interpretable.", self.stream.getvalue())

    def test_layout_text_prints_one_line_per_document(self):
        class Pages:
            def __init__(self, source):
                pass

            def __len__(self):
                return 3

            def text(self, index, layout=False):
                logging.getLogger(pdf_text.ROTATED_TEXT_LOGGER).warning(
                    "Rotated text discovered. Output will be incomplete."
                )
                return f"page {index}"

        with mock.patch.object(pdf_text, "PdfPageTexts", Pages), \
                mock.patch("sys.stdout", new_callable=io.StringIO) as out:
            text = tier4_extractor._extract_pdf_layout_text("x.pdf")
        self.assertEqual(text, "page 0\n\npage 1\n\npage 2")
        self.assertEqual(out.getvalue().count("layout_text: rotated text on 3 page(s)"), 1)
        self.assertEqual(self.stream.getvalue(), "")


class PinMemoryTest(unittest.TestCase):
    def test_import_installs_the_filter(self):
        ignored = [
            f for f in warnings.filters
            if f[0] == "ignore" and f[1] is not None and f[1].pattern.startswith("'pin_memory' argument")
        ]
        self.assertTrue(ignored)
        self.assertIn("\nignore_noisy_warnings()\n", Path(tier4_extractor.__file__).read_text(encoding="utf-8"))

    def test_only_the_pin_memory_warning_is_ignored(self):
        with warnings.catch_warnings(record=True) as seen:
            # The test runner puts its own filter first; the module's goes in
            # front of it again, as it does at import in a worker run.
            warnings.simplefilter("always")
            tier4_extractor.ignore_noisy_warnings()
            warnings.warn(
                "'pin_memory' argument is set as true but no accelerator is found, "
                "then device pinned memory won't be used.",
                UserWarning,
            )
            warnings.warn("some other torch warning", UserWarning)
        messages = [str(w.message) for w in seen]
        self.assertEqual(messages, ["some other torch warning"])


if __name__ == "__main__":
    unittest.main()
