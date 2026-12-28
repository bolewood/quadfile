"""Archive outcome contract in disposable PostgreSQL, without any network reads."""
import unittest
from uuid import uuid4

from tools.editions.test_arrivals import migration
from tools.scorecard.test_apply_postgres import Cluster, pg_binary, psycopg


@unittest.skipUnless(psycopg and pg_binary("initdb"), "local PostgreSQL required")
class ArchiveOutcomes(unittest.TestCase):
    def test_outcomes(self):
        cluster = Cluster()
        self.addCleanup(cluster.stop)
        db = psycopg.connect(cluster.url("postgres"), autocommit=True)
        self.addCleanup(db.close)

        def ddl(version, start, end=");"):
            text = migration(version)
            i = text.index(start)
            db.execute(text[i:text.index(end, i)+len(end)])

        ddl("20260414170000", "create table public.archive_queue")
        db.execute(migration("20260418220000"))
        db.execute(migration("20260429135041"))
        ddl("20260419000000", "create table public.school_hosting_observations")
        ddl("20260716010500", "create table public.archive_queue_attempts")
        ddl("20260429144126", "create type public.coverage_status_t")
        db.execute("create table cds_documents(id uuid, extraction_status text, removed_at timestamptz)")
        db.execute(migration("20260821220000").split("create or replace function")[0])
        db.execute(migration("20261218120000"))
        db.execute(migration("20260912143000").replace("drop function", "drop function if exists"))
        db.execute(migration("20261228050000"))

        def summary():
            with db.transaction():
                db.execute("set local role anon")
                return db.execute("""select last_scheduled_summary from pipeline_station_facts()
                                  where station_id='archive_process'""").fetchone()[0]

        self.assertNotIn("archive_batch", summary())
        self.assertFalse(db.execute("""select has_function_privilege('anon',
            'latest_archive_terminal_rows(timestamptz,text[])', 'execute')""").fetchone()[0])

        def add(run, name, outcome, status="done", hint="seed", age=0):
            return db.execute("""
                insert into archive_queue (enqueued_run_id,school_id,school_name,cds_url_hint,status,
                    last_outcome,processed_at,enqueued_at)
                values (%s,%s,'Private example',%s,%s,%s,now()-%s*interval '1 day',now()-%s*interval '1 day')
                returning id
            """, (run, name, hint, status, outcome, age, age)).fetchone()[0]

        old, current = uuid4(), uuid4()
        for name in ("same", "moved", "recovered"):
            add(old, name, "http_403", "failed_permanent", age=1)
        add(current, "same", "http_403", "failed_permanent")
        add(current, "moved", "http_403", "failed_permanent", hint="other")
        add(current, "recovered", "checked_unchanged")
        add(current, "first", "http_403")
        add(current, "review", "held")
        add(current, "legacy", "unchanged_verified")
        # An unfinished row can still carry a label from an earlier attempt.
        add(current, "unfinished", "http_403", "ready")
        with self.assertRaises(psycopg.errors.UniqueViolation):
            add(current, "review", "checked_unchanged")
        add(current, "mixed", "partial")
        db.execute("""update archive_queue set attempts=1 where status <> 'ready';
                      update archive_queue set attempts=3 where school_id='mixed';
                      insert into archive_queue_attempts(queue_id, attempt_number, claimed_at, terminal_state)
                      select id, n, enqueued_at, case when n=attempts then
                       case when status='done' then 'completed' else 'failed_permanent' end
                       when n=1 then 'retryable_failure' else 'timed_out' end
                      from archive_queue cross join lateral generate_series(1,attempts) n""")
        rows = db.execute("""select school_id,last_outcome from latest_archive_terminal_rows(
            now()-interval '7 days',array['same','moved','recovered','first'])""").fetchall()
        self.assertEqual(dict(rows), dict(same="http_403_repeat", moved="http_403",
                                         recovered="checked_unchanged", first="http_403"))
        batch = summary()["archive_batch"]
        self.assertTrue(batch.pop("started_at"))
        self.assertEqual(batch, dict(schools=8, done=5, failed=2, unfinished=1, claims=9,
                                     retryable=1, timed_out=1, refused=3, review=1,
                                     with_insert=0, partial=2, verified=1, legacy=1, source_gone=0))
        for outcome, expected in (("held", "cds_available_stale"), ("partial", "cds_available_stale"),
                                  ("checked_unchanged", "cds_available_current"),
                                  ("http_403", "cds_available_stale")):
            self.assertEqual(db.execute("""select derive_coverage_status(true,'2023-24','2023-24',
                'extracted',%s)""", (outcome,)).fetchone()[0], expected)
        self.assertEqual(db.execute("""select derive_coverage_status(true,null,null,null,
            'http_403')""").fetchone()[0], "source_not_automatically_accessible")
