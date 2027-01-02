import datetime as dt
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

from tools.ops import daily_summary as d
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
                  patch.object(d, "prepare", return_value=({}, [], False)),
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


class DailySummary(unittest.TestCase):
    DAY_ONE = "2027-01-02"

    @staticmethod
    def at(day, clock="12:00"):
        return w.timestamp(f"{day}T{clock}:00Z")

    @staticmethod
    def school(states=("completed",), outcome="inserted", error=None):
        status = {"completed": "done", "failed_permanent": "failed_permanent"}.get(states[-1], "ready")
        claims = [{"attempt_number": n, "terminal_state": state, "finished_at": "2027-01-02T09:14:00+00:00",
                   "last_outcome": outcome if n == len(states) else None}
                  for n, state in enumerate(states, 1)]
        return {"status": status, "attempts": len(states), "last_outcome": outcome,
                "last_error": error, "archive_queue_attempts": claims}

    def failed(self, error, outcome="transient", claims=3):
        return self.school(("retryable_failure",) * (claims - 1) + ("failed_permanent",), outcome, error)

    def synthetic(self):
        """60 schools, 117 claims. One school accounts for all three expired leases."""
        url = "error sending request for url (https://tls-timeout.example.invalid/x): "
        rows = [self.school() for _ in range(30)]
        rows.append(self.school(("timed_out",) * 3 + ("failed_permanent",), "transient",
                                "exhausted 3 attempts before processing (likely prior edge-function timeout)"))
        for count, error in ((8, url + "client error (Connect): dns error"), (7, "Signal timed out."),
                             (5, url + "client error (Connect): invalid peer certificate"),
                             (4, url + "client error (Connect): connection refused"), (3, url + "HTTP 500")):
            rows += [self.failed(error) for _ in range(count)]
        return rows + [self.failed("download HTTP 403 (refused)", "http_403", 1) for _ in range(2)]

    @staticmethod
    def queue(batches, cap=1000):
        def get(table, query):
            assert table == "archive_queue" and "source=eq.schools_yaml" in query
            rows = next((r for day, r in batches.items() if d.run_id(day) in query), [])
            offset = int(query.rsplit("offset=", 1)[1])
            return rows[offset:offset + cap]
        return get

    def test_run_id_and_synthetic_counts(self):
        # SHA-256 of "archive-enqueue:2027-01-02", first sixteen bytes.
        self.assertEqual(d.run_id(self.DAY_ONE), "d6fba44d-70df-0a6b-3791-165fffde5b43")
        rows = self.synthetic()
        rows[0]["archive_queue_attempts"][0]["finished_at"] = "2027-01-02T09:14:00.12345+00:00"
        book, due, failed = d.prepare(self.at(self.DAY_ONE), self.queue({self.DAY_ONE: rows}, cap=7), {})
        self.assertFalse(failed)
        self.assertEqual(due, [(self.DAY_ONE, False, [
            "Daily archive summary · scheduled batch 2027-01-02 UTC",
            "Schools · 60 total, completed 30, failed 30.",
            "Schools recovered on retry · 0",
            "Failed schools by reason · DNS 8, timeout 7, TLS 5, connection 4, HTTP 403 2, other 3, "
            "lease expired 1.",
            "Claims · 117",
            "Expired leases · 3. Schools affected · 1.",
            "Last claim finished 2027-01-02 09:14 UTC."])])

    def test_recovered_and_incomplete_are_schools_not_claims(self):
        rows = [self.school(("retryable_failure", "timed_out", "completed")),
                self.school(outcome="partial"), self.school(outcome="held")]
        lines = d.render(rows)
        self.assertIn("Among completed checks · 1 incomplete (partial or refused), 1 held for review.", lines)
        self.assertIn("Schools recovered on retry · 1", lines)
        self.assertIn("Claims · 5", lines)

    def test_late_drain_gets_one_notice_then_one_summary(self):
        draining = {self.DAY_ONE: [self.school(), self.school(("retryable_failure",), None)]}
        book, due, _ = d.prepare(self.at(self.DAY_ONE, "23:59"), self.queue(draining), {})
        self.assertEqual(due, [])
        book, due, failed = d.prepare(self.at("2027-01-03", "00:00"), self.queue(draining), book)
        self.assertFalse(failed)
        self.assertEqual(due, [(self.DAY_ONE, True, [
            "Daily archive notice · scheduled batch 2027-01-02 UTC", d.NOTICES["draining"]])])
        d.mark_sent(book, *due[0][:2])
        # Ten days on, the explained date is still watched and is not explained again.
        book, due, _ = d.prepare(self.at("2027-01-12", "00:00"), self.queue(draining), book)
        self.assertNotIn(self.DAY_ONE, [day for day, _, _ in due])
        drained = self.queue({self.DAY_ONE: [self.school()]})
        book, due, _ = d.prepare(self.at("2027-01-12", "00:15"), drained, book)
        day, notice, lines = next(post for post in due if post[0] == self.DAY_ONE)
        self.assertFalse(notice)
        self.assertIn("Schools · 1 total, completed 1, failed 0.", lines)
        d.mark_sent(book, day, notice)
        book, due, _ = d.prepare(self.at("2027-01-12", "00:30"), drained, book)
        self.assertNotIn(self.DAY_ONE, [day for day, _, _ in due])
        self.assertNotIn(self.DAY_ONE, book["open"] + book["noted"])

    def test_empty_day_is_explained_once_without_counts(self):
        empty = self.queue({})
        book, due, failed = d.prepare(self.at(self.DAY_ONE), empty, {})
        self.assertEqual((due, failed), ([], False))
        book, due, _ = d.prepare(self.at("2027-01-03", "00:00"), empty, book)
        self.assertEqual(due[0][2][1:], [d.NOTICES["empty"]])
        d.mark_sent(book, *due[0][:2])
        book, due, _ = d.prepare(self.at("2027-01-03", "01:00"), empty, book)
        self.assertEqual(due, [])
        book, due, _ = d.prepare(self.at("2027-01-10"), empty, book)
        self.assertNotIn(self.DAY_ONE, [day for day, _, _ in due] + book["open"])

    def test_unavailable_reads_are_not_empty_batches(self):
        def down(*_):
            raise TimeoutError

        bad = (None, {}, {"message": "denied"}, "", ["row"])
        for get in [down] + [lambda *_, page=page: page for page in bad]:
            book, due, failed = d.prepare(self.at(self.DAY_ONE), get, {})
            self.assertEqual((due, failed), ([], True))
            book, due, failed = d.prepare(self.at("2027-01-03", "00:00"), get, book)
            self.assertEqual([post[2][1:] for post in due], [[d.NOTICES["unread"]]])
            self.assertIn(self.DAY_ONE, book["open"])
        # A later page that is not a list cannot truncate the batch.
        _, due, failed = d.prepare(self.at(self.DAY_ONE), lambda _, q: None if "offset=1" in q
                                   else [self.school()], {})
        self.assertEqual((due, failed), ([], True))

    def test_ledger_must_agree_with_queue(self):
        def broken(change):
            row = self.school(("retryable_failure", "completed"))
            change(row, row["archive_queue_attempts"])
            return row

        changes = (
            lambda r, c: (r.update(attempts=0), c.clear()),
            lambda r, c: c.clear(),
            lambda r, c: c.pop(0),
            lambda r, c: c.pop(),
            lambda r, c: r.pop("archive_queue_attempts"),
            lambda r, c: c[1].update(attempt_number=3),
            lambda r, c: c[1].update(terminal_state="failed_permanent"),
            lambda r, c: c[1].update(terminal_state=None),
            lambda r, c: c[0].update(terminal_state="completed"),
            lambda r, c: c[0].update(terminal_state="failed_permanent"),
            lambda r, c: c[0].update(finished_at=None),
            lambda r, c: c[1].update(last_outcome="transient"),
            lambda r, c: r.update(status="failed_permanent"),
            lambda r, c: r.update(status="cancelled"),
        )
        for index, change in enumerate(changes):
            with self.subTest(index):
                get = self.queue({self.DAY_ONE: [self.school(), broken(change)]})
                book, due, failed = d.prepare(self.at(self.DAY_ONE), get, {})
                self.assertEqual((due, failed), ([], True))
                _, due, _ = d.prepare(self.at("2027-01-03", "00:00"), get, book)
                self.assertEqual(due[0][2][1:], [d.NOTICES["unverified"]])

    def test_posts_only_after_the_book_is_saved_and_confirmed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with (patch.multiple(w, ROOT=root, STATE=root/"state", CONFIG=root/"config"),
                  patch.object(w, "collect", side_effect=lambda _: ({}, set())),
                  patch.object(w, "read", self.queue({self.DAY_ONE: [self.school()]})),
                  patch.object(w.time, "time", return_value=self.at(self.DAY_ONE)),
                  patch.object(w, "send") as send,
                  patch.object(w.sys, "argv", ["test", "run"]), patch.object(w, "print", create=True)):
                def posts():
                    return [c.args[1] for c in send.call_args_list if "Daily archive" in c.args[1][0][0]]

                mask = os.umask(0o077)
                try:
                    w.save(w.CONFIG, CONFIG)
                    real = w.save

                    def full_disk(path, data):
                        if path.name == "daily-summary.json":
                            raise OSError("full")
                        real(path, data)

                    with patch.object(w, "save", side_effect=full_disk):
                        w.main()
                        w.main()
                    self.assertEqual(posts(), [])
                    self.assertIn("summary_check", json.loads(w.STATE.read_text()))
                    send.side_effect = TimeoutError
                    (root/"state").unlink()
                    with self.assertRaises(TimeoutError):
                        w.main()
                    send.reset_mock(side_effect=True)
                    w.main()
                    w.main()
                    self.assertEqual(len(posts()), 1)
                    self.assertFalse(any(ping for _, ping in posts()[0]))
                    self.assertEqual(json.loads(w.STATE.read_text()), {})
                finally:
                    os.umask(mask)

    def test_install_without_the_module_keeps_watching(self):
        import tools.ops
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            with (patch.multiple(w, ROOT=root, STATE=root/"state", CONFIG=root/"config"),
                  patch.object(w, "collect", return_value=({"usage": ("failed", 0)}, set())),
                  patch.object(w, "read") as read,
                  patch.dict(sys.modules, {"tools.ops.daily_summary": None}),
                  patch.object(w.sys, "argv", ["test", "run"]), patch.object(w, "print", create=True)):
                del tools.ops.daily_summary
                try:
                    w.main()
                finally:
                    tools.ops.daily_summary = d
                read.assert_not_called()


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
                  patch.object(d, "prepare", return_value=({}, [], False)),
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
