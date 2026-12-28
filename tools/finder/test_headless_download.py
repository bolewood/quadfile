"""headless_download.upload_and_record: what the caller does with each answer of
record_source_arrival. The decisions themselves are tested in Postgres."""
from __future__ import annotations

import unittest
from types import SimpleNamespace
from unittest.mock import patch

from tools.finder import headless_download as hd

BODY = b"%PDF-new"
PATH = "s/2025-26/x.pdf"
FRESH = {"action": "fresh", "storage_path": PATH}
FILED = {"document_id": "d1", "storage_path": PATH, "cds_year": "2025-26"}


class FakeSupabase:
    """RPC and storage only: any table access is an AttributeError."""

    def __init__(self, *replies: dict | Exception) -> None:
        self.replies = list(replies)
        self.steps: list[str] = []
        self.rpcs: list[dict] = []
        self.uploads: list[tuple] = []
        self.storage = self

    def from_(self, bucket: str):
        assert bucket == "sources"
        return self

    def upload(self, path, body, file_options):
        self.steps.append("upload")
        self.uploads.append((path, body, file_options))

    def rpc(self, name: str, args: dict):
        self.steps.append(f"{name} stored={args['p_stored']}")
        self.rpcs.append(args)
        reply = self.replies.pop(0)

        def execute():
            if isinstance(reply, Exception):
                raise reply
            return SimpleNamespace(data=reply)

        return SimpleNamespace(execute=execute)


def upload(sb: FakeSupabase, ext: str = "pdf", url: str = "https://x.edu/a.pdf") -> dict:
    identity = {"school_id": "s", "school_name": "S College", "ipeds_id": "1"}
    with patch.object(hd, "resolve_archive_identity", return_value=identity):
        return hd.upload_and_record(sb, "s", "2025-26", BODY, ext, "application/pdf", url)


class UploadAndRecordTests(unittest.TestCase):
    def test_the_producer_is_named_so_the_database_holds_a_new_year(self) -> None:
        # test_arrivals.py checks that this name cannot file a new document.
        sb = FakeSupabase({"action": "held", "reason": "review_required", "hold_id": 7, "document_id": None})
        self.assertEqual(upload(sb), {"action": "held", "document_id": None})
        self.assertEqual(sb.rpcs[0]["p_producer"], "headless_download")
        self.assertEqual((sb.steps, sb.uploads), (["record_source_arrival stored=False"], []))

    def test_unexpected_permission_to_upload_fails_closed(self) -> None:
        sb = FakeSupabase(FRESH)
        with self.assertRaisesRegex(RuntimeError, "fresh"):
            upload(sb)
        self.assertEqual(sb.uploads, [])
        self.assertEqual(len(sb.rpcs), 1)

    def test_the_replay_after_a_lost_reply_is_unchanged(self) -> None:
        sb = FakeSupabase({"action": "unchanged", **FILED})
        self.assertEqual(upload(sb)["action"], "unchanged_verified")
        self.assertEqual(sb.uploads, [])

    def test_a_hold_uploads_nothing_and_keeps_its_details_private(self) -> None:
        for document in ("d1", None):
            sb = FakeSupabase({"action": "held", "reason": "different_bytes", "hold_id": 7,
                               "document_id": document, "source_sha256": None, "storage_path": None})
            self.assertEqual(upload(sb), {"action": "held", "document_id": document})
            self.assertEqual(sb.uploads, [])

    def test_no_fallback_when_the_function_is_missing(self) -> None:
        sb = FakeSupabase(RuntimeError("PGRST202"))
        with self.assertRaisesRegex(RuntimeError, "PGRST202"):
            upload(sb)
        self.assertEqual(sb.steps, ["record_source_arrival stored=False"])

    def test_an_archive_org_copy_is_not_filed_as_the_school_publishing(self) -> None:
        sb = FakeSupabase({"action": "unchanged", **FILED})
        upload(sb, "xlsm", "https://web.archive.org/web/2025id_/https://x.edu/a.xlsm")
        self.assertEqual((sb.rpcs[0]["p_source_provenance"], sb.rpcs[0]["p_source_format"]),
                         ("operator_manual", "xlsx"))


if __name__ == "__main__":
    unittest.main()
