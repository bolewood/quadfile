import datetime as dt
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools.ops import pipeline_watchdog as w

NOW = 1797336000
H = w.HOUR
CONFIG = {"webhook": "https://discord.com/api/webhooks/" + "3"*18 + "/" + "x"*60, "owner": "1"*18}


def iso(ts):
    return dt.datetime.fromtimestamp(ts, dt.timezone.utc).isoformat()


def healthy(table, query):
    if "station_id=eq.api_usage_ingest" in query:
        return [{"last_status":"ok"}]
    if table == "rpc/pipeline_station_facts":
        return [dict(station_id=name, last_scheduled_finished_at=iso(NOW-60),
                     last_scheduled_status="ok", last_scheduled_summary={
                         "update_status": "update_overdue", "latest_release_date": "2026-11-02"})
                for name in w.SCHEDULED]
    if table == "scorecard_releases":
        return [{"release_id": "2026-11-02"}]
    if table == "usage_public_daily":
        return [{"day": iso(NOW-w.DAY)[:10]}]
    if table == "api_usage_ingest_runs":
        if "status=eq.error" in query:
            return []
        return [dict(window_start=iso(NOW-2*H), window_end=iso(NOW-H),
                     raw_requests=4, rollup_requests=4, finished_at=iso(NOW-300))]
    if table == "api_gateway_rollups_hourly":
        return [{"hour": iso(NOW-2*H), "requests": 4}] if "offset=0" in query else []
    raise AssertionError(table)


class WatchdogTest(unittest.TestCase):
    def test_reconciled_and_loaded(self):
        self.assertEqual(w.collect(NOW, healthy), ({}, set()))
        self.assertIn("usage", w.usage(NOW+11*H, healthy))
        self.assertIn("publication", w.published(NOW+2*w.DAY, healthy))

    def test_clock_and_outcome(self):
        rows = healthy("rpc/pipeline_station_facts", "")
        rows[0]["last_scheduled_status"] = "error"
        rows[1]["last_scheduled_finished_at"] = iso(NOW-100*w.DAY)
        issues = w.stations(NOW, rows, "2026-06-10")
        for key in (rows[0]["station_id"], rows[1]["station_id"], "scorecard_release_probe"):
            self.assertIn(key, issues)

    def test_failed_and_missing_data(self):
        def failure(table, query):
            if "status=eq.error" in query:
                return [{"finished_at": iso(NOW-20)}]
            return healthy(table, query)
        self.assertIn("failed", w.usage(NOW, failure)["usage"][0])
        for rows in ([], [dict(hour=iso(NOW-2*H), requests=3)], [dict(hour=iso(NOW), requests=4)]):
            def mismatch(table, query):
                if table == "api_gateway_rollups_hourly" and "offset=0" in query:
                    return rows
                return healthy(table, query)
            self.assertIn("disagree", w.usage(NOW, mismatch)["usage"][0])

    def test_escalation_and_recovery(self):
        state = {}
        for hours, ping in [(0,False), (1,None), (12,False), (23,None), (24,True),
                            (25,None), (48,True), (60,None), (72,True)]:
            state, events = w.plan(NOW+hours*H, state, {"usage": ("failed", 0)}, set())
            self.assertEqual([flag for _, flag in events], [] if ping is None else [ping])
        state, events = w.plan(NOW+73*H, state, {}, set())
        self.assertEqual(events, [("Recovered · usage", False)])
        self.assertEqual(state, {})

    def test_unreachable_is_not_recovery(self):
        def unavailable(table, query):
            raise TimeoutError
        issues, unknown = w.collect(NOW, unavailable)
        self.assertIn("usage_check", issues)
        state, events = w.plan(NOW, {"usage": {"sent": NOW}}, issues, unknown)
        self.assertIn("usage", state)
        self.assertFalse(any("Recovered" in line for line, _ in events))

    def test_owner_only_and_delivery_receipt(self):
        with patch.object(w, "request", return_value={"id":"42"}) as post:
            w.send(CONFIG, [("failure", False)])
            self.assertEqual(post.call_args.args[2]["allowed_mentions"], {"parse":[], "users":[]})
            with self.assertRaises(RuntimeError):
                w.send(CONFIG, [("critical", True)])
            post.return_value["mentions"] = [{"id":CONFIG["owner"]}]
            w.send(CONFIG, [("critical", True)])
            self.assertEqual(post.call_args.args[2]["allowed_mentions"], {"parse":[], "users":[CONFIG["owner"]]})
            self.assertTrue(post.call_args.args[0].endswith("?wait=true"))
            with self.assertRaises(ValueError):
                w.send(dict(CONFIG, webhook="https://example.org"), [("critical", True)])

    def test_setup_saves_only_after_confirmed_mention(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with (patch.multiple(w, ROOT=root, STATE=root/"state", CONFIG=root/"config"),
                  patch.object(w, "collect", return_value=({}, set())),
                  patch.object(w, "request", return_value={"id":"42"}) as post,
                  patch.object(w.sys.stdin, "isatty", return_value=True),
                  patch.object(w.getpass, "getpass", side_effect=list(CONFIG.values())*2),
                  patch.object(w.sys, "argv", ["test","configure"]),
                  patch.object(w, "print", create=True)):
                mask = os.umask(0o077)
                try:
                    with self.assertRaises(RuntimeError):
                        w.main()
                    self.assertFalse(w.CONFIG.exists())
                    post.return_value["mentions"] = [{"id":CONFIG["owner"]}]
                    w.main()
                    self.assertEqual(json.loads(w.CONFIG.read_text()), CONFIG)
                    self.assertEqual(w.CONFIG.stat().st_mode & 0o777, 0o600)
                finally:
                    os.umask(mask)

    def test_failed_send_does_not_consume_alert(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with (patch.multiple(w, ROOT=root, STATE=root/"state", CONFIG=root/"config"),
                  patch.object(w, "collect", return_value=({"usage":("failed", 0)},set())),
                  patch.object(w, "send", side_effect=TimeoutError) as send,
                  patch.object(w.sys,"argv",["test","run"]), patch.object(w, "print", create=True)):
                w.save(w.CONFIG, CONFIG)
                self.assertEqual(w.CONFIG.stat().st_mode & 0o777, 0o600)
                mask = os.umask(0o077)
                try:
                    with self.assertRaises(TimeoutError):
                        w.main()
                    self.assertFalse(w.STATE.exists())
                    send.side_effect = None
                    w.main()
                    self.assertIn("usage", json.loads(w.STATE.read_text()))
                    w.main()
                    self.assertEqual(send.call_count, 2)
                finally:
                    os.umask(mask)


class ExchangeMonitor(unittest.TestCase):
    def test_poll_health(self):
        with patch.dict(os.environ, QUADFILE_POLL_UNIT="customer@poll.service"), patch.object(w.subprocess, "check_output") as run:
            run.return_value = "Result=success\nLoadState=loaded\n"
            self.assertEqual(w.collect(NOW, healthy), ({}, set()))
            run.return_value = "Result=exit-code\nLoadState=loaded\n"
            self.assertIn("exchange", w.collect(NOW, healthy)[0])
            run.side_effect = OSError
            self.assertIn("exchange_check", w.collect(NOW, healthy)[0])

    def test_review_notice_tracks_set_independently_of_poll_failures(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            issues = {"exchange": ("customer poll failed", 0)}
            with (patch.multiple(w, ROOT=root, STATE=root/"state", CONFIG=root/"config", ACQUISITION=root/"feed"),
                  patch.dict(os.environ, QUADFILE_POLL_UNIT="customer@poll.service"),
                  patch.object(w, "collect", side_effect=lambda _: (issues.copy(), set())),
                  patch.object(w.time, "time", return_value=NOW) as clock,
                  patch.object(w, "send", side_effect=TimeoutError) as send,
                  patch.object(w.sys, "argv", ["test", "run"]), patch.object(w, "print", create=True)):
                w.save(w.CONFIG, CONFIG)
                def run(ids, age=0):
                    feed = dict(checked_at=iso(clock.return_value-age), documents=[], held=ids, reviews=ids)
                    w.save(w.ACQUISITION, feed)
                    send.reset_mock()
                    w.main()
                    return send.call_args.args[1] if send.called else []

                mask = os.umask(0o077)
                try:
                    with self.assertRaises(TimeoutError):
                        run([1234567, 1234568])
                    self.assertFalse(w.STATE.exists())
                    send.side_effect = None
                    events = run([1234567, 1234568])
                    self.assertEqual(len(events), 2)
                    self.assertIn("Failure · exchange", events[0][0])
                    self.assertIn("2 held", events[1][0])
                    self.assertFalse(events[1][1])
                    self.assertNotIn("1234567", str(events) + w.STATE.read_text())
                    issues.clear()
                    self.assertEqual(run([1234568, 1234567]), [("Recovered · exchange", False)])
                    clock.return_value += 3*w.DAY
                    self.assertEqual(run([1234567, 1234568]), [])
                    changed = run([1234567, 1234569])
                    self.assertEqual(changed, events[1:])
                    self.assertIn("snapshot verification failed", run([], age=1801)[0][0])
                    self.assertEqual(run([1234567, 1234569]), [("Recovered · acquisition_check", False)])
                    self.assertEqual(run([]), [])
                    self.assertEqual(run([1234567, 1234569]), changed)
                finally:
                    os.umask(mask)


class HtmlDeadlines(unittest.TestCase):
    def test_zero_traffic_clock_restart_and_confirmed_delivery(self):
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
                w, ROOT=Path(tmp), CONFIG=Path(tmp)/"config"), patch.object(w, "send") as send:
            w.save(w.CONFIG, CONFIG)
            start = "2026-12-31T22:03:00Z"
            epoch = w.timestamp(start)
            w.html_checkpoints(epoch + 30*w.DAY - 1, start, "a"*64)
            send.assert_not_called()
            send.side_effect = TimeoutError
            with self.assertRaises(TimeoutError):
                w.html_checkpoints(epoch + 30*w.DAY, start, "a"*64)
            send.side_effect = None
            w.html_checkpoints(epoch + 30*w.DAY, start, "a"*64)
            self.assertIn("day 30", send.call_args.args[1][0][0])
            self.assertTrue(send.call_args.args[1][0][1])
            w.html_checkpoints(epoch + 31*w.DAY, start, "a"*64)
            self.assertEqual(send.call_count, 3)
            w.save(w.ROOT/"html-day-30.json", dict(activation=start, release="a"*64,
                                                    day=30, sent=int(epoch+31*w.DAY)))
            w.html_checkpoints(epoch + 59*w.DAY, start, "a"*64)
            self.assertEqual(send.call_count, 3)
            w.html_checkpoints(epoch + 60*w.DAY, start, "a"*64)
            self.assertIn("day 60", send.call_args.args[1][0][0])
            w.html_checkpoints(epoch + 61*w.DAY, start, "a"*64)
            self.assertEqual(send.call_count, 5)
            # Acknowledging an earlier delivery cannot silence the latest reminder.
            ack = dict(activation=start, release="a"*64, day=60)
            w.save(w.ROOT/"html-day-60.json", dict(ack, sent=int(epoch+60*w.DAY)))
            w.html_checkpoints(epoch + 62*w.DAY, start, "a"*64)
            self.assertEqual(send.call_count, 6)
            w.save(w.ROOT/"html-day-60.json", dict(ack, sent=int(epoch+62*w.DAY)))
            w.html_checkpoints(epoch + 63*w.DAY, start, "a"*64)
            self.assertEqual(send.call_count, 6)
            for bad in (iso(epoch+1), "2026-12-31T22:03:00", iso(epoch + 100*w.DAY)):
                with self.assertRaises(ValueError):
                    w.html_checkpoints(epoch + 62*w.DAY, bad, "a"*64)

    def test_late_install_catches_both(self):
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
                w, ROOT=Path(tmp), CONFIG=Path(tmp)/"config"), patch.object(w, "send") as send:
            w.save(w.CONFIG, CONFIG)
            w.html_checkpoints(NOW+65*w.DAY, iso(NOW), "a"*64)
            self.assertEqual([ping for _, ping in send.call_args.args[1]], [True, True])

    def test_alarm_independent_of_activity_and_config_loss(self):
        with tempfile.TemporaryDirectory() as tmp, patch.multiple(
                w, ROOT=Path(tmp), CONFIG=Path(tmp)/"config"), patch.object(w, "send") as send, \
                patch.dict(os.environ, {}, clear=True):
            w.save(w.CONFIG, CONFIG)
            self.assertFalse(w.html_issues(NOW))
            p = Path(tmp)/"health"
            os.environ.update(QUADFILE_HTML_ACTIVATED_UTC=iso(NOW), QUADFILE_HTML_RELEASE="a"*64,
                              QUADFILE_HTML_HEARTBEAT=str(p))
            self.assertIn("html_admission", w.html_issues(NOW))
            from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
            key = Ed25519PrivateKey.generate()
            os.environ["QUADFILE_HTML_PUBLIC_KEY"] = key.public_key().public_bytes_raw().hex()
            h = dict(version=1, checked=NOW, activated=NOW, release="a"*64, readers="ready", budget="ready")
            w.save(p, h)
            self.assertIn("html_admission", w.html_issues(NOW))
            os.environ["QUADFILE_HTML_PRODUCER_UID"] = str(os.geteuid())
            payload = json.dumps(h, sort_keys=True, separators=(",", ":")).encode()
            domain = f'AF-HTML-v1\nhealth\n{h["release"]}\n{NOW}\n'.encode()
            p.write_bytes(key.sign(domain + payload).hex().encode() + b"\n" + payload)
            p.chmod(0o644)
            self.assertIn("html_admission", w.html_issues(NOW))
            p.chmod(0o640)
            with patch.dict(os.environ, {"QUADFILE_GATE_PROOF_KEY": "wrong-context"}):
                self.assertIn("html_admission", w.html_issues(NOW))
            self.assertFalse(w.html_issues(NOW))
            self.assertIn("html_admission", w.html_issues(NOW+1801))
            os.environ.clear()
            self.assertIn("html_configuration", w.html_issues(NOW+31*w.DAY))
            self.assertIn("day 30", send.call_args.args[1][0][0])

    def test_incomplete_setup_is_not_silent(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(w, "ROOT", Path(tmp)), \
                patch.dict(os.environ, {"QUADFILE_HTML_PUBLIC_KEY": "a"*64}, clear=True):
            self.assertIn("html_checkpoint", w.html_issues(NOW))
