"""Fictional archive, in-memory storage and scripted readers. No live endpoints."""
import contextlib
import io
import os
import base64
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
import time
import unittest
from collections import Counter
from unittest.mock import MagicMock, Mock, patch

from tools.editions import html_gate as g, test_arrivals as fixtures
from tools.editions.test_html_verdict import PAGE, SCHOOL, YEAR, listing, declining, reply

REL = "a" * 64


def utc(at):
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(at))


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

    def test_idle_pass_reports_stalled_and_unknown(self):
        rules = dict(activation="2025-01-01T00:00:00Z", release=REL)
        key = setup_key(rules)
        counts = dict.fromkeys(g.STATES, 0)

        def poll(**change):
            report = dict(ok=True, state="active", activated_at=rules["activation"], state_changed_at="x",
                          now=utc(time.time()), counts=counts, retained_bytes=0, stalled_count=0, blocked_receiving=0,
                          cleanup_count=0, oldest_due_at=None, oldest_ready_at=None, oldest_receiving_at=None)
            report.update(change)
            archive = Mock()
            archive.work.side_effect = lambda action, **_: (
                {k: v for k, v in report.items() if v is not ...} if action == "status" else dict(ok=True, items=[]))
            with contextlib.redirect_stdout(io.StringIO()):
                return g.cycle(archive, lambda *_, **__: sign(key, rules, "health", signals(rules)), None, rules)

        self.assertTrue(poll())
        # A large total is not itself a fault: nothing sets a capacity for it.
        self.assertTrue(poll(retained_bytes=1 << 50))
        old = utc(time.time() - 7300)
        for change in (dict(stalled_count=1), dict(oldest_receiving_at=old), dict(oldest_ready_at=old),
                       dict(oldest_due_at=old)):
            with self.assertRaisesRegex(g.RetentionAlarm, "stalled"):
                poll(**change)
        for change in (dict(counts={}), dict(counts=None), dict(counts={**counts, "ready": None}),
                       dict(retained_bytes=None), dict(stalled_count=...), dict(stalled_count=False),
                       dict(blocked_receiving=1), dict(cleanup_count=-1)):
            with self.assertRaisesRegex(g.RetentionAlarm, "unknown"):
                poll(**change)

    def test_recovery_is_bounded_and_waits_for_the_writer(self):
        now = time.time()
        rows = [dict(id=str(n), first_seen_at=utc(now - 3600)) for n in range(1, 31)]
        rows[1]["first_seen_at"] = utc(now - 60)  # the writer may still be uploading this one

        def run(answer=lambda _: dict(ok=True), health=lambda: None):
            tried = []

            def work(action, key=None, **payload):
                if action == "recover":
                    self.assertEqual(payload, {})
                    tried.append(int(key))
                    return answer(tried[-1])
                # The first page only: the database's order, not a cursor, moves past failures.
                self.assertEqual((action, payload), ("list", dict(state="receiving", limit=20)))
                return dict(ok=True, items=rows[:20])

            counts = Counter()
            g.recover(Mock(work=work), health, counts)
            return tried, dict(counts)

        self.assertEqual(run(), ([1, 3, 4, 5], dict(recovered=4)))

        def lost(n):
            if n == 1:
                raise TimeoutError
            return {3: dict(ok=False, code="paused"), 4: dict(ok=True, sha256=REL), 5: dict(ok=True)}[n]

        self.assertEqual(run(lost), ([1, 3, 4, 5], dict(unrecovered=3, recovered=1)))
        for code in ("restricted", "not_fileable", "competing_candidate", "wrong_state"):
            self.assertEqual(run(lambda _: dict(ok=False, code=code)), ([1, 3, 4, 5], {}))
        # A closed handoff does not stop private recovery; the pass's last health check reports it.
        health = Mock(side_effect=OSError)
        self.assertEqual(run(health=health)[1], dict(recovered=4))
        self.assertEqual(health.call_count, 4)

    def test_failed_recovery_gives_no_health(self):
        rules = dict(activation="2025-01-01T00:00:00Z", release=REL)
        key = setup_key(rules)
        report = dict(ok=True, state="active", activated_at=rules["activation"], state_changed_at="x",
                      counts={**dict.fromkeys(g.STATES, 0), "receiving": 1}, retained_bytes=1, stalled_count=0, blocked_receiving=0,
                      cleanup_count=0, oldest_due_at=None, oldest_ready_at=None, oldest_receiving_at=None)
        row = dict(id="1", first_seen_at=utc(time.time() - 3600))
        for broken in ("list", "recover"):
            def work(action, key=None, **payload):
                if action == "status":
                    return dict(report, now=utc(time.time()))
                if action == broken and (broken == "recover" or payload.get("state")):
                    raise TimeoutError
                return dict(ok=True, items=[row] if payload.get("state") else [])

            out = io.StringIO()
            with contextlib.redirect_stdout(out), self.assertRaisesRegex(g.RetentionAlarm, "unrecovered"):
                g.cycle(Mock(work=work), lambda *_, **__: sign(key, rules, "health", signals(rules)), None, rules)
            self.assertEqual(g.decode(out.getvalue().encode())["checked"], dict(unrecovered=1))

    def test_original_is_read_once_and_checked(self):
        body = b"x" * g.LIMIT
        row = dict(id="id", request_key=None, conflicts=0, byte_count=len(body), sha256=g.digest(body), state="ready")
        encoded = base64.b64encode(body).decode()

        def process(reply, item=row):
            archive = Mock()
            archive.work.return_value = reply
            with patch("tools.editions.html_verdict.prepare", side_effect=ValueError):
                result = g.process(archive, None, item, lambda _: True, None, None)
            return result, [c.args[0] for c in archive.work.call_args_list]

        # Reaching "unsafe" means all of the largest original was decoded and matched.
        self.assertEqual(process(dict(ok=True, base64=encoded)), ("unsafe", ["bytes", "decide"]))
        for reply in (dict(ok=True, base64=encoded[:-4]), dict(ok=True, base64=encoded + "!"),
                      dict(ok=True, base64=base64.b64encode(b"y" * g.LIMIT).decode()), dict(ok=False, code="storage")):
            with self.assertRaises(ValueError):
                process(reply)
        archive = Mock()
        archive.work.return_value = dict(ok=True)
        self.assertEqual(g.process(archive, None, dict(row, byte_count=g.LIMIT + 1), lambda _: True, None, None),
                         "oversize")
        archive.work.assert_called_once_with("decide", "id", disposition="hold", reason="oversize")

    def test_only_an_original_may_be_a_large_reply(self):
        gateway = "a." + base64.urlsafe_b64encode(g.wire(dict(role="anon"))).decode() + ".z"
        archive = g.Archive(gateway, REL)
        opener = MagicMock()
        response = opener.open.return_value.__enter__.return_value
        response.status = 200
        largest = g.wire(dict(ok=True, base64=base64.b64encode(b"x" * g.LIMIT).decode()))
        with patch("urllib.request.build_opener", return_value=opener):
            response.read.side_effect = lambda n: largest[:n]
            self.assertEqual(len(base64.b64decode(archive.work("bytes", "id")["base64"])), g.LIMIT)
            for action in ("status", "list", "recover", "publish"):
                with self.assertRaisesRegex(ValueError, "request failed"):
                    archive.work(action)
            response.read.side_effect = lambda n: (b" " * 2048 + largest)[:n]
            with self.assertRaisesRegex(ValueError, "request failed"):
                archive.work("bytes", "id")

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

    def test_exchange_authority_excluded(self):
        for env in ("AWS_PROFILE", "QUADFILE_EXCHANGE_BUCKET", "OPENROUTER_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"):
            with patch.dict(os.environ, {env: "fiction"}, clear=True), patch("sys.argv", ["gate", "status"]):
                with self.assertRaisesRegex(ValueError, "unexpected"):
                    g.main()

    def test_only_a_fresh_bound_proof_reaches_the_handler(self):
        import hmac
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
        self.switch("active")
        self.rules = dict(activation=self.work("status")["activated_at"], release=REL)
        self.originals, self.objects, self.calls, self.cancels = {}, {}, [], []
        self.answer = prediction
        self.key = setup_key(self.rules)
        self.signal = signals(self.rules)
        self.access = True

    def switch(self, state):
        self.db.execute("select html_admission.set_state(%s)", (state,))

    def work(self, action, key=None, **payload):
        if action == "publish":
            # Exercise the SQL underneath the Edge-only publication step.
            req = payload["request_key"]
            body = self.originals[f'v1/{key}/{payload["stored_sha256"]}.bin']
            self.assertEqual(payload["stored_sha256"], g.digest(body))
            auth = self.work("authorize", key, request_key=req)
            self.assertEqual(auth["sha256"], g.digest(body))
            self.publish(auth["storage_path"], body)
            return self.work("commit", key, **payload)
        reply = self.db.execute("select html_admission.html_admission_work(%s,%s,%s::jsonb)",
                                (action, key, g.wire(payload).decode())).fetchone()[0]
        if action not in ("bytes", "recover") or not reply["ok"]:
            return reply
        # What the Edge half adds: the private object must be exactly what SQL names.
        body = self.originals.get(f'v1/{key}/{reply["sha256"]}.bin')
        g.require(body is not None and len(body) == reply["byte_count"] and g.digest(body) == reply["sha256"],
                  "original unavailable")
        if action == "bytes":
            return dict(ok=True, base64=base64.b64encode(body).decode())
        self.receive(key, body)
        return dict(ok=True)

    def receive(self, key, body):
        result = self.db.execute("select public.html_admission_received(%s,%s,%s,null)",
                                 (key, g.digest(body), len(body))).fetchone()[0]
        self.assertEqual(result, dict(complete=True))

    def publish(self, path, body):
        self.assertEqual(self.work("status")["counts"]["authorized"], 1)
        self.assertEqual(self.objects.setdefault(path, body), body)

    def relay(self, request, health=False, cancel=None, waiting=None):
        if health:
            return sign(self.key, self.rules, "health", self.signal)
        if waiting:
            return False  # no hint: these tests follow the full path
        if cancel:
            self.cancels.append(cancel)
            return
        self.calls.append(request)
        answer = self.answer(request)
        return sign(self.key, self.rules, "result", g.decode(answer)) if answer else None

    def arrive(self, body=PAGE, stored=True, confirmed=True, school="demo"):
        data = body.encode()
        sha = g.digest(data)
        arrive = self.db.execute("""select record_source_arrival(%s,%s,null,%s,
                  'https://demo.invalid/file',%s,'html','archiver','1',false,p_html_bytes=>%s)""",
                                 (school, SCHOOL, YEAR, sha, len(data))).fetchone()[0]
        self.assertEqual(arrive["reason"], "html_pending")
        key = str(arrive["html_upload_id"])
        if stored:
            self.originals[f"v1/{key}/{sha}.bin"] = data
        if confirmed:
            self.receive(key, data)
        return key

    def age(self, interval):
        self.db.execute("update html_admission.candidate set first_seen_at=now()-%s::interval", (interval,))

    def state(self):
        return self.db.execute("select state from html_admission.candidate").fetchone()[0]

    def poll(self):
        with contextlib.redirect_stdout(io.StringIO()):
            return g.cycle(self, self.relay, lambda _: self.access, self.rules)

    def due(self):
        self.db.execute("update html_admission.candidate set due_at=now()")

    def private(self):
        self.assertFalse(self.objects)
        for table in ("cds_documents", "cds_artifacts", "cds_publish_events"):
            self.assertEqual(self.db.execute("select count(*) from " + table).fetchone(), (0,))

    def test_interrupted_write_recovers_privately(self):
        self.arrive(confirmed=False)
        self.poll()  # too new to call interrupted
        self.assertEqual((self.state(), self.calls), ("receiving", []))
        self.age("20 minutes")
        self.poll()
        self.assertEqual((self.state(), self.calls), ("ready", []))
        self.private()
        self.poll()  # recovery only confirms; the ordinary checks still decide
        self.assertEqual((self.state(), len(self.calls)), ("filed", 1))

    def test_missing_or_wrong_original_gets_no_receipt(self):
        key = self.arrive(stored=False, confirmed=False)
        self.age("20 minutes")
        path = f"v1/{key}/{g.digest(PAGE.encode())}.bin"
        for stored in (None, b"other", PAGE.encode() + b" "):
            if stored is not None:
                self.originals[path] = stored
            with self.assertRaisesRegex(g.RetentionAlarm, "unrecovered"):
                self.poll()
            self.assertEqual(self.state(), "receiving")
        self.assertFalse(self.calls)
        self.private()
        # The same bytes, sent again, finish it.
        self.originals[path] = PAGE.encode()
        self.poll()
        self.assertEqual(self.state(), "ready")

    def test_lasting_failures_do_not_starve_recovery(self):
        for n in range(g.RECOVERIES + 1):
            self.arrive(PAGE + str(n), stored=False, confirmed=False)
        key = self.arrive(confirmed=False)
        self.age("20 minutes")

        def state():
            return self.db.execute("select state from html_admission.candidate where id=%s", (key,)).fetchone()[0]

        for expected in ("receiving", "ready"):
            with self.assertRaisesRegex(g.RetentionAlarm, "unrecovered"):
                self.poll()
            self.assertEqual(state(), expected)
        self.private()

    def test_later_restriction_keeps_a_missing_original_visible_but_cannot_block_the_poll(self):
        self.arrive(stored=False, confirmed=False)
        self.age("3 hours")
        self.db.execute("update html_admission.candidate set identity_conflict=true")
        self.poll()
        status = self.work("status")
        self.assertEqual((status["counts"]["receiving"], status["blocked_receiving"], status["stalled_count"]), (1, 1, 0))
        self.assertFalse(self.calls)
        self.private()
        # Simulate a changed policy finding. The object never arrived.
        self.db.execute("update html_admission.candidate set identity_conflict=false")
        with self.assertRaisesRegex(g.RetentionAlarm, "stalled"):
            self.poll()
        self.assertEqual(self.work("status")["blocked_receiving"], 0)

    def test_stalled_original_reported_without_work(self):
        self.arrive(stored=False, confirmed=False)
        self.age("3 hours")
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

    def test_recover_only_the_interrupted_publication_ahead_of_backlog(self):
        self.arrive()
        with patch.object(self, "publish", side_effect=TimeoutError), self.assertRaises(ValueError):
            self.poll()
        for n in range(25):
            self.arrive(body=PAGE + str(n), school=f"other{n}")
        self.assertEqual(self.work("status")["cleanup_count"], 1)
        self.poll()
        self.assertEqual(self.calls, [self.calls[0]] * 2)
        status = self.work("status")
        self.assertEqual((status["counts"]["ready"], status["counts"]["filed"], status["cleanup_count"]), (25, 1, 0))

    def test_possible_exposure_is_not_an_approval(self):
        self.arrive()
        self.db.execute("update html_admission.candidate set exposed_at=now()")
        with self.assertRaisesRegex(ValueError, "unconfirmed HTML work"):
            self.poll()
        self.assertEqual(self.calls, [])
        self.private()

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

        def handoff(request, health=False, waiting=None):
            if waiting:
                return relay.waiting(remote, waiting)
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

    def exchange(self):
        """The real exchange side over in-memory storage, counting every operation of both halves."""
        from tools.editions import html_relay as relay
        from tools.editions.test_html_relay import Client
        from tools.editions.exchange import S3

        client, ops = Client(), Counter()
        remote = S3(client, "synthetic-only", "")
        actual = self.work

        def handoff(request, health=False, cancel=None, waiting=None):
            if health:
                ops["health"] += 1
                return sign(self.key, self.rules, "health", self.signal)
            if cancel:
                ops["cancel"] += 1
                return relay.withdraw(remote, cancel)
            if waiting:
                ops["waiting"] += 1
                return relay.waiting(remote, waiting)
            ops["request"] += 1
            return relay.fetch(remote, request)

        def work(action, key=None, **payload):
            ops[action] += 1
            return actual(action, key, **payload)

        self.work, self.relay = work, handoff

        def tick():
            self.due()
            ops.clear()
            self.poll()
            del ops["status"], ops["list"], ops["health"]
            return dict(ops)

        return client, tick

    def offered(self):
        """One file, bound and offered, with no result yet."""
        client, tick = self.exchange()
        self.arrive()
        self.assertEqual(tick(), dict(bytes=1, bind=1, request=1))
        ident = self.db.execute("select request_key from html_admission.candidate").fetchone()[0]
        return client, tick, ident

    def bound(self):
        return self.db.execute("select state, request_key, request_expires_at, due_at > now() + interval '4 minutes'"
                               " from html_admission.candidate").fetchone()

    def test_waiting_ticks_read_no_original_and_offer_nothing(self):
        client, tick, ident = self.offered()
        before, created = self.bound(), list(client.created)
        log = "select count(*) from html_admission.log"
        rows = self.db.execute(log).fetchone()
        for _ in range(3):
            client.asked.clear()
            self.assertEqual(tick(), dict(bind=1, waiting=1))
            self.assertEqual(client.asked, [f"v1/requests/html-gate/{ident}.json",
                                            f"v1/requests/html-gate/cancel/{ident}.json",
                                            f"v1/results/html-gate/{ident}.json"])
            self.assertEqual(self.bound(), before)  # same binding, and moved back again
        self.assertEqual((client.created, self.db.execute(log).fetchone()), (created, rows))
        self.private()
        # A result is only ever taken from the full path: fresh original, same offer, signature.
        request = client.objects["v1/requests/html-gate/" + ident + ".json"]
        client.objects[f"v1/results/html-gate/{ident}.json"] = sign(
            self.key, self.rules, "result", g.decode(prediction(request)))
        self.assertEqual(tick(), dict(bind=2, waiting=1, bytes=1, request=1, decide=1, publish=1,
                                      authorize=1, commit=1))
        self.assertEqual(list(self.objects.values()), [PAGE.encode()])
        self.assertEqual(client.created, created)

    def test_unsigned_result_is_refused_on_every_retry(self):
        client, tick, ident = self.offered()
        request = client.objects[f"v1/requests/html-gate/{ident}.json"]
        client.objects[f"v1/results/html-gate/{ident}.json"] = prediction(request)
        for _ in range(2):
            self.due()
            with self.assertRaisesRegex(ValueError, "unconfirmed HTML work"):
                self.poll()
        self.private()
        self.assertEqual(self.bound()[:2], ("ready", ident))

    def test_absent_request_is_offered_again_by_the_full_path(self):
        client, tick, ident = self.offered()
        name = f"v1/requests/html-gate/{ident}.json"
        # A handoff interrupted before the write, with an orphan answer that must wait one call.
        request = client.objects.pop(name)
        client.objects[f"v1/results/html-gate/{ident}.json"] = sign(
            self.key, self.rules, "result", g.decode(prediction(request)))
        self.assertEqual(tick(), dict(bind=2, waiting=1, bytes=1, request=1))
        self.assertEqual((client.objects[name], client.created), (request, [name] * 2))
        self.private()

    def test_restriction_while_waiting_cancels_at_once(self):
        client, tick, ident = self.offered()
        self.db.execute("update html_admission.candidate set identity_conflict=true")
        self.assertEqual(tick(), dict(bind=1, cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.objects)
        self.assertEqual(self.bound()[:2], ("held", None))
        self.private()

    def test_a_pause_after_listing_cannot_renew_the_request(self):
        client, tick, ident = self.offered()
        actual = self.work
        def pause(action, *args, **kwargs):
            if action == "bind":
                self.switch("paused")
                self.switch("active")
            return actual(action, *args, **kwargs)
        client.asked.clear()
        with patch.object(self, "work", pause), self.assertRaises(ValueError):
            tick()
        self.assertEqual(self.bound()[:2], ("ready", None))
        self.assertEqual(client.asked, [])
        self.private()

    def test_reservation_refusal_cancels_the_exact_request(self):
        client, tick, ident = self.offered()
        actual = self.work

        def refuse(action, *args, **kwargs):
            if action == "bind":
                return {"ok": False, "code": "reservation_missing"}
            return actual(action, *args, **kwargs)

        with patch.object(self, "work", refuse):
            self.assertEqual(tick(), dict(cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.created)
        self.private()

    def test_a_full_log_cannot_skip_a_new_restriction(self):
        client, tick, ident = self.offered()
        self.db.execute("""insert into html_admission.log(candidate_id,action)
                           select id,'x' from html_admission.candidate cross join generate_series(1,200)""")
        self.db.execute("update html_admission.candidate set identity_conflict=true")
        self.assertEqual(tick(), dict(bind=1, cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.created)
        self.assertEqual(self.bound()[:2], ("held", None))
        self.private()

    def test_a_hold_after_the_hint_still_cancels_before_reoffer(self):
        client, tick, ident = self.offered()
        actual = self.work

        def restrict(action, *args, **kwargs):
            reply = actual(action, *args, **kwargs)
            if action == "bytes":
                self.db.execute("update html_admission.candidate set identity_conflict=true")
            return reply

        client.objects[f"v1/results/html-gate/{ident}.json"] = b"untrusted"
        with patch.object(self, "work", restrict):
            self.assertEqual(tick(), dict(bind=2, waiting=1, bytes=1, cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.created)
        self.private()

    def test_rival_after_the_list_cancels_at_once(self):
        client, tick, ident = self.offered()
        actual = self.work

        self.db.execute("""insert into html_admission.log(candidate_id,action)
                           select id,'x' from html_admission.candidate cross join generate_series(1,200)""")

        def rival(action, *args, **kwargs):
            if action == "bind":
                self.arrive(PAGE + "other")  # a newer version from the same address
            return actual(action, *args, **kwargs)

        with patch.object(self, "work", rival):
            self.assertEqual(tick(), dict(bind=1, cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.objects)
        self.private()

    def test_local_restriction_while_waiting(self):
        client, tick, ident = self.offered()
        self.access = False
        self.assertEqual(tick(), dict(decide=1, cancel=1))
        self.assertIn(f"v1/requests/html-gate/cancel/{ident}.json", client.objects)
        self.assertEqual(self.bound()[:2], ("held", None))
        self.private()

    def test_expiring_request_takes_the_full_path(self):
        client, tick, ident = self.offered()
        self.db.execute("update html_admission.candidate set request_expires_at="
                        "date_trunc('second', now())+interval '60 seconds'")
        self.assertEqual(tick(), dict(bytes=1, decide=1, cancel=1))
        self.assertEqual(self.bound()[:2], ("held", None))
        self.private()

    def test_held_file_is_rebound_once_then_waits(self):
        client, tick = self.exchange()
        self.arrive()
        self.db.execute("update html_admission.candidate set state='held'")
        self.assertEqual(tick(), dict(bytes=1, bind=1, request=1))
        self.assertEqual(tick(), dict(bind=1, waiting=1))
        self.assertEqual(self.bound()[::3], ("held", True))
        self.db.execute("update html_admission.candidate set identity_conflict=true")
        self.assertEqual(tick(), dict(bind=1, cancel=1))
        self.assertEqual(self.bound()[:2], ("held", None))
        self.private()

    def test_health_lost_while_waiting_gives_no_hint(self):
        client, tick, ident = self.offered()
        actual = self.work

        def lose(action, *args, **kwargs):
            if action == "bind":
                self.signal["budget"] = "blocked"
            return actual(action, *args, **kwargs)

        client.asked.clear()
        with patch.object(self, "work", lose), self.assertRaises(ValueError):
            tick()
        self.assertEqual(client.asked, [])
        self.assertEqual(self.bound()[::3], ("ready", True))  # still moved behind the others
        self.assertEqual(self.bound()[1], ident)
        self.private()

    def test_integrity_error_stops_following_items(self):
        self.arrive()
        row = self.work("list")["items"][0]
        actual = self.work

        def twice(action, *args, **kwargs):
            if action == "list" and "state" not in kwargs:
                return dict(ok=True, items=[row, row])
            return actual(action, *args, **kwargs)

        seen = []
        with patch.object(self, "work", twice), patch.object(g, "verified", side_effect=ValueError) as verify:
            with self.assertRaises(ValueError):
                self.poll()
            seen.append(verify.call_count)
        self.assertEqual(seen, [1])
        self.private()
