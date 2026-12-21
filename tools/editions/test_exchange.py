"""Exercise the offline protocol. Operator pin checks require external fixtures."""
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from jsonschema import ValidationError

from tools.editions.exchange import Filing, decode, digest, encode


class ExchangeTest(unittest.TestCase):
    def exchange(self, root):
        return root / "shared"

    def setUp(self):
        spec = Path(os.getenv("EDITION_SPEC") or Path(__file__).resolve().parents[2] / "tests/fixtures/editions-v1")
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

    def test_ineligible_request(self):
        with self.assertRaises(ValidationError):
            self.f.issue(2, encode(decode(self.body) | {"eligible": False}), self.source)
        self.assertEqual(self.f.shared_revision(), 1)

    def test_nested_responses(self):
        question = self.result["edition"]["sections"][0]["questions"][0]
        question["answers"] = [
            {"label": "Policy", "options": [{"label": "Yes", "mark": "X"}]},
            {"label": "Fall", "items": [
                {"label": "Count", "value": 0},
                {"label": None, "columns": ["A", "B"], "rows": [{"label": "First", "values": [None, 6]}]},
            ]},
        ]
        self.assertEqual(self.deliver(self.result)[0], "accepted")

    def test_unaligned_table(self):
        question = self.result["edition"]["sections"][0]["questions"][0]
        question["answers"] = [{"label": None, "columns": ["A", "B"],
                                "rows": [{"label": "First", "values": [6]}]}]
        self.assertEqual(self.deliver(self.result), ("exception", None))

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
    def test_roster_bounds_before_exchange(self):
        from tools.editions import __main__ as cli
        with tempfile.TemporaryDirectory() as tmp, patch.object(cli, "SCHEMAS", {}):
            root = Path(tmp)
            for raw in (b"{}", encode({str(i): {} for i in range(21)})):
                (root / "roster.json").write_bytes(raw)
                with self.assertRaisesRegex(ValueError, "invalid roster"):
                    list(cli.trial(None, None, root, "submit", digest(raw)))


    @unittest.skipUnless(os.getenv("EDITION_SPEC"), "requires private v1 example directory")
    def test_bounded_intake(self):
        from tools.editions import __main__ as cli
        from tools.editions.exchange import Directory
        spec = Path(os.environ["EDITION_SPEC"])
        doc = decode((spec / "result.example.json").read_bytes())["document_id"]
        source = (spec / "source.example.html").read_bytes()
        body = (spec / "request.example.json").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in cli.SCHEMAS:
                (root / name).write_bytes((spec / name).read_bytes())
            remote = Directory(root / "shared")
            (root / "sources").mkdir()
            request = root / "requests" / doc / "1.json"
            request.parent.mkdir(parents=True)
            original = root / "sources" / digest(source)
            roster = root / "roster.json"
            pin = dict(revision=1, request_sha256=digest(body), source_sha256=digest(source))
            roster.write_bytes(encode({doc: pin}))

            def run(action):
                return list(cli.trial(remote, root / "trial", root, action, digest(roster.read_bytes())))[-1]

            with self.assertRaisesRegex(ValueError, "unapproved roster"):
                list(cli.trial(remote, root / "trial", root, "submit", "0"*64))
            request.write_bytes(body + b" ")
            self.assertEqual(run("submit")["state"], "failed")
            request.write_bytes(body)
            original.write_bytes(source + b" ")
            self.assertEqual(run("submit")["state"], "failed")
            self.assertFalse(remote.root.exists())
            original.write_bytes(source)
            roster.write_bytes(encode({doc: pin, "duplicate": pin}))
            with self.assertRaisesRegex(ValueError, "duplicate source"):
                run("submit")
            roster.write_bytes(encode({doc: pin}))
            self.assertEqual(run("submit")["state"], "submitted")
            with patch.object(remote, "put", side_effect=AssertionError):
                self.assertEqual(run("submit")["state"], "duplicate")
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
            # Changing a reason alone must not send the same source for inference.
            changed = decode(body)
            changed["supersedes"] = dict(sha256=digest(result), reason="revision")

            def revise():
                raw = encode(changed)
                request.with_name("2.json").write_bytes(raw)
                roster.write_bytes(encode({doc: dict(revision=2, request_sha256=digest(raw),
                                                    source_sha256=changed["source_sha256"])}))
                return run("submit")["state"]

            self.assertEqual(revise(), "failed")
            revised = source + b" revised"
            changed["source_sha256"] = digest(revised)
            (root / "sources" / digest(revised)).write_bytes(revised)
            self.assertEqual(revise(), "submitted")
            self.assertEqual(run("poll")["state"], "pending")
            # A broken earlier entry cannot block a later notice.
            roster.write_bytes(encode({"bad": pin, **decode(roster.read_bytes())}))
            remote.put(f"notices/{doc}/1.json", b"notice")
            self.assertEqual(run("poll")["cache"], "suppressed")


class OrdinaryTest(unittest.TestCase):
    def setUp(self):
        from tools.editions.exchange import Directory
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        spec = Path(os.getenv("EDITION_SPEC") or Path(__file__).resolve().parents[2] / "tests/fixtures/editions-v1")
        self.result = decode((spec / "result.example.json").read_bytes())
        if not os.getenv("EDITION_SPEC"):
            # Pin the repository's synthetic schemas for the local-only fixture.
            from tools.editions.__main__ import SCHEMAS
            pins = patch.dict(SCHEMAS, {name: digest((spec / name).read_bytes()) for name in SCHEMAS})
            pins.start()
            self.addCleanup(pins.stop)
        self.doc = self.result["document_id"]
        for name in ("request.schema.json", "result.schema.json"):
            (self.root / name).write_bytes((spec / name).read_bytes())
        self.source = (spec / "source.example.html").read_bytes()
        self.remote = Directory(self.root / "exchange")
        self.state = self.root / "state"
        self.request = decode((spec / "request.example.json").read_bytes())
        self.row = dict(document_id=self.doc, source_sha256=digest(self.source),
                        artifact_sha256=digest(self.source), private_processing=True,
                        source_provenance="school_direct", source_url="https://school.edu/report",
                        school_id=self.request["institution_id"], school_name=self.request["institution"],
                        source_format="html", participation_status="published",
                        cds_year=self.request["edition"], canonical_year=self.request["edition"],
                        source_gone_at=None, removed_at=None, sub_institutional=None,
                        data_quality_flag=None, previous_result_sha256=None)
        (self.root / "sources").mkdir()
        (self.root / "sources" / digest(self.source)).write_bytes(self.source)
        self.history()

    def history(self, **changes):
        policy = dict(origins={self.request["institution_id"]: ["school.edu"]}, filings=[],
                      holds=[], revisions={}, ids=[], digests=[])
        (self.root / "history.json").write_bytes(encode(policy | changes))

    def run_once(self, *, snapshot=None, **changes):
        from datetime import datetime, timezone
        from tools.editions.__main__ import ordinary
        feed = dict(checked_at=datetime.now(timezone.utc).isoformat(), held=[], documents=[self.row | changes])
        (self.root / "current.json").write_bytes(encode(feed | (snapshot or {})))
        return list(ordinary(self.remote, self.state, self.root, self.root, enabled=True))

    @patch("builtins.print")
    def test_review_and_independent_submission(self, _):
        from tools.editions.__main__ import report_exit
        feed = dict(held=[2], reviews=[2])
        reports = self.run_once(snapshot=feed, event_id=1)
        self.assertEqual(reports[0], {"state": "review", "count": 1})
        self.assertEqual(reports[1]["state"], "submitted")
        self.assertEqual(report_exit(reports), 0)
        self.f = Filing(self.state, self.remote, self.root, self.doc)
        ExchangeTest.deliver(self, self.result)
        for _ in range(2):
            reports = self.run_once(snapshot=feed, event_id=1)
            self.assertEqual([r["state"] for r in reports], ["accepted", "review"])
            self.assertEqual(report_exit(reports), 0)
        self.assertEqual(len(list(self.remote.keys(f"requests/{self.doc}/"))), 1)
        for status in ("exception", "unexpected"):
            with patch("tools.editions.__main__.poll_report", return_value=dict(state=status)):
                self.assertEqual(report_exit(self.run_once(snapshot=feed, event_id=1)), 1)

    @patch("builtins.print")
    def test_mixed_failure_review_and_submission(self, _):
        from tools.editions.__main__ import report_exit
        legacy = self.run_once(snapshot=dict(held=[2], documents=[]))
        self.assertEqual(report_exit(legacy), 1)
        self.assertEqual(report_exit([dict(state="unknown"), dict(state="review")]), 1)
        reports = self.run_once(snapshot=dict(held=[2, 3], reviews=[2]), event_id=1)
        self.assertEqual([r["state"] for r in reports], ["review", "failed", "submitted"])
        self.assertEqual(report_exit(reports), 1)

    def test_invalid_review_snapshot_never_submits(self):
        from datetime import datetime
        for invalid in [dict(checked_at=datetime.now().isoformat()), dict(held=[True]), dict(held=None),
                        dict(reviews=[2]), dict(reviews=[1, 1]), dict(held=[3]), dict(extra=True),
                        dict(documents={}), dict(held=[1, 1])]:
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                self.run_once(snapshot=dict(held=[1], reviews=[1]) | invalid, event_id=3)
        self.assertFalse(self.remote.root.exists())

    def test_holds_and_reuse(self):
        for change in [dict(private_processing=False), dict(data_quality_flag="hold"), dict(source_gone_at="today"),
                       dict(previous_result_sha256="0"*64), dict(artifact_sha256="0"*64),
                       dict(source_provenance="mirror"), dict(canonical_year="unknown", cds_year="unknown")]:
            with self.assertRaises(ValueError):
                self.run_once(**change)
        self.history(ids=[self.doc])
        with self.assertRaisesRegex(ValueError, "predecessor"):
            self.run_once()
        self.history(digests=[digest(self.source)])
        self.assertEqual(self.run_once(), [])
        self.assertFalse(self.remote.root.exists())

    def test_interruption_revision_and_notice(self):
        with patch.object(self.remote, "put", side_effect=OSError):
            with self.assertRaises(OSError):
                self.run_once()
        self.assertEqual(self.run_once()[0]["state"], "submitted")
        self.assertEqual(self.run_once()[0]["state"], "pending")
        self.assertEqual(decode(self.remote.get(f"requests/{self.doc}/1.json")), self.request)
        self.f = Filing(self.state, self.remote, self.root, self.doc)
        result = self.result
        ExchangeTest.deliver(self, result)
        self.assertEqual([r["state"] for r in self.run_once()], ["accepted"])
        revised = self.source + b" revised"
        (self.root / "sources" / digest(revised)).write_bytes(revised)
        self.row.update(source_sha256=digest(revised), artifact_sha256=digest(revised),
                        previous_result_sha256=digest(encode(result)), substantive_change=True)
        self.history(revisions={self.doc: {digest(revised): digest(encode(result))}})
        for change in [dict(substantive_change=False), dict(school_id="other"),
                       dict(previous_result_sha256="0"*64)]:
            with self.assertRaises(ValueError):
                self.run_once(**change)
        self.assertEqual(self.run_once()[-1]["revision"], 2)
        self.remote.put(f"notices/{self.doc}/1.json", b"notice")
        self.assertEqual(self.run_once()[0]["state"], "suppressed")
        self.assertEqual(decode(self.remote.get(f"requests/{self.doc}/3.json")), {"action": "withdraw"})

    def test_exhaustion_survives_restart_and_notices_still_win(self):
        self.run_once()
        self.f = Filing(self.state, self.remote, self.root, self.doc)
        result = self.result
        ExchangeTest.deliver(self, result)
        records = self.state / "acquisitions" / self.doc
        for n in range(14):
            sibling = records.parent / str(n)
            sibling.mkdir()
            (sibling / "1.json").write_bytes(b"{}")
        for _ in range(2):
            cycle = self.run_once(document_id="00000000-0000-4000-8000-000000000007",
                                  source_sha256="a"*64, artifact_sha256="a"*64)
            self.assertEqual([r["state"] for r in cycle], ["accepted"])
        self.remote.put(f"notices/{self.doc}/1.json", b"notice")
        self.assertEqual(self.run_once()[0]["state"], "suppressed")

    def test_stale_or_missing_export_still_polls(self):
        from tools.editions.__main__ import ordinary
        self.run_once()
        (self.root / "current.json").unlink()
        self.assertEqual(list(ordinary(self.remote, self.state, self.root, self.root, enabled=True))[0]["state"], "pending")
        self.f = Filing(self.state, self.remote, self.root, self.doc)
        result = self.result
        ExchangeTest.deliver(self, result)
        (self.root / "current.json").write_bytes(encode(dict(checked_at="2000-01-01T00:00:00Z")))
        with self.assertRaisesRegex(ValueError, "stale"):
            list(ordinary(self.remote, self.state, self.root, self.root, enabled=True))
