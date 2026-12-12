"""headless_download.upload_and_record: how a new file for a year is written (#712)."""
from __future__ import annotations

import unittest
from unittest.mock import patch

from tools.finder import headless_download as hd


class FakeSupabase:
    def __init__(self) -> None:
        self.writes: list[tuple[str, str, dict]] = []
        self.rpcs: list[tuple[str, dict]] = []
        self.storage = self

    def from_(self, _bucket: str):
        return self

    def upload(self, *_args, **_kwargs):
        return None

    def rpc(self, name: str, args: dict):
        self.rpcs.append((name, args))
        return _Query([])

    def table(self, name: str):
        fake = self

        class Table(_Query):
            def upsert(self, row, **_kwargs):
                fake.writes.append((name, "upsert", row))
                return _Query([{"id": "d1"}])

            def insert(self, row):
                fake.writes.append((name, "insert", row))
                return _Query([row])

        return Table([])


class _Query:
    def __init__(self, data: list) -> None:
        self.data = data

    def select(self, *_a):
        return self

    def eq(self, *_a):
        return self

    def is_(self, *_a):
        return self

    def limit(self, *_a):
        return self

    def execute(self):
        return self


class UploadAndRecordTests(unittest.TestCase):
    def upload(self) -> FakeSupabase:
        fake = FakeSupabase()
        identity = {"school_id": "s", "school_name": "S College", "ipeds_id": "1"}
        with patch.object(hd, "resolve_archive_identity", return_value=identity):
            out = hd.upload_and_record(fake, "s", "2025-26", b"%PDF-new", "pdf", "application/pdf", "https://x/a.pdf")
        self.assertEqual(out["action"], "inserted")
        return fake

    def test_hash_and_source_row_are_written_in_one_call(self) -> None:
        fake = self.upload()
        ((name, args),) = fake.rpcs
        self.assertEqual(name, "refresh_document_source")
        self.assertEqual(args["p_document_id"], "d1")
        self.assertEqual(args["p_sha256"], hd.sha256_hex(b"%PDF-new"))
        # Neither is written outside that call, so no failure can split them.
        self.assertEqual([t for t, _, _ in fake.writes], ["cds_documents"])
        self.assertNotIn("source_sha256", fake.writes[0][2])

    def test_a_removed_or_flagged_row_stays_as_it_is(self) -> None:
        fake = self.upload()
        self.assertFalse(fake.rpcs[0][1].get("p_relist", False))
        row = fake.writes[0][2]
        for column in ("removed_at", "data_quality_flag", "source_gone_at"):
            self.assertNotIn(column, row)


if __name__ == "__main__":
    unittest.main()
