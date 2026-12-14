"""Integration checks on a disposable local PostgreSQL cluster only."""
import unittest
from pathlib import Path

from tools.ipeds.load_release import acquire_loader_lock
from tools.ipeds.revisions import RevisionSafetyError
from tools.scorecard.test_apply_postgres import Cluster, pg_binary, psycopg


@unittest.skipUnless(psycopg and pg_binary("initdb"), "requires local PostgreSQL and psycopg")
class RevisionPostgresTests(unittest.TestCase):
    def test_lock_and_append_only(self):
        cluster = Cluster()
        self.addCleanup(cluster.stop)
        url = cluster.url("postgres")
        sql = (Path(__file__).resolve().parents[2] / "supabase" / "migrations"
               / "20261220120000_ipeds_revisions.sql").read_text()
        with psycopg.connect(url, autocommit=True) as db, psycopg.connect(url, autocommit=True) as other:
            db.execute("create table ipeds_releases (id uuid primary key default gen_random_uuid())")
            db.execute("insert into ipeds_releases default values")
            db.execute("alter role service_role bypassrls")
            db.execute(sql)
            db.execute(sql)
            acquire_loader_lock(db)
            with self.assertRaises(RevisionSafetyError):
                acquire_loader_lock(other)
            rid = db.execute("select id from ipeds_releases").fetchone()[0]
            db.execute("set role service_role")
            for _ in range(2):
                db.execute("""
                    insert into ipeds_source_revisions
                    (release_id,table_name,source_sha256,observation_kind,metadata_sha256,
                     release_type,row_digest_algo,row_digests)
                    values (%s,'ADM',repeat('a',64),'initial',repeat('b',64),'final','v1','{}')
                    on conflict (release_id,table_name,source_sha256,baseline_key) do nothing
                """, (rid,))
            self.assertEqual(db.execute("select count(*) from ipeds_source_revisions").fetchone()[0], 1)
            db.execute("set role anon")
            with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                db.execute("select * from ipeds_source_revisions")
            db.execute("reset role")
            for statement in ("update ipeds_source_revisions set row_count=1",
                              "delete from ipeds_source_revisions", "truncate ipeds_source_revisions"):
                with self.assertRaises(psycopg.errors.InsufficientPrivilege):
                    db.execute(statement)
