"""Unit tests for tools/upload/upload.py."""

from __future__ import annotations

import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from pypdf import PdfReader, PdfWriter

from tools.upload import upload


def _make_blank_pdf(path: Path, pages: int = 1) -> None:
    writer = PdfWriter()
    for _ in range(pages):
        writer.add_blank_page(width=72, height=72)
    with open(path, "wb") as f:
        writer.write(f)


class UploadCliTests(unittest.TestCase):
    def test_parser_accepts_single_and_multiple_files(self):
        parser = upload.build_parser()

        single = parser.parse_args(["a.pdf", "amherst", "2025-26"])
        self.assertEqual(single.files, ["a.pdf"])
        self.assertEqual(single.school_id, "amherst")
        self.assertEqual(single.cds_year, "2025-26")

        multi = parser.parse_args([
            "B.pdf",
            "C.pdf",
            "H.pdf",
            "amherst",
            "2025-26",
            "--source-url",
            "https://www.amherst.edu/system/files/C.pdf",
            "--source-provenance",
            "school_direct",
        ])
        self.assertEqual(multi.files, ["B.pdf", "C.pdf", "H.pdf"])
        self.assertEqual(multi.school_id, "amherst")
        self.assertEqual(multi.cds_year, "2025-26")
        self.assertEqual(multi.source_provenance, "school_direct")

    def test_merge_pdfs_preserves_order_and_page_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "B.pdf"
            p2 = Path(tmp) / "C.pdf"
            p3 = Path(tmp) / "H.pdf"
            _make_blank_pdf(p1, pages=1)
            _make_blank_pdf(p2, pages=2)
            _make_blank_pdf(p3, pages=3)

            merged_bytes, total_pages = upload.merge_pdfs([p1, p2, p3])
            self.assertTrue(merged_bytes.startswith(b"%PDF"))
            self.assertEqual(total_pages, 6)
            reader = PdfReader(io.BytesIO(merged_bytes))
            self.assertEqual(len(reader.pages), 6)

    def test_merge_pdfs_rejects_non_pdf_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "C.pdf"
            p2 = Path(tmp) / "notes.xlsx"
            _make_blank_pdf(p1, pages=1)
            p2.write_bytes(b"PK\x03\x04notapdf")

            with self.assertRaises(ValueError):
                upload.merge_pdfs([p1, p2])

    def test_main_multi_pdf_merges_before_posting(self):
        with tempfile.TemporaryDirectory() as tmp:
            p1 = Path(tmp) / "B.pdf"
            p2 = Path(tmp) / "C.pdf"
            _make_blank_pdf(p1, pages=1)
            _make_blank_pdf(p2, pages=2)

            mock_resp = MagicMock()
            mock_resp.status_code = 200
            mock_resp.json.return_value = {
                "action": "inserted",
                "document_id": "doc-123",
                "source_sha256": "abc",
                "storage_path": "amherst/2025-26/abc.pdf",
            }

            env = {
                "SUPABASE_URL": "https://example.supabase.co",
                "SUPABASE_SERVICE_ROLE_KEY": "service-key",
            }
            with (
                patch("tools.upload.upload.load_dotenv"),
                patch.dict("os.environ", env, clear=True),
                patch("tools.upload.upload.requests.post", return_value=mock_resp) as mock_post,
            ):
                rc = upload.main([
                    str(p1),
                    str(p2),
                    "amherst",
                    "2025-26",
                    "--source-url",
                    "https://www.amherst.edu/about/facts/common_data_sets/2025",
                    "--source-provenance",
                    "school_direct",
                ])

            self.assertEqual(rc, 0)
            self.assertEqual(mock_post.call_count, 1)
            _, kwargs = mock_post.call_args
            filename, fileobj, content_type = kwargs["files"]["file"]
            self.assertEqual(filename, "amherst_2025-26_merged.pdf")
            self.assertEqual(content_type, "application/octet-stream")
            posted_bytes = fileobj.read()
            self.assertTrue(posted_bytes.startswith(b"%PDF"))
            self.assertEqual(len(PdfReader(io.BytesIO(posted_bytes)).pages), 3)
            self.assertEqual(kwargs["data"]["school_id"], "amherst")
            self.assertEqual(kwargs["data"]["cds_year"], "2025-26")
            self.assertEqual(kwargs["data"]["source_provenance"], "school_direct")


if __name__ == "__main__":
    unittest.main()
