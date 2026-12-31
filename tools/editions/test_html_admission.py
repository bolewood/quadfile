"""Exercise the HTML gate in disposable PostgreSQL. Fictional files only; no storage or dispatch."""
import hashlib
import json
import time
import unittest
from concurrent.futures import ThreadPoolExecutor

from tools.editions import test_arrivals
from tools.editions.test_arrivals import migration, psycopg

CHUNK = 262144
PAGE = b"<html><table><tr><td>Fictional College 123</td></tr></table></html>"
OTHER = PAGE.replace(b"123", b"456")
ROLES = """create role authenticator login noinherit;
           grant anon, authenticated, service_role to authenticator"""
TABLES = ("cds_documents", "cds_artifacts", "cds_publish_events", "source_arrival_holds")


def sha(data):
    return hashlib.sha256(data).hexdigest()


class Installed(test_arrivals.Arrivals):
    """Every existing arrival test again, with the migration applied and the gate off."""
    switch = ()

    def setUp(self):
        super().setUp()
        # Supabase grants new objects to the API roles by default. The migration must undo that.
        self.db.execute("""alter default privileges grant all on functions to anon, authenticated, service_role;
                           alter default privileges grant all on tables to anon, authenticated, service_role""")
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
    """The gate itself. The inherited tests already ran above."""
    switch = ("active",)

    def html(self, data=PAGE, stored=False, school="example", year="2025-26", url="https://example.edu/cds.html",
             producer="archiver", parts=(), notes=None, db=None):
        return (db or self.db).execute("""
            select record_source_arrival(%s,'Example',null,%s,%s,%s,'html',%s,'1',%s,p_parts=>%s,p_notes=>%s)
        """, (school, year, url, sha(data), producer, stored, json.dumps(list(parts)),
              json.dumps(notes or {}))).fetchone()[0]

    def append(self, key, data=PAGE, index=0, total=None, ipeds="100001", db=None):
        return (db or self.db).execute("select html_admission_append(%s,%s,%s,%s,%s)", (
            key, index, total or -(-len(data) // CHUNK), data[index * CHUNK:(index + 1) * CHUNK].hex(), ipeds)
        ).fetchone()[0]

    def work(self, action, key=None, db=None, **payload):
        return (db or self.db).execute("select html_admission_work(%s,%s,%s)",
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
        # A wrong chunk is replaced by the latest one; a full set with the wrong digest starts again.
        self.assertEqual(self.append(key, data.replace(b"x", b"y"), 1), {"complete": False})
        self.assertEqual(self.db.execute("select count(*) from html_admission.chunk").fetchone(), (0,))
        self.assertEqual(self.work("status")["retained_bytes"], 0)
        for index in range(3):
            self.assertEqual(self.append(key, data, index), {"complete": index == 2})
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

    def test_space_is_bounded(self):
        key = self.html(OTHER)["html_upload_id"]
        self.db.execute("""insert into html_admission.candidate(school_id,school_name,cds_year,source_url,sha256,
            producer_version,source_provenance,notes,chunk_total)
            select 's'||i,'S','2025-26','u','x','1','school_direct','{}',200 from generate_series(1,20) i""")
        self.assertEqual(self.append(key, b"0" * CHUNK * 96, 0), {"complete": False})
        with self.assertRaises(psycopg.errors.ConfigurationLimitExceeded):
            self.append(key, b"0" * CHUNK * 97, 0)
        # A small finished file counts at its own size, not a whole chunk.
        self.db.execute("update html_admission.candidate set chunk_total=null where id<>%s", (key,))
        self.append(key, OTHER)
        self.assertEqual(self.work("status")["retained_bytes"], len(OTHER))
        # An abandoned upload counts for what it left, not for all it once promised.
        self.db.execute("""update html_admission.candidate set chunk_total=200, last_seen_at=now()-interval '2 days'
                           where id<>%s""", (key,))
        self.assertEqual(self.work("status")["retained_bytes"], len(OTHER))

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
            self.db.execute("select html_admission_work('status',null,null)")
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
        self.assertEqual((status["counts"]["receiving"], status["oldest_receiving_at"]), (1, None))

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

    def named(self, name, stored=False):
        return self.db.execute("""select record_source_arrival('example',%s,null,'2025-26',
            'https://example.edu/cds.html',%s,'html','archiver','1',%s)""", (name, sha(PAGE), stored)).fetchone()[0]

    def test_a_different_school_name_or_id_is_never_merged_or_published(self):
        drifts = {"name": lambda key: self.named("Another College"),
                  "id": lambda key: self.append(key, ipeds="999999")}
        for kind, drift in drifts.items():
            for stage in ("receiving", "ready", "bound", "approved", "authorized", "held", "rejected"):
                with self.subTest((kind, stage)), self.db.transaction(force_rollback=True):
                    key = self.html(PAGE)["html_upload_id"]
                    if stage == "receiving":
                        # The first id counts even while the upload is unfinished.
                        self.assertFalse(self.append(key, PAGE * 9000, 0)["complete"])
                    else:
                        self.append(key)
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
                    self.append(key)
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
                    self.named("Example")
                    self.append(key)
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

    def test_each_api_identity_does_only_its_half(self):
        denied = psycopg.errors.InsufficientPrivilege
        self.db.execute("grant select on cds_documents to service_role")
        effective = {role: {name for name, in self.db.execute("""
            select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
            where has_function_privilege(%s,p.oid,'execute') and (n.nspname='html_admission'
              or p.proname in ('record_source_arrival','html_admission_append','html_admission_work'))""", (role,))}
            for role in ("anon", "authenticated", "service_role", "authenticator", "html_admission_publisher")}
        self.assertEqual(effective, {"anon": set(), "authenticated": set(), "authenticator": set(),
                                     "service_role": {"record_source_arrival", "html_admission_append"},
                                     "html_admission_publisher": {"html_admission_work"}})
        for role in effective:
            self.assertEqual(self.db.execute("""select has_schema_privilege(%s,'html_admission','usage'),
                bool_or(has_table_privilege(%s,c.oid,'select,insert,update,delete,truncate'))
                from pg_class c join pg_namespace n on n.oid=c.relnamespace
                where n.nspname='html_admission' and c.relkind='r'""", (role, role)).fetchone(), (False, False))
        self.assertEqual(self.db.execute("""select rolcanlogin, rolinherit, rolsuper, rolbypassrls, rolcreatedb,
            rolcreaterole, rolreplication from pg_roles where rolname='html_admission_publisher'""").fetchone(),
            (False,) * 7)
        private = ("select html_admission.set_state('paused')", "select * from html_admission.chunk",
                   "select * from html_admission.candidate", "update html_admission.control set state='paused'",
                   "select html_admission.file_arrival('a','a',null,'2025-26','u',repeat('a',64),'html','archiver','1',true)")

        def as_role(role):
            # As PostgREST does it: its own login, then one role for one request.
            api.execute("reset role")
            api.execute("set role " + role)

        with psycopg.connect(self.db.info.dsn, autocommit=True) as api:
            api.execute("set session authorization authenticator")
            with self.assertRaises(denied):  # The role is not inherited: only a switch to it helps.
                self.work("status", db=api)
            as_role("service_role")
            reply = self.html(db=api)
            key = reply["html_upload_id"]
            self.assertEqual(set(reply) - {"html_upload_id"}, set("action reason new hold_id document_id cds_year "
                             "source_sha256 storage_path source_url".split()))
            for _ in range(2):  # Written, then replayed. Neither answer carries anything back.
                self.assertEqual(self.append(key, db=api), {"complete": True})
            for role in ("service_role", "anon", "authenticated"):
                as_role(role)
                for action, payload in (("status", {}), ("list", {}), ("bytes", dict(index=0)),
                                        ("bind", dict(request_key="1" * 64, expires_at=int(time.time()) + 60)),
                                        ("decide", dict(disposition="reject", reason="no"))):
                    with self.assertRaises(denied, msg=(role, action)):
                        self.work(action, None if action in ("status", "list") else key, db=api, **payload)
                for sql in private:
                    with self.assertRaises(denied, msg=(role, sql)):
                        api.execute(sql)
            self.assertEqual(self.state(key), ("ready", None))

            as_role("html_admission_publisher")
            for sql in private + ("select * from cds_documents", "select * from source_arrival_holds",
                                  "update cds_documents set school_name='x'"):
                with self.assertRaises(denied, msg=sql):
                    api.execute(sql)
            for call in (lambda: self.html(OTHER, db=api), lambda: self.append(key, db=api)):
                with self.assertRaises(denied):
                    call()
            self.assertEqual(self.work("bytes", key, db=api, index=0)["hex"], PAGE.hex())
            request = dict(request_key="1" * 64)
            for action, payload in (("bind", dict(expires_at=int(time.time()) + 600)),
                                    ("decide", dict(disposition="approve", reason="matched", evidence_sha256="e" * 64,
                                                    rights_clear=True, notice_clear=True, hold_clear=True)),
                                    ("authorize", {}), ("commit", dict(stored_sha256=sha(PAGE)))):
                self.assertTrue(self.work(action, key, db=api, **request, **payload)["ok"], action)
        for role in ("service_role", "anon", "authenticated"):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as api:
                api.execute("set session authorization " + role)
                for other in ("html_admission_publisher", "authenticator"):
                    with self.assertRaises(denied):
                        api.execute("set role " + other)


class Install(test_arrivals.Arrivals):
    """The migration refuses a database where the two identities would not be separate."""

    def test_unsafe_roles_stop_the_migration(self):
        text = migration("20261231100000")
        cases = ("", ROLES + "; create role html_admission_publisher login noinherit",
                 ROLES + "; create role html_admission_publisher nologin inherit",
                 ROLES + "; create role html_admission_publisher noinherit bypassrls",
                 ROLES + "; create role html_admission_publisher noinherit; grant service_role to html_admission_publisher",
                 ROLES + "; create role html_admission_publisher noinherit; grant html_admission_publisher to service_role",
                 # Able to switch to it, though it inherits nothing.
                 ROLES + "; create role html_admission_publisher noinherit; "
                         "grant html_admission_publisher to service_role with inherit false, set true",
                 ROLES + "; create role html_admission_publisher noinherit; create role between; "
                         "grant html_admission_publisher to between; grant between to anon",
                 "create role authenticator login noinherit; grant authenticator to service_role")
        for setup in cases:
            with self.subTest(setup), self.db.transaction(force_rollback=True):
                if setup:
                    self.db.execute(setup)
                body = text[text.index("begin;") + 6:text.rindex("commit;")]
                with self.assertRaisesRegex(psycopg.errors.RaiseException, "html_admission: "), self.db.transaction():
                    self.db.execute(body)
                self.assertIsNone(self.db.execute("select to_regnamespace('html_admission')").fetchone()[0])

    def test_an_owner_that_is_not_a_superuser_can_install_and_run_it(self):
        db = self.db
        db.execute(ROLES + """; create role deployer nologin createrole; grant create on database postgres to deployer;
            alter schema public owner to deployer""")
        for kind, query in (("table", "select oid::regclass from pg_class where relkind='r' and relnamespace="),
                            ("function", "select oid::regprocedure from pg_proc where pronamespace=")):
            for name, in db.execute(f"select x::text from ({query}'public'::regnamespace) q(x)").fetchall():
                db.execute(f"alter {kind} {name} owner to deployer")
        db.execute("set role deployer")
        db.execute(migration("20261231100000"))
        db.execute("select html_admission.set_state('active')")
        with psycopg.connect(db.info.dsn, autocommit=True) as api:
            api.execute("set session authorization authenticator; set role service_role")
            key = Gate.html(self, db=api)["html_upload_id"]
            self.assertEqual(Gate.append(self, key, db=api), {"complete": True})
            api.execute("set role html_admission_publisher")
            self.assertTrue(Gate.work(self, "bytes", key, db=api, index=0)["ok"])


# Reuse the fixture and helpers without running every arrival test again.
for name in dir(test_arrivals.Arrivals):
    if name.startswith("test_"):
        setattr(Gate, name, None)
        setattr(Install, name, None)


if __name__ == "__main__":
    unittest.main()
