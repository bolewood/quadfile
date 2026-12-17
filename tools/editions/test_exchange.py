"""Run against the customer-facing v1 examples, outside the repository."""
import os
import tempfile
import unittest
from pathlib import Path

from tools.editions.exchange import Filing, create, decode, digest, encode


@unittest.skipUnless(os.getenv("EDITION_SPEC"), "requires private v1 example directory")
class ExchangeTest(unittest.TestCase):
    def setUp(self):
        spec = Path(os.environ["EDITION_SPEC"])
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.source = (spec / "source.example.html").read_bytes()
        self.body = (spec / "request.example.json").read_bytes()
        self.result = decode((spec / "result.example.json").read_bytes())
        self.doc = self.result["document_id"]
        self.f = Filing(root / "local", root / "shared", spec, self.doc)
        self.f.issue(1, self.body, self.source)

    def deliver(self, result, **changes):
        rev = result["revision"]
        key = f"{self.doc}/{rev}.json"
        raw = encode(result)
        body = (self.f.remote / "requests" / key).read_bytes()
        request = decode(body)
        record = dict(document_id=self.doc, revision=rev, schema_version="1",
                      result_sha256=digest(raw), request_sha256=digest(body),
                      state=result["status"], missing_sections=result.get("missing_sections", []))
        for field in ("source_sha256", "supersedes", "scope", "effective_at"):
            if field in request:
                record[field] = request[field]
        create(self.f.remote / "results" / key, raw)
        create(self.f.remote / "deliveries" / key, encode(record | changes))
        return self.f.poll()

    def test_partial_duplicate_and_replacement(self):
        self.f.issue(1, self.body, self.source)
        self.assertEqual(self.f.poll(), ("pending", None))
        self.assertEqual(self.deliver(self.result), ("accepted", self.result))
        self.assertEqual(self.deliver(self.result), self.f.poll())
        self.assertEqual(len(list((self.f.remote / "receipts").rglob("*.json"))), 1)
        with self.assertRaises(ValueError):
            self.f.issue(1, self.body + b" ", self.source)
        source = self.source + b"\n"
        req = decode(self.body)
        req.update(source_sha256=digest(source),
                   supersedes=dict(sha256=digest(encode(self.result)), reason="source revised"))
        self.f.issue(2, encode(req), source)
        self.assertEqual(self.f.poll(), ("pending", None))
        with self.assertRaises(ValueError):
            self.f.issue(1, self.body, self.source)
        self.result["edition"]["document"]["source_sha256"] = digest(source)
        self.result["revision"] = 2
        self.assertEqual(self.deliver(self.result)[0], "accepted")

    def test_notice(self):
        self.deliver(self.result)
        create(self.f.notices / "1.json", b"{}")
        self.assertEqual(self.f.poll(), ("suppressed", None))
        self.assertEqual(self.deliver(dict(document_id=self.doc, revision=2, status="withdrawn")),
                         ("suppressed", None))

    def test_rejected(self):
        self.assertEqual(self.deliver(dict(document_id=self.doc, revision=1,
                                           status="rejected", reason="unreadable")), ("exception", None))

    def test_integrity(self):
        self.assertEqual(self.deliver(self.result, request_sha256="0"*64), ("exception", None))

    def test_coverage(self):
        self.result["missing_sections"] = []
        self.assertEqual(self.deliver(self.result), ("exception", None))

    def test_duplicate_key(self):
        with self.assertRaises(ValueError):
            decode(b'{"action":"submit","action":"withdraw"}')

    def test_late_result_without_commit(self):
        create(self.f.remote / "results" / self.doc / "1.json", encode(self.result))
        self.assertEqual(self.f.poll(), ("pending", None))
        self.f.issue(2, encode({"action": "withdraw", "source_sha256": digest(self.source),
                                "scope": "all", "effective_at": "2026-12-17T12:00:00Z"}))
        self.assertEqual(self.deliver(self.result), ("suppressed", None))
        self.assertEqual(self.deliver(dict(document_id=self.doc, revision=2, status="withdrawn")),
                         ("suppressed", None))

    def test_source_and_identity(self):
        with self.assertRaises(ValueError):
            self.f.issue(2, self.body, b"different")
        self.result["edition"]["document"]["institution_id"] = "wrong"
        self.assertEqual(self.deliver(self.result), ("exception", None))

    def test_restore_behind_shared_revision(self):
        create(self.f.remote / "requests" / self.doc / "2.json", encode({"action": "withdraw"}))
        with self.assertRaises(ValueError):
            self.deliver(self.result)
