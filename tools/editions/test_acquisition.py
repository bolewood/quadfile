"""Exercise the acquisition boundary without database or cloud access."""
import hashlib
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from tools.editions import acquisition as a

READABLE = b"Encrypted: no\n" + b"x" * 50  # Stands in for both Poppler tools.


class AcquisitionTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        (self.root / "sources").mkdir()
        self.pdf = b"%PDF-mocked"
        self.sha = hashlib.sha256(self.pdf).hexdigest()
        self.doc = "00000000-0000-4000-8000-000000000001"
        self.policy = dict(digests=[], ids=[], filings=[], origins={"school": ["school.edu"]}, holds=[],
                           revisions={}, since="2026-12-17")
        self.event = dict(id=1, document_id=self.doc, event_type="inserted", source_sha256=self.sha,
                          source_provenance="school_direct",
                          school_id="school", cds_year="2026-27")
        self.row = dict(id=self.doc, school_id="school", school_name="School", cds_year="2026-27",
                        source_url="https://school.edu/file", source_sha256=self.sha,
                        source_provenance="school_direct", participation_status="published",
                        removed_at=None, source_gone_at=None, sub_institutional=None,
                        data_quality_flag=None, detected_year=None)
        self.artifact = dict(sha256=self.sha, storage_path=f"school/2026-27/{self.sha}.pdf")
        self.fetch = Mock(return_value=self.pdf)

    def cycle(self):
        def get(table, query):
            return [{"cds_publish_events": self.event, "cds_documents": self.row,
                     "cds_artifacts": self.artifact}[table]]
        a.export(self.root, self.policy, get, self.fetch)
        return json.loads((self.root / "current.json").read_bytes())

    @patch("subprocess.check_output", return_value=READABLE)
    def test_recheck_before_reusing_bytes(self, info):
        self.assertEqual(self.cycle()["documents"][0]["artifact_sha256"], self.sha)
        self.assertEqual((self.root / "sources" / self.sha).read_bytes(), self.pdf)
        self.row["data_quality_flag"] = "wrong_file"
        self.assertEqual(self.cycle()["documents"], [])
        self.row["data_quality_flag"] = None
        self.event["event_type"] = "refreshed"
        self.assertEqual(self.cycle()["held"], [1])
        self.policy["revisions"][self.doc] = {self.sha: "a"*64}
        self.assertEqual(self.cycle()["documents"][0]["previous_result_sha256"], "a"*64)
        self.fetch.assert_called_once()

    def test_historical_and_held_inputs_do_not_download(self):
        self.policy["digests"].append(self.sha)
        self.assertEqual(self.cycle()["documents"], [])
        self.policy["digests"].clear()
        self.policy["ids"].append(self.doc)
        self.assertEqual(self.cycle()["held"], [1])
        self.policy["ids"].clear()
        for field, value in (("source_url", "https://school.edu.other/file"),
                             ("source_provenance", "mirror"), ("removed_at", "2026-12-17"),
                             ("detected_year", "2025-26")):
            with patch.dict(self.row, {field: value}):
                self.assertEqual(self.cycle()["held"], [1])
        self.artifact["storage_path"] = "../elsewhere"
        feed = self.cycle()
        self.assertEqual((feed["held"], feed["reviews"]), ([1], []))
        self.fetch.assert_not_called()

    @patch("subprocess.check_output", return_value=b"Encrypted: yes\n")
    def test_copy_and_integrity_holds(self, info):
        self.assertEqual(self.cycle()["reviews"], [1])
        self.fetch.return_value = self.pdf + b"wrong"
        self.assertEqual(self.cycle()["held"], [1])
        self.assertFalse(list((self.root / "sources").iterdir()))

    @patch("subprocess.check_output", return_value=READABLE)
    def test_package_bound_to_complete_sections_and_digest(self, info):
        package = dict(kind="section_package", sections=["A"], bundle_sha256=self.sha)
        self.artifact["notes"] = dict(source_package=package)
        self.assertEqual(self.cycle()["reviews"], [1])
        package.update(sections=list("ABCDEFGHIJ"), bundle_sha256="a"*64)
        self.assertEqual(self.cycle()["events"][0]["state"], "failed")
        self.fetch.assert_not_called()
        package.update(bundle_sha256=self.sha)
        self.assertEqual(len(self.cycle()["documents"]), 1)

    def test_unknown_year_requires_matching_event_and_row(self):
        self.event.update(event_type="refreshed", cds_year="unknown")
        self.assertEqual(self.cycle()["reviews"], [])  # mismatch
        self.row["cds_year"] = "unknown"
        feed = self.cycle()
        self.assertEqual((feed["held"], feed["reviews"], feed["documents"]), ([1], [1], []))
        self.row["cds_year"] = self.event["cds_year"] = "2026-99"
        self.assertEqual(self.cycle()["events"][0]["state"], "failed")
        self.row["cds_year"] = self.event["cds_year"] = "garbage"
        self.assertEqual(self.cycle()["reviews"], [])
        self.fetch.assert_not_called()

    @patch("subprocess.check_output", return_value=READABLE)
    def test_mixed_export_preserves_legacy_failures_and_eligible_work(self, info):
        # Distinct filings: a later event on the same filing supersedes the refresh.
        other = self.doc[:-1] + "2"

        def get(table, query):
            if table == "cds_publish_events":
                return [dict(self.event, id=1, document_id=other, event_type="refreshed"),
                        dict(self.event, id=2, document_id=self.doc[:-1] + "3", event_type="unexpected"),
                        dict(self.event, id=3)]
            if table == "cds_documents":
                return [self.row, dict(self.row, id=other)]
            return [self.artifact]
        a.export(self.root, self.policy, get, self.fetch)
        feed = json.loads((self.root / "current.json").read_bytes())
        self.assertEqual(feed["held"], [1, 2])
        self.assertEqual(feed["reviews"], [1])
        self.assertEqual([row["event_id"] for row in feed["documents"]], [3])

    def test_only_known_native_paths_are_reviews(self):
        for extension in ("html", "docx", "xlsx", "xls"):
            self.artifact["storage_path"] = f"school/2026-27/{self.sha}.{extension}"
            self.assertEqual(self.cycle()["reviews"], [1])
        self.artifact["sha256"] = "0"*64
        self.assertEqual(self.cycle()["reviews"], [])
        self.fetch.assert_not_called()

    def test_failed_checks_are_not_reviews(self):
        def hard():
            feed = self.cycle()
            self.assertEqual((feed["held"], feed["reviews"], feed["documents"]), ([1], [], []))
        with patch("subprocess.check_output", return_value=b"unreadable") as info:
            hard()
            info.side_effect = subprocess.TimeoutExpired("pdfinfo", 10)
            hard()
        store = a.store
        def fail_source(path, data):
            if path.parent == self.root / "sources":
                raise OSError
            store(path, data)
        with patch("subprocess.check_output", return_value=READABLE), patch.object(a, "store", fail_source):
            hard()
        self.fetch.side_effect = TimeoutError
        hard()
        self.fetch.side_effect = None
        self.fetch.return_value = b"wrong"
        hard()

    @patch("urllib.request.build_opener")
    def test_storage_request_is_internal_without_credentials(self, opener):
        transport = opener.return_value.open
        transport.return_value.__enter__.return_value.read.return_value = self.pdf
        self.assertEqual(a.original(self.artifact["storage_path"]), self.pdf)
        req = transport.call_args.args[0]
        self.assertEqual(req.header_items(), [("User-agent", "quadfile-pipeline/acquisition")])
