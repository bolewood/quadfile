"""Exercise the deployed archive RPC definition in a disposable local database."""
import unittest

from tools.scorecard.test_apply_postgres import Cluster, MIGRATIONS, pg_binary, psycopg


@unittest.skipUnless(psycopg and pg_binary("initdb"), "local PostgreSQL required")
class Withdrawal(unittest.TestCase):
    def test_refresh_is_not_restoration(self):
        cluster = Cluster()
        self.addCleanup(cluster.stop)
        db = psycopg.connect(cluster.url("postgres"), autocommit=True)
        self.addCleanup(db.close)
        db.execute("""
            create table cds_documents (
              id uuid primary key, source_url text, source_sha256 text, last_verified_at timestamptz,
              extraction_status text, participation_status text, removed_at timestamptz,
              data_quality_flag text, source_gone_at timestamptz, source_provenance text,
              source_http_last_modified timestamptz);
            create table cds_artifacts (
              document_id uuid, kind text, producer text, producer_version text,
              storage_path text, sha256 text, notes jsonb);
            insert into cds_documents(id, participation_status, removed_at, source_sha256)
              values(gen_random_uuid(), 'withdrawn', now(), 'old');
        """)
        sql = (MIGRATIONS / "20261214130100_source_change_clears_derived_data.sql").read_text()
        db.execute("begin; " + sql[sql.index("create or replace function public.refresh_document_source("):])
        db.execute((MIGRATIONS / "20261226204700_preserve_takedowns.sql").read_text())
        refresh = """select refresh_document_source(
            (select id from cds_documents),'url','new','path','test','1',p_relist=>true)"""
        upsert = """insert into cds_documents (id,source_url,participation_status)
            select id,'url','published' from cds_documents on conflict(id)
            do update set source_url=excluded.source_url, participation_status=excluded.participation_status"""
        for statement in (refresh, upsert, upsert.replace("published", "verified_partial")):
            with self.assertRaisesRegex(psycopg.errors.RaiseException, "explicit restoration"):
                db.execute(statement)
        self.assertEqual(db.execute("select participation_status,source_sha256,removed_at is not null "
                                    "from cds_documents").fetchone(), ("withdrawn", "old", True))
        self.assertEqual(db.execute("select count(*) from cds_artifacts").fetchone(), (0,))
        db.execute("update cds_documents set participation_status='published',removed_at=null")
        db.execute(refresh)
        self.assertEqual(db.execute("select sha256 from cds_artifacts").fetchall(), [("new",)])
