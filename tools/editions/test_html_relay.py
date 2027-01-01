"""Offline and fictional: a fake storage client and a throwaway socket."""
import io
import json
import os
import re
import socket
import stat
import sys
import tempfile
import threading
import time
import types
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

from tools.editions import html_relay
from tools.editions.exchange import S3, digest

UID = os.getuid()


def request(expires=None, **changes):
    value = dict(version=1, operation="classify", expires_at=expires or int(time.time()) + 600,
                 policy=dict(html_relay.POLICY),
                 blocks=[dict(at="p1.b1", text="Example College Common Data Set"),
                         dict(at="p1.b3", text="Fictional filing 2099-2100")])
    value.update(changes)
    return (html_relay.canonical(value) + "\n").encode()


def signed(payload=b'{"fictional":true}'):
    """Shaped like a signed object. The relay must not care whether it is one."""
    return b"0" * 128 + b"\n" + payload


def key(data, kind="requests"):
    ident = digest(data)
    return dict(requests=f"v1/requests/html-gate/{ident}.json",
                cancel=f"v1/requests/html-gate/cancel/{ident}.json",
                results=f"v1/results/html-gate/{ident}.json")[kind]


ALLOWED = re.compile(r"v1/(requests/html-gate/(cancel/)?[0-9a-f]{64}\.json"
                     r"|results/html-gate/([0-9a-f]{64}|health/[0-9]+)\.json)")


class Refused(Exception):
    def __init__(self, status):
        super().__init__("private detail")
        self.response = dict(ResponseMetadata=dict(HTTPStatusCode=status))


class Client:
    """The assumed grant: create-only put and exact get. No listing; absent reads as refused."""
    exceptions = types.SimpleNamespace(ClientError=Refused)

    def __init__(self):
        self.objects, self.denied = {}, set()
        self.created, self.gets, self.asked, self.listed = [], [], [], False

    def check(self, name):
        self.asked.append(name)
        if any(part in name for part in self.denied):
            raise Refused(403)

    def get_object(self, Bucket, Key):
        self.check(Key)
        self.gets.append(Key)
        if Key not in self.objects:
            raise Refused(403)
        return dict(Body=io.BytesIO(self.objects[Key]))

    def put_object(self, *, Bucket, Key, Body, IfNoneMatch):
        assert IfNoneMatch == "*"
        self.check(Key)
        if Key in self.objects:
            raise Refused(412)
        self.objects[Key] = Body
        self.created.append(Key)

    def get_paginator(self, name):
        self.listed = True
        raise Refused(403)


class Case(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.client = Client()
        self.store = S3(self.client, "synthetic-only", "")
        self.addCleanup(self.check_access)

    def check_access(self):
        self.assertFalse(self.client.listed, "storage was listed")
        for name in self.client.asked:
            self.assertIsNotNone(ALLOWED.fullmatch(name), name)

    def answer(self, data, reply=None):
        self.client.objects[key(data, "results")] = signed() if reply is None else reply


class ExchangeSideTest(Case):
    def fetch(self, data, **kwargs):
        return html_relay.fetch(self.store, data, **kwargs)

    def test_ambiguous_or_noncanonical_payload(self):
        for data in (b" " + request(), b'{"blocks":[],' + request()[1:]):
            with self.assertRaises(ValueError):
                html_relay.check_request(data, int(time.time()))

    def test_hands_off_on_every_call_and_returns_exact_result(self):
        data = request()
        self.assertIsNone(self.fetch(data))
        self.client.gets.clear()
        self.assertIsNone(self.fetch(data))
        self.assertIn(key(data), self.client.gets)  # read back after "already exists"
        self.answer(data)
        for _ in range(2):
            self.assertEqual(self.fetch(data), signed())
        self.assertEqual(self.client.created, [key(data)])
        self.assertEqual(self.client.objects[key(data)], data)

    def test_orphan_result_is_not_accepted_by_the_creating_call(self):
        data = request()
        self.answer(data)
        self.assertIsNone(self.fetch(data))

    def test_missing_or_unreadable_result_waits(self):
        data = request()
        self.fetch(data)
        self.assertIsNone(self.fetch(data))
        self.answer(data)
        self.client.denied = {"v1/results/"}
        self.assertIsNone(self.fetch(data))
        self.client.denied = set()
        del self.client.objects[key(data, "results")]
        self.assertIsNone(self.fetch(data))
        self.answer(data)  # restored bytes are returned again, as often as asked
        self.assertEqual([self.fetch(data), self.fetch(data)], [signed()] * 2)

    def test_altered_bytes_are_forwarded_unopened_and_change_nothing(self):
        data = request()
        self.fetch(data)
        variants = (signed(b'{"status":"ok"}'), b"f" + signed()[1:], signed()[:-1], signed() + b"\n",
                    b'{"version":1,"status":"ok"}\n', b'{"a":1,"a":2}', bytes(range(256)), b"")
        for altered in variants:
            self.answer(data, altered)
            before = dict(self.client.objects)
            with self.subTest(altered=altered[:40]):
                self.assertEqual(self.fetch(data), altered)
                self.assertEqual(self.client.objects, before)
        self.assertEqual(self.client.created, [key(data)])

    def test_result_size_cap(self):
        data = request()
        self.fetch(data)
        self.answer(data, b"x" * 256_129)
        self.assertEqual(len(self.fetch(data)), 256_129)
        self.answer(data, b"x" * 256_130)
        with self.assertRaisesRegex(ValueError, "result too large"):
            self.fetch(data)

    def test_recreated_request_waits_one_call(self):
        data = request()
        self.fetch(data)
        self.answer(data)
        del self.client.objects[key(data)]
        self.assertIsNone(self.fetch(data))
        self.assertEqual(self.fetch(data), signed())
        self.assertEqual(self.client.created, [key(data)] * 2)

    def test_handoff_must_be_confirmed(self):
        data = request()
        self.client.objects[key(data)] = b"different"
        with self.assertRaisesRegex(ValueError, "conflicting bytes"):
            self.fetch(data)
        del self.client.objects[key(data)]
        real = self.client.get_object

        def unreadable(Bucket, Key):
            if Key == key(data):
                raise Refused(403)
            return real(Bucket=Bucket, Key=Key)

        with mock.patch.object(self.client, "get_object", unreadable):
            for _ in range(2):  # both a new object and an existing one
                with self.assertRaises(Refused):
                    self.fetch(data)

    def test_cancelled_is_never_submitted_or_returned(self):
        early, late = request(int(time.time()) + 100), request(int(time.time()) + 200)
        for _ in range(2):
            html_relay.withdraw(self.store, digest(early))
        self.assertIsNone(self.fetch(early))
        self.assertEqual(self.client.created, [key(early, "cancel")])
        self.fetch(late)
        self.answer(late)
        html_relay.withdraw(self.store, digest(late))
        self.assertIsNone(self.fetch(late))

    def test_unreadable_cancel_marker_proves_nothing(self):
        data = request()
        self.fetch(data)
        self.answer(data)
        html_relay.withdraw(self.store, digest(data))
        self.client.denied = {"/cancel/"}
        self.assertEqual(self.fetch(data), signed())

    def test_cancelled_while_reading(self):
        data = request()
        self.fetch(data)
        self.answer(data)
        real = self.client.get_object

        def cancel_during_read(Bucket, Key):
            if Key == key(data, "results"):
                html_relay.withdraw(self.store, digest(data))
            return real(Bucket=Bucket, Key=Key)

        with mock.patch.object(self.client, "get_object", cancel_during_read):
            self.assertIsNone(self.fetch(data))

    def test_stale(self):
        now = int(time.time())
        self.assertIsNone(self.fetch(request(now - 1)))
        self.assertEqual(self.client.asked, [])
        old, new = request(now + 100), request(now + 200)
        self.fetch(old, clock=lambda: now)
        self.answer(old)
        self.assertIsNone(self.fetch(old, clock=lambda: now + 100))
        ticks = iter((now, now, now + 100))  # expires after the result was read
        self.assertIsNone(self.fetch(old, clock=lambda: next(ticks)))
        for _ in range(2):  # an earlier answer never serves a reissued request
            self.assertIsNone(self.fetch(new, clock=lambda: now + 100))
        with self.assertRaises(ValueError):
            self.fetch(request(now + 3601), clock=lambda: now)

    def test_off_wire_requests_reach_nothing(self):
        good = request()
        block = dict(at="p1.b1", text="x")
        bad = [
            good[:-1], b"{}\n", b"[]\n", b"\xff\n",
            good.replace(b'"version":1', b'"version":1,"version":1'),
            request(version=True), request(version=2), request(operation="extract"),
            request(extra=1), request(expires_at=str(int(time.time()) + 10)),
            request(policy=dict(html_relay.POLICY, training=True)),
            request(policy=dict(html_relay.POLICY, logging=0)),
            request(policy=dict(html_relay.POLICY, use="private")),
            request(blocks=[]), request(blocks=[dict(block, html="x")]),
            request(blocks=[dict(block, text="")]), request(blocks=[dict(block, at="p2.b1")]),
            request(blocks=[dict(block, at="p1.b01")]), request(blocks=[dict(block, at="p1.b0")]),
            request(blocks=[block, block]),
            request(blocks=[dict(block, at="p1.b2"), block]),
            request(blocks=[dict(block, text="x" * html_relay.BLOCKS_CAP)]),
            good[:-1] + b" " * html_relay.REQUEST_CAP + b"\n",
        ]
        for data in bad:
            with self.subTest(data=data[:120]), self.assertRaises(ValueError):
                self.fetch(data)
        self.assertEqual(self.client.asked, [])

    def test_cancel_takes_only_an_id(self):
        for ident in ("", "A" * 64, "a" * 63, "../" + "a" * 64, "a" * 64 + "\n"):
            with self.subTest(ident=ident), self.assertRaises(ValueError):
                html_relay.withdraw(self.store, ident)
        self.assertEqual(self.client.asked, [])


class WaitingTest(Case):
    def waiting(self, data, **kwargs):
        before = dict(self.client.objects)
        try:
            return html_relay.waiting(self.store, digest(data), **kwargs)
        finally:
            self.assertEqual(self.client.objects, before, "a hint wrote")

    def offer(self, **kwargs):
        data = request(**kwargs)
        self.client.objects[key(data)] = data
        return data

    def test_only_an_exact_offered_request_without_result_waits(self):
        data = self.offer()
        self.assertTrue(self.waiting(data))
        self.assertTrue(self.waiting(data))
        for reply in (signed(), b"", b"x" * 256_130):  # any result at all, whatever it holds
            self.answer(data, reply)
            self.assertFalse(self.waiting(data))

    def test_absent_unreadable_or_different_request(self):
        data = request()
        self.assertFalse(self.waiting(data))
        self.assertEqual(self.client.asked, [key(data)])
        for stored in (data[:-1], request(int(time.time()) + 700), b""):
            self.client.objects[key(data)] = stored
            self.assertFalse(self.waiting(data))
        self.client.objects[key(data)] = data
        self.client.denied = {"v1/requests/html-gate/" + digest(data)}
        self.assertFalse(self.waiting(data))

    def test_cancelled_or_expired(self):
        now = int(time.time())
        data = self.offer(expires=now + 100)
        self.assertFalse(self.waiting(data, clock=lambda: now + 100))
        ticks = iter((now, now + 100))  # expires while the result is looked for
        self.assertFalse(self.waiting(data, clock=lambda: next(ticks)))
        html_relay.withdraw(self.store, digest(data))
        self.assertFalse(self.waiting(data))

    def test_broken_stream_is_not_a_wait(self):
        data = self.offer()
        self.answer(data)
        original = self.client.get_object
        read_sizes = []

        class Broken:
            def read(self, n):
                read_sizes.append(n)
                return b"x"

            def close(self):
                raise OSError("close failed")

        def get(Bucket, Key):
            if Key == key(data, "results"):
                return {"Body": Broken()}
            return original(Bucket, Key)

        with mock.patch.object(self.client, "get_object", get), self.assertRaises(OSError):
            self.waiting(data)
        self.assertEqual(read_sizes, [1])

    def test_denied_objects_only_allow_deferral(self):
        data = self.offer()
        self.answer(data)
        html_relay.withdraw(self.store, digest(data))
        self.client.denied = {"v1/results/", "v1/requests/html-gate/cancel/"}
        self.assertTrue(self.waiting(data))
        self.client.denied.clear()
        self.assertFalse(self.waiting(data))

    def test_hint_takes_only_an_id(self):
        for ident in ("", "A" * 64, "a" * 63, "../" + "a" * 64, "a" * 64 + "\n"):
            with self.subTest(ident=ident), self.assertRaises(ValueError):
                html_relay.waiting(self.store, ident)
        self.assertEqual(self.client.asked, [])


class HealthTest(Case):
    NOW = 900 * 1000 + 5

    def health(self, now=NOW):
        return html_relay.health(self.store, clock=lambda: now)

    def test_current_slot_only_with_one_exact_read(self):
        for tick in (997, 998, 999, 1001):
            self.client.objects[f"v1/results/html-gate/health/{tick}.json"] = b"other slot"
        self.assertIsNone(self.health())
        self.assertEqual(self.client.asked, ["v1/results/html-gate/health/1000.json"])
        self.client.objects["v1/results/html-gate/health/1000.json"] = b"not judged here"
        self.assertEqual(self.health(), b"not judged here")
        self.assertEqual(self.health(900 * 1001 - 1), b"not judged here")
        self.assertEqual(self.health(900 * 999 + 899), b"other slot")

    def test_refused_is_none_and_oversize_raises(self):
        name = "v1/results/html-gate/health/1000.json"
        self.client.objects[name] = b"x" * 1_153
        self.client.denied = {"health/"}
        self.assertIsNone(self.health())
        self.client.denied = set()
        self.assertEqual(len(self.health()), 1_153)
        self.client.objects[name] += b"x"
        with self.assertRaises(ValueError):
            self.health()


class Side(threading.Thread):
    """Run the exchange side in the background and keep its outcome."""
    def __init__(self, *args, **kwargs):
        super().__init__(daemon=True)
        self.args, self.kwargs = args, kwargs
        self.counts = self.error = None
        self.start()

    def run(self):
        try:
            self.counts = html_relay.serve(*self.args, **self.kwargs)
        except Exception as exc:
            self.error = exc

    def done(self):
        self.join(10)
        assert not self.is_alive(), "exchange side still running"
        return self


class SocketTest(Case):
    def setUp(self):
        super().setUp()
        self.path = self.root / "gate.sock"

    def archive(self, uid=UID, **kwargs):
        return html_relay.connect_archive(self.path, uid, **dict(dict(wait=5, timeout=5), **kwargs))

    def test_round_trip_and_no_listener_left(self):
        data = request()
        side = Side(self.path, UID, self.store)
        with self.archive() as relay:
            self.assertFalse(self.path.exists())
            self.assertIsNone(relay(None, health=True))
            tick = int(time.time()) // 900
            for slot in (tick, tick + 1):  # the run may cross into the next slot
                self.client.objects[f"v1/results/html-gate/health/{slot}.json"] = b"health"
            self.assertEqual(relay(None, health=True), b"health")
            self.assertIsNone(relay(data))
            largest = (bytes(range(256)) * 1001)[:256_129]  # arbitrary bytes at the frame limit
            self.answer(data, largest)
            self.assertEqual(relay(data), largest)
            self.assertIsNone(relay(None, cancel=digest(data)))
            self.assertIsNone(relay(data))
        self.assertEqual(side.done().counts,
                         dict(requests=3, results=1, cancelled=1, health=1, waiting=0, failed=0))

    def test_waiting_hint_crosses_as_a_bare_yes_or_no(self):
        data = request()
        side = Side(self.path, UID, self.store)
        with self.archive() as relay:
            self.assertIs(relay(None, waiting=digest(data)), False)
            relay(data)
            self.assertIs(relay(None, waiting=digest(data)), True)
            self.answer(data)
            self.assertIs(relay(None, waiting=digest(data)), False)
            with self.assertRaisesRegex(ValueError, "^relay failed$"):
                relay(None, waiting="x" * 64)
        self.assertEqual(side.done().counts,
                         dict(requests=1, results=0, cancelled=0, health=0, waiting=1, failed=1))

    def test_old_relay_and_nonempty_hint_fail_closed(self):
        def answer(legacy):
            with html_relay.dial(self.path, 3) as conn:
                frame = conn.recv(128)
                if not legacy and frame.startswith(b"W"):
                    conn.sendall(html_relay.HEADER.pack(b"K", 1) + b"x")

        for legacy in (True, False):
            thread = threading.Thread(target=answer, args=(legacy,), daemon=True)
            thread.start()
            with self.archive() as relay, self.assertRaises((ValueError, OSError)):
                relay(None, waiting="a" * 64)
            thread.join(4)
            self.assertFalse(thread.is_alive())

    def test_socket_mode(self):
        modes = []

        def client():
            end = time.monotonic() + 5
            while time.monotonic() < end:
                if self.path.exists() and stat.S_IMODE(self.path.stat().st_mode) == 0o660:
                    modes.append(0o660)
                    break
                time.sleep(0.01)
            html_relay.serve(self.path, UID, self.store)

        thread = threading.Thread(target=client, daemon=True)
        thread.start()
        old = os.umask(0o077)
        self.addCleanup(os.umask, old)
        with self.archive():
            pass
        thread.join(10)
        self.assertEqual(modes, [0o660])

    def test_failures_admit_nothing_and_hide_detail(self):
        data = request()
        side = Side(self.path, UID, self.store)
        with self.archive() as relay:
            with mock.patch.object(self.store, "put", side_effect=OSError("private detail")):
                for ask in (dict(request=data), dict(cancel=digest(data))):
                    with self.assertRaisesRegex(ValueError, "^relay failed$"):
                        relay(**ask)
            with self.assertRaisesRegex(ValueError, "^relay failed$"):
                relay(b"{}\n")
            self.assertIsNone(relay(data))  # the run survives one refused item
        self.assertEqual(side.done().counts["failed"], 3)

    def test_bad_calls_send_nothing(self):
        side = Side(self.path, UID, self.store)
        with self.archive() as relay:
            for ask in (dict(), dict(request=b"x", cancel="a"), dict(request="text"),
                        dict(request=b"x", health=True), dict(cancel="a", health=True),
                        dict(request=b"x", waiting="a"), dict(cancel="a", waiting="a"),
                        dict(health=True, waiting="a"), dict(waiting="a" * 65),
                        dict(request=b"x" * (html_relay.REQUEST_CAP + 1)), dict(cancel="a" * 65)):
                with self.subTest(ask=list(ask)), self.assertRaises(ValueError):
                    relay(**ask)
        self.assertEqual(side.done().counts["requests"], 0)

    def test_archive_side_rejects_wrong_peer(self):
        side = Side(self.path, UID, self.store)
        with self.assertRaisesRegex(ValueError, "wrong peer"):
            with self.archive(UID + 1):
                self.fail("connected")
        side.done()
        self.assertEqual(self.client.asked, [])

    def test_exchange_side_rejects_wrong_peer(self):
        side = Side(self.path, UID + 1, self.store)
        with self.assertRaises((OSError, ValueError)):
            with self.archive() as relay:
                relay(request())
        self.assertRegex(str(side.done().error), "wrong peer")
        self.assertEqual(self.client.asked, [])

    def test_unknown_and_oversized_frames_end_the_run(self):
        header = html_relay.HEADER
        for frame in (header.pack(b"X", 0), header.pack(b"R", html_relay.REQUEST_CAP + 1),
                      header.pack(b"C", 65), header.pack(b"H", 1) + b"x",
                      header.pack(b"W", 65),
                      header.pack(b"R", 10) + b"x", b"R"):
            with self.subTest(frame=frame), socket.socket(socket.AF_UNIX) as server:
                server.bind(str(self.path))
                server.listen(1)
                side = Side(self.path, UID, self.store)
                conn, _ = server.accept()
                with conn:
                    conn.sendall(frame)
                self.assertIsInstance(side.done().error, ValueError)
                self.path.unlink()
        self.assertEqual(self.client.asked, [])

    def test_no_exchange_side(self):
        with self.assertRaises(TimeoutError):
            with self.archive(wait=0.1):
                self.fail("connected")
        self.assertFalse(self.path.exists())

    def test_no_archive_side(self):
        with self.assertRaises(FileNotFoundError):
            html_relay.serve(self.path, UID, self.store, wait=0.1)

    def test_idle_exchange_side_gives_up(self):
        side = Side(self.path, UID, self.store, idle=0.1)
        with self.archive() as relay:
            self.assertIsInstance(side.done().error, TimeoutError)
            with self.assertRaises((OSError, ValueError)):
                relay(request())

    def test_late_reply_cannot_answer_the_next_request(self):
        release = threading.Event()
        self.addCleanup(release.set)

        def slow(name):
            release.wait(5)
            raise OSError("late")

        with mock.patch.object(self.store, "get", slow):
            side = Side(self.path, UID, self.store)
            with self.archive(timeout=0.2) as relay:
                with self.assertRaises(TimeoutError):
                    relay(request())
                release.set()
                with self.assertRaises(OSError):
                    relay(request())
            side.done()

    def test_stale_socket_is_replaced(self):
        with socket.socket(socket.AF_UNIX) as old:
            old.bind(str(self.path))
        side = Side(self.path, UID, self.store)
        # The exchange side may first meet the dead socket, then waits for the new one.
        with self.archive():
            pass
        self.assertIsNone(side.done().error)

    def test_other_file_and_open_directory_are_refused(self):
        self.path.write_bytes(b"keep")
        with self.assertRaisesRegex(ValueError, "unexpected socket path"):
            with self.archive():
                self.fail("connected")
        self.assertEqual(self.path.read_bytes(), b"keep")
        self.path.unlink()
        for mode in (0o770, 0o755):
            self.root.chmod(mode)
            with self.subTest(mode=oct(mode)), self.assertRaisesRegex(ValueError, "unsafe"):
                with self.archive():
                    self.fail("connected")
        self.root.chmod(0o700)


class CommandTest(unittest.TestCase):
    def run_main(self, login="root"):
        out = io.StringIO()
        with redirect_stdout(out):
            code = html_relay.main(["/nonexistent/gate.sock", login])
        self.assertNotIn("private-value", out.getvalue())
        return code, json.loads(out.getvalue())

    def test_wrong_identity_stops_before_any_client(self):
        with mock.patch.dict(sys.modules, boto3=None):
            self.assertEqual(self.run_main(), (1, dict(state="failed", error="ValueError")))

    def test_client_identity_and_report(self):
        boto3, config = mock.Mock(), types.SimpleNamespace(Config=dict)
        modules = {"boto3": boto3, "botocore": types.ModuleType("botocore"), "botocore.config": config}
        counts = dict(requests=1, results=0, cancelled=0, health=0, failed=0)
        with mock.patch.dict(sys.modules, modules), mock.patch.object(html_relay, "check_identity"), \
                mock.patch.dict(os.environ, {"QUADFILE_EXCHANGE_BUCKET": "synthetic-only"}, clear=True), \
                mock.patch.object(html_relay, "serve", return_value=counts) as serve, \
                mock.patch.object(html_relay.os, "getuid", return_value=4242):
            self.assertEqual(self.run_main(), (0, dict(state="relayed", **counts)))
            boto3.Session.assert_called_once_with(profile_name="default", region_name="us-east-1")
            self.assertEqual(boto3.Session().client.call_args.kwargs["config"]["retries"],
                             dict(total_max_attempts=1))
            path, producer, store = serve.call_args.args
            self.assertEqual((producer, store.bucket, store.root), (0, "synthetic-only", "v1/"))
            counts["failed"] = 1
            self.assertEqual(self.run_main(), (1, dict(state="failed", **counts)))
        with mock.patch.object(html_relay, "check_identity"), \
                mock.patch.dict(os.environ, {}, clear=True), \
                mock.patch.object(html_relay.os, "getuid", return_value=0):
            self.assertEqual(self.run_main(), (1, dict(state="failed", error="ValueError")))

    def test_database_settings_stop_the_exchange_side(self):
        for name in ("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_URL", "DATABASE_URL", "PGPASSWORD",
                     "QUADFILE_GATE_TOKEN", "QUADFILE_GATE_PROOF_KEY", "HTML_ADMISSION_PUBLISHER_JWT", "QUADFILE_PUBLIC_JWT",
                     "PGSERVICE", "POSTGRES_PASSWORD", "supabase_db_url", "MY_SERVICE_ROLE"):
            boto3 = mock.Mock()
            with self.subTest(name=name), mock.patch.dict(sys.modules, boto3=boto3), \
                    mock.patch.object(html_relay, "check_identity"), \
                    mock.patch.dict(os.environ, {name: "private-value",
                                                 "QUADFILE_EXCHANGE_BUCKET": "synthetic-only"}, clear=True):
                self.assertEqual(self.run_main(), (1, dict(state="failed", error="ValueError")))
                boto3.Session.assert_not_called()


if __name__ == "__main__":
    unittest.main()
