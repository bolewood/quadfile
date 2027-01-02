"""Unit tests for AcroForm flattening before Tier 4 extraction and re-cleaning."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pypdf
from pypdf.generic import (
    ArrayObject,
    DictionaryObject,
    NameObject,
    TextStringObject,
)

WORKER_DIR = Path(__file__).resolve().parent
if str(WORKER_DIR) not in sys.path:
    sys.path.insert(0, str(WORKER_DIR))

import tier4_extractor  # noqa: E402


def _write_pdf(path: Path, fields: dict[str, object] | None = None) -> Path:
    writer = pypdf.PdfWriter()
    writer.add_blank_page(width=612, height=792)
    if fields is not None:
        refs = ArrayObject()
        for name, value in fields.items():
            entry: dict[NameObject, object] = {
                NameObject("/FT"): NameObject("/Btn" if str(value).startswith("/") else "/Tx"),
                NameObject("/T"): TextStringObject(name),
            }
            if value is not None:
                entry[NameObject("/V")] = (
                    NameObject(str(value)) if str(value).startswith("/") else TextStringObject(str(value))
                )
            refs.append(writer._add_object(DictionaryObject(entry)))
        writer._root_object[NameObject("/AcroForm")] = writer._add_object(
            DictionaryObject({NameObject("/Fields"): refs})
        )
    with path.open("wb") as fh:
        writer.write(fh)
    return path


class Tier4AcroFormFlattenTest(unittest.TestCase):
    def test_detects_populated_acroform_fields(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            flat = _write_pdf(root / "flat.pdf", fields=None)
            empty = _write_pdf(root / "empty.pdf", fields={"Blank": "", "Check": "/Off"})
            populated = _write_pdf(
                root / "populated.pdf",
                fields={"Check": "/Off", "Number of early decision applications received:": "1221"},
            )
            self.assertFalse(tier4_extractor._has_populated_acroform_fields(flat))
            self.assertFalse(tier4_extractor._has_populated_acroform_fields(empty))
            self.assertTrue(tier4_extractor._has_populated_acroform_fields(populated))

    def test_skips_pdftocairo_when_pdf_has_no_populated_acroform(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            flat = _write_pdf(Path(tmp) / "flat.pdf", fields=None)
            with (
                patch("tier4_extractor.shutil.which", return_value="/usr/bin/pdftocairo"),
                patch("tier4_extractor.subprocess.run") as run_mock,
            ):
                with tier4_extractor._flattened_acroform_pdf(flat) as (working, flattened):
                    self.assertEqual(working, flat)
                    self.assertFalse(flattened)
                run_mock.assert_not_called()

    def test_flattens_populated_acroform_and_falls_back_on_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            src = _write_pdf(Path(tmp) / "swarthmore.pdf", fields={"C21": "1221"})

            def fake_cairo(cmd: list[str], **_kwargs: object) -> subprocess.CompletedProcess[bytes]:
                Path(cmd[-1]).write_bytes(b"%PDF-1.4\n%%EOF\n")
                return subprocess.CompletedProcess(cmd, 0)

            with (
                patch("tier4_extractor.shutil.which", return_value="/usr/bin/pdftocairo"),
                patch("tier4_extractor.subprocess.run", side_effect=fake_cairo) as run_mock,
            ):
                with tier4_extractor._flattened_acroform_pdf(src) as (working, flattened):
                    self.assertTrue(flattened)
                    self.assertNotEqual(working, src)
                    self.assertTrue(working.is_file())
                    self.assertEqual(working.name, "flattened.pdf")
                self.assertEqual(run_mock.call_args.args[0][:2], ["pdftocairo", "-pdf"])

            with (
                patch("tier4_extractor.shutil.which", return_value="/usr/bin/pdftocairo"),
                patch(
                    "tier4_extractor.subprocess.run",
                    side_effect=subprocess.CalledProcessError(1, "pdftocairo"),
                ),
            ):
                with tier4_extractor._flattened_acroform_pdf(src) as (working, flattened):
                    self.assertEqual(working, src)
                    self.assertFalse(flattened)

            with patch("tier4_extractor.shutil.which", return_value=None):
                with tier4_extractor._flattened_acroform_pdf(src) as (working, flattened):
                    self.assertEqual(working, src)
                    self.assertFalse(flattened)

    def test_reclean_passes_flattened_pdf_and_records_stat(self) -> None:
        conversion = {
            "artifact_id": "a1",
            "producer_version": "0.3.8",
            "converted_at": "2026-05-06T12:07:21Z",
            "markdown": "## C21",
            "native_tables": {"table_count": 1, "cell_count": 2, "tables": []},
            "docling_config": {"name": tier4_extractor.DOCLING_CONFIG_NAME},
            "page_count": 50,
        }
        seen_paths: list[Path] = []

        def fake_clean_supplements(_markdown, pdf_path, _schema, _page_count, _force_ocr):
            seen_paths.append(pdf_path)
            return {
                "values": {"C.2106": {"value": "1221"}},
                "pdf_layout_text": "text",
                "visual_ocr_text": "",
                "visual_ocr_pages": [],
                "visual_ocr_missing_tools": [],
                "c21_text_layer_fields": ["C.2106", "C.2107", "C.2101"],
                "c7_text_layer_fields": ["C.711"],
            }

        @tier4_extractor.contextlib.contextmanager
        def fake_ctx(target: Path):
            if target.name == "filled.pdf":
                yield Path("/tmp/flattened.pdf"), True
            else:
                yield target, False

        with (
            patch.object(tier4_extractor, "_flattened_acroform_pdf", side_effect=fake_ctx),
            patch.object(tier4_extractor, "_clean_with_supplements", side_effect=fake_clean_supplements),
        ):
            art_flat = tier4_extractor.reclean(Path("/tmp/filled.pdf"), conversion)
            art_plain = tier4_extractor.reclean(Path("/tmp/plain.pdf"), conversion)

        self.assertEqual(seen_paths, [Path("/tmp/flattened.pdf"), Path("/tmp/plain.pdf")])
        self.assertEqual(art_flat["source_pdf"], "filled.pdf")
        self.assertTrue(art_flat["stats"]["acroform_flattened"])
        self.assertEqual(art_plain["source_pdf"], "plain.pdf")
        self.assertFalse(art_plain["stats"]["acroform_flattened"])


if __name__ == "__main__":
    unittest.main()
