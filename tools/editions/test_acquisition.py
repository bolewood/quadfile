"""Exercise the acquisition boundary without database or cloud access."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from tools.editions import acquisition as a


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
                          school_id="school", cds_year="2026-27")
        self.row = dict(school_id="school", school_name="School", cds_year="2026-27",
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

    @patch("subprocess.check_output", return_value=b"Encrypted: no\n")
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
        self.assertEqual(self.cycle()["held"], [1])
        self.fetch.assert_not_called()

    @patch("subprocess.check_output", return_value=b"Encrypted: yes\n")
    def test_copy_and_integrity_holds(self, info):
        self.assertEqual(self.cycle()["held"], [1])
        self.fetch.return_value = self.pdf + b"wrong"
        self.assertEqual(self.cycle()["held"], [1])
        self.assertFalse(list((self.root / "sources").iterdir()))

    @patch("urllib.request.build_opener")
    def test_storage_request_is_internal_without_credentials(self, opener):
        transport = opener.return_value.open
        transport.return_value.__enter__.return_value.read.return_value = self.pdf
        self.assertEqual(a.original(self.artifact["storage_path"]), self.pdf)
        req = transport.call_args.args[0]
        self.assertEqual(req.header_items(), [("User-agent", "quadfile-pipeline/acquisition")])
