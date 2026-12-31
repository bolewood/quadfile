"""Fictional archive, in-memory storage and scripted readers. No live endpoints."""
import contextlib
import io
import os
import base64
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import time
import unittest
from unittest.mock import patch

from tools.editions import html_gate as g, test_arrivals as fixtures
from tools.editions.test_html_verdict import PAGE, SCHOOL, YEAR, listing, declining, reply

REL = "a" * 64


def setup_key(rules):
    key = Ed25519PrivateKey.generate()
    rules["public_key"] = key.public_key().public_bytes_raw().hex()
    return key


def sign(key, rules, kind, obj):
    payload = g.wire(obj)[:-1]
    message = f'AF-HTML-v1\n{kind}\n{rules["release"]}\n{int(g.utc(rules["activation"]).timestamp())}\n'.encode()
    return key.sign(message + payload).hex().encode() + b"\n" + payload


def prediction(request):
    return g.wire(reply(listing(at="p1.b3"), request_sha256=g.digest(request)))


def signals(rules):
    return dict(version=1, release=REL, checked=int(time.time()), readers="ready", budget="ready",
                activated=int(g.utc(rules["activation"]).timestamp()))


class Safety(unittest.TestCase):
    def test_health_and_clocks(self):
        rules = dict(activation="2025-01-01T00:00:00Z", release=REL)
        h = signals(rules)
        now = h["checked"]
        key = setup_key(rules)
        signed = sign(key, rules, "health", h)
        g.health(signed, rules, now)
        for bad in (signed[:-1], signed+b" ", g.wire(h), sign(key, rules, "result", h),
                    sign(Ed25519PrivateKey.generate(), rules, "health", h),
                    sign(key, dict(rules, release="b"*64), "health", h),
                    sign(key, dict(rules, activation="2024-01-01T00:00:00Z"), "health", h)):
            with self.assertRaises(ValueError):
                g.health(bad, rules, now)
        for change in (dict(checked=now-900), dict(checked=now+2), dict(checked=False), dict(release=""),
                       dict(activated=now-1), dict(extra=True), dict(budget=None), dict(readers="blocked")):
            with self.assertRaises(ValueError):
                g.health(sign(key, rules, "health", {**h, **change}), rules, now)

    def test_maximum_file_capacity(self):
        mib = 1 << 20
        now = int(time.time())
        counts = dict.fromkeys(("receiving", "ready", "approved", "authorized", "held", "rejected", "filed"), 0)

        def check(used, maximum=50*mib, fault=None, **options):
            storage = dict(files=64, file_bytes=maximum, fault=None, new_file_fault=fault,
                           expires_at=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now + 600)))
            report = dict(storage=storage, storage_ok=True, counts={**counts, "held": 1},
                          capacity_bytes=64*mib, retained_bytes=used,
                          now=time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)))
            return g.capacity({**report, **options})

        # A null fault can describe just the 14 MiB remaining, not the configured 50 MiB.
        self.assertEqual(check(50*mib), "insufficient")
        self.assertEqual(check(14*mib), "ready")
        self.assertEqual(check(14*mib + 1), "insufficient")
        self.assertEqual(check(50*mib, maximum=14*mib), "ready")
        self.assertEqual(check(mib, maximum=mib + 1), "insufficient")  # charged in whole chunks
        for state in counts:
            self.assertEqual(check(mib, counts={**counts, state: 64}), "insufficient")
        self.assertEqual(check(mib, fault="headroom_low"), "insufficient")
        self.assertEqual(check(mib, fault="no_lease"), "unknown")
        self.assertEqual(check(mib, storage={}), "unknown")
        self.assertEqual(check(mib, counts={}), "unknown")

    def test_capacity_alarm_follows_retained_work_and_checks_elapsed_time(self):
        from unittest.mock import Mock
        rules = dict(activation="2025-01-01T00:00:00Z", release=REL)
        key = setup_key(rules)
        mib = 1 << 20
        observed = "2025-01-01T00:01:00Z"
        counts = dict(receiving=0, ready=0, approved=0, authorized=0, held=1, rejected=0, filed=0)
        for used, status_delay, relay_delay, alarm in (
            (50*mib, 0, 0, "cannot fit"),
            (14*mib, 0, 0, None),
            (14*mib, 50, 0, "unknown"),
            (14*mib, 0, 50, "unknown"),
            (14*mib, 15, 15, "unknown"),
        ):
            # With the server 25s ahead, local time alone misses a lease expiring during the relay read.
            now = g.utc(observed).timestamp() - 25
            storage = dict(files=64, file_bytes=50*mib, fault=None, new_file_fault=None,
                           expires_at="2025-01-01T00:01:30Z")
            report = dict(ok=True, state="active", activated_at=rules["activation"], state_changed_at=observed,
                          now=observed, storage=storage, storage_ok=True, counts=counts, retained_bytes=used,
                          capacity_bytes=64*mib, cleanup_count=0, oldest_due_at=None, oldest_ready_at=None,
                          oldest_receiving_at=None)
            archive = Mock()
            with patch.object(g.time, "time", return_value=now) as wall, \
                    patch.object(g.time, "monotonic", return_value=100) as timer, \
                    patch.object(g, "process", return_value="held") as process, contextlib.redirect_stdout(io.StringIO()):
                def advance(delay):
                    wall.return_value += delay
                    timer.return_value += delay

                def work(action, **kwargs):
                    if action == "status" and process.called:
                        advance(status_delay)
                    return {"measure": {"ok": True}, "status": report, "list": dict(ok=True, items=[{}])}[action]

                archive.work.side_effect = work

                def relay(request, health):
                    if process.called:
                        advance(relay_delay)
                    return sign(key, rules, "health", signals(rules))

                if alarm:
                    with self.assertRaisesRegex(g.RetentionAlarm, alarm):
                        g.cycle(archive, relay, None, rules)
                else:
                    self.assertEqual(g.cycle(archive, relay, None, rules), relay(None, True))
                process.assert_called_once()

    def test_identity_and_policy(self):
        directory = {"demo": dict(name=SCHOOL, domain="demo.invalid", ipeds_id="001")}
        row = dict(school_id="demo", source_url="https://www.demo.invalid/file", cds_year=YEAR,
                   school_name=SCHOOL, ipeds_id="001", source_provenance="school_direct", sha256=REL)
        self.assertTrue(g.eligible(row, directory, []))
        for change in (dict(school_id="other"), dict(cds_year="unknown"), dict(cds_year="2025-27"),
                       dict(source_url="https://nondemo.invalid"), dict(source_provenance="mirror"),
                       dict(school_name="Other College"), dict(ipeds_id="002")):
            self.assertFalse(g.eligible({**row, **change}, directory, []))
        for block in (REL, "demo", "DEMO.INVALID", "https://WWW.demo.invalid/file", " DEMO ", "demo/" + YEAR, "demo.invalid", row["source_url"]):
            self.assertFalse(g.eligible(row, directory, [block]))

        for suffix in ("?", "#", " ", "\n", "\t", "/../file", "%20", "//"):
            self.assertFalse(g.eligible({**row, "source_url": row["source_url"] + suffix}, directory, []))
        for host in (".demo.invalid", "www..demo.invalid"):
            self.assertFalse(g.eligible({**row, "source_url": "https://" + host + "/file"}, directory, []))
        sub = {**row, "source_url": "https://www.branch.demo.invalid/file"}
        self.assertFalse(g.eligible(sub, directory, ["branch.demo.invalid"]))
        with patch("yaml.safe_load", side_effect=[dict(schools=[
                dict(directory["demo"], id="demo", scrape_policy="active"),
                dict(id="other", domain="branch.demo.invalid", scrape_policy="paused")]),
                dict(overrides=[])]):
            checked = g.directory()
        self.assertTrue(g.eligible(row, checked, []))
        self.assertFalse(g.eligible(sub, checked, []))

    def test_measurement_failure_stops_before_work_or_handoff(self):
        from unittest.mock import Mock
        for response in (None, {}, {"ok": False}, {"ok": 1}, {"ok": True, "free": 1}):
            archive, relay = Mock(), Mock()
            archive.work.return_value = response
            with self.assertRaisesRegex(g.RetentionAlarm, "headroom"):
                g.cycle(archive, relay, None, {})
            archive.work.assert_called_once_with("measure")
            relay.assert_not_called()

    def test_measurement_has_no_client_supplied_values(self):
        from unittest.mock import Mock
        archive = Mock()
        archive.work.return_value = {"ok": True}
        g.measure(archive)
        archive.work.assert_called_once_with("measure")

    def test_exchange_authority_excluded(self):
        for env in ("AWS_PROFILE", "QUADFILE_EXCHANGE_BUCKET", "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"):
            with patch.dict(os.environ, {env: "fiction"}, clear=True), patch("sys.argv", ["gate", "status"]):
                with self.assertRaisesRegex(ValueError, "unexpected"):
                    g.main()

    def test_only_a_fresh_bound_proof_reaches_the_handler(self):
        import hmac
        from unittest.mock import MagicMock
        gateway = "a." + base64.urlsafe_b64encode(g.wire(dict(role="anon"))).decode() + ".z"
        archive = g.Archive(gateway, REL)
        opener = MagicMock()
        response = opener.open.return_value.__enter__.return_value
        response.status, response.read.return_value = 200, b'{"ok":true}'
        with patch("urllib.request.build_opener", return_value=opener), patch("time.time_ns", return_value=1000000):
            archive.work("status")
            archive.work("list", limit=1)
        for tick, call in enumerate(opener.open.call_args_list, 1000):
            request = call.args[0]
            self.assertEqual(request.full_url, g.PROJECT_ORIGIN + "/functions/v1/archive-upload")
            self.assertEqual(g.decode(request.data)["p_tick"], tick)
            self.assertNotIn(REL, str(request.headers) + str(request.data))
            self.assertEqual(request.get_header("User-agent"), "quadfile-pipeline/admission")
            expected = hmac.digest(bytes.fromhex(REL), b"quadfile/HTML/admission/v1/archive-upload\n" + request.data,
                                   "sha256").hex()
            self.assertEqual(request.get_header("X-html-admission"), expected)

    def test_no_privileged_gateway(self):
        def gateway(role):
            return "a." + base64.urlsafe_b64encode(g.wire(dict(role=role))).decode() + ".z"

        for role in ("service_role", "authenticated", "other_role"):
            with self.assertRaises(ValueError):
                g.Archive(gateway(role), REL)
        with self.assertRaises(ValueError):
            g.Archive(gateway("anon"), "")


@unittest.skipUnless(fixtures.psycopg and fixtures.pg_binary("initdb"), "local PostgreSQL required")
class Gate(unittest.TestCase):
    def setUp(self):
        fixtures.Arrivals.setUp(self)
        self.db.execute("create schema if not exists extensions; "
                        "create extension if not exists pgcrypto with schema extensions")
        self.db.execute(fixtures.migration("20261231100000"))
        self.measure(8)
        self.switch("active")
        self.rules = dict(activation=self.work("status")["activated_at"], release=REL)
        self.objects, self.calls, self.cancels = {}, [], []
        self.answer = prediction
        self.key = setup_key(self.rules)
        self.signal = signals(self.rules)
        self.access = True

    def measure(self, files):
        self.db.execute("""select html_admission.set_storage(
            %s,4194304,8388608,2000000000,'/data','/dev/fiction',4000000000)""", (files,))
        self.db.execute("select html_admission.meter_start()")
        measured = self.db.execute("""select html_admission.meter_finish(jsonb_build_object(
            'free',3000000000,'size',4000000000,
            'observed',floor(extract(epoch from clock_timestamp()))::bigint))""").fetchone()[0]
        self.assertTrue(measured["ok"])

    def switch(self, state):
        self.db.execute("select html_admission.set_state(%s)", (state,))

    def work(self, action, key=None, **payload):
        if action == "measure":
            # This fixture starts with an operator-provided disposable disk reading.
            return {"ok": True}
        if action == "publish":
            # Exercise the SQL underneath the Edge-only publication step.
            req = payload["request_key"]
            chunks = self.work("bytes", key, index=0)
            body = bytes.fromhex(chunks["hex"])
            self.assertEqual(payload["stored_sha256"], g.digest(body))
            auth = self.work("authorize", key, request_key=req)
            self.assertEqual(auth["sha256"], g.digest(body))
            self.publish(auth["storage_path"], body)
            return self.work("commit", key, **payload)
        return self.db.execute("select html_admission.html_admission_work(%s,%s,%s::jsonb)",
                               (action, key, g.wire(payload).decode())).fetchone()[0]

    def publish(self, path, body):
        self.assertEqual(self.work("status")["counts"]["authorized"], 1)
        self.assertEqual(self.objects.setdefault(path, body), body)

    def relay(self, request, health=False, cancel=None):
        if health:
            return sign(self.key, self.rules, "health", self.signal)
        if cancel:
            self.cancels.append(cancel)
            return
        self.calls.append(request)
        answer = self.answer(request)
        return sign(self.key, self.rules, "result", g.decode(answer)) if answer else None

    def arrive(self, body=PAGE):
        sha = g.digest(body.encode())
        arrive = self.db.execute("""select record_source_arrival('demo',%s,null,%s,
                  'https://demo.invalid/file',%s,'html','archiver','1',false,p_html_chunks=>1)""",
                                 (SCHOOL, YEAR, sha)).fetchone()[0]
        self.assertEqual(arrive["reason"], "html_pending")
        result = self.db.execute("select html_admission_append(%s,0,1,%s,null)",
                                 (arrive["html_upload_id"], body.encode().hex())).fetchone()[0]
        self.assertTrue(result["complete"])

    def poll(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return g.cycle(self, self.relay, lambda _: self.access, self.rules)

    def due(self):
        self.db.execute("update html_admission.candidate set due_at=now()")

    def private(self):
        self.assertFalse(self.objects)
        for table in ("cds_documents", "cds_artifacts", "cds_publish_events"):
            self.assertEqual(self.db.execute("select count(*) from " + table).fetchone(), (0,))

    def test_headroom_and_quota_are_separate(self):
        self.arrive()
        self.db.execute("update html_admission.storage set expires_at=now()-interval '1 second'")
        with self.assertRaisesRegex(ValueError, "headroom"):
            self.poll()
        self.assertFalse(self.calls)
        self.private()
        self.measure(1)
        with self.assertRaisesRegex(ValueError, "storage high"):
            self.poll()
        self.assertEqual(self.work("status")["counts"]["filed"], 1)
        self.assertEqual(len(self.objects), 1)

    def test_stalled_original_reported_even_when_full(self):
        self.db.execute("update html_admission.storage set files=1")
        self.db.execute("""select record_source_arrival('demo',%s,null,%s,
                'https://demo.invalid/file',%s,'html','archiver','1',false,p_html_chunks=>1)""",
                        (SCHOOL, YEAR, "1"*64))
        self.db.execute("update html_admission.candidate set first_seen_at=now()-interval '3 hours'")
        with self.assertRaisesRegex(g.RetentionAlarm, "stalled"):
            self.poll()
        self.assertFalse(self.calls)
        self.private()

    def test_wait_restart_and_file_once(self):
        self.poll()
        self.assertFalse(self.calls)
        self.arrive()
        self.arrive()
        self.answer = lambda _: None
        self.poll()
        self.private()
        self.answer = prediction
        self.due()
        self.poll()
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.calls[0], self.calls[1])
        self.assertEqual(list(self.objects.values()), [PAGE.encode()])
        self.poll()
        self.assertEqual(self.db.execute("select extraction_status from cds_documents").fetchall(), [("discovered",)])
        self.assertEqual(self.db.execute("select count(*) from cds_publish_events").fetchone(), (1,))

    def test_revocation_on_reuse(self):
        self.arrive()
        self.answer = lambda _: None
        self.poll()
        self.due()
        self.access = False
        self.poll()
        self.private()
        self.assertEqual(self.cancels, [g.digest(self.calls[0])])
        self.assertEqual(self.work("status")["counts"]["held"], 1)

    def test_denials(self):
        self.arrive("<html><body><h1>Access denied</h1></body></html>")
        self.answer = lambda r: g.wire(reply(declining("error", "Access denied"), request_sha256=g.digest(r)))
        self.poll()
        self.private()
        self.assertEqual(self.work("status")["counts"]["rejected"], 1)

    def test_disagreement(self):
        self.arrive()
        self.answer = lambda r: g.wire(reply(listing(at="p1.b3"), listing(period="2024-25"),
                                             request_sha256=g.digest(r)))
        self.poll()
        self.private()
        self.assertEqual(self.work("status")["counts"]["held"], 1)

    def test_rollback_and_missing_telemetry(self):
        self.arrive()
        self.signal["budget"] = "blocked"
        with self.assertRaises(ValueError):
            self.poll()
        self.assertFalse(self.calls)
        self.signal["budget"] = "ready"
        self.answer = lambda _: self.switch("paused")
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        self.assertEqual(self.work("status")["counts"]["ready"], 1)
        self.switch("active")
        self.due()
        self.answer = prediction
        self.poll()
        self.assertEqual(self.work("status")["counts"]["filed"], 1)

    def test_lost_storage_reply_rechecks(self):
        self.arrive()
        with patch.object(self, "publish", side_effect=TimeoutError), self.assertRaises(ValueError):
            self.poll()
        self.private()
        self.due()
        self.answer = lambda _: None
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        self.due()
        self.answer = prediction
        self.poll()
        self.assertEqual(len(self.objects), 1)

    def test_completion_and_mixed_prefixes(self):
        from tools.editions import html_relay as relay
        from tools.editions.test_html_relay import Client
        from tools.editions.exchange import S3

        client = Client()
        remote = S3(client, "synthetic-only", "")
        pdf = "v1/notices/11111111-1111-4111-8111-111111111111/1.json"
        client.objects[pdf] = b"unrelated"
        # Fix the slot to avoid an accidental boundary inside this fixture.
        slot = int(time.time()) // 900
        client.objects[f"v1/results/html-gate/health/{slot}.json"] = sign(self.key, self.rules, "health", self.signal)

        def handoff(request, health=False):
            return relay.health(remote, lambda: slot*900) if health else relay.fetch(remote, request)

        self.relay = handoff
        self.arrive()
        self.poll()
        self.private()
        request = client.objects[client.created[0]]
        result = "results/html-gate/" + g.digest(request) + ".json"
        answer = sign(self.key, self.rules, "result", g.decode(prediction(request)))
        client.objects["v1/" + result] = prediction(request)  # Unsigned is never accepted.
        self.due()
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        del client.objects["v1/" + result]
        self.due()
        self.poll()
        self.private()
        client.objects["v1/" + result] = answer + b" "
        self.due()
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        client.objects["v1/" + result] = answer
        self.due()
        self.poll()
        self.assertEqual(self.work("status")["counts"]["filed"], 1)
        self.assertFalse(client.listed)
        self.assertNotIn(pdf, client.asked)

    def test_health_lost_after_verdict_and_handoff_failure(self):
        self.arrive()
        self.answer = unittest.mock.Mock(side_effect=TimeoutError)
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        self.due()

        def outage(request):
            self.signal["readers"] = "blocked"
            return prediction(request)

        self.answer = outage
        with self.assertRaises(ValueError):
            self.poll()
        self.private()
        self.assertEqual(self.work("status")["counts"]["ready"], 1)

    def test_unconfirmed_cancel_never_restores_access(self):
        self.arrive()
        self.answer = lambda _: None
        self.poll()
        self.access = False
        self.due()
        with patch.object(self, "relay", side_effect=lambda request, **kw: sign(self.key, self.rules, "health", self.signal)
                          if kw.get("health") else (_ for _ in ()).throw(TimeoutError)):
            with self.assertRaises(ValueError):
                self.poll()
        self.private()
        self.assertEqual(self.work("status")["counts"]["held"], 1)

    def test_no_reissue_on_expiry_or_short_lease(self):
        self.arrive()
        self.answer = lambda _: None
        self.poll()
        self.db.execute("update html_admission.candidate set request_expires_at=now()+interval '60 seconds'")
        self.due()
        self.poll()
        self.private()
        self.assertEqual(len(self.calls), 1)
        self.assertEqual(self.cancels, [g.digest(self.calls[0])])
        self.assertEqual(self.work("status")["counts"]["held"], 1)

    def test_integrity_error_stops_following_items(self):
        self.arrive()
        row = self.work("list")["items"][0]
        actual = self.work

        def twice(action, *args, **kwargs):
            if action == "list":
                return dict(ok=True, items=[row, row])
            return actual(action, *args, **kwargs)

        seen = []
        with patch.object(self, "work", twice), patch.object(g, "verified", side_effect=ValueError) as verify:
            with self.assertRaises(ValueError):
                self.poll()
            seen.append(verify.call_count)
        self.assertEqual(seen, [1])
        self.private()
