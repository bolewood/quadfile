"""Exercise the HTML gate in disposable PostgreSQL. Fictional files only; no storage or dispatch."""
import hashlib
import hmac
import json
import os
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor

from tools.editions import test_arrivals
from tools.editions.test_arrivals import migration, psycopg

CHUNK = 262144
MIB, GIB, TIB = 1 << 20, 1 << 30, 1 << 40
PAGE = b"<html><table><tr><td>Fictional College 123</td></tr></table></html>"
OTHER = PAGE.replace(b"123", b"456")
# As the platform has them: one login that switches roles, a service role that skips row security, and pgcrypto.
ROLES = """create role authenticator login noinherit;
           grant anon, authenticated, service_role to authenticator; alter role service_role bypassrls"""
EXTENSION = "create schema if not exists extensions; create extension if not exists pgcrypto with schema extensions"
DOMAIN = b"quadfile/HTML/admission/v1/archive-upload\n"
TABLES = ("cds_documents", "cds_artifacts", "cds_publish_events", "source_arrival_holds")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def ticket():
    """What the upload handler makes for itself on each request."""
    return os.urandom(32).hex()


class Decider:
    """A mock decision process: one key, one rising tick. sign() answers (body, proof)."""

    def __init__(self, key):
        self.key, self.last = key, 0

    def tick(self):
        self.last = max(self.last + 1, time.time_ns() // 1000)
        return self.last

    def seal(self, body, domain=DOMAIN):
        return body, hmac.new(bytes.fromhex(self.key), domain + body.encode(), hashlib.sha256).hexdigest()

    def sign(self, action, key=None, payload=None, **changes):
        call = dict(p_action=action, p_id=key, p_payload=payload or {}, p_tick=self.tick(), **changes)
        return self.seal(json.dumps(call, sort_keys=True, separators=(",", ":")) + "\n")


def bridge(db, signed, pass_, action, key=None, payload=None):
    """One RPC as the upload handler makes it."""
    return db.execute("select public.html_admission_bridge(%s,%s,%s,%s,%s,%s)",
                      (*signed, pass_, action, key, json.dumps(payload or {}))).fetchone()[0]


def publish(db, signed, objects):
    """A mock upload handler: every step of one signed publish. objects stands in for Storage."""
    pass_, call = ticket(), json.loads(signed[0])
    key, wanted = call["p_id"], call["p_payload"]
    found = bridge(db, signed, pass_, "target", key)
    if not found["ok"]:
        return found
    size, data = found["item"]["byte_count"], b""
    while len(data) < size:
        data += bytes.fromhex(bridge(db, signed, pass_, "bytes", key, dict(index=len(data) // CHUNK))["hex"])
    allowed = bridge(db, signed, pass_, "authorize", key, dict(request_key=wanted["request_key"]))
    if not allowed["ok"]:
        return allowed
    objects.setdefault(allowed["storage_path"], data)
    return bridge(db, signed, pass_, "commit", key, dict(wanted, stored_sha256=sha(objects[allowed["storage_path"]])))


class Installed(test_arrivals.Arrivals):
    """Every existing arrival test again, with the migration applied and the gate off."""
    switch = ()

    def setUp(self):
        super().setUp()
        # Supabase grants new objects to the API roles by default. The migration must undo that.
        self.db.execute("""alter default privileges grant all on functions to anon, authenticated, service_role;
                           alter default privileges grant all on tables to anon, authenticated, service_role""")
        self.db.execute(EXTENSION)
        self.db.execute(ROLES)
        self.db.execute(migration("20261231100000"))
        for state in self.switch:
            self.set_state(state)
        self.allow()

    def configure(self, files=64, file_mib=50, total_mib=64, reserve=GIB, mount="/data", device="/dev/fiction", size=TIB,
                  db=None):
        """The owner's limits. They give no storage before a measurement."""
        (db or self.db).execute("select html_admission.set_storage(%s,%s,%s,%s,%s,%s,%s)", (
            files, file_mib * MIB, total_mib * MIB, reserve, mount, device, size))

    def reading(self, free=100 * GIB, age=0, **changes):
        return {**dict(free=free, size=TIB, observed=int(time.time() - age)), **changes}

    def finish(self, reading, db=None):
        return (db or self.db).execute("select html_admission.meter_finish(%s)", (json.dumps(reading),)).fetchone()[0]

    def start(self, db=None):
        return (db or self.db).execute("select html_admission.meter_start()").fetchone()[0]

    def allow(self, free=100 * GIB, db=None, **limits):
        """Limits and a lease, as the owner. The free space is fictional; nothing here reads the host."""
        Installed.configure(self, db=db, **limits)
        self.assertTrue(Installed.start(self, db)["ok"])
        self.assertEqual(Installed.finish(self, Installed.reading(self, free), db), {"ok": True})

    def set_state(self, state, db=None):
        return (db or self.db).execute("select html_admission.set_state(%s)", (state,)).fetchone()[0]


class Active(Installed):
    """And again while the gate is on: nothing but new single HTML may notice it."""
    switch = ("active",)


class Paused(Installed):
    switch = ("active", "paused")


class Gate(Installed):
    """The gate itself, with decisions made as the owner. The inherited tests already ran above."""
    switch = ("active",)

    def html(self, data=PAGE, stored=False, school="example", year="2025-26", url="https://example.edu/cds.html",
             producer="archiver", parts=(), notes=None, chunks=-1, db=None):
        return (db or self.db).execute("""
            select record_source_arrival(%s,'Example',null,%s,%s,%s,'html',%s,'1',%s,p_parts=>%s,p_notes=>%s,
              p_html_chunks=>%s)
        """, (school, year, url, sha(data), producer, stored, json.dumps(list(parts)), json.dumps(notes or {}),
              -(-len(data) // CHUNK) if chunks == -1 else chunks)).fetchone()[0]

    def append(self, key, data=PAGE, index=0, total=None, ipeds="100001", db=None):
        return (db or self.db).execute("select html_admission_append(%s,%s,%s,%s,%s)", (
            key, index, total or -(-len(data) // CHUNK), data[index * CHUNK:(index + 1) * CHUNK].hex(), ipeds)
        ).fetchone()[0]

    def work(self, action, key=None, db=None, **payload):
        return (db or self.db).execute("select html_admission.html_admission_work(%s,%s,%s)",
                                       (action, key, json.dumps(payload))).fetchone()[0]

    def ready(self, data=PAGE, **place):
        key = self.html(data, **place)["html_upload_id"]
        for index in range(-(-len(data) // CHUNK)):
            reply = self.append(key, data, index)
        self.assertEqual(reply, {"complete": True})
        return key

    def request(self, key, request="1"):
        return sha(f"{key} {request}".encode())  # each file has its own requests

    def bind(self, key, request="1", life=3500):
        return self.work("bind", key, request_key=self.request(key, request), expires_at=int(time.time()) + life)

    def approve(self, key, request="1", **changes):
        return self.work("decide", key, **{**dict(
            request_key=self.request(key, request), disposition="approve", reason="matched", evidence_sha256="e" * 64,
            rights_clear=True, notice_clear=True, hold_clear=True), **changes})

    def approved(self, data=PAGE, **place):
        key = self.ready(data, **place)
        self.assertTrue(self.bind(key)["ok"])
        self.assertTrue(self.approve(key)["ok"])
        return key

    def authorize(self, key, **extra):
        return self.work("authorize", key, request_key=self.request(key), **extra)

    def commit(self, key, data=PAGE, db=None):
        return self.work("commit", key, db=db, request_key=self.request(key), stored_sha256=sha(data))

    def state(self, key):
        return self.db.execute("select state, outcome from html_admission.candidate where id=%s", (key,)).fetchone()

    def rows(self):
        return tuple(self.db.execute("select count(*) from " + t).fetchone()[0] for t in TABLES)

    def expire(self, key):
        self.db.execute("""update html_admission.candidate
            set request_expires_at=now()-interval '1 second' where id=%s""", (key,))

    def refused(self, reply, code, outcome=None):
        self.assertEqual((reply["ok"], reply["code"]), (False, code), reply)
        if outcome:
            self.assertEqual(reply["outcome"], outcome)
        return reply

    def test_off_files_html_as_before(self):
        # Undo the class switch as only a test can: the function and the constraint both refuse.
        for sql in ("select html_admission.set_state('off')", "update html_admission.control set state='off'"):
            with self.assertRaises(psycopg.Error):
                self.db.execute(sql)
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        with self.assertRaises(psycopg.errors.RaiseException):
            self.set_state("paused")
        with self.assertRaisesRegex(psycopg.errors.RaiseException, "missing preflight"):
            self.html(stored=True)
        self.assertEqual(self.html()["action"], "fresh")
        self.assertEqual(self.html(stored=True)["action"], "inserted")
        self.assertEqual(self.html()["action"], "unchanged")
        self.assertEqual(self.html(OTHER)["reason"], "different_bytes")
        self.assertEqual(self.db.execute("select extraction_status from cds_documents").fetchall(),
                         [("extraction_pending",)])
        self.assertEqual(self.db.execute("select count(*) from html_admission.candidate").fetchone(), (0,))
        status = self.work("status")
        self.assertEqual((status["ok"], status["state"], status["activated_at"]), (True, "off", None))
        self.refused(self.work("list"), "off")

    def test_a_missing_switch_is_an_error_not_off(self):
        self.db.execute("delete from html_admission.control")
        with self.assertRaises(psycopg.errors.NoDataFound):
            self.html()
        with self.assertRaises(psycopg.errors.NoDataFound):
            self.work("status")
        self.assertEqual(self.arrive("archiver")["action"], "fresh")
        self.assertEqual(self.rows(), (0, 0, 0, 1))

    def test_a_new_file_is_held_and_leaves_no_public_trace(self):
        for year in ("2025-26", "unknown"):
            first = self.html(year=year)
            self.assertEqual({k: v for k, v in first.items() if k != "html_upload_id"}, {
                "action": "held", "reason": "html_pending", "new": True, "hold_id": None, "document_id": None,
                "cds_year": year, "source_sha256": None, "storage_path": None, "source_url": None})
            for stored in (False, True):
                # With no reservation, the old answer to bytes already stored would be an error. They are held too.
                again = self.html(year=year, stored=stored)
                self.assertEqual((again["html_upload_id"], again["new"]), (first["html_upload_id"], False))
        self.assertEqual(self.rows(), (0, 0, 0, 0))
        # A waiting file never blocks another format for the same year.
        self.assertEqual(self.arrive("archiver")["action"], "fresh")
        self.assertEqual(self.arrive("archiver", stored=True)["action"], "inserted")
        self.assertEqual(self.html()["reason"], "different_bytes")
        self.assertEqual(self.html(producer="headless_download", year="2020-21")["reason"], "review_required")

    def test_an_upload_begun_before_activation_is_not_filed_after_it(self):
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        self.assertEqual(self.html()["action"], "fresh")
        self.set_state("active")
        for stored in (True, False):
            self.assertEqual(self.html(stored=stored)["reason"], "html_pending")
        # Its object may already be public. Say so, and give the school year back.
        self.assertEqual((self.rows(), self.work("status")["cleanup_count"]), ((0, 0, 0, 0), 1))
        with self.db.transaction(force_rollback=True):
            self.assertEqual(self.arrive("archiver")["action"], "fresh")
        key = self.approved()
        self.assertTrue(self.authorize(key)["ok"])
        self.assertEqual(self.html(stored=True)["reason"], "html_pending")
        self.assertTrue(self.commit(key)["ok"])
        self.assertEqual(self.work("status")["cleanup_count"], 0)

    def test_activation_waits_for_a_filing_in_progress(self):
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        self.html()
        with psycopg.connect(self.db.info.dsn) as old, ThreadPoolExecutor(1) as pool:
            self.assertEqual(self.html(stored=True, db=old)["action"], "inserted")
            with psycopg.connect(self.db.info.dsn, autocommit=True) as owner:
                turning = pool.submit(self.set_state, "active", owner)
                time.sleep(0.3)
                self.assertFalse(turning.done())
                old.commit()
                turning.result(10)
        self.assertEqual(self.html(OTHER, year="2024-25")["reason"], "html_pending")

    def package(self, parts=(b"a", b"c"), sections="AC", bundle=PAGE, **changes):
        rows = [{"sha256": sha(p), "storage_path": f"example/2025-26/{sha(p)}.html", "notes": {}} for p in parts]
        notes = {"kind": "section_package", "bundle_sha256": sha(bundle), "section_count": len(rows),
                 "parts": [{**r, "section": s} for r, s in zip(rows, sections)], **changes}
        return dict(data=bundle, parts=rows, notes={"source_package": notes})

    def test_only_a_genuine_package_takes_the_old_path(self):
        good = self.package()
        moved = self.package()
        for side in (moved["parts"], moved["notes"]["source_package"]["parts"]):
            side[0]["storage_path"] = "elsewhere.html"
        for bad in (self.package((b"a",), "A"), self.package((b"a", b"a")), self.package(sections="AA"),
                    self.package((PAGE, b"c")), self.package(kind="other"), self.package(section_count=3),
                    self.package(bundle_sha256=sha(OTHER)), moved):
            for stored in (False, True):
                reply = self.html(stored=stored, **bad)
                self.assertEqual((reply["action"], reply["reason"]), ("held", "html_package_invalid"))
                self.assertNotIn("html_upload_id", reply)
        self.assertEqual(self.rows(), (0, 0, 0, 0))
        self.assertEqual(self.html(**good)["action"], "fresh")
        self.assertEqual(self.html(stored=True, **good)["action"], "inserted")
        self.assertEqual(self.db.execute("select extraction_status from cds_documents").fetchall(),
                         [("extraction_pending",)])
        self.assertEqual(self.html(**good)["action"], "unchanged")

    def test_append_keeps_only_the_exact_original(self):
        data = PAGE + b"x" * (2 * CHUNK)
        key = self.html(data)["html_upload_id"]
        self.assertEqual(self.append(key, data, 2), {"complete": False})
        self.assertEqual(self.append(key, data, 0), {"complete": False})
        self.assertEqual(self.append(key, data, 0, ipeds=None), {"complete": False})
        # What is kept is never replaced, and a second opinion on the size is refused.
        for wrong in ((data.replace(b"<", b">"), 0, 3), (data, 1, 4)):
            with self.assertRaises(psycopg.errors.InvalidParameterValue):
                self.append(key, *wrong)
        self.assertEqual(self.db.execute("select count(*) from html_admission.chunk").fetchone(), (2,))
        self.assertEqual(self.work("status")["retained_bytes"], 3 * CHUNK)
        self.assertEqual(self.append(key, data, 1), {"complete": True})
        for index in range(3):
            self.assertEqual(self.append(key, data, index, ipeds=None), {"complete": True})
        bad = [(key, 0, 3, "00", None), (key, 0, 2, data[:CHUNK].hex(), None), (key, 3, 3, "00", None),
               (key, -1, 3, "00", None), (key, 0, 201, "00", None), (key, 2, 3, "", None), (key, 2, 3, "0", None),
               (key, 2, 3, "AA", None), (key, 2, 3, "00" * (CHUNK + 1), None), (key, 2, 3, "00", "1' or"),
               (None, 0, 1, "00", None), (key, None, 1, "00", None), (key, 0, None, "00", None), (key, 0, 1, None, None),
               ("00000000-0000-0000-0000-000000000000", 0, 1, "00", None)]
        for args in bad:
            with self.assertRaises(psycopg.Error) as caught:
                self.db.execute("select html_admission_append(%s,%s,%s,%s,%s)", args)
            self.assertEqual(caught.exception.diag.message_primary, "html_admission_append failed")
        item = self.work("list")["items"][0]
        self.assertEqual((item["state"], item["byte_count"], item["chunk_count"], item["ipeds_id"], item["sha256"]),
                         ("ready", len(data), 3, "100001", sha(data)))
        joined = b"".join(bytes.fromhex(self.work("bytes", key, index=i)["hex"]) for i in range(3))
        self.assertEqual(joined, data)
        self.assertEqual(self.work("status")["retained_bytes"], len(data))

    def kept(self):
        return tuple(self.db.execute(f"select count(*) from html_admission.{t}").fetchone()[0]
                     for t in ("candidate", "chunk", "log"))

    def full(self, why, call, *args, **kwargs):
        """Refused for want of storage, in a way the caller can see and retry, and nothing is kept."""
        before = self.kept(), self.rows()
        with self.assertRaisesRegex(psycopg.errors.ConfigurationLimitExceeded, f"retry later .{why}."):
            call(*args, **kwargs)
        self.assertEqual((self.kept(), self.rows()), before)

    def test_nothing_is_kept_until_the_owner_allows_it(self):
        for reset in ("", "insert into html_admission.storage default values"):  # a missing row is not a yes
            self.db.execute("delete from html_admission.storage;" + reset)
            for stored in (False, True):
                self.full("no_allowance", self.html, stored=stored)
            status = self.work("status")
            self.assertEqual((status["storage_ok"], status["storage"]["fault"], status["capacity_bytes"]),
                             (False, "no_lease", 0))
        self.assertEqual((self.kept(), self.rows()), ((0, 0, 1 + 1), (0, 0, 0, 0)))
        # Everything else is filed and held as before.
        self.assertEqual(self.html(**self.package(), year="2023-24")["reason"], "html_package_invalid")
        good = self.package()
        self.assertEqual(self.html(**good)["action"], "fresh")
        self.assertEqual(self.html(stored=True, **good)["action"], "inserted")
        self.assertEqual(self.html(**good)["action"], "unchanged")
        self.assertEqual(self.html(OTHER)["reason"], "different_bytes")
        self.assertEqual(self.html(OTHER + b"!", producer="headless_download", year="2020-21")["reason"], "review_required")
        self.assertEqual(self.arrive("archiver", year="2022-23")["action"], "fresh")
        self.assertEqual(self.arrive("archiver", year="2022-23", stored=True)["action"], "inserted")
        self.allow()
        self.assertTrue(self.ready(year="2021-22", data=OTHER + b" "))

    def test_a_refusal_keeps_the_reservation_made_before_activation(self):
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        self.assertEqual(self.html()["action"], "fresh")
        self.set_state("active")
        self.allow(files=0)
        self.full("no_allowance", self.html, stored=True)
        self.assertEqual(self.rows(), (0, 0, 0, 1))
        self.allow()
        self.assertEqual(self.html(stored=True)["reason"], "html_pending")
        self.assertEqual(self.work("status")["cleanup_count"], 1)

    def test_a_file_that_cannot_fit_never_takes_a_place(self):
        self.allow(files=2, file_mib=4, total_mib=6)
        self.full("file_too_large", self.html, b"a" * (4 * MIB + 1))
        self.full("size_missing", self.html, chunks=None)
        for chunks in (0, -5, 201):
            with self.assertRaises(psycopg.errors.InvalidParameterValue):
                self.html(chunks=chunks)
        whole = b"a" * 4 * MIB
        one = self.html(whole)["html_upload_id"]
        # All of it is reserved before the first byte, and time does not give that back.
        self.db.execute("""update html_admission.candidate
            set first_seen_at=now()-interval '1 year', last_seen_at=now()-interval '1 year'""")
        status = self.work("status")
        self.assertEqual((status["retained_bytes"], status["stalled_count"]), (4 * MIB, 1))
        self.full("space_full", self.html, b"b" * (2 * MIB + 1), school="two")
        self.assertEqual(self.html(whole, chunks=None), {**self.html(whole), "html_upload_id": one})  # already known
        two = self.html(b"b" * 2 * MIB, school="two")["html_upload_id"]
        self.full("files_full", self.html, school="three")
        for wrong in (whole[:MIB], whole + b"a"):  # append cannot change what was declared
            with self.assertRaises(psycopg.errors.InvalidParameterValue):
                self.append(one, wrong)
        for key, data in ((one, whole), (two, b"b" * 2 * MIB)):
            for index in range(len(data) // CHUNK):
                self.assertEqual(self.append(key, data, index)["complete"], index == len(data) // CHUNK - 1)
        # The allowance is used up, and withdrawn, but there is disk left: what is kept can still be filed.
        self.allow(files=0, file_mib=0, total_mib=0)
        status = self.work("status")
        self.assertEqual((status["storage_ok"], status["storage"]["fault"], status["storage"]["new_file_fault"],
                          status["retained_bytes"], status["stalled_count"]), (True, None, "no_allowance", 6 * MIB, 0))
        self.assertTrue(self.bind(one)["ok"] and self.approve(one)["ok"] and self.authorize(one)["ok"])
        self.assertTrue(self.commit(one, whole)["ok"])
        self.allow(files=2, file_mib=4, total_mib=64)
        self.full("files_full", self.html, OTHER, school="three")  # a filed original is kept too

    def test_the_size_changes_nothing_for_other_files(self):
        sized = """select record_source_arrival('example','Example',null,%s,'https://example.edu/f',%s,%s,%s,'1',false,
                   p_html_chunks=>999)->>'action'"""
        for year, digit, ext, producer, action in (("2023-24", "a", "pdf", "archiver", "fresh"),
                                                   ("2022-23", "b", "html", "headless_download", "held")):
            self.assertEqual(self.db.execute(sized, (year, digit * 64, ext, producer)).fetchone(), (action,))
        self.assertEqual(self.html(chunks=999, **self.package())["action"], "fresh")
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        for chunks in (None, 999):
            self.assertEqual(self.html(OTHER, year="2021-22", chunks=chunks)["action"], "fresh")
        self.assertEqual(self.db.execute("""select count(*) from pg_proc
            where proname='record_source_arrival' and pronamespace='public'::regnamespace""").fetchone(), (1,))

    def test_a_lapsed_lease_or_a_filling_disk_stops_new_writes_and_publication(self):
        data = PAGE + b"x" * CHUNK
        part = self.html(data, school="part")["html_upload_id"]
        self.append(part, data, 0)
        whole = self.approved()
        self.authorize(whole)
        faults = {
            "lease_expired": ["measured_at=now()-interval '15 minutes', expires_at=now()-interval '1 second'",
                              "measured_at=now()+interval '1 minute', expires_at=now()+interval '20 minutes'"],
            "server_restarted": ["server_started_at=server_started_at-interval '1 second'"],
            "headroom_low": ["free_bytes=reserve_bytes", "wal_position='FFFFFFFF/0'",
                             "wal_position='0/0', free_bytes=reserve_bytes+1048576*8", "database_bytes=0, "
                             "free_bytes=reserve_bytes+1048576*4"],
        }
        for fault, change in ((f, c) for f, changes in faults.items() for c in changes):
            with self.subTest(change):
                self.db.execute("update html_admission.storage set " + change)
                status = self.work("status")
                self.assertEqual((status["storage_ok"], status["storage"]["fault"]), (False, fault))
                self.full(fault, self.html, OTHER, school="new")
                self.full(fault, self.append, part, data, 1)
                before = self.kept(), self.state(whole)
                # What is already kept can be sent again.
                self.assertEqual(self.html(data, school="part")["html_upload_id"], part)
                self.assertEqual(self.append(part, data, 0), {"complete": False})
                self.assertEqual(self.append(whole), {"complete": True})
                for reply in (self.work("bytes", whole, index=0), self.bind(whole), self.approve(whole),
                              self.authorize(whole), self.commit(whole)):
                    self.refused(reply, "storage")
                self.assertEqual((self.kept(), self.state(whole)), before)
                # The way back never depends on storage.
                with self.db.transaction(force_rollback=True):
                    self.assertTrue(self.work("list")["ok"])
                    self.assertTrue(self.work("decide", whole, disposition="hold", reason="notice")["ok"])
                    self.assertTrue(self.work("decide", whole, disposition="reject", reason="negative")["ok"])
                with self.db.transaction(force_rollback=True):
                    self.set_state("paused")
                    self.assertEqual((self.state(whole), self.rows()), (("ready", "paused"), (0, 0, 0, 0)))
                self.allow()
        # Renewed, both go on from where they stopped.
        self.assertEqual(self.append(part, data, 1), {"complete": True})
        self.assertTrue(self.commit(whole)["ok"])
        self.db.execute("update html_admission.storage set free_bytes=reserve_bytes")
        self.assertTrue(self.commit(whole)["ok"])  # a finished commit is a fact

    def test_reserve_for_the_first_vacuum_even_after_a_rollback(self):
        # Simulate 4 MiB of new pages and a gap of only 15 MiB, with no WAL yet.
        self.db.execute("""update html_admission.storage set free_bytes=reserve_bytes+15*1048576,
             database_bytes=pg_database_size(current_database())-4*1048576, wal_position=pg_current_wal_insert_lsn()""")
        self.assertEqual(self.work("status")["storage"]["fault"], "headroom_low")
        self.full("headroom_low", self.html)
        self.assertEqual(self.rows(), (0, 0, 0, 0))

    def test_report_when_only_the_smallest_new_files_fit(self):
        self.allow(files=2, file_mib=4, total_mib=8)
        self.db.execute("update html_admission.storage set free_bytes=reserve_bytes+16*1048576")
        status = self.work("status")
        self.assertTrue(status["storage_ok"])
        self.assertEqual(status["storage"]["new_file_fault"], "headroom_low")
        self.assertEqual(self.html()["reason"], "html_pending")

    def test_refused_arrivals_leave_no_slot_and_have_bounded_probe_cost(self):
        self.allow(files=1, file_mib=4, total_mib=4)
        self.db.execute("update html_admission.storage set free_bytes=reserve_bytes")
        measure = "select pg_database_size(current_database()), pg_current_wal_insert_lsn() - '0/0'::pg_lsn"
        # A rolled-back insert would still advance the sequence.
        seq = "select last_value, is_called from public.source_arrival_holds_id_seq"
        before = self.db.execute(seq).fetchone()
        start = self.db.execute(measure).fetchone()
        for i in range(20):
            self.full("headroom_low", self.html, school=f"school-{i}")
        delta = [int(b - a) for a, b in zip(start, self.db.execute(measure).fetchone())]
        self.assertEqual(before, self.db.execute(seq).fetchone())
        print(f"20 refused arrivals: {delta[0]} database and {delta[1]} WAL bytes")
        self.assertLess(sum(delta), 2 * MIB)
        self.assertEqual(self.kept()[0], 0)
        self.assertEqual(self.rows(), (0, 0, 0, 0))

    def test_growth_by_anything_else_uses_up_the_lease(self):
        writes = {"tables": """create table other as select repeat(md5(i::text),30) as x
                               from generate_series(1,90000) i""",
                  "log": "select pg_logical_emit_message(false,'x',repeat('x',1048576)) from generate_series(1,80)"}
        for name, sql in writes.items():
            with self.subTest(name):
                self.allow(files=1, file_mib=1, total_mib=1, free=GIB + 70 * MIB)
                self.assertTrue(self.work("status")["storage_ok"])
                self.db.execute(sql)
                self.assertEqual(self.work("status")["storage"]["fault"], "headroom_low")
                self.full("headroom_low", self.html)

    def test_unfinished_uploads_keep_their_room_and_stop_no_other_file(self):
        done, big = self.approved(OTHER, school="done"), b"a" * 8 * MIB
        key = self.html(big)["html_upload_id"]
        self.append(key, big)
        # Still to come: 31 chunks and one file. Even with nothing new allowed, that and the margin must be there.
        # Renewing must still cover vacuum on the pages from the earlier lease.
        pages, = self.db.execute("select pg_total_relation_size('html_admission.chunk')").fetchone()
        self.assertGreater(pages, 0)
        need = 1 + 31 + 64
        for files, total, extra in ((0, 0, 0), (3, 9, 1 + 4)):
            limits = dict(files=files, file_mib=8 * (files > 0), total_mib=total)
            self.configure(**limits)
            self.start()
            short = GIB + (need + extra) * MIB + pages - 1 - 4 * len(OTHER) * (files > 0)
            self.assertEqual(self.finish(self.reading(short)), {"ok": False, "code": "storage"})
            self.allow(**limits, free=GIB + (need + extra) * MIB + pages + MIB // 4)  # what a measurement itself may log
        self.db.execute("select pg_logical_emit_message(false,'x',repeat('x',1048576)) from generate_series(1,72)")
        self.full("headroom_low", self.html, school="new")
        self.full("headroom_low", self.append, key, big, 1)
        self.db.execute("update html_admission.candidate set first_seen_at=now()-interval '3 hours' where id=%s", (key,))
        status = self.work("status")
        self.assertEqual((status["storage_ok"], status["stalled_count"], status["storage"]["new_file_fault"]),
                         (True, 1, "headroom_low"))
        self.assertTrue(self.authorize(done)["ok"])
        self.assertTrue(self.commit(done, OTHER)["ok"])
        # With intake closed, what was begun can still finish. Only the missing chunks are written.
        self.allow(files=0, file_mib=0, total_mib=0)
        for index in range(32):
            self.assertEqual(self.append(key, big, index), {"complete": index == 31})
        self.assertEqual(self.work("status")["stalled_count"], 0)

    def test_the_owner_must_give_sound_limits_and_one_exact_disk(self):
        before = self.db.execute("select * from html_admission.storage").fetchone()
        for flaw in (dict(files=65), dict(files=-1), dict(files=None), dict(file_mib=51), dict(total_mib=65),
                     dict(reserve=GIB - 1), dict(reserve=None), dict(size=GIB), dict(size=None), dict(mount=None),
                     dict(mount=""), dict(mount="data"), dict(mount="/da ta"), dict(mount="/data\n"), dict(device=None),
                     dict(device=""), dict(device="/dev/a b")):
            with self.subTest(flaw), self.assertRaises(psycopg.Error):
                self.configure(**flaw)
        self.assertEqual(self.db.execute("select * from html_admission.storage").fetchone(), before)

    def test_only_a_measurement_opens_storage_and_the_next_one_closes_it(self):
        limits = "select files,file_bytes,total_bytes,reserve_bytes,mountpoint,device,size_bytes from html_admission.storage"
        self.configure()
        self.full("no_lease", self.html)
        self.assertEqual(self.start(), dict(ok=True, mountpoint="/data", device="/dev/fiction", size=TIB))
        self.full("no_lease", self.html)
        kept, logged, reading = self.db.execute(limits).fetchone(), self.kept()[2], self.reading()
        self.assertEqual(self.finish(reading), {"ok": True})
        ends, = self.db.execute("select extract(epoch from expires_at)::bigint from html_admission.storage").fetchone()
        self.assertEqual(ends, reading["observed"] + 1200)
        key = self.ready()
        # The next one ends the lease at once. If nothing comes of it, nothing is left.
        self.start()
        self.full("no_lease", self.html, OTHER)
        self.refused(self.bind(key), "storage")
        self.assertEqual((self.db.execute(limits).fetchone(), self.kept()[2]), (kept, logged))
        self.db.execute("delete from html_admission.storage; insert into html_admission.storage default values")
        for reply in (self.start(), self.finish(self.reading())):
            self.assertEqual(reply, {"ok": False, "code": "meter_refused"})

    def test_a_reading_must_be_new_fresh_and_of_that_disk(self):
        self.configure()  # which also forgets the last reading, so each flaw below is the only one
        now = int(time.time())
        self.db.execute("update html_admission.meter_mark set at=now()-interval '10 minutes'")
        flaws = [dict(size=TIB - 1), dict(size=str(TIB)), dict(size=None), dict(free=TIB + 1), dict(free=-1),
                 dict(free=1.5 * GIB + 0.5), dict(free=str(GIB)), dict(free=None), dict(free=True), dict(free=10**30),
                 dict(observed=now + 60), dict(observed=now - 182), dict(observed=0), dict(observed=str(now)),
                 dict(observed=now + 0.5), dict(observed=None), dict(observed=now * 1000), dict(reserve=0),
                 dict(files=64)]
        for flaw in [self.reading(**f) for f in flaws] + [{}, None, [], [1, 2, 3], "x", 7] + [
                {k: v for k, v in self.reading().items() if k != name} for name in ("free", "size", "observed")]:
            with self.subTest(flaw):
                self.start()
                self.assertEqual(self.finish(flaw), {"ok": False, "code": "meter_refused"})
                self.assertEqual(self.work("status")["storage"]["fault"], "no_lease")
        # An older reading is good until a newer one has been used, and none is good twice.
        for age, good in ((170, True), (170, False), (171, False), (100, True), (120, False), (0, True)):
            with self.subTest(age=age):
                self.start()
                self.assertEqual(self.finish(self.reading(observed=now - age))["ok"], good)

    def test_growth_counts_from_before_the_reading(self):
        def write():
            self.db.execute("select pg_logical_emit_message(false,'x',repeat('x',1048576)) from generate_series(1,30)")

        limits, tight = dict(files=1, file_mib=1, total_mib=1), GIB + (1 + 4 + 64 + 20) * MIB
        self.allow(**limits, free=tight)
        self.configure(**limits)
        self.start()
        write()
        # Written after the measurement began, so perhaps after the disk was read.
        self.assertEqual(self.finish(self.reading(tight)), {"ok": False, "code": "storage"})
        self.allow(**limits, free=tight)
        # A reading older than this measurement is counted from an earlier one, and without that it is refused.
        self.configure(**limits)
        self.db.execute("""delete from html_admission.meter_mark;
            insert into html_admission.meter_mark select now()-interval '15 minutes', database_bytes, wal_position-1048576*30,
              server_started_at from (select pg_database_size(current_database()) database_bytes,
              pg_current_wal_insert_lsn() wal_position, pg_postmaster_start_time() server_started_at) x""")
        self.start()
        self.assertEqual(self.finish(self.reading(tight, age=60)), {"ok": False, "code": "storage"})
        self.configure(**limits)
        self.db.execute("delete from html_admission.meter_mark")
        self.start()
        self.assertEqual(self.finish(self.reading(age=60)), {"ok": False, "code": "meter_refused"})
        # Only what a reading may still need is kept.
        self.db.execute("""insert into html_admission.meter_mark select now()-i*interval '15 minutes',1,'0/1',now()
                           from generate_series(1,9) i""")
        self.start()
        self.assertEqual(self.db.execute("select count(*) from html_admission.meter_mark").fetchone(), (3,))

    def test_measuring_never_gives_back_a_place_or_a_byte(self):
        limits = dict(files=3, file_mib=4, total_mib=5)
        self.allow(**limits)
        filed, rejected = self.approved(b"a" * 2 * MIB, school="one"), self.ready(b"b" * 2 * MIB, school="two")
        self.authorize(filed)
        self.assertTrue(self.commit(filed, b"a" * 2 * MIB)["ok"])
        self.work("decide", rejected, disposition="reject", reason="negative")
        for _ in range(2):
            self.allow(**limits)
            self.full("space_full", self.html, b"c" * (MIB + 1), school="three")
            self.assertEqual(self.work("status")["retained_bytes"], 4 * MIB)
        self.ready(school="three")
        self.allow(**limits)
        self.full("files_full", self.html, OTHER, school="four")
        # Limits for many small files: the bytes run out before the places do.
        self.allow(files=64, file_mib=4, total_mib=32)
        for n in range(6):
            self.assertEqual(self.html(b"%d" % n, school=f"s{n}", chunks=16)["reason"], "html_pending")
        self.full("space_full", self.html, b"x", school="last", chunks=16)
        self.full("file_too_large", self.html, b"x", school="last", chunks=17)

    def test_a_measurement_waits_for_an_arrival_in_progress(self):
        with psycopg.connect(self.db.info.dsn) as writer, ThreadPoolExecutor(1) as pool, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as meter:
            self.html(db=writer)
            starting = pool.submit(self.start, meter)
            time.sleep(0.3)
            self.assertFalse(starting.done())
            writer.commit()
            self.assertTrue(starting.result(10)["ok"])
        self.assertEqual(self.kept()[0], 1)
        self.full("no_lease", self.html, OTHER, school="other")

    def test_an_original_takes_no_more_disk_than_is_set_aside(self):
        # Incompressible, with the largest details, from arrival to filing, then the vacuum that logs each page again.
        # Table, index and write-ahead log are all counted, and a checkpoint before each step makes that dearest.
        measure = "select pg_database_size(current_database()), pg_current_wal_insert_lsn() - '0/0'::pg_lsn"
        for files, size in ((2, 4), (1, 50)):
            with self.subTest(size):
                start = self.db.execute(measure).fetchone()
                for n in range(files):
                    data = b"".join(hashlib.sha256(b"%d %d %d" % (size, n, i)).digest() for i in range(size * MIB // 32))
                    place = dict(school=f"s{size}-{n}", notes={"x": "".join(sha(b"%d" % i) for i in range(60))})
                    self.db.execute("checkpoint")
                    key = self.ready(data, **place)
                    for step in (self.bind, self.approve, self.authorize, lambda k: self.commit(k, data)):
                        self.db.execute("checkpoint")
                        self.assertTrue(step(key)["ok"])
                self.db.execute("checkpoint")
                self.db.execute("vacuum")
                used = sum(b - a for a, b in zip(start, self.db.execute(measure).fetchone()))
                cost, = self.db.execute("select html_admission.disk_cost(%s,%s)", (files, files * size * MIB)).fetchone()
                print(f"{files} x {size} MiB: {float(used) / MIB:.1f} MiB of disk, {cost / MIB:.0f} set aside")
                self.assertLess(used, cost)

    def test_simultaneous_files_cannot_pass_the_limits_together(self):
        def attempt(call, *args, **kwargs):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                try:
                    return call(*args, db=db, **kwargs)
                except psycopg.errors.ConfigurationLimitExceeded:
                    return None

        self.allow(files=3, file_mib=1, total_mib=2)
        files = {f"s{i}": bytes([65 + i]) * MIB for i in range(8)}
        with ThreadPoolExecutor(8) as pool:
            replies = list(pool.map(lambda school: attempt(self.html, files[school], school=school), files))
            keys = [(r["html_upload_id"], files[school]) for r, school in zip(replies, files) if r]
            self.assertEqual((len(keys), self.kept()[0]), (2, 2))
            self.assertTrue(all(pool.map(lambda k: attempt(self.append, *k), keys)))
        self.assertEqual(self.work("status")["retained_bytes"], 2 * MIB)

    def test_a_storage_change_waits_for_a_write_in_progress(self):
        with psycopg.connect(self.db.info.dsn) as writer, ThreadPoolExecutor(1) as pool, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as owner:
            self.html(db=writer)
            closing = pool.submit(self.allow, files=1, db=owner)
            time.sleep(0.3)
            self.assertFalse(closing.done())
            writer.commit()
            closing.result(10)
        self.full("files_full", self.html, OTHER, school="other")

    def test_a_failed_write_leaves_the_upload_as_it_was(self):
        data = PAGE + b"x" * CHUNK
        key = self.html(data)["html_upload_id"]
        self.db.execute("alter table html_admission.chunk add constraint broken check(chunk_index<>1)")
        self.append(key, data, 0)
        with self.assertRaises(psycopg.errors.CheckViolation):
            self.append(key, data, 1)
        self.assertEqual((self.kept()[:2], self.state(key)[0]), ((1, 1), "receiving"))
        self.db.execute("alter table html_admission.chunk drop constraint broken")
        self.assertEqual(self.append(key, data, 1), {"complete": True})

    def test_wrong_bytes_are_never_replaced_and_stop_no_other_file(self):
        data, wrong = PAGE + b"x" * CHUNK, PAGE + b"y" * CHUNK
        key = self.html(data)["html_upload_id"]
        for _ in range(2):
            for index in range(2):
                self.assertEqual(self.append(key, wrong, index), {"complete": False})
        rows = "select array_agg((xmin,ctid,chunk_index)::text order by chunk_index) from html_admission.chunk"
        before = self.db.execute(rows).fetchone()
        for _ in range(3):
            self.assertFalse(self.html(data)["new"])
            for index in range(2):
                with self.assertRaises(psycopg.errors.InvalidParameterValue):
                    self.append(key, data, index)
        self.assertEqual((self.db.execute(rows).fetchone(), self.state(key)), (before, ("receiving", "digest_mismatch")))
        self.db.execute("update html_admission.candidate set first_seen_at=now()-interval '3 hours'")
        status = self.work("status")
        self.assertEqual((status["stalled_count"], status["retained_bytes"], status["storage_ok"]), (1, 2 * CHUNK, True))
        self.assertEqual(self.work("list", state="receiving")["items"][0]["outcome"], "digest_mismatch")
        self.refused(self.work("decide", key, disposition="reject", reason="negative"), "wrong_state")
        other = self.approved(OTHER, school="other")
        self.assertTrue(self.authorize(other)["ok"])
        self.assertTrue(self.commit(other, OTHER)["ok"])

    def test_repeats_write_nothing(self):
        def rows():
            return self.db.execute("""select array_agg((xmin,ctid)::text) from html_admission.candidate
                union all select array_agg((xmin,ctid)::text order by id) from html_admission.log""").fetchall()

        key = self.approved()
        before = rows()
        for _ in range(3):
            self.html()
            self.append(key)
            self.approve(key)
        self.assertEqual(rows(), before)
        self.work("decide", key, disposition="hold", reason="notice")
        logged = self.kept()[2]
        for _ in range(3):
            self.work("decide", key, disposition="hold", reason="notice")
        self.assertEqual(self.kept()[2], logged)
        # Half a day later a visit is worth noting, once.
        self.db.execute("update html_admission.candidate set last_seen_at=now()-interval '13 hours'")
        self.html()
        before = rows()
        self.html()
        self.assertEqual(rows(), before)

    def test_an_immediate_second_arrival_gets_the_same_answer(self):
        # It has nothing to write, and that must not lose the file it found.
        first = self.html()
        self.assertEqual(self.html(), {**first, "new": False})
        self.append(first["html_upload_id"])
        self.assertEqual(self.html(), {**first, "new": False})

    def test_an_older_version_that_comes_back_is_the_newest_again(self):
        old, new = self.ready(), self.ready(OTHER)
        self.refused(self.bind(old), "competing_candidate")
        self.html()
        self.assertTrue(self.bind(old)["ok"])
        self.refused(self.bind(new), "competing_candidate")

    def test_oversized_details_are_refused_before_they_reach_the_disk(self):
        # Random text, so compression cannot hide the write. A row that is rolled back would still show here.
        huge = {"x": "".join(sha(i.to_bytes(4)) for i in range(8 * MIB // 64))}
        measure = "select pg_database_size(current_database()), pg_current_wal_insert_lsn() - '0/0'::pg_lsn"

        def cost(call):
            start = self.db.execute(measure).fetchone()
            call()
            return sum(b - a for a, b in zip(start, self.db.execute(measure).fetchone()))

        def refused(**place):
            with self.assertRaisesRegex(psycopg.errors.ProgramLimitExceeded, "too large"):
                self.html(**place)

        broken = self.package(kind="other")
        broken["notes"].update(huge)
        for stored in (False, True):
            self.assertLess(cost(lambda: refused(notes=huge, stored=stored)), MIB)
            self.assertLess(cost(lambda: self.assertEqual(self.html(stored=stored, **broken)["reason"],
                                                          "html_package_invalid")), MIB)
        self.assertLess(cost(lambda: refused(url="https://example.edu/" + huge["x"])), MIB)
        refused(notes={"x": "y" * 4096})
        self.assertEqual((self.kept()[0], self.rows()), (0, (0, 0, 0, 0)))
        self.assertEqual(self.html(notes={"x": "y" * 3900})["reason"], "html_pending")
        # A file already kept is still recognised, and what its first delivery said stands.
        self.assertFalse(self.html(notes=huge)["new"])

        # A genuine package is filed with all its notes, and so is the evidence of a conflict with a filed document.
        good = self.package()
        good["notes"].update(huge)
        self.assertEqual(self.html(year="2023-24", **self.moved(good, "2023-24"))["action"], "fresh")
        self.assertEqual(self.html(year="2023-24", stored=True, **self.moved(good, "2023-24"))["action"], "inserted")
        self.assertEqual(self.db.execute("select notes->>'x' from cds_artifacts where kind='source'").fetchone()[0],
                         huge["x"])
        for new in (True, False):
            late = self.html(OTHER, year="2023-24", notes=huge)
            self.assertEqual((late["reason"], late["new"]), ("different_bytes", new))
        self.assertEqual(self.db.execute("""select notes->>'x', bytes_stored from source_arrival_holds
            where reason='different_bytes'""").fetchall(), [(huge["x"], False)])

    def moved(self, package, year):
        return json.loads(json.dumps({k: v for k, v in package.items() if k != "data"}).replace("2025-26", year)) | {
            "data": package["data"]}

    def test_the_log_of_a_file_is_limited(self):
        key = self.approved()
        self.db.execute("""insert into html_admission.log(candidate_id,action)
                           select %s,'x' from generate_series(1,200)""", (key,))
        for step in (self.bind, self.approve, self.authorize):
            self.assertIn(self.refused(step(key), "wrong_state" if step == self.bind else "log_full")["state"], "approved")
        # Stopping still works, and then adds nothing more.
        self.assertTrue(self.work("decide", key, disposition="hold", reason="a")["ok"])
        self.refused(self.bind(key), "log_full")
        logged = self.kept()[2]
        for reason in "bcbc":
            self.assertTrue(self.work("decide", key, disposition="hold", reason=reason)["ok"])
        self.assertEqual((self.kept()[2], self.state(key)), (logged, ("held", "c")))
        # The switch too: always off, but not on again without end.
        self.db.execute("insert into html_admission.log(action) select 'x' from generate_series(1,1000)")
        self.set_state("paused")
        with self.assertRaisesRegex(psycopg.errors.RaiseException, "log is full"):
            self.set_state("active")
        self.allow()  # an unchanged allowance can always be renewed
        with self.assertRaisesRegex(psycopg.errors.RaiseException, "log is full"):
            self.allow(files=1)

    def test_simultaneous_arrivals_and_chunks_make_one_original(self):
        data = PAGE + b"x" * (3 * CHUNK)

        def deliver(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                reply = self.html(data, db=db)
                for index in range(4):
                    done = self.append(reply["html_upload_id"], data, index, db=db)
                return reply["html_upload_id"], reply["new"], done["complete"]

        with ThreadPoolExecutor(6) as pool:
            results = list(pool.map(deliver, range(12)))
        self.assertEqual(len({r[0] for r in results}), 1)
        self.assertEqual([sum(r[1] for r in results), sum(r[2] for r in results)], [1, 12])
        self.assertEqual(self.state(results[0][0])[0], "ready")

    def test_an_approved_file_is_filed_once_and_never_queued(self):
        # Watch every committed or uncommitted event, and what is visible when the transaction ends.
        self.db.execute("""
            create table seen(status text);
            create function watch() returns trigger language plpgsql as $$ begin
              insert into public.seen select extraction_status from public.cds_documents where id=new.id; return null; end $$;
            create constraint trigger watch after insert on cds_documents deferrable initially deferred
              for each row execute function watch()""")
        key = self.approved()
        ready = self.authorize(key)
        path = f"example/2025-26/{sha(PAGE)}.html"
        self.assertEqual(ready, {"ok": True, "state": "authorized", "storage_path": path, "sha256": sha(PAGE),
                                 "byte_count": len(PAGE)})
        self.assertEqual(self.authorize(key), ready)
        self.assertEqual(self.rows(), (0, 0, 0, 1))
        self.refused(self.commit(key, OTHER), "object_mismatch")

        def finish(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                return self.commit(key, db=db)

        with ThreadPoolExecutor(4) as pool:
            replies = list(pool.map(finish, range(8)))
        self.assertEqual({(r["ok"], r["state"], r["storage_path"]) for r in replies}, {(True, "filed", path)})
        self.assertEqual(len({r["document_id"] for r in replies}), 1)
        self.assertEqual(self.rows(), (1, 1, 1, 0))
        self.assertEqual(self.db.execute("select status from seen").fetchall(), [("discovered",)])
        self.assertEqual(self.db.execute("select extraction_status, ipeds_id, source_sha256 from cds_documents")
                         .fetchall(), [("discovered", "100001", sha(PAGE))])
        self.set_state("paused")
        self.assertTrue(self.commit(key)["ok"])
        self.set_state("active")
        self.assertEqual(self.html()["action"], "unchanged")
        self.refused(self.authorize(key), "wrong_state")
        self.assertEqual(self.work("status")["counts"]["filed"], 1)
        self.assertEqual(self.db.execute("select count(*) from html_admission.chunk").fetchone(), (1,))

    def test_an_interrupted_commit_changes_nothing_and_can_repeat(self):
        key = self.approved()
        self.authorize(key)
        self.db.execute("alter table cds_publish_events add constraint interrupted check(false)")
        with self.assertRaises(psycopg.errors.CheckViolation) as caught:
            self.commit(key)
        self.assertNotIn("example", str(caught.exception))
        self.assertEqual((self.rows(), self.state(key)[0]), ((0, 0, 0, 1), "authorized"))
        self.db.execute("alter table cds_publish_events drop constraint interrupted")
        self.assertTrue(self.commit(key)["ok"])

    def test_no_step_can_be_skipped(self):
        key = self.html()["html_upload_id"]
        self.refused(self.work("bytes", key, index=0), "wrong_state")
        self.append(key)
        self.refused(self.authorize(key), "wrong_state")
        self.refused(self.commit(key), "wrong_state")
        self.refused(self.approve(key), "request_conflict")
        self.bind(key)
        self.refused(self.approve(key, "2"), "request_conflict")
        for flaw in (dict(rights_clear=False), dict(notice_clear=None), dict(hold_clear="true"),
                     dict(evidence_sha256=None), dict(request_key=None), dict(evidence_sha256="E" * 64),
                     dict(reason=None), dict(reason="Two words"), dict(disposition=None), dict(extra=1)):
            with self.assertRaises(psycopg.Error, msg=flaw):
                self.approve(key, **flaw)
        missing = dict(request_key="1" * 64, disposition="approve", reason="matched", evidence_sha256="e" * 64,
                       rights_clear=True, notice_clear=True, hold_clear=True)
        for name in missing:
            with self.assertRaises(psycopg.Error, msg=name):
                self.work("decide", key, **{k: v for k, v in missing.items() if k != name})
        for action, payload in (("bind", dict(request_key="1" * 64)), ("bind", dict(expires_at=1)),
                                ("bind", dict(request_key="1" * 64, expires_at=None)),
                                ("bind", dict(request_key="1" * 64, expires_at="9")), ("authorize", {}),
                                ("authorize", dict(request_key=None)), ("commit", dict(request_key="1" * 64)),
                                ("commit", dict(request_key="1" * 64, stored_sha256=None)), ("bytes", {}),
                                ("bytes", dict(index=None)), ("bytes", dict(index=1)), ("activate", {}),
                                ("purge", {}), (None, {})):
            with self.assertRaises(psycopg.Error, msg=(action, payload)):
                self.work(action, key, **payload)
        for payload in (dict(limit=0), dict(limit=None), dict(limit=101), dict(state="other"), dict(state=None),
                        dict(after=key)):
            with self.assertRaises(psycopg.Error, msg=payload):
                self.work("list", **payload)
        with self.assertRaises(psycopg.Error):
            self.db.execute("select html_admission.html_admission_work('status',null,null)")
        self.assertEqual(self.state(key)[0], "ready")
        self.refused(self.work("bytes", "00000000-0000-0000-0000-000000000000", index=0), "not_found")

    def test_a_request_expires_everywhere(self):
        key = self.ready()
        for life in (-5, 3700):
            self.refused(self.bind(key, life=life), "request_expired")
        first = self.bind(key)
        self.assertEqual(self.work("bind", key, request_key=self.request(key), expires_at=first["expires_at"]), first)
        self.refused(self.bind(key, "2"), "request_conflict")
        self.expire(key)
        self.refused(self.approve(key), "request_expired")
        # The binding a restart needs is listed, and an earlier one is kept when a fresh one replaces it.
        self.db.execute("update html_admission.candidate set due_at=now()")
        self.assertEqual(self.work("list")["items"][0]["request_key"], self.request(key))
        self.assertTrue(self.bind(key, "2")["ok"])
        self.assertEqual([k for k, in self.db.execute("""select detail->>'request_key' from html_admission.log
            where action='bind' order by id""")], [self.request(key), self.request(key, "2")])
        self.expire(key)
        self.bind(key)
        self.approve(key)
        self.expire(key)
        self.refused(self.authorize(key), "request_expired")
        self.assertEqual(self.state(key), ("ready", "request_expired"))
        self.bind(key)
        self.approve(key)
        self.authorize(key)
        self.expire(key)
        late = self.refused(self.commit(key), "request_expired")
        self.assertEqual(late["cleanup_path"], f"example/2025-26/{sha(PAGE)}.html")
        self.assertEqual((self.rows(), self.work("status")["cleanup_count"]), ((0, 0, 0, 0), 1))
        # A fresh request and approval can still finish it, which settles the object too.
        self.bind(key)
        self.approve(key)
        self.authorize(key)
        self.assertTrue(self.commit(key)["ok"])
        self.assertEqual(self.work("status")["cleanup_count"], 0)

    def test_restricted_bytes_cannot_be_read_or_reused(self):
        cases = {
            "known_digest": """insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
                               values ('other','Other','2020-21','withdrawn',%s)""",
            "taken_down": """insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
                             values ('example','Example','2020-21','withdrawn',%s)""",
            "different_bytes": """insert into cds_documents(school_id,school_name,cds_year,participation_status,
                                  source_sha256) values ('example','Example','2025-26','published',%s)""",
        }
        for reason, sql in cases.items():
            for stage in ("ready", "authorized"):
                with self.subTest((reason, stage)), self.db.transaction(force_rollback=True):
                    key = self.approved()
                    if stage == "authorized":
                        self.assertTrue(self.authorize(key)["ok"])
                    self.db.execute(sql, (sha(OTHER if reason == "different_bytes" else PAGE),))
                    if reason == "different_bytes":
                        self.db.execute("""insert into cds_artifacts(document_id,kind,producer,producer_version,
                            storage_path,sha256) select id,'source','x','1','x',source_sha256 from cds_documents""")
                    before = self.rows()[:3]
                    reply = self.refused(self.commit(key) if stage == "authorized" else self.work("bytes", key, index=0),
                                         "not_fileable", reason)
                    self.assertEqual(reply["cleanup_path"] is not None, stage == "authorized")
                    self.assertEqual((self.rows()[:3], self.state(key)), (before, ("held", reason)))
                    self.refused(self.work("bytes", key, index=0), "not_fileable")
                    self.refused(self.bind(key), "not_fileable")
        # Bytes under review elsewhere, even when that hold is newer than the reservation.
        key = self.approved()
        self.authorize(key)
        self.assertEqual(self.html(producer="headless_download", school="other")["reason"], "review_required")
        self.refused(self.commit(key), "restricted")
        self.refused(self.work("bytes", key, index=0), "restricted")
        self.assertEqual(self.html()["reason"], "competing_arrival")
        # Once the hold is lifted it comes round again without a person.
        self.db.execute("delete from source_arrival_holds")
        self.assertEqual(self.work("list")["items"], [])
        due, = self.db.execute("""select due_at between now()+interval '19 hours' and now()+interval '28 hours'
            from html_admission.candidate""").fetchone()
        self.assertTrue(due)
        self.db.execute("update html_admission.candidate set due_at=now()")
        self.assertEqual(self.work("list")["items"][0]["state"], "held")
        self.assertTrue(self.work("bytes", key, index=0)["ok"])
        self.refused(self.approve(key), "request_conflict")
        self.assertTrue(self.bind(key)["ok"])
        self.assertTrue(self.approve(key)["ok"])

    def test_other_files_for_the_same_year_stop_a_filing(self):
        with self.subTest("a reservation held by another format"), self.db.transaction(force_rollback=True):
            key = self.approved()
            self.assertEqual(self.arrive("archiver")["action"], "fresh")
            self.refused(self.authorize(key), "not_fileable", "competing_arrival")
        for school, digit in (("example", "a"), ("other", None)):
            with self.subTest("met after the upload began", school=school), self.db.transaction(force_rollback=True):
                key = self.approved()
                self.assertTrue(self.authorize(key)["ok"])
                late = self.arrive("archiver") if digit else self.html(school=school)
                self.assertEqual(late["reason"], "competing_arrival")
                self.assertIsNotNone(self.refused(self.commit(key), "competing_candidate")["cleanup_path"])
                self.assertEqual(self.rows()[:3], (0, 0, 0))
                self.refused(self.bind(key), "competing_candidate")
                self.db.execute("""update source_arrival_holds set last_seen_at = now() - interval '101 days',
                                first_seen_at = now() - interval '102 days' where reason = 'competing_arrival'""")
                self.refused(self.bind(key), "competing_candidate")
                # The reservation is gone, so the other file can be filed on its next visit.
                if digit:
                    self.assertEqual(self.arrive("archiver")["action"], "fresh")

    def test_rival_html_files_settle_without_a_person(self):
        first = self.ready()
        rivals = {"slot": self.ready(OTHER, url="https://example.edu/other.html"), "bytes": self.ready(year="2024-25")}
        for name, rival in rivals.items():
            with self.subTest(name), self.db.transaction(force_rollback=True):
                self.db.execute("delete from html_admission.chunk where candidate_id<>all(%s::uuid[])", ([first, rival],))
                self.db.execute("delete from html_admission.candidate where id<>all(%s::uuid[])", ([first, rival],))
                self.assertEqual([(i["id"], i["conflicts"]) for i in self.work("list")["items"]], [(first, 0), (rival, 1)])
                # The earlier is judged first. Neither is published while both stand.
                self.refused(self.bind(rival), "competing_candidate")
                self.assertTrue(self.bind(first)["ok"])
                self.approve(first)
                self.refused(self.authorize(first), "competing_candidate")
                self.assertTrue(self.bind(rival)["ok"])
                self.assertTrue(self.work("decide", rival, disposition="reject", reason="negative")["ok"])
                self.refused(self.approve(first), "request_conflict")
                self.assertTrue(self.bind(first)["ok"])
                self.assertTrue(self.approve(first)["ok"])
                self.assertTrue(self.authorize(first)["ok"])
                self.assertTrue(self.commit(first)["ok"])

    def test_the_newest_version_at_an_address_replaces_the_older(self):
        old = self.approved()
        new = self.ready(OTHER)
        self.refused(self.authorize(old), "competing_candidate")
        self.assertTrue(self.bind(new)["ok"])
        self.approve(new)
        self.assertTrue(self.authorize(new)["ok"])
        self.assertTrue(self.commit(new, OTHER)["ok"])
        self.refused(self.work("bytes", old, index=0), "not_fileable")

    def test_one_filing_at_two_addresses_is_filed_once(self):
        keys = [self.approved(), self.approved(url="https://example.edu/copy.html")]
        self.assertTrue(self.authorize(keys[0])["ok"])
        self.refused(self.authorize(keys[1]), "not_fileable", "competing_arrival")
        self.assertTrue(self.commit(keys[0])["ok"])
        self.assertEqual(self.rows()[:3], (1, 1, 1))

    def test_an_abandoned_upload_stops_blocking(self):
        key = self.approved()
        rival = self.html(OTHER, url="https://example.edu/other.html")["html_upload_id"]
        self.refused(self.authorize(key), "competing_candidate")
        self.db.execute("""update html_admission.candidate set last_seen_at=now()-interval '2 days',
            first_seen_at=now()-interval '2 days' where id=%s""", (rival,))
        self.bind(key)
        self.assertTrue(self.approve(key)["ok"])
        self.assertTrue(self.authorize(key)["ok"])
        status = self.work("status")
        # It no longer blocks, but it is still reported, by its age and in the list, until someone settles it.
        self.assertEqual((status["counts"]["receiving"], status["stalled_count"]), (1, 1))
        self.assertLess(status["oldest_receiving_at"], status["activated_at"])
        self.assertEqual([i["id"] for i in self.work("list", state="receiving")["items"]], [rival])

    def test_a_rejection_covers_one_filing_only(self):
        # No request is needed: the first look at a file can already rule it out.
        key = self.ready()
        self.assertEqual(self.work("decide", key, disposition="reject", reason="negative")["state"], "rejected")
        for reply in (self.work("bytes", key, index=0), self.bind(key), self.approve(key)):
            self.refused(reply, "wrong_state")
        self.assertEqual((self.html()["html_upload_id"], self.append(key)), (key, {"complete": True}))
        self.assertEqual(self.state(key), ("rejected", "negative"))
        other = self.approved(year="2024-25")
        self.assertTrue(self.authorize(other)["ok"])
        self.assertTrue(self.commit(other)["ok"])

    def test_pause_retains_and_publishes_nothing(self):
        one, two = self.approved(), self.approved(year="2024-25", data=OTHER, school="other")
        self.authorize(one)
        activated = self.work("status")["activated_at"]
        self.set_state("paused")
        self.assertEqual((self.state(one), self.state(two)), (("ready", "paused"),) * 2)
        self.assertEqual(self.rows(), (0, 0, 0, 0))
        for reply in (self.commit(one), self.authorize(one), self.approve(one), self.bind(one),
                      self.work("bytes", one, index=0)):
            self.refused(reply, "paused")
        self.assertEqual({i["cleanup_path"] is None for i in self.work("list")["items"]}, {True, False})
        late = self.ready(PAGE + b" ", year="2023-24")
        self.assertTrue(self.work("decide", late, disposition="hold", reason="notice")["ok"])
        with psycopg.connect(self.db.info.dsn, autocommit=True) as restarted:
            status = self.work("status", db=restarted)
        self.assertEqual((status["state"], status["activated_at"]), ("paused", activated))
        self.assertEqual((status["counts"]["ready"], status["counts"]["held"], status["cleanup_count"]), (2, 1, 1))
        self.set_state("active")
        self.assertEqual(self.work("status")["activated_at"], activated)
        self.refused(self.authorize(one), "wrong_state")
        # An approval prepared before the pause is late, even though its request has time left.
        self.refused(self.approve(one), "request_conflict")
        self.bind(one)
        self.approve(one)
        self.authorize(one)
        self.assertTrue(self.commit(one)["ok"])

    def test_a_pause_waits_for_a_commit_and_none_follows_it(self):
        one, two = self.approved(), self.approved(OTHER, school="other")
        self.authorize(one)
        self.authorize(two)
        with psycopg.connect(self.db.info.dsn) as worker, ThreadPoolExecutor(2) as pool, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as owner, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as second:
            self.assertTrue(self.commit(one, db=worker)["ok"])
            pausing = pool.submit(self.set_state, "paused", owner)
            time.sleep(0.3)
            self.assertFalse(pausing.done())
            following = pool.submit(self.commit, two, OTHER, second)
            time.sleep(0.2)
            worker.commit()
            pausing.result(10)
            reply = following.result(10)
        # The second commit may have joined before the pause took hold, but it is never half done.
        self.assertEqual(self.rows()[0], 1 + reply["ok"])
        self.assertEqual(self.state(two)[0], "filed" if reply["ok"] else "ready")
        self.refused(self.authorize(one), "paused")

    def test_unfinished_work_does_not_starve_the_rest(self):
        keys = [self.ready(PAGE + bytes([65 + i]), school=f"s{i}") for i in range(5)]
        seen = []
        for size in (2, 2, 1, 0):
            items = self.work("list", limit=2)["items"]
            self.assertEqual(len(items), size)
            for item in items:
                self.work("bytes", item["id"], index=0)  # and then the worker stops
                seen.append(item["id"])
        self.assertEqual(seen, keys)
        self.assertEqual(self.work("status")["due_count"], 0)
        listed, after = [], {}
        for _ in range(3):
            listed += [i["id"] for i in self.work("list", state="ready", limit=2, **after)["items"]]
            after = dict(after=listed[-1])
        self.assertEqual(sorted(listed), sorted(keys))

    def test_damage_and_a_removed_reservation_stop_a_filing(self):
        key = self.approved()
        self.authorize(key)
        self.db.execute("delete from source_arrival_holds")
        self.refused(self.commit(key), "reservation_missing")
        self.bind(key)
        self.approve(key)
        self.authorize(key)
        self.db.execute("update html_admission.chunk set content='x'")
        self.refused(self.commit(key), "corrupt")
        self.assertEqual(self.rows(), (0, 0, 0, 0))

    def test_an_old_snapshot_is_refused(self):
        with psycopg.connect(self.db.info.dsn) as db:
            db.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            with self.assertRaises(psycopg.Error):
                self.work("status", db=db)

    def test_a_pause_also_ends_an_open_request(self):
        key = self.ready()
        bound = self.bind(key)
        self.set_state("paused")
        self.set_state("active")
        self.refused(self.approve(key), "request_conflict")
        # The same request may be bound again, but only by asking.
        self.assertEqual(self.work("bind", key, request_key=self.request(key), expires_at=bound["expires_at"]), bound)
        self.assertTrue(self.approve(key)["ok"])

    def test_a_late_approval_cannot_undo_a_hold(self):
        key = self.approved()
        first = self.db.execute("select decided_at from html_admission.candidate").fetchone()
        self.assertTrue(self.approve(key)["ok"])
        self.assertEqual(self.db.execute("select decided_at from html_admission.candidate").fetchone(), first)
        self.assertTrue(self.work("decide", key, request_key=self.request(key), disposition="hold", reason="notice")["ok"])
        self.refused(self.approve(key), "request_conflict")
        self.assertEqual(self.state(key), ("held", "notice"))

    def named(self, name, data=PAGE):
        return self.db.execute("""select record_source_arrival('example',%s,null,'2025-26',
            'https://example.edu/cds.html',%s,'html','archiver','1',false,p_html_chunks=>%s)""",
                               (name, sha(data), -(-len(data) // CHUNK))).fetchone()[0]

    def test_a_different_school_name_or_id_is_never_merged_or_published(self):
        drifts = {"name": lambda key, data: self.named("Another College", data),
                  "id": lambda key, data: self.append(key, data, ipeds="999999")}
        for kind, drift in drifts.items():
            for stage in ("receiving", "ready", "bound", "approved", "authorized", "held", "rejected"):
                with self.subTest((kind, stage)), self.db.transaction(force_rollback=True):
                    # The first id counts even while the upload is unfinished.
                    data = PAGE * 9000 if stage == "receiving" else PAGE
                    key = self.html(data)["html_upload_id"]
                    self.assertEqual(self.append(key, data)["complete"], stage != "receiving")
                    if stage in ("bound", "approved", "authorized"):
                        self.bind(key)
                    if stage in ("approved", "authorized"):
                        self.approve(key)
                    if stage == "authorized":
                        self.assertTrue(self.authorize(key)["ok"])
                    if stage in ("held", "rejected"):
                        self.work("decide", key, disposition={"held": "hold", "rejected": "reject"}[stage],
                                  reason="unsure")
                    drift(key, data)
                    for index in range(-(-len(data) // CHUNK)):
                        self.append(key, data, index)
                    kept = self.db.execute("select school_name, ipeds_id from html_admission.candidate").fetchall()
                    self.assertEqual(kept, [("Example", "100001")])
                    if stage == "rejected":
                        self.assertEqual(self.state(key), ("rejected", "unsure"))
                        continue
                    self.assertEqual(self.state(key), ("held", "identity_conflict"))
                    self.refused(self.approve(key), "request_conflict")
                    for reply in (self.commit(key), self.authorize(key)):
                        self.refused(reply, "wrong_state")
                    # The first identity coming back does not settle which was right, nor does a later hold.
                    self.named("Example", data)
                    self.append(key, data)
                    self.work("decide", key, disposition="hold", reason="later")
                    self.refused(self.bind(key), "restricted", "identity_conflict")
                    self.refused(self.work("bytes", key, index=0), "restricted", "identity_conflict")
                    self.assertEqual(self.rows(), (0, 0, 0, 0))

    def test_the_flag_alone_stops_every_step(self):
        for step in (self.bind, self.approve, self.authorize, self.commit):
            with self.subTest(step.__name__), self.db.transaction(force_rollback=True):
                key = self.ready()
                for before in (self.bind, self.approve, self.authorize):
                    if before == step:
                        break
                    self.assertTrue(before(key)["ok"])
                self.db.execute("update html_admission.candidate set identity_conflict=true")
                self.refused(step(key), "restricted", "identity_conflict")
                self.assertEqual(self.rows(), (0, 0, 0, 0))

    def test_an_id_first_learned_after_completion_is_a_change(self):
        key = self.html()["html_upload_id"]
        self.append(key, ipeds=None)
        self.append(key, ipeds=None)
        self.assertEqual(self.state(key), ("ready", None))
        self.append(key)
        self.assertEqual(self.state(key), ("held", "identity_conflict"))

    def test_a_request_belongs_to_one_file_for_good(self):
        first, second = self.ready(), self.ready(OTHER, school="other")
        same = dict(request_key="a" * 64, expires_at=int(time.time()) + 3500)
        with psycopg.connect(self.db.info.dsn) as one, ThreadPoolExecutor(1) as pool, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as two:
            self.assertTrue(self.work("bind", first, db=one, **same)["ok"])
            racing = pool.submit(self.work, "bind", second, two, **same)
            time.sleep(0.3)
            self.assertFalse(racing.done())
            one.commit()
            self.refused(racing.result(10), "request_conflict")
        self.assertEqual(self.state(second), ("ready", None))
        self.assertTrue(self.work("bind", first, **same)["ok"])
        # A hold clears it from the first file, but a cancelled request must not pass to the second.
        self.work("decide", first, disposition="hold", reason="notice")
        self.refused(self.work("bind", second, **same), "request_conflict")
        self.assertTrue(self.work("bind", first, **same)["ok"])
        self.assertTrue(self.work("bind", second, request_key="b" * 64, expires_at=same["expires_at"] + 1)["ok"])
        with self.assertRaises(psycopg.errors.UniqueViolation):
            self.db.execute("update html_admission.candidate set request_key=repeat('c',64)")

    def test_a_restriction_arriving_during_a_commit_wins(self):
        key = self.approved()
        self.authorize(key)
        with psycopg.connect(self.db.info.dsn) as other, ThreadPoolExecutor(1) as pool, \
                psycopg.connect(self.db.info.dsn, autocommit=True) as worker:
            self.assertEqual(self.html(producer="headless_download", school="other", db=other)["reason"],
                             "review_required")
            filing = pool.submit(self.commit, key, PAGE, worker)
            time.sleep(0.3)
            self.assertFalse(filing.done())
            other.commit()
            self.refused(filing.result(10), "restricted")
        self.assertEqual(self.rows()[:3], (0, 0, 0))


DENIED = psycopg.errors.InsufficientPrivilege if psycopg else None


class Bridge(Gate):
    """The one way in for the API, called as PostgREST would. The gate's own tests already ran above."""

    def setUp(self):
        super().setUp()
        self.decider = Decider(self.db.execute("select html_admission.issue_key()").fetchone()[0])
        self.api = self.connect("service_role")

    def connect(self, role):
        api = psycopg.connect(self.db.info.dsn, autocommit=True)
        self.addCleanup(api.close)
        api.execute("set session authorization authenticator")
        api.execute("set role " + role)
        return api

    def ask(self, action, key=None, db=None, **payload):
        return bridge(db or self.api, self.decider.sign(action, key, payload), ticket(), action, key, payload)

    def wanted(self, key, data=PAGE):
        return dict(request_key=self.request(key), stored_sha256=sha(data))

    def proof(self):
        return self.db.execute("select tick, ticket from html_admission.proof").fetchone()

    def denied(self, *call, db=None):
        before = self.proof()
        with self.assertRaises(DENIED) as caught:
            bridge(db or self.api, *call)
        said = caught.exception.diag
        self.assertEqual((said.message_primary, said.message_detail, said.message_hint),
                         ("html_admission_bridge denied", None, None))
        self.assertEqual(self.proof(), before)

    def opened(self, key=None, data=PAGE):
        """A signed publish whose first step has run."""
        key = key or self.approved(data)
        signed, pass_ = self.decider.sign("publish", key, self.wanted(key, data)), ticket()
        self.assertTrue(bridge(self.api, signed, pass_, "target", key)["ok"])
        return key, signed, pass_

    def test_only_the_service_role_reaches_the_bridge_and_nothing_else(self):
        names = ("record_source_arrival", "html_admission_append", "html_admission_work", "html_admission_bridge")
        for role in ("anon", "authenticated", "service_role", "authenticator"):
            self.assertEqual({name for name, in self.db.execute("""
                select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                where has_function_privilege(%s,p.oid,'execute')
                  and (n.nspname='html_admission' or p.proname=any(%s))""", (role, list(names)))},
                set(names) - {"html_admission_work"} if role == "service_role" else set())
            self.assertEqual(self.db.execute("""select has_schema_privilege(%s,'html_admission','usage'),
                bool_or(has_table_privilege(%s,c.oid,'select,insert,update,delete,truncate,references,trigger'))
                from pg_class c join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='html_admission' and c.relkind='r'""", (role, role)).fetchone(), (False, False))
        self.assertIsNone(self.db.execute("""select max(a.grantee::regrole::text) from pg_proc p
            join pg_namespace n on n.oid=p.pronamespace, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            where a.grantee<>p.proowner and (n.nspname='html_admission' or p.proname='html_admission_work')""")
            .fetchone()[0])
        # What the owner adds later gets the default grants, but stays out of reach.
        self.db.execute("""create function html_admission.later() returns int language sql as 'select 1';
                           create table html_admission.later(x int)""")
        key = self.ready()
        signed = self.decider.sign("status")
        private = ["select * from html_admission.storage",
                    "select html_admission.set_storage(1,1,1,1073741824,'/a','a',9999999999)",
                    "select html_admission.meter_start()", "select html_admission.meter_finish('{}')",
                    "select * from html_admission.meter_mark", "update html_admission.storage set files=64",
                    "select html_admission.later()", "select * from html_admission.later",
                   "select html_admission.issue_key()", "select html_admission.revoke_key()",
                   "select html_admission.set_state('paused')", "select html_admission.target(null,'','')",
                   "select html_admission.file_arrival('a','a',null,'2025-26','u',repeat('a',64),'html','archiver','1',true)",
                   "update html_admission.control set state='paused'", "delete from html_admission.proof",
                   "select * from html_admission.log"]
        private += [f"select * from html_admission.{t}" for t in ("proof", "chunk", "candidate", "control")]
        private += ["select html_admission.html_admission_work('status')", "select html_admission.html_admission_work('list')",
                    f"select html_admission.html_admission_work('bytes','{key}','{{\"index\":0}}')",
                    f"select html_admission.html_admission_work('decide','{key}','{{\"disposition\":\"reject\",\"reason\":\"no\"}}')",
                    "do $$ begin perform html_admission.html_admission_work('status'); end $$",
                    "create function public.mine() returns jsonb language sql security definer as 'select null::jsonb'",
                    "create function extensions.hmac(text) returns text language sql as 'select null'",
                    "alter function html_admission.html_admission_work(text,uuid,jsonb) security invoker",
                    "grant execute on function html_admission.html_admission_work(text,uuid,jsonb) to service_role",
                    "create or replace function html_admission.html_admission_work(p_action text, p_id uuid default null, "
                    "p_payload jsonb default '{}') returns jsonb language sql as 'select null::jsonb'",
                    "set role postgres"]
        for role in ("service_role", "anon", "authenticated"):
            api = self.connect(role)
            for sql in private:
                with self.assertRaises(psycopg.errors.InsufficientPrivilege, msg=(role, sql)):
                    if sql.startswith("grant"):  # Without any right to pass on, this is only a warning.
                        api.execute(sql)
                        api.execute("select html_admission.html_admission_work('status')")
                    api.execute(sql)
            if role != "service_role":
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    bridge(api, signed, ticket(), "status")
        login = self.connect("service_role")
        login.execute("reset role")
        with self.assertRaises(psycopg.errors.InsufficientPrivilege):
            bridge(login, signed, ticket(), "status")
        self.assertEqual((self.state(key), self.work("status")["state"]), (("ready", None), "active"))
        self.assertEqual(bridge(self.api, signed, ticket(), "status")["counts"]["ready"], 1)

    def test_a_caller_cannot_change_what_the_bridge_looks_up(self):
        self.db.execute("grant temporary on database postgres to service_role")
        self.api.execute("""
            create temp table proof as select true only_row, repeat('0',64)::bytea secret, 0::bigint tick, ''::bytea ticket;
            create function pg_temp.sha256(bytea) returns bytea language sql as $$ select ''::bytea $$;
            create function pg_temp.hmac(bytea,bytea,text) returns bytea language sql as $$ select ''::bytea $$;
            set search_path = pg_temp, public, pg_catalog""")
        self.denied((self.decider.sign("status")[0], "0" * 64), ticket(), "status")
        self.assertTrue(self.ask("status")["ok"])

    def test_nothing_is_accepted_without_a_key(self):
        first = self.decider
        for change in ("select html_admission.revoke_key()", "delete from html_admission.proof"):
            self.db.execute(change)
            with self.assertRaises(DENIED):
                self.ask("status")
            for key in ("", "0" * 64):  # An empty or zero key must not stand in for a missing one.
                self.decider = Decider(key)
                with self.assertRaises(DENIED):
                    self.ask("status")
            self.decider = first
        with self.assertRaises(psycopg.errors.RaiseException):
            self.db.execute("select html_admission.issue_key()")

    def test_a_new_key_replaces_the_old_one_at_once(self):
        key, signed, pass_ = self.opened()
        old, tick = self.decider, self.proof()[0]
        self.decider = Decider(self.db.execute("select html_admission.issue_key()").fetchone()[0])
        self.assertRegex(self.decider.key, "^[0-9a-f]{64}$")
        self.assertNotEqual(self.decider.key, old.key)
        self.denied(signed, pass_, "bytes", key, dict(index=0))
        self.denied(old.sign("status"), ticket(), "status")
        self.assertEqual(self.proof(), (tick, None))  # A tick used under the old key stays used.
        self.assertTrue(self.ask("status")["ok"])
        self.db.execute("select html_admission.revoke_key()")
        self.denied(self.decider.sign("status"), ticket(), "status")
        self.assertEqual(self.db.execute("""select action, candidate_id, detail from html_admission.log
            where action like 'key%' order by id""").fetchall(),
            [(a, None, {}) for a in ("key_issued", "key_issued", "key_revoked")])

    def test_no_key_proof_or_body_is_written_down(self):
        key, signed, pass_ = self.opened()
        self.denied((signed[0], "f" * 64), pass_, "bytes", key, dict(index=0))
        self.denied(self.decider.seal(signed[0].replace("{", "[")), pass_, "bytes", key, dict(index=0))
        with self.assertRaises(psycopg.errors.InvalidParameterValue) as caught:
            self.ask("bytes", key, index="private words")
        self.assertEqual((caught.exception.diag.message_primary, caught.exception.diag.message_detail),
                         ("html_admission_bridge failed", None))
        ledger = str(self.db.execute("select action, detail from html_admission.log").fetchall())
        with open(self.db.info.host + "/log") as server:
            kept = server.read()
        self.assertIn("html_admission_bridge denied", kept)
        for secret in (self.decider.key, signed[1], pass_, self.request(key), "private words", "p_payload\""):
            self.assertNotIn(secret, kept)
        for secret in (self.decider.key, signed[1], pass_):
            self.assertNotIn(secret, ledger)

    def test_invalid_proof_does_not_queue_for_the_publisher_lock(self):
        self.assertIsNone(self.db.execute("select to_regprocedure('public.html_admission_work(text,uuid,jsonb)')").fetchone()[0])
        with self.db.transaction():
            self.db.execute("select 1 from html_admission.proof for update")
            self.api.execute("set statement_timeout = '2s'")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                bridge(self.api, ("{}", "0" * 64), ticket(), "status")

    def test_a_flawed_proof_or_body_is_denied(self):
        good = dict(p_action="status", p_id=None, p_payload={}, p_tick=0)
        now = time.time_ns() // 1000

        def body(**changes):
            return json.dumps({**good, "p_tick": self.decider.tick(), **changes}) + "\n"

        def text(value):
            return self.decider.seal(body().replace("{}", value))

        self.assertTrue(bridge(self.api, self.decider.seal(body()), ticket(), "status")["ok"])
        fine = self.decider.seal(body())
        cases = {
            "another key": Decider("ab" * 32).seal(fine[0]),
            "another domain": self.decider.seal(fine[0], DOMAIN.replace(b"v1", b"v2")),
            "no domain": self.decider.seal(fine[0], b""),
            "one byte more": (fine[0] + " ", fine[1]), "one byte less": (fine[0][:-1], fine[1]),
            "upper case": (fine[0], fine[1].upper()), "short": (fine[0], fine[1][:-2]),
            "line end": (fine[0], fine[1] + "\n"), "empty proof": (fine[0], ""), "no proof": (fine[0], None),
            "no body": (None, fine[1]), "empty body": self.decider.seal(""), "not json": self.decider.seal("status\n"),
            "not an object": self.decider.seal("[1,2,3,4]\n"), "a scalar": self.decider.seal("null\n"),
            "too long": self.decider.seal(body() + " " * 4096),
            "extra field": self.decider.seal(body(extra=1)),
            "repeated field": self.decider.seal(body().replace('"p_id"', '"p_action": "status", "p_id"')),
            "payload null": text("null"), "payload list": text("[]"), "payload text": text('"{}"'),
            "id text": self.decider.seal(body(p_id="")), "id number": self.decider.seal(body(p_id=0)),
            **{f"without {name}": self.decider.seal(json.dumps(
                {k: v for k, v in {**good, "p_tick": self.decider.tick()}.items() if k != name})) for name in good},
            **{f"tick {tick!r}": self.decider.seal(body(p_tick=tick)) for tick in (
                None, True, "", str(now + 10**6), now + 10**6 + 0.5, 0, -now, now // 1000, now * 1000,
                now - 61 * 10**6, now + 70 * 10**6)}}
        for name, signed in cases.items():
            with self.subTest(name):
                self.denied(signed, ticket(), "status")
        for value in ("null", "[]", '"{}"'):  # Even when the call says the same.
            with self.subTest(payload=value), self.assertRaises(DENIED):
                self.api.execute("select html_admission_bridge(%s,%s,%s,'status',null,%s)", (*text(value), ticket(), value))
        for pass_ in (None, "", "0" * 63, "A" * 64, "0" * 64 + "\n"):
            with self.subTest(ticket=pass_):
                self.denied(fine, pass_, "status")
        with psycopg.connect(self.db.info.dsn) as db:
            db.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            self.denied(fine, ticket(), "status", db=db)
        self.assertTrue(bridge(self.api, fine, ticket(), "status")["ok"])

    def test_a_call_must_be_what_was_signed(self):
        key, other = self.ready(), self.ready(OTHER, school="other")
        reject = dict(disposition="reject", reason="negative")
        proof = self.decider.sign("decide", key, reject)
        for call in (("decide", other, reject), ("decide", None, reject), ("decide", key, {}),
                     ("decide", key, dict(reject, reason="other")), ("bytes", key, reject), (None, key, reject),
                     ("authorize", key, reject), ("target", key, {}), ("DECIDE", key, reject)):
            with self.subTest(call):
                self.denied(proof, ticket(), *call)
        with self.assertRaises(DENIED):
            self.api.execute("select html_admission_bridge(%s,%s,%s,'decide',%s,null)", (*proof, ticket(), key))
        # Steps that belong inside a publish cannot be signed for on their own, and neither can anything unknown.
        wanted = self.wanted(key)
        for action, payload in (("authorize", dict(request_key=wanted["request_key"])), ("commit", wanted),
                                ("target", {}), ("activate", {}), ("", {})):
            with self.subTest(action):
                self.denied(self.decider.sign(action, key, payload), ticket(), action, key, payload)
            self.denied(self.decider.sign(action, key, wanted), ticket(), "target", key)
        self.denied(self.decider.sign("publish", key, wanted), ticket(), "publish", key, wanted)
        self.assertEqual((self.state(key), self.state(other)), (("ready", None),) * 2)
        self.assertEqual(self.ask("decide", key, **reject)["state"], "rejected")

    def test_a_proof_works_once_and_in_order(self):
        early, late = self.decider.sign("status"), self.decider.sign("status")
        self.assertTrue(bridge(self.api, late, ticket(), "status")["ok"])
        for signed in (late, early):
            self.denied(signed, ticket(), "status")
        # A call the gate cannot read fails as a whole: nothing happened, and its tick is not spent.
        before = self.proof()
        with self.assertRaises(psycopg.errors.InvalidParameterValue):
            self.ask("list", limit=0)
        self.assertEqual(self.proof(), before)
        # Of many simultaneous copies, one is answered.
        signed, gate = self.decider.sign("status"), threading.Barrier(6)

        def send(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                db.execute("set role service_role")
                gate.wait(10)
                try:
                    return bridge(db, signed, ticket(), "status")["ok"]
                except DENIED:
                    return False

        with ThreadPoolExecutor(6) as pool:
            self.assertEqual(sorted(pool.map(send, range(6))), [False] * 5 + [True])

    def test_every_decision_and_one_filing_through_the_bridge(self):
        data, objects = PAGE + b"x" * CHUNK, {}
        key = self.html(data, db=self.api)["html_upload_id"]
        self.append(key, data, 0, db=self.api)
        self.assertEqual(self.append(key, data, 1, db=self.api), {"complete": True})
        self.assertEqual([i["id"] for i in self.ask("list", limit=5)["items"]], [key])
        self.assertEqual(b"".join(bytes.fromhex(self.ask("bytes", key, index=i)["hex"]) for i in range(2)), data)
        self.assertTrue(self.ask("bind", key, request_key=self.request(key), expires_at=int(time.time()) + 3500)["ok"])
        wanted = self.wanted(key, data)
        self.assertEqual(publish(self.api, self.decider.sign("publish", key, wanted), objects)["code"], "wrong_state")
        self.assertEqual(self.ask("decide", key, request_key=self.request(key), disposition="approve", reason="matched",
                                  evidence_sha256="e" * 64, rights_clear=True, notice_clear=True, hold_clear=True)
                         ["state"], "approved")
        signed, pass_ = self.decider.sign("publish", key, wanted), ticket()
        item = bridge(self.api, signed, pass_, "target", key)["item"]
        expires, = self.db.execute("select extract(epoch from request_expires_at)::bigint from html_admission.candidate")\
            .fetchone()
        self.assertEqual(item, dict(id=key, school_id="example", cds_year="2025-26", state="approved", sha256=sha(data),
                                    byte_count=len(data), request_key=self.request(key), expires_at=expires))
        self.assertEqual((objects, self.rows()), ({}, (0, 0, 0, 0)))

        signed = self.decider.sign("publish", key, wanted)
        filed = publish(self.api, signed, objects)
        path = f"example/2025-26/{sha(data)}.html"
        self.assertEqual((filed["ok"], filed["state"], filed["storage_path"], objects), (True, "filed", path, {path: data}))
        self.assertEqual(self.proof(), (json.loads(signed[0])["p_tick"], None))

        # Filed for good. Nothing sent again, signed again or decided again changes it.
        def record():
            return [self.db.execute(f"select to_jsonb(t) from {t} t").fetchall()
                    for t in ("cds_documents", "cds_artifacts", "cds_publish_events", "html_admission.candidate",
                              "html_admission.chunk")]

        before = record()
        self.assertEqual([len(rows) for rows in before], [1, 1, 1, 1, 2])
        self.assertEqual(before[0][0][0]["extraction_status"], "discovered")
        self.assertEqual({row[0]["sha256"] for row in before[1]}, {sha(data)})
        with self.assertRaises(DENIED):
            publish(self.api, signed, objects)
        again = publish(self.api, self.decider.sign("publish", key, wanted), objects)
        self.assertEqual((again["ok"], again["code"], again["state"]), (False, "wrong_state", "filed"))
        for action, payload in (("decide", dict(disposition="reject", reason="late")), ("bytes", dict(index=0)),
                                ("bind", dict(request_key="1" * 64, expires_at=int(time.time()) + 60))):
            self.refused(self.ask(action, key, **payload), "wrong_state")
        self.assertEqual(record(), before)

    def test_a_ticket_covers_one_publish_of_one_file(self):
        other = self.approved(OTHER, school="other")
        key, signed, pass_ = self.opened()
        wanted, theirs = self.wanted(key), self.wanted(other, OTHER)
        ask = dict(request_key=wanted["request_key"])
        self.assertTrue(bridge(self.api, signed, pass_, "bytes", key, dict(index=0))["ok"])
        for name, (proof, pass_used, action, at, payload) in {
                "another ticket": (signed, ticket(), "bytes", key, dict(index=0)),
                "another file": (signed, pass_, "bytes", other, dict(index=0)),
                "another file's commit": (signed, pass_, "commit", other, theirs),
                "another file's request": (signed, pass_, "authorize", key, dict(request_key=theirs["request_key"])),
                "another digest": (signed, pass_, "commit", key, dict(wanted, stored_sha256=sha(OTHER))),
                "no digest": (signed, pass_, "commit", key, ask),
                "more than asked": (signed, pass_, "authorize", key, wanted),
                "more than a page": (signed, pass_, "bytes", key, dict(index=0, limit=1)),
                "first step again": (signed, pass_, "target", key, {}),
                "first step again, new ticket": (signed, ticket(), "target", key, {}),
                "a decision": (signed, pass_, "decide", key, dict(disposition="reject", reason="no")),
                "a listing": (signed, pass_, "list", key, {}),
                "another signed publish": (self.decider.sign("publish", other, theirs), pass_, "authorize", other,
                                           dict(request_key=theirs["request_key"])),
                "the same one signed again": (self.decider.sign("publish", key, wanted), pass_, "authorize", key, ask),
                # Even two proofs that share a tick, which the decision process never makes.
                "the same tick": (self.decider.seal(signed[0][:-1] + " \n"), pass_, "authorize", key, ask)}.items():
            with self.subTest(name):
                self.denied(proof, pass_used, action, at, payload)
        self.assertEqual((self.state(key)[0], self.state(other)[0]), ("approved", "approved"))
        for _ in range(2):
            self.assertTrue(bridge(self.api, signed, pass_, "authorize", key, ask)["ok"])
        self.assertTrue(bridge(self.api, signed, pass_, "commit", key, wanted)["ok"])
        for action, payload in (("bytes", dict(index=0)), ("authorize", ask), ("commit", wanted), ("target", {})):
            self.denied(signed, pass_, action, key, payload)

    def test_a_measurement_through_the_bridge(self):
        def step(action, payload=None, signed=None, pass_=None):
            return bridge(self.api, signed or proof, pass_ or mine, action, None, payload)

        def lease():
            return self.work("status")["storage_ok"]

        self.db.execute("update html_admission.storage set (mountpoint,device,size_bytes,reserve_bytes,free_bytes,"
                        "measured_at,expires_at,database_bytes,wal_position,server_started_at)=row("
                        "null,null,null,null,null,null,null,null,null,null)")
        proof, mine = self.decider.sign("measure"), ticket()
        self.assertEqual(step("meter_start"), {"ok": False, "code": "meter_refused"})
        self.assertEqual(self.proof(), (self.decider.last, None))
        for state in ("active", "paused", "off"):
            if state == "off":
                self.db.execute("update html_admission.control set state='off',activated_at=null")
            else:
                self.set_state(state)
            self.configure()
            proof, mine = self.decider.sign("measure"), ticket()
            self.assertEqual(step("meter_start"), dict(ok=True, mountpoint="/data", device="/dev/fiction", size=TIB))
            self.assertFalse(lease())
            reading, other = self.reading(), str(uuid.uuid4())
            for call in ((proof, ticket(), "meter_finish", None, reading), (proof, mine, "meter_start"),
                         (proof, mine, "measure"), (proof, mine, "status"), (proof, mine, "set_storage"),
                         (proof, mine, "meter_finish", str(uuid.uuid4()), reading),
                         (self.decider.sign("measure"), mine, "meter_finish", None, reading),
                         (self.decider.sign("measure", payload=dict(free=1)), mine, "meter_start"),
                         (self.decider.sign("measure", other), mine, "meter_start", other),
                         (self.decider.sign("measure"), mine, "meter_start", None, reading),
                         (self.decider.sign("meter_start"), mine, "meter_start"),
                         (self.decider.sign("meter_finish", payload=reading), mine, "meter_finish", None, reading),
                         (self.decider.sign("status"), mine, "meter_start")):
                self.denied(*call)
            self.assertFalse(lease())
            self.assertEqual(step("meter_finish", reading), {"ok": True})
            self.assertTrue(lease())
            self.denied(proof, mine, "meter_finish", None, reading)
        # A refused reading uses up the ticket and leaves no lease, whatever comes next.
        proof, mine = self.decider.sign("measure"), ticket()
        step("meter_start")
        self.assertEqual(step("meter_finish", self.reading(size=1)), {"ok": False, "code": "meter_refused"})
        self.denied(proof, mine, "meter_finish", None, self.reading())
        # So does any later call, and so do new limits.
        for later in (lambda: self.ask("status"), self.configure):
            proof, mine = self.decider.sign("measure"), ticket()
            step("meter_start")
            later()
            self.denied(proof, mine, "meter_finish", None, self.reading())
            self.assertFalse(lease())
        with open(self.db.info.host + "/log") as server:
            self.assertNotIn("/dev/fiction", server.read())

    def test_a_measurement_and_a_publish_never_share_a_ticket(self):
        key, signed, pass_ = self.opened()
        self.denied(signed, pass_, "meter_finish", None, self.reading())
        self.denied(signed, pass_, "meter_start")
        proof = self.decider.sign("measure")
        self.assertTrue(bridge(self.api, proof, pass_, "meter_start")["ok"])
        self.denied(signed, pass_, "bytes", key, dict(index=0))
        self.denied(proof, pass_, "bytes", key, dict(index=0))
        self.denied(proof, pass_, "commit", key, self.wanted(key))

    def test_a_later_call_ends_an_open_publish(self):
        key, signed, pass_ = self.opened()
        ask = dict(request_key=self.request(key))
        for later in (lambda: self.ask("status"), lambda: self.opened(key)):
            self.assertTrue(bridge(self.api, signed, pass_, "authorize", key, ask)["ok"])
            opened = self.proof()[1]
            later()
            self.assertNotEqual(self.proof()[1], opened)
            self.denied(signed, pass_, "authorize", key, ask)
            self.denied(signed, pass_, "commit", key, self.wanted(key))
            key, signed, pass_ = self.opened(key)
        self.assertEqual(self.rows()[:3], (0, 0, 0))

    def test_an_open_publish_ends_with_its_minute(self):
        key = self.approved()
        self.decider.tick = lambda: time.time_ns() // 1000 - 58_500_000
        key, signed, pass_ = self.opened(key)
        time.sleep(1.7)
        self.denied(signed, pass_, "bytes", key, dict(index=0))

    def test_only_the_approved_filing_can_be_a_target(self):
        def refused(code, key, **changes):
            signed, pass_ = self.decider.sign("publish", key, {**self.wanted(key), **changes}), ticket()
            reply = self.refused(bridge(self.api, signed, pass_, "target", key), code)
            self.assertNotIn("item", reply)
            self.assertEqual(self.proof(), (self.decider.last, None))  # Spent, and nothing opened.
            self.denied(signed, pass_, "bytes", key, dict(index=0))
            self.denied(signed, pass_, "target", key)

        key = self.ready()
        refused("not_found", str(uuid.uuid4()))
        refused("wrong_state", key)
        self.bind(key)
        self.approve(key)
        refused("request_conflict", key, request_key="1" * 64)
        refused("object_mismatch", key, stored_sha256=sha(OTHER))
        for flaw in (dict(request_key=None), dict(stored_sha256="E" * 64), dict(extra=1)):
            self.denied(self.decider.sign("publish", key, {**self.wanted(key), **flaw}), ticket(), "target", key)
        self.denied(self.decider.sign("publish", None, self.wanted(key)), ticket(), "target")
        self.denied(self.decider.sign("publish", key, self.wanted(key)), ticket(), "target", key, dict(limit=1))
        self.set_state("paused")
        refused("paused", key)

    def test_a_stop_during_a_publish_holds(self):
        def step(action, **payload):
            return bridge(self.api, signed, pass_, action, key, payload)

        key, signed, pass_ = self.opened()
        ask = dict(request_key=self.request(key))
        self.assertTrue(step("authorize", **ask)["ok"])
        self.set_state("paused")
        self.refused(step("commit", **self.wanted(key)), "paused")
        self.assertIsNone(self.proof()[1])
        self.set_state("active")
        self.denied(signed, pass_, "commit", key, self.wanted(key))
        # An error, unlike a refusal, undoes the step and leaves the ticket for another try.
        self.bind(key)
        self.approve(key)
        key, signed, pass_ = self.opened(key)
        step("authorize", **ask)
        self.db.execute("alter table cds_publish_events add constraint interrupted check(false)")
        with self.assertRaises(psycopg.errors.CheckViolation) as caught:
            step("commit", **self.wanted(key))
        self.assertEqual(caught.exception.diag.message_primary, "html_admission_bridge failed")
        self.assertEqual((self.rows(), self.state(key)[0]), ((0, 0, 0, 1), "authorized"))
        self.db.execute("alter table cds_publish_events drop constraint interrupted")
        self.assertTrue(step("commit", **self.wanted(key))["ok"])
        self.assertEqual(self.rows(), (1, 1, 1, 0))

    def test_the_bridge_reports_before_activation_and_does_nothing_else(self):
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        self.assertEqual(self.ask("status")["state"], "off")
        self.refused(self.ask("list"), "off")


class Install(test_arrivals.Arrivals):
    """The migration refuses a database where the service role would not need a proof."""

    def test_unsafe_setups_stop_the_migration(self):
        text = migration("20261231100000")
        body = text[text.index("begin;") + 6:text.rindex("commit;")]
        ready = EXTENSION + "; " + ROLES
        cases = (ROLES, ROLES + "; create extension pgcrypto",
                 ready + "; alter role service_role superuser",
                 ready + "; grant create on schema extensions to service_role",
                 ready + "; alter default privileges grant execute on functions to authenticator",
                 ready + "; grant postgres to service_role",
                 # Able to switch to the owner, though it inherits nothing.
                 ready + "; grant postgres to service_role with inherit false, set true",
                 ready + "; create role between; grant postgres to between; grant between to authenticated",
                 ready + "; grant service_role to anon", ready + "; grant service_role to anon with inherit false")
        for setup in cases:
            with self.subTest(setup), self.db.transaction(force_rollback=True):
                self.db.execute(setup)
                with self.assertRaisesRegex(psycopg.errors.RaiseException, "html_admission: "), self.db.transaction():
                    self.db.execute(body)
                self.assertIsNone(self.db.execute("select to_regnamespace('html_admission')").fetchone()[0])

    def test_an_owner_that_is_not_a_superuser_can_install_and_run_it(self):
        db = self.db
        db.execute(EXTENSION + ";" + ROLES + """; create role deployer nologin;
            grant create on database postgres to deployer; grant usage on schema extensions to deployer;
            alter schema public owner to deployer""")
        for kind, query in (("table", "select oid::regclass from pg_class where relkind='r' and relnamespace="),
                            ("function", "select oid::regprocedure from pg_proc where pronamespace=")):
            for name, in db.execute(f"select x::text from ({query}'public'::regnamespace) q(x)").fetchall():
                db.execute(f"alter {kind} {name} owner to deployer")
        db.execute("set role deployer")
        db.execute(migration("20261231100000"))
        db.execute("select html_admission.set_state('active')")
        Installed.allow(self, db=db)
        decider = Decider(db.execute("select html_admission.issue_key()").fetchone()[0])
        with psycopg.connect(db.info.dsn, autocommit=True) as api:
            api.execute("set session authorization authenticator; set role service_role")
            key = Gate.html(self, db=api)["html_upload_id"]
            self.assertEqual(Gate.append(self, key, db=api), {"complete": True})
            page = dict(index=0)
            self.assertTrue(bridge(api, decider.sign("bytes", key, page), ticket(), "bytes", key, page)["ok"])


# Reuse the fixtures and helpers without running the inherited tests again.
for child in (Gate, Bridge, Install):
    for name in dir(child.__base__):
        if name.startswith("test_"):
            setattr(child, name, None)


if __name__ == "__main__":
    unittest.main()
