"""Exercise the two archive calls in disposable PostgreSQL. No storage or dispatch."""
import json
import unittest
from concurrent.futures import ThreadPoolExecutor

from tools.scorecard.test_apply_postgres import Cluster, MIGRATIONS, pg_binary, psycopg


def migration(version):
    return next(MIGRATIONS.glob(version + "_*.sql")).read_text()


@unittest.skipUnless(psycopg and pg_binary("initdb"), "local PostgreSQL required")
class Arrivals(unittest.TestCase):
    def setUp(self):
        cluster = Cluster()
        self.addCleanup(cluster.stop)
        db = psycopg.connect(cluster.url("postgres"), autocommit=True)
        self.addCleanup(db.close)
        schema = migration("20260413201910")
        db.execute(schema[schema.index("create table public.cds_documents"):schema.index("-- ─── cleaners")])
        db.execute("""
            alter table cds_documents add column ipeds_id text, add column detected_year text,
              add column source_http_last_modified timestamptz, add column source_gone_at timestamptz,
              add column data_quality_flag text;
        """)
        db.execute(migration("20260419100000"))
        db.execute(migration("20260604170000"))
        db.execute(migration("20260818120000").split("-- Append freshness")[0] + "commit;")
        db.execute(migration("20261226204700"))
        db.execute(migration("20261226210000"))

        self.db = db

    def test_interruption_and_competing_file(self):
        db = self.db

        def record(digit, stored=False):
            return db.execute("""
                select record_source_arrival('example','Example',null,'2025-26',
                  'https://example.edu/file.pdf',%s,'pdf','archiver','1',%s)
            """, (digit * 64, stored)).fetchone()[0]["action"]

        self.assertEqual(record("a"), "fresh")
        self.assertEqual(record("b"), "held")
        db.execute("alter table cds_publish_events add constraint interrupted check(false)")
        with self.assertRaises(psycopg.errors.CheckViolation):
            record("a", True)
        for table in ("cds_documents", "cds_artifacts", "cds_publish_events"):
            self.assertEqual(db.execute("select count(*) from " + table).fetchone(), (0,))
        self.assertEqual(db.execute("select count(*) from source_arrival_holds where reason='pending_upload'")
                         .fetchone(), (1,))
        db.execute("alter table cds_publish_events drop constraint interrupted")
        self.assertEqual(record("a"), "fresh")
        self.assertEqual(record("a", True), "inserted")
        self.assertEqual(record("a", True), "unchanged")
        for _ in range(2):
            self.assertEqual(record("c"), "held")
        self.assertEqual(db.execute("select reason from source_arrival_holds order by reason").fetchall(),
                         [("competing_arrival",), ("different_bytes",)])
        db.execute("update cds_documents set participation_status='withdrawn', removed_at=now()")
        self.assertEqual(record("c"), "held")
        self.assertEqual(db.execute("select participation_status, source_sha256 from cds_documents").fetchall(),
                         [("withdrawn", "a" * 64)])
        self.assertEqual(db.execute("select sha256 from cds_artifacts").fetchall(), [("a" * 64,)])
        self.assertEqual(db.execute("select source_sha256 from cds_publish_events").fetchall(), [("a" * 64,)])

    def test_package_identity_uses_originals_before_and_after_commit(self):
        def package(parts, stored=False, bundle="f"):
            rows = [{"sha256": h * 64, "storage_path": h + ".pdf", "notes": {}} for h in parts]
            return self.db.execute("""
                select record_source_arrival('example','Example',null,'2025-26',
                  'https://example.edu/file.pdf',%s,'pdf','archiver','1',%s,p_parts=>%s,p_notes=>%s)
            """, (bundle * 64, stored, json.dumps(rows),
                  json.dumps({"source_package": {"parts": rows}}))).fetchone()[0]["action"]

        self.db.execute("""
          insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
          values ('original','Original','2025-26','withdrawn',repeat('d',64))
        """)
        self.assertEqual(package("ad"), "held")
        self.assertEqual(package("ab"), "fresh")
        self.assertEqual(package("ac"), "held")
        # Another writer cannot reserve one original from the pending package.
        separate = """select record_source_arrival('other','Other',null,'2025-26',
                       'https://example.edu/one.pdf',repeat('a',64),'pdf','archiver','1',false)"""
        self.assertEqual(self.db.execute(separate).fetchone()[0]["reason"], "competing_arrival")
        self.assertEqual(package("ab", True), "inserted")
        self.assertEqual(self.db.execute(separate).fetchone()[0]["reason"], "known_digest")
        self.assertEqual(package("ba"), "held")
        self.assertEqual(package("ac"), "held")
        self.assertEqual(package("ab", bundle="e"), "unchanged")
        self.assertEqual(self.db.execute("select count(*) from cds_artifacts").fetchone(), (3,))
        self.assertEqual(self.db.execute("select count(*) from cds_publish_events").fetchone(), (1,))

    def test_missing_history_cannot_resurface_a_withdrawal(self):
        db = self.db
        db.execute("""
            insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
            values ('original','Original','2025-26','withdrawn',repeat('b',64))
        """)
        replay = """select record_source_arrival('other','Other',null,'2025-26',
                     'https://example.edu/file.pdf',repeat('b',64),'pdf','archiver','1',false)"""
        self.assertEqual(db.execute(replay).fetchone()[0]["reason"], "known_digest")
        for status in ("withdrawn", "published", "verified_absent"):
            db.execute("update cds_documents set removed_at=now(), participation_status=%s", (status,))
            for field in ("source_url='another'", "source_sha256=repeat('a',64)", "extraction_status='failed'"):
                with self.assertRaisesRegex(psycopg.errors.RaiseException, "explicit restoration"):
                    db.execute("update cds_documents set " + field)
        db.execute("update cds_documents set participation_status='published',removed_at=null")
        db.execute("update cds_documents set source_url='reviewed'")
        self.assertEqual(db.execute("select count(*) from cds_publish_events").fetchone(), (0,))

    def arrive(self, producer, digit="a", stored=False, school="example", year="2025-26", parts="",
               url="https://example.edu/file.pdf", db=None):
        rows = [{"sha256": h * 64, "storage_path": h + ".pdf", "notes": {}} for h in parts]
        return (db or self.db).execute("""
            select record_source_arrival(%s,'Example',null,%s,%s,%s,'pdf',%s,'1',%s,
              p_parts=>%s,p_notes=>%s)
        """, (school, year, url, digit * 64, producer, stored, json.dumps(rows),
              json.dumps({"source_package": {"parts": rows}} if rows else {}))).fetchone()[0]

    def counts(self):
        return tuple(self.db.execute("select count(*) from " + t).fetchone()[0]
                     for t in ("cds_documents", "cds_artifacts", "cds_publish_events"))

    def test_only_the_archiver_can_file_a_new_document(self):
        # A retry that claims to have stored the bytes, even as the first call, is held too.
        for producer in ("headless_download", "Archiver", "archiver ", ""):
            with self.subTest(producer), self.db.transaction(force_rollback=True):
                first = self.arrive(producer, stored=True)
                self.assertEqual((first["action"], first["reason"], first["new"]), ("held", "review_required", True))
                for stored in (False, True):
                    again = self.arrive(producer, stored=stored)
                    self.assertEqual((again["reason"], again["hold_id"], again["new"]),
                                     ("review_required", first["hold_id"], False))
                self.assertEqual(self.counts(), (0, 0, 0))
                self.assertEqual(self.db.execute("select count(*) from source_arrival_holds").fetchone(), (1,))
        with self.assertRaises(psycopg.errors.NotNullViolation):
            self.arrive(None)

    def test_the_archiver_cannot_file_bytes_awaiting_review(self):
        hold = self.arrive("headless_download")["hold_id"]
        for args in ({}, {"stored": True}, {"school": "other"}, {"year": "2024-25"},
                     {"digit": "f", "parts": "ab"}):
            self.assertEqual(self.arrive("archiver", **args)["reason"], "competing_arrival", args)
        self.assertEqual(self.counts(), (0, 0, 0))
        # A file held only because it overlaps does not spread the hold to its other parts.
        self.assertEqual(self.arrive("archiver", "b", school="third")["action"], "fresh")
        # Removing the reviewed hold is what lets the archiver file it. The other producer still cannot.
        self.db.execute("delete from source_arrival_holds where id=%s", (hold,))
        self.assertEqual(self.arrive("archiver")["action"], "fresh")
        self.assertEqual(self.arrive("archiver", stored=True)["action"], "inserted")
        self.assertEqual(self.counts(), (1, 1, 1))
        # On a known slot every producer gets the same answers as before.
        self.assertEqual(self.arrive("headless_download")["action"], "unchanged")
        self.assertEqual(self.arrive("headless_download", "c")["reason"], "different_bytes")

    def test_another_producer_cannot_use_or_block_the_archivers_reservation(self):
        self.assertEqual(self.arrive("archiver")["action"], "fresh")
        for stored in (False, True):
            self.assertEqual(self.arrive("headless_download", stored=stored)["reason"], "review_required")
        self.assertEqual(self.counts(), (0, 0, 0))
        self.assertEqual(self.arrive("archiver")["action"], "fresh")
        self.assertEqual(self.arrive("archiver", stored=True)["action"], "inserted")
        self.assertEqual(self.counts(), (1, 1, 1))

    def test_held_packages_differ_by_their_ordered_originals(self):
        held = [self.arrive("headless_download", "f", parts=p) for p in ("ab", "ba", "ac", "ab")]
        self.assertEqual([h["new"] for h in held], [True, True, True, False])
        self.assertEqual(held[0]["hold_id"], held[3]["hold_id"])
        self.assertEqual(self.db.execute("""select count(distinct incoming_parts), count(distinct incoming_sha256)
                                            from source_arrival_holds""").fetchone(), (3, 1))

    def test_a_new_address_is_a_new_hold(self):
        held = [self.arrive("headless_download", url="https://example.edu/" + name) for name in ("1", "2", "1")]
        self.assertEqual([h["new"] for h in held], [True, True, False])

    def test_simultaneous_reports_leave_one_hold(self):
        def report(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                return self.arrive("headless_download", db=db)["new"]

        with ThreadPoolExecutor(8) as pool:
            self.assertEqual(sum(pool.map(report, range(24))), 1)
        self.assertEqual(self.db.execute("select count(*) from source_arrival_holds").fetchone(), (1,))

    def test_held_bytes_cannot_be_filed_under_another_school_or_year(self):
        elsewhere = ({"school": "other"}, {"year": "2023-24"})

        def blocked(digit, parts=""):
            package = {"digit": "e", "parts": "9" + (parts[:1] or digit)}
            for place in elsewhere:
                for args in ({"digit": digit, "parts": parts}, package):
                    # Rolled back, so each case meets only the hold under test.
                    for producer, reason in (("archiver", "competing_arrival"), ("headless_download", "review_required")):
                        for stored in (False, True):
                            with self.db.transaction(force_rollback=True):
                                got = self.arrive(producer, stored=stored, **args, **place)
                                self.assertEqual((got["action"], got["reason"]), ("held", reason), (args, place))

        self.arrive("archiver")
        self.arrive("archiver", stored=True)
        # An upload already reserved elsewhere can finish after the same bytes are held here.
        self.assertEqual(self.arrive("archiver", "d", school="third")["action"], "fresh")
        for producer in ("archiver", "headless_download"):
            self.assertEqual(self.arrive(producer, "d")["reason"], "different_bytes")
        self.assertEqual(self.arrive("archiver", "d", school="third", stored=True)["action"], "inserted")

        before = self.counts()
        self.assertEqual(self.arrive("archiver", "b")["reason"], "different_bytes")
        blocked("b")
        self.assertEqual(self.arrive("archiver", "f", parts="12")["reason"], "different_bytes")
        blocked("f", parts="12")
        self.db.execute("update cds_documents set participation_status='withdrawn' where school_id='example'")
        self.assertEqual(self.arrive("archiver", "c")["reason"], "taken_down")
        blocked("c")
        self.assertEqual(self.counts(), before)

    def test_withdrawn_bytes_stay_held_after_the_document_moves_on(self):
        self.db.execute("""insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256)
                           values ('original','Original','2025-26','withdrawn',repeat('b',64))""")
        self.assertEqual(self.arrive("archiver", "b")["reason"], "known_digest")
        self.db.execute("update cds_documents set participation_status='published'")
        self.db.execute("update cds_documents set source_sha256=repeat('c',64)")
        self.assertEqual(self.arrive("archiver", "b")["reason"], "competing_arrival")

    def test_a_returning_prior_digest_is_a_new_conflict(self):
        self.arrive("archiver")
        document = self.arrive("archiver", stored=True)["document_id"]
        first = self.arrive("archiver", "b")
        self.assertFalse(self.arrive("archiver", "b")["new"])
        for digit in "ca":
            self.db.execute("""insert into cds_artifacts(document_id,kind,producer,producer_version,storage_path,sha256,created_at)
                               values (%s,'source','fixture','1','x',%s,clock_timestamp())""", (document, digit * 64))
            self.db.execute("update cds_documents set source_sha256=%s", (digit * 64,))
        again = self.arrive("archiver", "b")
        self.assertTrue(again["new"])
        self.assertNotEqual(again["hold_id"], first["hold_id"])
        self.assertEqual(self.db.execute("""
            select count(*), count(distinct prior_sha256), count(distinct prior_artifact_id),
                   bool_and(prior_sha256 = s.sha256)
            from source_arrival_holds h join cds_artifacts s on s.id = h.prior_artifact_id""").fetchone(),
            (2, 1, 2, True))

    def test_only_the_service_role_reaches_the_function_and_the_holds(self):
        call = """select has_function_privilege(%s, oid, 'execute') from pg_proc where proname='record_source_arrival'"""
        for role, allowed in (("anon", False), ("authenticated", False), ("service_role", True)):
            self.assertEqual(self.db.execute(call, (role,)).fetchall(), [(allowed,)])
            self.assertEqual([self.db.execute("select has_table_privilege(%s,'source_arrival_holds',%s)", (role, p))
                              .fetchone()[0] for p in ("select", "insert", "update", "delete")],
                             [allowed, False, False, False])

    def test_private_triage(self):
        from pathlib import Path
        from uuid import uuid4

        run = uuid4()
        self.db.execute("create table archive_queue(enqueued_run_id uuid, school_id text, status text)")
        self.db.execute("insert into archive_queue values (%s,'example','done'),(%s,'other','failed_permanent')",
                        (run, run))
        query = Path(__file__).with_name("triage.sql").read_text().replace(":'run'", "%s")

        def report():
            with self.db.transaction():
                self.db.execute("set transaction read only")
                rows = self.db.cursor(row_factory=psycopg.rows.dict_row).execute(query, (run,)).fetchall()
            self.assertTrue(all(r["disposition"] == "unresolved" for r in rows))
            self.assertNotIn("example.edu", str(rows))
            return {r["hold_id"]: r for r in rows}

        self.arrive("archiver")
        self.arrive("archiver", stored=True)
        changed = self.arrive("archiver", "b")["hold_id"]
        self.assertEqual(self.arrive("archiver", "b")["hold_id"], changed)
        moved = self.arrive("archiver", url="https://new.example.edu/report")["hold_id"]
        repeat = self.arrive("archiver", url="https://new.example.edu/copy")["hold_id"]
        rows = report()
        self.assertEqual(rows[changed]["input"], "changed")
        self.assertEqual(rows[changed]["queue_status"], "done")
        self.assertEqual(rows[moved]["input"], "same")
        self.assertEqual(rows[moved]["origin"], "changed")
        self.assertEqual(rows[moved]["repeat_ids"], [repeat])
        with self.db.transaction(force_rollback=True):
            self.db.execute("update cds_documents set source_provenance='operator_manual',data_quality_flag='test'")
            self.assertEqual(report()[moved]["provenance"], "changed")
            self.assertEqual(report()[changed]["priority"], 2)
            self.db.execute("update cds_documents set participation_status='withdrawn'")
            self.assertEqual(report()[changed]["priority"], 1)

        def package(parts, stored=False):
            return self.arrive("archiver", "c", stored, school="other", parts=parts)

        package("12")
        package("12", True)
        reversed_id = package("21")["hold_id"]
        before = self.counts()
        row = report()[reversed_id]
        self.assertEqual((row["queue_status"], row["parts"], row["input"]),
                         ("failed_permanent", "reordered", "changed"))
        self.assertEqual(self.counts(), before)
        for switch in (self.arrive("archiver", "f", parts="78"),
                       self.arrive("archiver", "e", school="other")):
            change = report()[switch["hold_id"]]
            self.assertEqual((change["parts"], change["input"]), ("changed", "changed"))
            self.assertIn("changed_input", change["concerns"])
            self.assertNotIn("incomplete_record", change["concerns"])
        self.db.execute("update cds_artifacts set created_at=created_at - interval '1 day' where kind='source_part'")
        self.assertEqual(report()[reversed_id]["parts"], "missing")
        self.db.execute("delete from cds_artifacts where kind='source_part'")
        self.assertEqual(report()[reversed_id]["input"], "unknown")
