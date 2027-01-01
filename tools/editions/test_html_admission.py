"""Exercise the HTML gate in disposable PostgreSQL. Fictional files only; no storage or dispatch."""
import hashlib
import hmac
import json
import os
import subprocess
import threading
import time
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor

from tools.editions import test_arrivals
from tools.editions.test_arrivals import migration, psycopg
from tools.scorecard.test_apply_postgres import pg_binary

MIB = 1 << 20
LARGEST = 50 * MIB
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


def private_path(key, data):
    return f"v1/{key}/{sha(data)}.bin"


def publish(db, signed, private, objects):
    """A mock upload handler: every step of one signed publish. The dictionaries stand in for the two buckets."""
    pass_, call = ticket(), json.loads(signed[0])
    key, wanted = call["p_id"], call["p_payload"]
    found = bridge(db, signed, pass_, "target", key)
    if not found["ok"]:
        return found
    item = found["item"]
    data = private[f"v1/{item['id']}/{item['sha256']}.bin"]
    assert (len(data), sha(data)) == (item["byte_count"], item["sha256"])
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
             producer="archiver", parts=(), notes=None, size=-1, name="Example", ipeds=None, db=None):
        return (db or self.db).execute("""
            select record_source_arrival(%s,%s,%s,%s,%s,%s,'html',%s,'1',%s,p_parts=>%s,p_notes=>%s,p_html_bytes=>%s)
        """, (school, name, ipeds, year, url, sha(data), producer, stored, json.dumps(list(parts)),
              json.dumps(notes or {}), len(data) if size == -1 else size)).fetchone()[0]

    def receive(self, key, data=PAGE, ipeds="100001", db=None):
        """What the upload handler reports once it has read the private object back."""
        return (db or self.db).execute("select html_admission_received(%s,%s,%s,%s)", (
            key, sha(data), len(data), ipeds)).fetchone()[0]

    def work(self, action, key=None, db=None, **payload):
        return (db or self.db).execute("select html_admission.html_admission_work(%s,%s,%s)",
                                       (action, key, json.dumps(payload))).fetchone()[0]

    def ready(self, data=PAGE, **place):
        key = self.html(data, **place)["html_upload_id"]
        self.assertEqual(self.receive(key, data), {"complete": True})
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

    def test_only_the_reserved_original_is_received(self):
        key, other = self.html()["html_upload_id"], self.html(OTHER, school="other")["html_upload_id"]
        before, good = self.rows_of("candidate"), (key, sha(PAGE), len(PAGE), None)
        for place, flaws in enumerate(((None, other, str(uuid.uuid4())), (None, "", sha(OTHER), sha(PAGE).upper()),
                                       (None, 0, -1, len(PAGE) - 1, len(PAGE) + 1, LARGEST + 1),
                                       ("1' or", "", "1" * 33))):
            for flaw in flaws:
                with self.subTest((place, flaw)), self.assertRaises(psycopg.Error) as caught:
                    self.db.execute("select html_admission_received(%s,%s,%s,%s)",
                                    (*good[:place], flaw, *good[place + 1:]))
                said = caught.exception.diag
                self.assertEqual((said.message_primary, said.message_detail), ("html_admission_received failed", None))
        self.assertEqual(self.rows_of("candidate"), before)
        self.assertEqual(self.receive(key), {"complete": True})
        received = self.rows_of("candidate")
        for ipeds in (None, "100001"):  # a lost answer is asked for again
            self.assertEqual(self.receive(key, ipeds=ipeds), {"complete": True})
        self.assertEqual(self.rows_of("candidate"), received)
        with self.assertRaises(psycopg.errors.InvalidParameterValue):
            self.receive(key, OTHER)
        item, = self.work("list")["items"]
        self.assertEqual((item["id"], item["state"], item["byte_count"], item["ipeds_id"], item["sha256"]),
                         (key, "ready", len(PAGE), "100001", sha(PAGE)))
        self.assertEqual(self.work("bytes", key), {"ok": True, "sha256": sha(PAGE), "byte_count": len(PAGE)})
        # The database never holds an original: its only binary columns are the key and the ticket.
        self.assertEqual(self.db.execute("""select table_name, column_name from information_schema.columns
            where table_schema='html_admission' and data_type='bytea' order by 2""").fetchall(),
            [("proof", "secret"), ("proof", "ticket")])

    def rows_of(self, table):
        return self.db.execute(f"select xmin::text, ctid::text, to_jsonb(t) from html_admission.{table} t order by ctid")\
            .fetchall()

    def kept(self):
        return tuple(self.db.execute(f"select count(*) from html_admission.{t}").fetchone()[0]
                     for t in ("candidate", "log"))

    def test_invalid_institution_id_cannot_be_bound_before_upload(self):
        self.html()
        with self.assertRaises(psycopg.errors.InvalidParameterValue):
            self.html(ipeds="wrong/id")
        self.assertEqual(self.db.execute("select state, ipeds_id from html_admission.candidate").fetchall(),
                         [("receiving", None)])

    def test_a_new_file_needs_an_exact_size_within_the_limit(self):
        before = self.kept(), self.rows()
        for size in (None, 0, -5, LARGEST + 1):
            for stored in (False, True):
                with self.subTest((size, stored)), \
                        self.assertRaisesRegex(psycopg.errors.InvalidParameterValue, "invalid size"):
                    self.html(size=size, stored=stored)
        self.assertEqual((self.kept(), self.rows()), before)
        # Everything else is filed and held as before, whatever size it gives.
        self.assertEqual(self.html(size=None, **self.package(), year="2023-24")["reason"], "html_package_invalid")
        good = dict(self.package(), size=None)
        self.assertEqual(self.html(**good)["action"], "fresh")
        self.assertEqual(self.html(stored=True, **good)["action"], "inserted")
        self.assertEqual(self.html(**good)["action"], "unchanged")
        self.assertEqual(self.html(OTHER, size=None)["reason"], "different_bytes")
        for data, size in ((b"1", 1), (b"2", LARGEST)):
            self.assertEqual(self.html(data, year="2021-22", size=size)["reason"], "html_pending")

    def test_the_declared_size_cannot_change(self):
        for step in (lambda key: None, self.receive, self.bind):
            first = self.html()
            step(first["html_upload_id"])
            before = self.rows_of("candidate")
            for size in (None, len(PAGE) - 1, len(PAGE) + 1, 0):
                with self.assertRaisesRegex(psycopg.errors.InvalidParameterValue, "invalid size"):
                    self.html(size=size, name="Another College", stored=True)
            self.assertEqual(self.rows_of("candidate"), before)
            self.assertEqual(self.html(size=len(PAGE)), {**first, "new": False})

    def test_a_refusal_keeps_the_reservation_made_before_activation(self):
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        self.assertEqual(self.html()["action"], "fresh")
        self.set_state("active")
        with self.assertRaises(psycopg.errors.InvalidParameterValue):
            self.html(stored=True, size=None)
        self.assertEqual(self.rows(), (0, 0, 0, 1))
        self.assertEqual(self.html(stored=True)["reason"], "html_pending")
        self.assertEqual(self.work("status")["cleanup_count"], 1)

    def test_more_than_64_files_and_64_mib_are_kept_and_filed(self):
        files = {f"s{n}": b"%d " % n + PAGE for n in range(70)}
        files.update({"big": b"a" * LARGEST, "next": b"b" * LARGEST})
        keys = {school: self.html(data, school=school)["html_upload_id"] for school, data in files.items()}
        total = sum(map(len, files.values()))
        self.assertGreater(total, 64 * MIB)
        status = self.work("status")
        self.assertEqual((status["counts"]["receiving"], status["retained_bytes"]), (72, total))
        for school, data in files.items():
            self.assertEqual(self.receive(keys[school], data), {"complete": True})
        status = self.work("status")
        self.assertEqual((status["counts"]["ready"], status["due_count"], status["retained_bytes"]), (72, 72, total))
        for school in ("s0", "s69", "next"):
            key = keys[school]
            for reply in (self.bind(key), self.approve(key), self.authorize(key), self.commit(key, files[school])):
                self.assertTrue(reply["ok"], reply)
        self.assertEqual((self.rows(), self.work("status")["retained_bytes"]), ((3, 3, 3, 0), total))

    def test_status_reports_counts_and_no_storage_meter(self):
        self.assertEqual(set(self.work("status")), {
            "ok", "state", "activated_at", "state_changed_at", "now", "counts", "due_count", "oldest_due_at",
            "blocked_receiving", "oldest_receiving_at", "oldest_ready_at", "last_filed_at", "retained_bytes", "stalled_count",
            "cleanup_count"})
        self.assertEqual(self.work("status")["retained_bytes"], 0)

    def test_the_size_changes_nothing_for_other_files(self):
        sized = """select record_source_arrival('example','Example',null,%s,'https://example.edu/f',%s,%s,%s,'1',false,
                   p_html_bytes=>999999999)->>'action'"""
        for year, digit, ext, producer, action in (("2023-24", "a", "pdf", "archiver", "fresh"),
                                                   ("2022-23", "b", "html", "headless_download", "held")):
            self.assertEqual(self.db.execute(sized, (year, digit * 64, ext, producer)).fetchone(), (action,))
        self.assertEqual(self.html(size=LARGEST + 1, **self.package())["action"], "fresh")
        self.db.execute("update html_admission.control set state='off',activated_at=null")
        for size in (None, LARGEST + 1):
            self.assertEqual(self.html(OTHER, year="2021-22", size=size)["action"], "fresh")
        self.assertEqual(self.db.execute("""select count(*) from pg_proc
            where proname='record_source_arrival' and pronamespace='public'::regnamespace""").fetchone(), (1,))

    def test_a_failed_receipt_leaves_the_upload_as_it_was(self):
        key = self.html()["html_upload_id"]
        self.db.execute("alter table html_admission.candidate add constraint broken check(state<>'ready')")
        before = self.rows_of("candidate")
        with self.assertRaises(psycopg.errors.CheckViolation) as caught:
            self.receive(key)
        self.assertNotIn("example", str(caught.exception))
        self.assertEqual(self.rows_of("candidate"), before)
        self.db.execute("alter table html_admission.candidate drop constraint broken")
        self.assertEqual(self.receive(key), {"complete": True})

    def test_an_upload_that_never_verifies_stops_no_other_file(self):
        key = self.html()["html_upload_id"]
        for wrong in (OTHER, PAGE + b"x"):
            with self.assertRaises(psycopg.errors.InvalidParameterValue):
                self.receive(key, wrong)
        self.db.execute("update html_admission.candidate set first_seen_at=now()-interval '3 hours'")
        status = self.work("status")
        self.assertEqual((status["stalled_count"], status["due_count"], status["retained_bytes"]), (1, 0, len(PAGE)))
        self.assertEqual(self.work("list")["items"], [])
        self.refused(self.work("decide", key, disposition="reject", reason="negative"), "wrong_state")
        other = self.approved(OTHER, school="other")
        self.assertTrue(self.authorize(other)["ok"])
        self.assertTrue(self.commit(other, OTHER)["ok"])
        self.assertEqual(self.state(key), ("receiving", None))

    def test_an_interrupted_upload_is_recovered_after_a_restart(self):
        key = self.html(ipeds="100001")["html_upload_id"]
        dsn, host = self.db.info.dsn, self.db.info.host
        subprocess.run([pg_binary("pg_ctl"), "-D", host + "/data", "-l", host + "/log", "-w", "-m", "immediate",
                        "restart"], check=True, capture_output=True)
        with psycopg.connect(dsn, autocommit=True) as db:
            self.db = db
            self.assertEqual(self.html()["html_upload_id"], key)
            item, = self.work("list", state="receiving", limit=5)["items"]
            self.assertEqual((item["id"], item["sha256"], item["byte_count"]), (key, sha(PAGE), len(PAGE)))
            for _ in range(2):  # the first answer was lost
                self.assertEqual(self.work("recover", key), {"ok": True, "sha256": sha(PAGE), "byte_count": len(PAGE)})
                self.assertEqual(self.state(key), ("receiving", None))  # asking is not receiving
            for _ in range(2):
                self.assertEqual(self.receive(key, ipeds=None), {"complete": True})
            self.refused(self.work("recover", key), "wrong_state")
            self.assertEqual(self.work("list")["items"][0]["ipeds_id"], "100001")
            self.assertEqual(self.work("status")["counts"], dict(
                receiving=0, ready=1, approved=0, authorized=0, held=0, rejected=0, filed=0))

    def test_an_upload_that_may_not_be_recovered_stays_unfinished(self):
        withdrawn = """insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
                       values ('other','Other','2020-21','withdrawn',%s)"""
        cases = {"restricted": lambda: self.html(producer="headless_download", school="other"),
                 "not_fileable": lambda: self.db.execute(withdrawn, (sha(PAGE),)),
                 "paused": lambda: self.set_state("paused"),
                 "off": lambda: self.db.execute("update html_admission.control set state='off',activated_at=null")}
        for code, change in cases.items():
            with self.subTest(code), self.db.transaction(force_rollback=True):
                key = self.html()["html_upload_id"]
                change()
                logged, held = self.kept()[1], self.rows()
                self.refused(self.work("recover", key), code)
                reason = "recovery_blocked" if code in ("restricted", "not_fileable") else None
                self.assertEqual((self.state(key), self.kept()[1], self.rows()), (("receiving", reason), logged, held))
        key = self.html()["html_upload_id"]
        self.html(name="Another College")
        self.refused(self.work("recover", key), "restricted")
        self.assertEqual(self.state(key)[0], "receiving")
        self.refused(self.work("recover", str(uuid.uuid4())), "not_found")
        for call in ((key, dict(index=0)), (None, {})):
            with self.assertRaises(psycopg.errors.InvalidParameterValue):
                self.work("recover", call[0], **call[1])
        # A rival does not matter yet: it is judged once both are complete.
        rival = self.html(OTHER, url="https://example.edu/other.html")["html_upload_id"]
        self.assertTrue(self.work("recover", rival)["ok"])

    def test_one_lost_upload_does_not_starve_the_other_recoveries(self):
        keys = [self.html(PAGE + bytes([65 + i]), school=f"s{i}")["html_upload_id"] for i in range(5)]
        bad = keys[0]
        self.db.execute("""insert into source_arrival_holds(school_id,cds_year,reason,incoming_sha256,source_url,
            source_provenance,producer,ext,notes,bytes_stored)
            select 'x','2020-21','review_required',sha256,'u','school_direct','x','html','{}',false
            from html_admission.candidate where id=%s""", (bad,))
        seen = []
        for _ in range(3):
            for item in self.work("list", state="receiving", limit=2)["items"]:
                self.assertEqual(self.work("recover", item["id"])["ok"], item["id"] != bad)
                seen.append(item["id"])
        self.assertEqual(seen, keys + [bad])  # refused or not, each gets its turn before any gets a second
        first = [i["id"] for i in self.work("list", state="receiving", limit=3)["items"]]
        rest = [i["id"] for i in self.work("list", state="receiving", after=first[-1])["items"]]
        self.assertEqual(first + rest, keys[1:] + [bad])
        self.assertEqual((self.work("list")["items"], self.work("status")["due_count"]), ([], 0))

    def test_repeats_write_nothing(self):
        def rows():
            return self.db.execute("""select array_agg((xmin,ctid)::text) from html_admission.candidate
                union all select array_agg((xmin,ctid)::text order by id) from html_admission.log""").fetchall()

        key = self.approved()
        before = rows()
        for _ in range(3):
            self.html()
            self.receive(key)
            self.approve(key)
        self.assertEqual(rows(), before)
        self.work("decide", key, disposition="hold", reason="notice")
        logged = self.kept()[1]
        for _ in range(3):
            self.work("decide", key, disposition="hold", reason="notice")
        self.assertEqual(self.kept()[1], logged)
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
        self.receive(first["html_upload_id"])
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
        logged = self.kept()[1]
        for reason in "bcbc":
            self.assertTrue(self.work("decide", key, disposition="hold", reason=reason)["ok"])
        self.assertEqual((self.kept()[1], self.state(key)), (logged, ("held", "c")))
        # The switch too: always off, but not on again without end.
        self.db.execute("insert into html_admission.log(action) select 'x' from generate_series(1,1000)")
        self.set_state("paused")
        with self.assertRaisesRegex(psycopg.errors.RaiseException, "log is full"):
            self.set_state("active")

    def test_simultaneous_arrivals_and_receipts_make_one_original(self):
        def deliver(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                reply = self.html(db=db)
                done = self.receive(reply["html_upload_id"], db=db)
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
        self.refused(self.work("bytes", key), "wrong_state")
        self.receive(key)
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
                                ("commit", dict(request_key="1" * 64, stored_sha256=None)), ("bytes", dict(index=0)),
                                ("append", {}), ("measure", {}), ("activate", {}),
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
        self.refused(self.work("bytes", "00000000-0000-0000-0000-000000000000"), "not_found")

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
                    reply = self.refused(self.commit(key) if stage == "authorized" else self.work("bytes", key),
                                         "not_fileable", reason)
                    self.assertEqual(reply["cleanup_path"] is not None, stage == "authorized")
                    self.assertEqual((self.rows()[:3], self.state(key)), (before, ("held", reason)))
                    self.refused(self.work("bytes", key), "not_fileable")
                    self.refused(self.bind(key), "not_fileable")
        # Bytes under review elsewhere, even when that hold is newer than the reservation.
        key = self.approved()
        self.authorize(key)
        self.assertEqual(self.html(producer="headless_download", school="other")["reason"], "review_required")
        self.refused(self.commit(key), "restricted")
        self.refused(self.work("bytes", key), "restricted")
        self.assertEqual(self.html()["reason"], "competing_arrival")
        # Once the hold is lifted it comes round again without a person.
        self.db.execute("delete from source_arrival_holds")
        self.assertEqual(self.work("list")["items"], [])
        due, = self.db.execute("""select due_at between now()+interval '19 hours' and now()+interval '28 hours'
            from html_admission.candidate""").fetchone()
        self.assertTrue(due)
        self.db.execute("update html_admission.candidate set due_at=now()")
        self.assertEqual(self.work("list")["items"][0]["state"], "held")
        self.assertTrue(self.work("bytes", key)["ok"])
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
        self.refused(self.work("bytes", old), "not_fileable")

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
        for reply in (self.work("bytes", key), self.bind(key), self.approve(key)):
            self.refused(reply, "wrong_state")
        self.assertEqual((self.html()["html_upload_id"], self.receive(key)), (key, {"complete": True}))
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
                      self.work("bytes", one)):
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
                self.work("bytes", item["id"])  # and then the worker stops
                seen.append(item["id"])
        self.assertEqual(seen, keys)
        self.assertEqual(self.work("status")["due_count"], 0)
        listed, after = [], {}
        for _ in range(3):
            listed += [i["id"] for i in self.work("list", state="ready", limit=2, **after)["items"]]
            after = dict(after=listed[-1])
        self.assertEqual(sorted(listed), sorted(keys))

    def test_a_removed_reservation_stops_a_filing(self):
        key = self.approved()
        self.authorize(key)
        self.db.execute("delete from source_arrival_holds")
        self.refused(self.commit(key), "reservation_missing")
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

    def test_a_different_school_name_or_id_is_never_merged_or_published(self):
        drifts = {"name": lambda key: self.html(name="Another College"),
                  "id": lambda key: self.receive(key, ipeds="999999"),
                  "id on arrival": lambda key: self.html(ipeds="999999")}
        for kind, drift in drifts.items():
            for stage in ("receiving", "ready", "bound", "approved", "authorized", "held", "rejected"):
                with self.subTest((kind, stage)), self.db.transaction(force_rollback=True):
                    # The first id counts even while the upload is unfinished.
                    key = self.html(ipeds="100001")["html_upload_id"]
                    if stage != "receiving":
                        self.receive(key)
                    if stage in ("bound", "approved", "authorized"):
                        self.bind(key)
                    if stage in ("approved", "authorized"):
                        self.approve(key)
                    if stage == "authorized":
                        self.assertTrue(self.authorize(key)["ok"])
                    if stage in ("held", "rejected"):
                        self.work("decide", key, disposition={"held": "hold", "rejected": "reject"}[stage],
                                  reason="unsure")
                    drift(key)
                    self.receive(key)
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
                    self.html(ipeds="100001")
                    self.receive(key)
                    self.work("decide", key, disposition="hold", reason="later")
                    self.refused(self.bind(key), "restricted", "identity_conflict")
                    self.refused(self.work("bytes", key), "restricted", "identity_conflict")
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
        self.receive(key, ipeds=None)
        self.receive(key, ipeds=None)
        self.assertEqual(self.state(key), ("ready", None))
        self.receive(key)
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
        names = ("record_source_arrival", "html_admission_received", "html_admission_work", "html_admission_bridge")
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
        private = ["select html_admission.later()", "select * from html_admission.later",
                   "select html_admission.issue_key()", "select html_admission.revoke_key()",
                   "select html_admission.set_state('paused')", "select html_admission.target(null,'','')",
                   "select html_admission.file_arrival('a','a',null,'2025-26','u',repeat('a',64),'html','archiver','1',true)",
                   "update html_admission.control set state='paused'", "delete from html_admission.proof",
                   "select * from html_admission.log"]
        private += [f"select * from html_admission.{t}" for t in ("proof", "candidate", "control")]
        private += ["select html_admission.html_admission_work('status')", "select html_admission.html_admission_work('list')",
                    f"select html_admission.html_admission_work('bytes','{key}')",
                    f"select html_admission.html_admission_work('recover','{key}')",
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
        self.denied(signed, pass_, "authorize", key, dict(request_key=self.request(key)))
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
        ask = dict(request_key=self.request(key))
        self.denied((signed[0], "f" * 64), pass_, "authorize", key, ask)
        self.denied(self.decider.seal(signed[0].replace("{", "[")), pass_, "authorize", key, ask)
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
                     ("decide", key, dict(reject, reason="other")), ("bytes", key, reject),
                     ("recover", key, reject), (None, key, reject),
                     ("authorize", key, reject), ("target", key, {}), ("DECIDE", key, reject)):
            with self.subTest(call):
                self.denied(proof, ticket(), *call)
        with self.assertRaises(DENIED):
            self.api.execute("select html_admission_bridge(%s,%s,%s,'decide',%s,null)", (*proof, ticket(), key))
        # Steps that belong inside a publish cannot be signed for on their own, and neither can anything unknown.
        wanted = self.wanted(key)
        for action, payload in (("authorize", dict(request_key=wanted["request_key"])), ("commit", wanted),
                                ("target", {}), ("received", {}), ("measure", {}), ("meter_start", {}),
                                ("activate", {}), ("", {})):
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
        data, objects = PAGE + b"x" * MIB, {}
        key = self.html(data, db=self.api)["html_upload_id"]
        private = {private_path(key, data): data}
        self.assertEqual([i["id"] for i in self.ask("list", state="receiving", limit=5)["items"]], [key])
        found = {"ok": True, "sha256": sha(data), "byte_count": len(data)}
        self.assertEqual(self.ask("recover", key), found)
        self.assertEqual(self.receive(key, data, db=self.api), {"complete": True})
        self.assertEqual([i["id"] for i in self.ask("list", limit=5)["items"]], [key])
        self.assertEqual(self.ask("bytes", key), found)
        self.assertTrue(self.ask("bind", key, request_key=self.request(key), expires_at=int(time.time()) + 3500)["ok"])
        wanted = self.wanted(key, data)
        early = publish(self.api, self.decider.sign("publish", key, wanted), private, objects)
        self.assertEqual(early["code"], "wrong_state")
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
        filed = publish(self.api, signed, private, objects)
        path = f"example/2025-26/{sha(data)}.html"
        self.assertEqual((filed["ok"], filed["state"], filed["storage_path"], objects), (True, "filed", path, {path: data}))
        self.assertEqual(self.proof(), (json.loads(signed[0])["p_tick"], None))

        # Filed for good. Nothing sent again, signed again or decided again changes it.
        def record():
            return [self.db.execute(f"select to_jsonb(t) from {t} t").fetchall()
                    for t in ("cds_documents", "cds_artifacts", "cds_publish_events", "html_admission.candidate")]

        before = record()
        self.assertEqual([len(rows) for rows in before], [1, 1, 1, 1])
        self.assertEqual(before[0][0][0]["extraction_status"], "discovered")
        self.assertEqual({row[0]["sha256"] for row in before[1]}, {sha(data)})
        with self.assertRaises(DENIED):
            publish(self.api, signed, private, objects)
        again = publish(self.api, self.decider.sign("publish", key, wanted), private, objects)
        self.assertEqual((again["ok"], again["code"], again["state"]), (False, "wrong_state", "filed"))
        for action, payload in (("decide", dict(disposition="reject", reason="late")), ("bytes", {}), ("recover", {}),
                                ("bind", dict(request_key="1" * 64, expires_at=int(time.time()) + 60))):
            self.refused(self.ask(action, key, **payload), "wrong_state")
        self.assertEqual(record(), before)

    def test_a_ticket_covers_one_publish_of_one_file(self):
        other = self.approved(OTHER, school="other")
        key, signed, pass_ = self.opened()
        wanted, theirs = self.wanted(key), self.wanted(other, OTHER)
        ask = dict(request_key=wanted["request_key"])
        for name, (proof, pass_used, action, at, payload) in {
                "another ticket": (signed, ticket(), "authorize", key, ask),
                "another file": (signed, pass_, "authorize", other, dict(request_key=theirs["request_key"])),
                "another file's commit": (signed, pass_, "commit", other, theirs),
                "another file's request": (signed, pass_, "authorize", key, dict(request_key=theirs["request_key"])),
                "another digest": (signed, pass_, "commit", key, dict(wanted, stored_sha256=sha(OTHER))),
                "no digest": (signed, pass_, "commit", key, ask),
                "more than asked": (signed, pass_, "authorize", key, wanted),
                "a separate read": (signed, pass_, "bytes", key, {}),
                "a recovery": (signed, pass_, "recover", key, {}),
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
        for action, payload in (("authorize", ask), ("commit", wanted), ("target", {})):
            self.denied(signed, pass_, action, key, payload)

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
        self.denied(signed, pass_, "authorize", key, dict(request_key=self.request(key)))

    def test_only_the_approved_filing_can_be_a_target(self):
        def refused(code, key, **changes):
            signed, pass_ = self.decider.sign("publish", key, {**self.wanted(key), **changes}), ticket()
            reply = self.refused(bridge(self.api, signed, pass_, "target", key), code)
            self.assertNotIn("item", reply)
            self.assertEqual(self.proof(), (self.decider.last, None))  # Spent, and nothing opened.
            self.denied(signed, pass_, "authorize", key, dict(request_key=self.request(key)))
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

    def test_a_restricted_publish_holds_before_the_original_is_read(self):
        taken_down = """insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
                        values ('example','Example','2020-21','withdrawn',%s)"""
        cases = {
            "restricted": ("restricted", lambda: self.html(producer="headless_download", school="other")),
            "taken_down": ("not_fileable", lambda: self.db.execute(taken_down, (sha(PAGE),))),
            "competing_candidate": ("competing_candidate",
                                    lambda: self.html(OTHER, url="https://example.edu/other.html"))}
        for outcome, (code, restrict) in cases.items():
            for stage in ("approved", "authorized"):
                with self.subTest((outcome, stage)), self.db.transaction(force_rollback=True):
                    key, objects = self.approved(), {}
                    if stage == "authorized":  # the handler stopped here, perhaps after its public write
                        self.assertTrue(self.authorize(key)["ok"])
                    restrict()
                    documents = self.rows()[:3]
                    # The private bucket is empty, so a read would fail the test.
                    signed = self.decider.sign("publish", key, self.wanted(key))
                    reply = self.refused(publish(self.db, signed, {}, objects), code, outcome)
                    self.assertEqual((objects, self.state(key), self.proof()),
                                     ({}, ("held", outcome), (self.decider.last, None)))
                    self.assertEqual(reply["cleanup_path"] is not None, stage == "authorized")
                    self.assertEqual((self.rows()[:3], self.db.execute(
                        "select count(*) from source_arrival_holds where reason='pending_upload'").fetchone()),
                        (documents, (0,)))
                    logged = self.kept()[1]
                    signed = self.decider.sign("publish", key, self.wanted(key))
                    self.refused(publish(self.db, signed, {}, objects), "wrong_state")
                    self.assertEqual(self.kept()[1], logged)

    def test_an_interrupted_authorization_is_finished_by_a_new_publish(self):
        key, signed, pass_ = self.opened()
        ask = dict(request_key=self.request(key))
        self.assertTrue(bridge(self.api, signed, pass_, "authorize", key, ask)["ok"])  # and then the handler stops
        private, objects = {private_path(key, PAGE): PAGE}, {}

        def again():
            return publish(self.api, self.decider.sign("publish", key, self.wanted(key)), private, objects)

        self.html(producer="headless_download", school="other")
        path = f"example/2025-26/{sha(PAGE)}.html"
        self.assertEqual(self.refused(again(), "restricted")["cleanup_path"], path)
        # Once the hold is lifted it needs a new request and approval, as before.
        self.db.execute("delete from source_arrival_holds")
        self.refused(again(), "wrong_state")
        self.bind(key)
        self.approve(key)
        self.assertTrue(self.authorize(key)["ok"])  # interrupted again, and nothing has changed since
        self.assertEqual((again()["state"], objects), ("filed", {path: PAGE}))
        self.assertEqual((self.rows(), self.work("status")["cleanup_count"]), ((1, 1, 1, 0), 0))

    def test_a_restriction_after_the_first_step_still_stops_the_publish(self):
        for stop in ("authorize", "commit"):
            with self.subTest(stop), self.db.transaction(force_rollback=True):
                key = self.approved()
                signed, pass_ = self.decider.sign("publish", key, self.wanted(key)), ticket()
                self.assertTrue(bridge(self.db, signed, pass_, "target", key)["ok"])
                ask = dict(request_key=self.request(key))
                if stop == "commit":
                    self.assertTrue(bridge(self.db, signed, pass_, "authorize", key, ask)["ok"])
                self.html(producer="headless_download", school="other")
                payload = ask if stop == "authorize" else self.wanted(key)
                self.refused(bridge(self.db, signed, pass_, stop, key, payload), "restricted")
                self.assertEqual((self.state(key), self.rows()[:3]), (("held", "restricted"), (0, 0, 0)))

    def test_the_first_step_waits_for_a_restriction_in_progress(self):
        key = self.approved()
        signed = self.decider.sign("publish", key, self.wanted(key))
        with psycopg.connect(self.db.info.dsn) as other, ThreadPoolExecutor(1) as pool:
            self.assertEqual(self.html(producer="headless_download", school="other", db=other)["reason"],
                             "review_required")
            asking = pool.submit(bridge, self.api, signed, ticket(), "target", key)
            time.sleep(0.3)
            self.assertFalse(asking.done())
            other.commit()
            self.refused(asking.result(10), "restricted")
        self.assertEqual((self.state(key), self.proof()[1]), (("held", "restricted"), None))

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
        decider = Decider(db.execute("select html_admission.issue_key()").fetchone()[0])
        with psycopg.connect(db.info.dsn, autocommit=True) as api:
            api.execute("set session authorization authenticator; set role service_role")
            key = Gate.html(self, db=api)["html_upload_id"]
            for action in ("recover", "bytes"):
                self.assertTrue(bridge(api, decider.sign(action, key), ticket(), action, key)["ok"])
                self.assertEqual(Gate.receive(self, key, db=api), {"complete": True})


# Reuse the fixtures and helpers without running the inherited tests again.
for child in (Gate, Bridge, Install):
    for name in dir(child.__base__):
        if name.startswith("test_"):
            setattr(child, name, None)


if __name__ == "__main__":
    unittest.main()
