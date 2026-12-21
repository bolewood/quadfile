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
