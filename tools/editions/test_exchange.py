"""Run against the customer-facing v1 examples, outside the repository."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from tools.editions.exchange import Filing, decode, digest, encode


@unittest.skipUnless(os.getenv("EDITION_SPEC"), "requires private v1 example directory")
class ExchangeTest(unittest.TestCase):
    def exchange(self, root):
        return root / "shared"

    def setUp(self):
        spec = Path(os.environ["EDITION_SPEC"])
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.source = (spec / "source.example.html").read_bytes()
        self.body = (spec / "request.example.json").read_bytes()
        self.result = decode((spec / "result.example.json").read_bytes())
        self.doc = self.result["document_id"]
        self.f = Filing(root / "local", self.exchange(root), spec, self.doc)
        self.f.issue(1, self.body, self.source)

    def deliver(self, result, **changes):
        rev = result["revision"]
        key = f"{self.doc}/{rev}.json"
        raw = encode(result)
        body = self.f.remote.get("requests/" + key)
        request = decode(body)
        record = dict(document_id=self.doc, revision=rev, schema_version="1",
                      result_sha256=digest(raw), request_sha256=digest(body),
                      state=result["status"], missing_sections=result.get("missing_sections", []))
        record["source_sha256"] = request.get("source_sha256")
        for field in ("supersedes", "scope", "effective_at"):
            if field in request:
                record[field] = request[field]
        self.f.remote.put("results/" + key, raw)
        self.f.remote.put("deliveries/" + key, encode(record | changes))
        return self.f.poll()

    def test_transfer_source_required_only_until_accepted(self):
        get = self.f.remote.get

        def expired(key):
            if key.startswith("sources/"):
                raise FileNotFoundError(key)
            return get(key)

        self.assertEqual(self.deliver(self.result)[0], "accepted")
        with patch.object(self.f.remote, "get", expired):
            self.assertEqual(self.f.poll(), ("accepted", self.result))

    def test_missing_source_before_acceptance(self):
        get = self.f.remote.get
        with patch.object(self.f.remote, "get", lambda k: b"" if k.startswith("sources/") else get(k)):
            self.assertEqual(self.deliver(self.result), ("exception", None))

    def test_partial_duplicate_and_replacement(self):
        self.f.issue(1, self.body, self.source)
        self.assertEqual(self.f.poll(), ("pending", None))
        self.assertEqual(self.deliver(self.result), ("accepted", self.result))
        self.assertEqual(self.deliver(self.result), self.f.poll())
        self.assertEqual(len(list(self.f.remote.keys(f"receipts/{self.doc}/"))), 1)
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

    def test_identical_revision_keeps_local_link_out_of_request(self):
        self.deliver(self.result)
        prior = digest(encode(self.result))
        for value in (None, "0"*64):
            with self.assertRaises(ValueError):
                self.f.issue(2, self.body, self.source, local_supersedes=value)
        with self.assertRaises(ValueError):
            self.f.issue(2, self.body + b" ", self.source, local_supersedes=prior)
        self.f.issue(2, self.body, self.source, local_supersedes=prior)
        self.assertEqual(self.f.remote.get(f"requests/{self.doc}/2.json"), self.body)
        self.assertEqual((self.f.local / "supersedes" / self.doc / "2.sha256").read_text(), prior)
        self.assertEqual(self.deliver(self.result | {"revision": 2})[0], "accepted")

    def test_notice(self):
        self.deliver(self.result)
        self.f.remote.put(self.f.notices + "1.json", b"{}")
        self.assertEqual(self.f.poll(), ("suppressed", None))
        self.assertEqual(self.deliver(dict(document_id=self.doc, revision=2, status="withdrawn")),
                         ("suppressed", None))

    def test_bare_withdrawal_rejects_wrong_source(self):
        self.f.issue(2, encode({"action": "withdraw"}))
        result = dict(document_id=self.doc, revision=2, status="withdrawn")
        self.assertEqual(self.deliver(result, source_sha256=digest(self.source)), ("exception", None))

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
        self.f.remote.put(f"results/{self.doc}/1.json", encode(self.result))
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
        self.f.remote.put(f"requests/{self.doc}/2.json", encode({"action": "withdraw"}))
        with self.assertRaises(ValueError):
            self.deliver(self.result)


@unittest.skipUnless(os.getenv("EDITION_MOCK_S3"), "optional in-process S3 rehearsal")
class S3Test(ExchangeTest):
    def exchange(self, root):
        import boto3
        from moto import mock_aws
        from tools.editions.exchange import S3

        mock = mock_aws()
        mock.start()
        self.addCleanup(mock.stop)
        client = boto3.client("s3", region_name="us-east-1")
        client.create_bucket(Bucket="synthetic-only")
        return S3(client, "synthetic-only", "exercise")

    def test_conflict_and_exact_match(self):
        with self.assertRaisesRegex(ValueError, "conflicting bytes"):
            self.f.remote.put(f"requests/{self.doc}/1.json", b"different")
        self.f.remote.put(f"deliveries/{self.doc}/1.json.extra", b"ignored")
        self.assertEqual(self.f.poll(), ("pending", None))


class SafetyTest(unittest.TestCase):
    def test_retry_and_conflict(self):
        from tools.editions.exchange import Directory

        with tempfile.TemporaryDirectory() as root:
            exchange = Directory(root)
            key = "requests/fixture/1.json"
            self.assertEqual(exchange.put(key, b"{}\n"), "created")
            self.assertEqual(exchange.put(key, b"{}\n"), "identical")
            with self.assertRaises(ValueError):
                exchange.put(key, b"{}")
            self.assertEqual(exchange.get(key), b"{}\n")

    def test_commissioning_rejects_other_filings_before_access(self):
        from tools.editions.__main__ import step

        with self.assertRaisesRegex(ValueError, "wrong synthetic ID"):
            step(None, None, None, "00000000-0000-0000-0000-000000000000", submit=1)


class TrialTest(unittest.TestCase):
    def test_other_id_refused_before_access(self):
        from tools.editions.__main__ import trial_step
        with self.assertRaisesRegex(ValueError, "wrong trial ID"):
            trial_step(None, None, None, "unknown", "submit")

    @unittest.skipUnless(os.getenv("EDITION_SPEC"), "requires private v1 example directory")
    def test_single_request(self):
        from unittest.mock import patch
        from tools.editions import __main__ as cli
        from tools.editions.exchange import Directory
        spec = Path(os.environ["EDITION_SPEC"])
        doc = decode((spec / "result.example.json").read_bytes())["document_id"]
        source = (spec / "source.example.html").read_bytes()
        body = (spec / "request.example.json").read_bytes()
        with tempfile.TemporaryDirectory() as tmp, patch.object(cli, "TRIAL_ID", digest(doc.encode())), \
                patch.object(cli, "TRIAL_REQUEST", digest(body)):
            root = Path(tmp)
            for name in cli.SCHEMAS:
                (root / name).write_bytes((spec / name).read_bytes())
            remote = Directory(root / "shared")

            def run(action):
                return cli.trial_step(remote, root / "trial", root, doc, action)

            (root / "1.request").write_bytes(body + b" ")
            with self.assertRaisesRegex(ValueError, "wrong trial request"):
                run("submit")
            (root / "1.request").write_bytes(body)
            (root / "source.pdf").write_bytes(source + b" ")
            with self.assertRaisesRegex(ValueError, "source mismatch"):
                run("submit")
            self.assertFalse(remote.root.exists())
            (root / "source.pdf").write_bytes(source)
            self.assertEqual(run("submit")["state"], "submitted")
            with self.assertRaisesRegex(ValueError, "prior exchange state"):
                run("submit")
            self.assertEqual(run("poll")["state"], "pending")
            result = (spec / "result.example.json").read_bytes()
            remote.put(f"results/{doc}/1.json", result)
            self.assertEqual(run("poll")["state"], "pending")
            manifest = dict(document_id=doc, revision=1, schema_version="1",
                            request_sha256=digest(body), result_sha256=digest(result),
                            source_sha256=digest(source), state=decode(result)["status"],
                            missing_sections=decode(result)["missing_sections"])
            remote.put(f"deliveries/{doc}/1.json", encode(manifest))
            report = run("poll")
            self.assertEqual(report["state"], "accepted")
            self.assertEqual(report["result_sha256"], digest(result))
            self.assertEqual(run("poll"), report)
            remote.put(f"notices/{doc}/1.json", b"notice")
            self.assertEqual(run("poll")["cache"], "suppressed")
