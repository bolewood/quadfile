"""Exercise the private replacement quarantine in disposable PostgreSQL. Synthetic bytes, no storage, no network."""
import base64
import copy
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256

from tools.editions import test_arrivals
from tools.scorecard.test_apply_postgres import pg_binary, psycopg

CHUNK = 2 * 1024 * 1024
MIB = 1024 * 1024
OLD, NEW = "https://example.edu/old.pdf", "https://example.edu/new.pdf"
PRIVATE = "replacement_quarantine."


def digest(body):
    return sha256(body).hexdigest()


def package(parts, clock="1"):
    return {"source_package": {"assembled_at": clock, "parts": [
        {"sort_order": i, "sha256": digest(b), "source_url": f"https://example.edu/{i}", "final_url":
         f"https://example.edu/{i}.pdf", "source_http_last_modified": clock} for i, b in enumerate(parts, 1)]}}


def part_urls(parts):
    return [[f"https://example.edu/{i}", f"https://example.edu/{i}.pdf"] for i in range(1, len(parts) + 1)]


@unittest.skipUnless(psycopg and pg_binary("initdb"), "local PostgreSQL required")
class Quarantine(unittest.TestCase):
    def setUp(self):
        test_arrivals.Arrivals.setUp(self)
        # Supabase grants new objects to the API roles by name. The migration must undo that.
        self.db.execute("""
            alter default privileges grant all on tables to anon, authenticated, service_role;
            alter default privileges grant all on sequences to anon, authenticated, service_role;
            alter default privileges grant execute on functions to anon, authenticated, service_role;
            alter default privileges grant usage on schemas to anon, authenticated, service_role;
        """)
        self.db.execute(test_arrivals.migration("20261229120000"))
        self.document = self.file_incumbent(b"old")

    # ── helpers ──

    def one(self, query, args=(), db=None):
        return (db or self.db).execute(query, args).fetchone()[0]

    def record(self, body, stored=False, url=NEW, parts=(), school="example", year="2025-26", producer="archiver",
               provenance="school_direct", clock="1"):
        notes = package(parts, clock) if parts else {}
        rows = [{"sha256": digest(b), "storage_path": digest(b) + ".pdf", "notes": {}} for b in parts]
        arrival = {"school_id": school, "cds_year": year, "source_url": url, "source_provenance": provenance,
                   "source_sha256": digest(body), "ext": "pdf", "notes": notes}
        result = self.one("""select record_source_arrival(%s,'Example',null,%s,%s,%s,'pdf',%s,'1',%s,%s,
                             p_notes=>%s,p_parts=>%s)""",
                          (school, year, url, digest(body), producer, stored, provenance, json.dumps(notes),
                           json.dumps(rows)))
        return result, arrival

    def file_incumbent(self, body, **kw):
        kw.setdefault("url", OLD)
        self.assertEqual(self.record(body, **kw)[0]["action"], "fresh")
        return self.record(body, stored=True, **kw)[0]["document_id"]

    def hold(self, body=b"new", parts=(), **kw):
        result, arrival = self.record(body, parts=parts, **kw)
        self.assertEqual(result["reason"], "different_bytes")
        return result["hold_id"], arrival, [body, *parts]

    def grant(self, parts=(), ttl="1 day", url=NEW, prior=OLD, rights=True, clear=True, document=None):
        document = document or self.document
        artifact = self.one("""select id from cds_artifacts where document_id=%s and kind='source'
                               order by created_at desc limit 1""", (document,))
        return self.one(f"select {PRIVATE}grant_clearance(%s,%s,%s,%s,%s,%s,%s,'case-1',%s::interval)",
                        (document, artifact, prior, url, json.dumps(part_urls(parts)), rights, clear, ttl))

    def call(self, hold, arrival, files, db=None):
        return self.one("select quarantine_replacement(%s,%s,%s)",
                        (hold, json.dumps(arrival), json.dumps(files)), db)

    def chunks(self, bodies):
        sizes = [len(b) for b in bodies]
        for i, body in enumerate(bodies):
            for at in range(0, len(body), CHUNK):
                yield {"sizes": sizes, "file": i, "offset": at, "data": base64.b64encode(body[at:at + CHUNK]).decode()}

    def ask(self, held, db=None):
        return self.call(held[0], held[1], {"sizes": [len(b) for b in held[2]]}, db)

    def send(self, held, db=None):
        for chunk in self.chunks(held[2]):
            answer = self.call(held[0], held[1], chunk, db)
            if answer != "ready":
                break
        return answer

    def read(self, hold, file=0):
        rows = self.db.execute(f"select content from {PRIVATE}read_capture(%s,%s)", (hold, file)).fetchall()
        return b"".join(r[0] for r in rows) if rows else None

    def count(self, table="capture"):
        return self.one(f"select count(*) from {PRIVATE}{table}")

    def public_state(self):
        return [self.db.execute(f"select to_jsonb(t) from {t} t order by id").fetchall()
                for t in ("cds_documents", "cds_artifacts", "cds_publish_events", "source_arrival_holds")]

    # ── tests ──

    def test_off_until_cleared_then_private_and_harmless(self):
        held = self.hold()
        before = self.public_state()
        self.assertEqual((self.ask(held), self.send(held)), ("unavailable", "unavailable"))
        self.grant()
        self.assertEqual(self.ask(held), "ready")
        self.assertEqual(self.count(), 0)  # nothing reserved
        self.assertEqual(self.send(held), "stored")
        self.assertEqual((self.ask(held), self.send(held), self.count()), ("stored", "stored", 1))
        with self.db.transaction():
            self.db.execute("set transaction read only")
            self.assertEqual(self.read(held[0]), b"new")
        self.assertIsNone(self.read(held[0], 1))
        self.assertEqual(self.public_state(), before)

    def test_only_the_owner_reaches_anything_but_the_write_call(self):
        call = "public.quarantine_replacement(bigint,jsonb,jsonb)"
        for role in ("anon", "authenticated", "service_role"):
            self.assertEqual(self.one("select has_function_privilege(%s,%s,'execute')", (role, call)),
                             role == "service_role")
            self.assertFalse(self.one("select has_schema_privilege(%s,'replacement_quarantine','usage,create')", (role,)))
            self.assertEqual(self.db.execute("""
                select p.proname from pg_proc p where p.pronamespace='replacement_quarantine'::regnamespace
                  and has_function_privilege(%(r)s, p.oid, 'execute')
                union all select c.relname from pg_class c where c.relnamespace='replacement_quarantine'::regnamespace
                  and ((c.relkind='r' and has_table_privilege(%(r)s, c.oid,
                        'select,insert,update,delete,truncate,references,trigger'))
                    or (c.relkind='S' and has_sequence_privilege(%(r)s, c.oid, 'usage,select,update')))
                """, {"r": role}).fetchall(), [])
        self.assertEqual(self.one("""select count(*) from pg_class where relkind='r' and not relrowsecurity
            and relnamespace='replacement_quarantine'::regnamespace"""), 0)
        held = self.hold()
        self.grant()
        with psycopg.connect(self.db.info.dsn, autocommit=True) as service:
            service.execute("set role service_role")
            self.assertEqual(self.send(held, service), "stored")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                service.execute(f"select * from {PRIVATE}read_capture(1,0)")

    def test_chunks_are_serial_exact_and_resumable(self):
        parts = [b"a" * (CHUNK + 5), b"b" * 7]
        held = self.hold(b"z" * (2 * CHUNK + 1), parts)
        self.grant(parts)
        sent = list(self.chunks(held[2]))
        self.assertEqual([(c["file"], c["offset"]) for c in sent],
                         [(0, 0), (0, CHUNK), (0, 2 * CHUNK), (1, 0), (1, CHUNK), (2, 0)])
        say = lambda c: self.call(held[0], held[1], c)
        self.assertEqual(say(sent[1]), "unavailable")  # nothing before it
        self.assertEqual(self.count(), 0)
        self.assertEqual(say(sent[0]), "ready")
        self.assertEqual(say(sent[2]), "unavailable")
        self.assertEqual(say(sent[3]), "unavailable")
        for change in ({"offset": 1}, {"offset": -1}, {"offset": 4 * CHUNK}, {"offset": "0"}, {"file": 3}, {"file": 999999},
                       {"file": -1}, {"file": None}, {"data": sent[0]["data"][:-4]}, {"data": "!" * len(sent[0]["data"])},
                       {"data": 1}, {"extra": 1}, {"sizes": []}, {"sizes": [1, 2]}, {"sizes": "x"}, {"sizes": [0, 1, 2]},
                       {"sizes": [1.5, 1, 2]}, {"sizes": [CHUNK, CHUNK + 5, 7]},
                       {"data": base64.b64encode(b"y" * CHUNK).decode()}):
            self.assertEqual(say({**sent[0], **change}), "unavailable", list(change.items())[0][0])
        self.assertEqual(say({k: v for k, v in sent[0].items() if k != "data"}), "unavailable")
        for chunk in sent[1:4]:
            self.assertEqual(say(chunk), "ready")
            self.assertIsNone(self.read(held[0]))  # file 0 is whole, the set is not
        rows = self.count("chunk")
        self.assertEqual(self.ask(held), "ready")
        self.assertEqual(self.send(held), "stored")  # a later encounter starts from the beginning
        self.assertEqual((rows, self.count("chunk"), self.count()), (4, 6, 1))
        self.assertEqual([self.read(held[0], i) for i in range(3)], held[2])
        # A hole anywhere hides every file in the set, and the set can then be sent again.
        self.db.execute(f"delete from {PRIVATE}chunk where file_order=1 and chunk_order=0")
        self.assertEqual([self.read(held[0], i) for i in range(3)], [None] * 3)
        self.assertEqual(self.ask(held), "ready")
        self.assertEqual(self.send(held), "stored")
        self.db.execute(f"update {PRIVATE}chunk set content=set_byte(content,0,1) where file_order=2")
        self.assertIsNone(self.read(held[0], 2))

    def test_wrong_bytes_leave_nothing(self):
        held = self.hold()
        self.grant()
        self.assertEqual(self.send((*held[:2], [b"bad"])), "unavailable")
        self.assertEqual(self.count(), 0)
        self.assertEqual(self.send(held), "stored")

    def test_arrival_must_equal_the_hold(self):
        parts = [b"one", b"two"]
        hold, arrival, bodies = self.hold(b"both", parts)
        self.grant(parts)
        for key in arrival:
            for value in ("other", None, 1):
                self.assertEqual(self.ask((hold, {**arrival, key: value}, bodies)), "unavailable", key)
            self.assertEqual(self.ask((hold, {k: v for k, v in arrival.items() if k != key}, bodies)), "unavailable")
        self.assertEqual(self.ask((hold, {**arrival, "school_name": "x"}, bodies)), "unavailable")
        for field in ("sort_order", "sha256", "source_url", "final_url"):
            changed = copy.deepcopy(arrival)
            changed["notes"]["source_package"]["parts"][1][field] = "x"
            self.assertEqual(self.ask((hold, changed, bodies)), "unavailable", field)
        changed = copy.deepcopy(arrival)
        changed["notes"]["source_package"]["parts"].reverse()
        self.assertEqual(self.ask((hold, changed, bodies)), "unavailable")
        for args in ((None, arrival, {"sizes": [1]}), (hold + 99, arrival, {"sizes": [1]}), (hold, [], {"sizes": [1]}),
                     (hold, arrival, []), (hold, arrival, {}), (hold, arrival, None)):
            self.assertEqual(self.call(*args), "unavailable")
        self.assertEqual(self.ask((hold, arrival, bodies)), "ready")

    def test_same_assembly_distinct_originals(self):
        first = self.hold(b"same", [b"a1", b"a2"])
        second = self.hold(b"same", [b"b1", b"b2"])
        self.assertNotEqual(first[0], second[0])
        self.grant(first[2][1:])
        for held in (first, second):
            self.assertEqual(self.send(held), "stored")
        for key, _, bodies in (first, second):
            self.assertEqual([self.read(key, i) for i in range(3)], bodies)

    def test_retry_with_new_clocks_or_new_assembly_is_the_same_input(self):
        parts = [b"one", b"two"]
        first = self.hold(b"both", parts)
        self.grant(parts)
        self.assertEqual(self.call(first[0], first[1], next(self.chunks(first[2]))), "ready")
        again = self.hold(b"both", parts, clock="2")
        self.assertEqual(again[0], first[0])
        self.assertNotEqual(again[1], first[1])
        rebuilt = self.hold(b"both, reassembled", parts, clock="3")
        self.assertNotEqual(rebuilt[0], first[0])
        self.assertEqual(self.ask(rebuilt), "unavailable")  # the unfinished set has other bytes
        self.assertEqual(self.send(again), "stored")
        self.assertEqual((self.ask(rebuilt), self.send(rebuilt), self.count()), ("stored", "stored", 1))
        self.assertIsNone(self.read(rebuilt[0]))

    def test_clearance_is_exact_short_and_complete(self):
        for bad in ({"rights": False}, {"rights": None}, {"clear": False}, {"ttl": "169 hours"}, {"ttl": "0"},
                    {"ttl": None}, {"prior": NEW}, {"url": ""}, {"url": None}):
            with self.subTest(bad), self.assertRaises(psycopg.Error):
                self.grant(**bad)
        parts = [b"one", b"two"]
        single, packaged = self.hold(), self.hold(b"both", parts)
        self.grant(url=NEW + "?v=2")
        self.assertEqual(self.ask(single), "unavailable")
        self.grant()
        self.assertEqual((self.ask(single), self.ask(packaged)), ("ready", "unavailable"))
        self.grant(parts[:1])
        self.assertEqual(self.ask(packaged), "unavailable")
        self.grant(parts)
        self.assertEqual(self.ask(packaged), "ready")
        self.db.execute("update cds_documents set source_url='https://example.edu/moved.pdf'")
        self.assertEqual((self.ask(single), self.ask(packaged)), ("unavailable", "unavailable"))

    def test_only_school_direct_archiver_holds(self):
        mirror = self.hold(b"m", provenance="mirror_college_transitions")
        manual = self.hold(b"o", provenance="operator_manual")
        headless = self.hold(b"h", producer="headless_download")
        held = self.hold()
        self.grant()
        self.assertEqual([self.ask(h) for h in (mirror, manual, headless, held)], ["unavailable"] * 3 + ["ready"])
        for provenance in ("mirror_college_transitions", "operator_manual"):
            with self.db.transaction(force_rollback=True):
                self.db.execute("update cds_documents set source_provenance=%s", (provenance,))
                self.assertEqual(self.ask(held), "unavailable")
                with self.assertRaisesRegex(psycopg.Error, "incumbent"), self.db.transaction():
                    self.grant()

    def test_any_restriction_blocks_capture_and_reading(self):
        parts = [b"one", b"two"]
        held = self.hold(b"both", parts)
        stored = self.hold(b"kept")
        self.grant(parts)
        self.grant()
        self.assertEqual(self.send(stored), "stored")
        elsewhere = """insert into cds_documents(school_id,school_name,cds_year,participation_status,source_sha256,
                       data_quality_flag,detected_year,sub_institutional) values (%s,'X',%s,%s,%s,%s,%s,%s)"""
        a_hold = """insert into source_arrival_holds(school_id,cds_year,reason,incoming_sha256,prior_sha256,source_url,
                    source_provenance,producer,ext,notes,bytes_stored)
                    values (%s,%s,%s,%s,%s,'u','school_direct','archiver','pdf',%s,false)"""
        own = "update cds_documents set "
        year, prior = "2025-26", digest(b"old")
        both = {  # blocks the new capture and the stored one
            "withdrawn": (own + "participation_status='withdrawn'",),
            "absent": (own + "participation_status='verified_absent'",),
            "removed": (own + "removed_at=now()",),
            "gone": (own + "source_gone_at=now()",),
            "flagged": (own + "data_quality_flag='wrong_file'",),
            "campus": (own + "sub_institutional='x'",),
            "year": (own + "detected_year='2024-25'",),
            "unknown year": (own + "cds_year='unknown'",),
            "digest drift": (own + "source_sha256=repeat('9',64)",),
            "newer source": ("""insert into cds_artifacts(document_id,kind,producer,producer_version,storage_path,sha256)
                select id,'source','x','1','x',source_sha256 from cds_documents""",),
            "flagged filing shares predecessor": (elsewhere, ("o", "2019-20", "published", prior, "wrong_file", None, None)),
            "clean filing shares predecessor": (elsewhere, ("o", "2019-20", "published", prior, None, None, None)),
            "same year sibling": (elsewhere, ("example", year, "published", None, None, None, "campus")),
            "year detected elsewhere": (elsewhere, ("example", "2024-25", "withdrawn", None, None, year, None)),
            "takedown hold on predecessor": (a_hold, ("o", "2019-20", "taken_down", prior, None, "{}")),
            "hold naming predecessor": (a_hold, ("o", "2019-20", "flagged", "8" * 64, prior, "{}")),
            "open hold for the slot": (a_hold, ("example", year, "review_required", "8" * 64, None, "{}")),
        }
        for name, statement in both.items():
            with self.subTest(name), self.db.transaction(force_rollback=True):
                self.db.execute(*statement)
                self.assertEqual((self.ask(held), self.ask(stored)), ("unavailable", "unavailable"))
                self.assertIsNone(self.read(stored[0]))
                self.assertEqual(self.one(f"select {PRIVATE}sweep()"), 1)
        one = digest(b"one")
        for name, statement in {
            "withdrawn filing has an original": (elsewhere, ("o", "2019-20", "withdrawn", one, None, None, None)),
            "hold has an original": (a_hold, ("o", "2019-20", "taken_down", "8" * 64, None, json.dumps(package(parts)))),
        }.items():
            with self.subTest(name), self.db.transaction(force_rollback=True):
                self.db.execute(*statement)
                self.assertEqual((self.ask(held), self.ask(stored)), ("unavailable", "stored"))
        self.assertEqual((self.ask(held), self.read(stored[0])), ("ready", b"kept"))
        for table in ("cds_artifacts", "cds_publish_events"):
            with self.subTest(table), self.db.transaction(force_rollback=True):
                other = self.one("""insert into cds_documents(school_id,school_name,cds_year)
                                    values ('o','X','2019-20') returning id""")
                if table == "cds_artifacts":
                    self.db.execute("""insert into cds_artifacts(document_id,kind,producer,producer_version,storage_path,sha256)
                                       values (%s,'source_part','x','1','x',%s)""", (other, one))
                else:
                    self.db.execute("""insert into cds_publish_events(school_id,document_id,cds_year,event_type,
                        source_provenance,source_sha256) values ('o',%s,'2019-20','inserted','school_direct',%s)""", (other, one))
                self.assertEqual(self.ask(held), "unavailable")

    def test_incomplete_packaged_incumbent_is_refused(self):
        parts = [b"p1", b"p2"]
        document = self.file_incumbent(b"bundle", parts=parts, school="packed", url=OLD)
        held = self.hold(school="packed")
        self.grant(document=document)
        self.assertEqual(self.ask(held), "ready")
        for change in ("delete from cds_artifacts where kind='source_part' and sha256=%s",
                       "update cds_artifacts set created_at=created_at-interval '1 day' where kind='source_part' and sha256=%s",
                       "update cds_artifacts set notes='{}' where %s<>'' and kind='source' and notes ? 'source_package'",
                       """update cds_artifacts set notes='{"source_package":{}}' where %s<>'' and notes ? 'source_package'"""):
            with self.subTest(change), self.db.transaction(force_rollback=True):
                self.assertEqual(self.db.execute(change, (digest(b"p2"),)).rowcount, 1)
                self.assertEqual(self.ask(held), "unavailable")

    def test_restriction_midway_stops_the_set(self):
        held = self.hold(b"n" * (CHUNK + 1))
        self.grant()
        first, last = self.chunks(held[2])
        self.assertEqual(self.call(held[0], held[1], first), "ready")
        with self.db.transaction(force_rollback=True):
            self.db.execute("update cds_documents set data_quality_flag='x'")
            self.assertEqual(self.call(held[0], held[1], last), "unavailable")
            self.assertEqual(self.one(f"select {PRIVATE}sweep()"), 1)
        # A restriction that lands while the last file is hashed is seen before the set is finished.
        self.db.execute(f"""
            create function restrict_now() returns trigger language plpgsql as $$ begin
              update public.cds_documents set data_quality_flag='late'; return null; end $$;
            create trigger late after update of received_bytes on {PRIVATE}capture
              for each row when (new.received_bytes = new.total_bytes) execute function restrict_now()""")
        self.assertEqual(self.call(held[0], held[1], last), "unavailable")
        self.assertEqual(self.count(), 0)

    def test_older_snapshots_are_refused(self):
        held = self.hold()
        self.grant()
        for level in ("repeatable read", "serializable"):
            with self.db.transaction():
                self.db.execute("set transaction isolation level " + level)
                self.assertEqual((self.ask(held), self.send(held)), ("unavailable", "unavailable"))
        self.assertEqual(self.send(held), "stored")
        with psycopg.connect(self.db.info.dsn) as reader:
            reader.execute("set transaction isolation level repeatable read")
            query = f"select count(*) from {PRIVATE}read_capture(%s,0)"
            self.assertEqual(self.one(query, (held[0],), reader), 0)
            self.db.execute("update cds_documents set participation_status='withdrawn'")
            self.assertEqual(self.one(query, (held[0],), reader), 0)

    def test_expiry_revocation_and_renewal(self):
        held = self.hold(b"n" * (CHUNK + 1))
        first, last = self.chunks(held[2])
        clearance = self.grant(ttl="168 hours")
        self.call(held[0], held[1], first)
        life = f"select expires_at - started_at from {PRIVATE}capture"
        self.assertEqual(self.one(life).total_seconds(), 3600)
        # An hour later the unfinished set is gone, and only its beginning is accepted.
        self.db.execute(f"update {PRIVATE}capture set expires_at=clock_timestamp()-interval '1 second'")
        self.assertEqual(self.call(held[0], held[1], last), "unavailable")
        self.assertEqual((self.count(), self.send(held)), (0, "stored"))
        self.assertLessEqual(self.one(f"select expires_at - completed_at from {PRIVATE}capture").total_seconds(), 168 * 3600)
        self.assertTrue(self.one(f"""select k.expires_at <= c.expires_at from {PRIVATE}capture k
                                     join {PRIVATE}clearance c on c.id=k.clearance_id"""))
        # The clearance runs out. A new one, or a longer old one, does not bring the capture back.
        self.db.execute(f"""update {PRIVATE}clearance set granted_at=granted_at-interval '168 hours',
                            expires_at=expires_at-interval '168 hours 1 second'""")
        self.assertIsNone(self.read(held[0]))
        renewed = self.grant()
        self.assertIsNone(self.read(held[0]))
        self.assertEqual(self.ask(held), "ready")
        self.assertEqual((self.count(), self.send(held)), (0, "stored"))
        self.assertEqual(self.one(f"select {PRIVATE}revoke_clearance(%s)", (renewed,)), 1)
        self.assertEqual([self.count(t) for t in ("capture", "file", "chunk")], [0, 0, 0])
        self.assertEqual(self.ask(held), "unavailable")
        self.grant()
        self.assertIsNone(self.read(held[0]))
        self.assertEqual(self.one(f"select {PRIVATE}revoke_clearance(%s)", (clearance,)), 0)

    def test_sweep_ends_a_restricted_clearance_but_not_a_resolved_hold(self):
        held, other = self.hold(), self.hold(b"other")
        self.grant()
        self.send(held), self.send(other)
        self.assertEqual(self.one(f"select {PRIVATE}sweep()"), 0)
        self.db.execute("delete from source_arrival_holds where id=%s", (other[0],))  # reviewers stay free to
        self.assertIsNone(self.read(other[0]))
        self.assertEqual(self.one(f"select {PRIVATE}sweep()"), 1)
        self.assertEqual(self.read(held[0]), b"new")
        self.db.execute("update cds_documents set data_quality_flag='x'")
        self.assertEqual(self.one(f"select {PRIVATE}sweep()"), 1)
        self.db.execute("update cds_documents set data_quality_flag=null")
        self.assertEqual((self.read(held[0]), self.ask(held)), (None, "unavailable"))
        self.grant()
        self.assertEqual(self.ask(held), "ready")

    def test_size_and_global_limits(self):
        parts = [b"one", b"two"]
        single, packaged = self.hold(), self.hold(b"both", parts)
        self.grant()
        self.grant(parts)
        sizes = lambda held, *n: self.call(held[0], held[1], {"sizes": n})
        self.assertEqual(sizes(single, 50 * MIB), "ready")
        self.assertEqual(sizes(single, 50 * MIB + 1), "capacity")
        self.assertEqual(sizes(packaged, 412 * MIB, 50 * MIB, 50 * MIB), "ready")
        self.assertEqual(sizes(packaged, 412 * MIB + 1, 50 * MIB, 50 * MIB), "capacity")
        self.assertEqual(sizes(packaged, 1, 50 * MIB + 1, 1), "capacity")
        # Unfinished sets count at their full size.
        self.db.execute(f"""insert into {PRIVATE}capture(hold_id,input_key,clearance_id,total_bytes,started_at,expires_at)
            select -i, i::text, (select min(id) from {PRIVATE}clearance), %s, clock_timestamp(),
                   clock_timestamp()+interval '59 minutes' from generate_series(1,2) i""", (512 * MIB - 1,))
        self.assertEqual((sizes(single, 2), sizes(single, 3), self.send(single)), ("ready", "capacity", "capacity"))
        self.db.execute(f"update {PRIVATE}capture set expires_at=clock_timestamp() where hold_id=-1")
        self.assertEqual((self.send(single), self.count()), ("stored", 2))

    def test_racing_writers_store_one_set(self):
        held = self.hold(b"n" * (CHUNK + 1))
        self.grant()

        def run(_):
            with psycopg.connect(self.db.info.dsn, autocommit=True) as db:
                return self.send(held, db)

        with ThreadPoolExecutor(6) as pool:
            self.assertEqual(set(pool.map(run, range(12))), {"stored"})
        self.assertEqual((self.count(), self.count("chunk")), (1, 2))
        self.assertEqual(self.read(held[0]), held[2][0])

    def test_errors_do_not_quote_rows(self):
        held = self.hold()
        self.grant()
        self.db.execute(f"alter table {PRIVATE}chunk add constraint broken check (false)")
        with self.assertRaises(psycopg.errors.CheckViolation) as caught:
            self.send(held)
        d = caught.exception.diag
        self.assertEqual((d.message_primary, d.message_detail, d.constraint_name), ("quarantine_replacement failed", None, None))
        self.assertEqual(self.count(), 0)


if __name__ == "__main__":
    unittest.main()
