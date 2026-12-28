"""Reconcile synthetic revisions without touching acquisition or dispatch."""
from pathlib import Path
import unittest

from tools.scorecard.test_apply_postgres import Cluster, pg_binary, psycopg


@unittest.skipUnless(psycopg and pg_binary("initdb"), "local PostgreSQL required")
class Reconciliation(unittest.TestCase):
    def test_private_exceptions(self):
        cluster = Cluster()
        self.addCleanup(cluster.stop)
        db = psycopg.connect(cluster.url("postgres"), autocommit=True)
        self.addCleanup(db.close)
        db.execute("""

          create table cds_documents (
            id uuid primary key, school_id text, school_name text, cds_year text,
            source_format text, source_provenance text, participation_status text,
            removed_at timestamptz, source_gone_at timestamptz, source_sha256 text,
            discovered_at timestamptz, last_verified_at timestamptz);
          create table cds_artifacts (
            id uuid default gen_random_uuid(), document_id uuid, kind text,
            sha256 text, created_at timestamptz, storage_path text);
          create table cds_publish_events (
            id bigint primary key, event_type text, occurred_at timestamptz,
            school_id text, source_provenance text, cds_year text,
            source_sha256 text, document_id uuid);
          insert into cds_documents(id,school_id,school_name,cds_year,source_format,source_provenance,
            participation_status,source_sha256,discovered_at)
          values(gen_random_uuid(),'sample','Sample','2025-26','pdf_flat','school_direct','published',repeat('a',64),now());
          insert into cds_artifacts(document_id,kind,sha256,created_at,storage_path)
            select id,'source',source_sha256,now()-interval '3 seconds','sample/2025-26/'||source_sha256||'.pdf' from cds_documents;
          insert into cds_publish_events
            select n,'refreshed',now()-interval '2 seconds',school_id,source_provenance,cds_year,source_sha256,id
            from cds_documents cross join generate_series(1,52) n;
        """)
        db.execute("""
          update cds_documents set removed_at=now(), source_sha256=repeat('b',64);
          insert into cds_artifacts(document_id,kind,sha256,created_at)
            select id,'source',source_sha256,now()-interval '1 second' from cds_documents
        """)
        query = Path(__file__).with_name("reconcile.sql").read_text().replace(":'since'", "'2020-01-01'")
        with db.transaction(force_rollback=True):
            db.execute("""insert into cds_artifacts(document_id,kind,sha256,created_at)
                          select document_id,kind,sha256,created_at from cds_artifacts""")
            self.assertNotIn("ambiguous_order", [r[-1] for r in db.execute(query)])
            db.execute("""insert into cds_artifacts(document_id,kind,sha256,created_at)
                          select document_id,kind,repeat('b',64),created_at from cds_artifacts order by created_at limit 1""")
            self.assertIn("ambiguous_order", [r[-1] for r in db.execute(query)])
        exceptions = db.execute(query).fetchall()
        self.assertEqual({r[2] for r in exceptions if r[-1] == "repeated_event"}, set(range(1, 53)))
        self.assertEqual([r[2] for r in exceptions if r[-1] == "missing_event"], [None])
        db.execute("delete from cds_publish_events where id > 1")
        self.assertEqual([r[-1] for r in db.execute(query)], ["missing_event"])
        db.execute("update cds_documents set removed_at=null, source_sha256=repeat('c',64)")
        self.assertCountEqual([r[-1] for r in db.execute(query)], ["missing_event", "missing_current_source"])
        # Initial A has a receipt. A repair is not a new revision. B and
        # the subsequent return to A each need evidence of their own.
        db.execute("""
          update cds_documents set source_sha256=repeat('a',64);
          insert into cds_artifacts(document_id,kind,sha256,created_at)
            select id,'source',source_sha256,now()-interval '1 hour' from cds_documents;
          insert into cds_artifacts(document_id,kind,sha256,created_at)
            select id,'source',source_sha256,now()+interval '1 second' from cds_documents;
        """)
        self.assertEqual([r[-1] for r in db.execute(query)], ["missing_event"] * 2)
        db.execute("""
          insert into cds_publish_events
            select 2,'refreshed',now()+interval '2 seconds',school_id,'mirror',cds_year,source_sha256,id
              from cds_documents;
          insert into cds_publish_events
            select 3,'refreshed',now(),school_id,source_provenance,cds_year,repeat('f',64),id from cds_documents;
          set default_transaction_read_only = on;
        """)
        expected = ["missing_event", "identity_conflict", "unmatched_event"]
        for _ in range(2):
            self.assertCountEqual([r[-1] for r in db.execute(query)], expected)
        self.assertEqual(db.execute("select count(*) from cds_publish_events").fetchone(), (3,))
