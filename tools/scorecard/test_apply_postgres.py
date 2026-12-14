"""``--apply`` and the PRD 050 migration against a real, throwaway PostgreSQL.

A cluster is created in a temp directory and removed afterwards; nothing else is
touched. Only the archive upload is stubbed. Without the PostgreSQL binaries the
tests are skipped, except in CI, where they fail.

Run from repo root:
    python -m unittest tools.scorecard.test_apply_postgres
"""

from __future__ import annotations

import contextlib
import datetime as dt
import glob
import io
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tools.scorecard import refresh_summary as loader  # noqa: E402
from tools.scorecard.scorecard_fixtures import (  # noqa: E402
    CSV_NAME, FIXTURES, cohort_map, june_rows, write_csv, write_dictionary)

try:
    import psycopg
    import dotenv  # noqa: F401  (the loader imports it on --apply)
except ImportError:
    psycopg = None

MIGRATIONS = REPO_ROOT / "supabase" / "migrations"
MIGRATION = MIGRATIONS / "20261213000000_scorecard_field_provenance.sql"
MARCH = "Most-Recent-Cohorts-Institution_03232026"
JUNE = "Most-Recent-Cohorts-Institution_06102026"
TABLES = ("scorecard_summary", "scorecard_releases", "scorecard_field_provenance")

# What Supabase provides that the migrations assume.
BOOTSTRAP = """
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean,
  file_size_limit bigint, allowed_mime_types text[]);
"""


def pg_binary(name: str) -> str | None:
    found = shutil.which(name)
    if found:
        return found
    candidates = sorted(glob.glob(f"/usr/lib/postgresql/*/bin/{name}"),
                        key=lambda p: int(p.split("/")[4]))
    return candidates[-1] if candidates else None


class Cluster:
    """One server per test module, one fresh database per test."""

    def __init__(self) -> None:
        self.tmp = tempfile.mkdtemp(prefix="sc-pg-", dir="/tmp")  # socket paths are short
        self.data = f"{self.tmp}/data"
        subprocess.run([pg_binary("initdb"), "-D", self.data, "-U", "postgres", "-A", "trust"],
                       check=True, capture_output=True)
        subprocess.run([pg_binary("pg_ctl"), "-D", self.data, "-l", f"{self.tmp}/log", "-w",
                        "-o", f"-k {self.tmp} -c listen_addresses=''", "start"],
                       check=True, capture_output=True)
        self.count = 0
        with psycopg.connect(self.url("postgres"), autocommit=True) as conn:
            conn.execute(BOOTSTRAP.split(";\ncreate schema")[0])

    def url(self, database: str) -> str:
        return f"postgresql://postgres@/{database}?host={self.tmp}"

    def new_database(self) -> str:
        """scorecard_summary as production has it before the PRD 050 migration."""
        self.count += 1
        name = f"t{self.count}"
        with psycopg.connect(self.url("postgres"), autocommit=True) as conn:
            conn.execute(f"create database {name}")
        with psycopg.connect(self.url(name), autocommit=True) as conn:
            conn.execute("create schema storage" + BOOTSTRAP.split("create schema storage")[1])
            conn.execute((MIGRATIONS / "20260420170100_scorecard_summary.sql").read_text())
            conn.execute("alter table public.scorecard_summary "
                         "drop column median_debt_non_pell, drop column grad_rate_non_pell")
        return self.url(name)

    def stop(self) -> None:
        subprocess.run([pg_binary("pg_ctl"), "-D", self.data, "-m", "immediate", "stop"],
                       capture_output=True)
        shutil.rmtree(self.tmp, ignore_errors=True)


def migrate(url: str, timeout: float = 60, path: Path = MIGRATION) -> subprocess.CompletedProcess:
    return subprocess.run(
        [pg_binary("psql"), url, "-X", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
         "-f", str(path)], capture_output=True, text=True, timeout=timeout)


CLUSTER: Cluster | None = None


def setUpModule() -> None:
    global CLUSTER
    if psycopg is None or not all(pg_binary(n) for n in ("initdb", "pg_ctl", "psql")):
        message = "needs psycopg, python-dotenv, initdb, pg_ctl and psql"
        if os.environ.get("CI"):
            raise RuntimeError(message)
        raise unittest.SkipTest(message)
    CLUSTER = Cluster()


def tearDownModule() -> None:
    if CLUSTER:
        CLUSTER.stop()


class MigrationLockTests(unittest.TestCase):
    def test_migration_gives_up_on_a_busy_table_and_leaves_nothing(self):
        url = CLUSTER.new_database()
        with psycopg.connect(url) as reader:
            reader.execute("select count(*) from public.scorecard_summary")  # holds its lock
            try:
                result = migrate(url, timeout=20)
            except subprocess.TimeoutExpired:
                self.fail("the migration waited on the table lock for over 20 seconds")
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertIn("55P03", result.stderr)  # lock_not_available
        with psycopg.connect(url) as conn:
            self.assertIsNone(conn.execute(
                "select to_regclass('public.scorecard_releases')").fetchone()[0])
        again = migrate(url)
        self.assertEqual(again.returncode, 0, again.stderr)


READERS = MIGRATIONS / "20261214000000_scorecard_retained_row_readers.sql"
MERIT = MIGRATIONS / "20261108200000_merit_profile_split_academic_criteria.sql"
SERVING = MIGRATIONS / "20260627133000_materialize_public_serving_paths.sql"
SERVED = ("site_stats_cache", "cds_scorecard", "school_merit_profile")

# Only the columns the reader migration touches, as they exist before it.
READER_STUBS = """
create table public.cds_manifest (document_id text, school_id text, school_name text,
  ipeds_id text, canonical_year text, source_format text, extraction_status text,
  data_quality_flag text, latest_canonical_artifact_id text, source_storage_path text,
  participation_status text, removed_at timestamptz);
create table public.cds_fields (document_id text, field_id text, value_num numeric,
  value_bool boolean, value_text text, value_status text, year_start int, updated_at timestamptz);
create table public.browser_rows (document_id text, school_id text, school_name text,
  sub_institutional text, ipeds_id text, canonical_year text, year_start int,
  schema_version text, source_format text, producer text, producer_version text,
  data_quality_flag text, archive_url text, updated_at timestamptz);
-- While slow_flag has a row, a rebuild that reads browser rows takes seconds.
create table public.slow_flag (x int);
create function public.slow_gate() returns boolean language plpgsql volatile as $$
begin
  if exists (select 1 from public.slow_flag) then perform pg_sleep(1.5); end if;
  return true;
end $$;
create view public.school_browser_rows as
  select * from public.browser_rows where public.slow_gate();
create table public.cds_field_definitions (field_id text);
grant select on public.cds_manifest to anon;
"""


class ReaderMigrationTests(unittest.TestCase):
    """Site stats and the public views, before the first load and after it."""

    def setUp(self):
        self.url = CLUSTER.new_database()
        self.assertEqual(migrate(self.url).returncode, 0)
        remap = (MIGRATIONS / "20260420180000_scorecard_pell_remap.sql").read_text()
        with psycopg.connect(self.url, autocommit=True) as conn:
            conn.execute(READER_STUBS)
            # Supabase grants new relations to the public roles by default.
            conn.execute("alter default privileges in schema public "
                         "grant all on tables to anon, authenticated")
            conn.execute(remap[remap.index("CREATE VIEW public.cds_scorecard"):])
            conn.execute("insert into public.browser_rows (document_id, school_id, ipeds_id, "
                         "year_start) values ('d', 's', '000002', 2025)")
            conn.execute("insert into public.cds_manifest (document_id, school_id, ipeds_id, "
                         "participation_status) values ('d', 's', '000002', 'published')")
            # The retained row is the newest by year label and by load time.
            conn.execute(
                "insert into public.scorecard_summary "
                "(ipeds_id, school_name, scorecard_data_year, refreshed_at) values "
                "('000001', 'a', '2022-23', '2026-12-13'), ('000002', 'b', '2023-24', '2027-01-01')")
            conn.execute("update public.scorecard_summary set avg_net_price = 100 "
                         "where ipeds_id = '000002'")
        self.assertEqual(migrate(self.url, path=MERIT).returncode, 0)
        serving = SERVING.read_text()
        with psycopg.connect(self.url, autocommit=True) as conn:
            conn.execute(serving[serving.index("create materialized view public.site_stats_cache as"):
                                 serving.index("create or replace function public.refresh_public_serving_caches")])
            self.before = {name: self.shape(conn, name) for name in SERVED}
            self.rows_before = {name: self.rows(conn, name, self.before[name]) for name in SERVED}
            self.columns_before = self.columns(conn, "school_merit_profile")

    def apply(self):
        result = migrate(self.url, path=READERS)
        self.assertEqual(result.returncode, 0, result.stderr)

    def columns(self, conn, relation):
        return [c.name for c in conn.execute(f"select * from public.{relation} limit 0").description]

    def shape(self, conn, relation):
        return conn.execute(
            "select attname, format_type(atttypid, atttypmod) from pg_attribute "
            "where attrelid = %s::regclass and attnum > 0 and not attisdropped order by attnum",
            (f"public.{relation}",)).fetchall()

    def rows(self, conn, relation, shape):
        # refreshed_at is the rebuild's own clock.
        columns = ", ".join(name for name, _ in shape if name != "refreshed_at")
        return conn.execute(f"select {columns} from public.{relation} order by 1, 2").fetchall()

    def test_code_that_predates_the_readers_sees_the_same_relations(self):
        self.apply()
        with psycopg.connect(self.url, autocommit=True) as conn:
            for name in SERVED:
                after = self.shape(conn, name)
                # Same columns and types, in the same order; views only append.
                self.assertEqual(after[:len(self.before[name])], self.before[name], name)
                if name == "site_stats_cache":
                    self.assertEqual(after, self.before[name])
                # Before the first load, the same values too.
                self.assertEqual(self.rows(conn, name, self.before[name]), self.rows_before[name], name)
            conn.execute("set role anon")
            for name in SERVED:
                conn.execute(f"select * from public.{name}")
            conn.execute("reset role")
            conn.execute("select public.refresh_school_merit_profile_cache()")
            conn.execute("select public.refresh_site_stats_cache()")

    def test_readers_are_not_blocked_while_the_caches_rebuild(self):
        with psycopg.connect(self.url, autocommit=True) as conn:
            conn.execute("insert into public.slow_flag values (1)")
            result = []
            build = threading.Thread(target=lambda: result.append(migrate(self.url, path=READERS)))
            conn.execute("set statement_timeout = '1s'")
            started = time.monotonic()
            build.start()
            reads = 0
            while build.is_alive():
                for name in (*SERVED, "school_merit_profile_cache"):
                    conn.execute(f"select * from public.{name}")  # raises if it waits
                reads += 1
                time.sleep(0.1)
            build.join()
            self.assertEqual(result[0].returncode, 0, result[0].stderr)
            self.assertGreater(time.monotonic() - started, 2)  # the build really was slow
            self.assertGreater(reads, 5)

    def test_a_reader_in_the_way_of_the_swap_leaves_everything_as_it_was(self):
        with psycopg.connect(self.url) as reader:
            reader.execute("select * from public.school_merit_profile")  # holds its lock
            result = migrate(self.url, timeout=30, path=READERS)
        self.assertNotEqual(result.returncode, 0, result.stderr)
        self.assertIn("55P03", result.stderr)
        with psycopg.connect(self.url) as conn:
            for name in SERVED:
                self.assertEqual(self.shape(conn, name), self.before[name], name)
            self.assertEqual(conn.execute(
                "select to_regclass('public.site_stats_cache_new'), "
                "to_regclass('public.school_merit_profile_cache_new')").fetchone(), (None, None))
        self.apply()

    def test_merit_cache_holds_no_scorecard_value_to_go_stale(self):
        self.apply()
        with psycopg.connect(self.url, autocommit=True) as conn:
            added = ["release_id", "is_current_release", "current_release_id"]
            self.assertEqual(self.columns(conn, "school_merit_profile"), self.columns_before + added)
            cache = self.columns(conn, "school_merit_profile_cache")
            self.assertNotIn("avg_net_price", cache)
            self.assertNotIn("earnings_10yr_median", cache)
            self.load(conn)
            read = ("select avg_net_price, release_id, is_current_release "
                    "from public.school_merit_profile")
            conn.execute("select public.refresh_school_merit_profile_cache()")
            # Dropped by the current release, then back in it, with no refresh in between.
            conn.execute("update public.scorecard_summary set release_id = '2026-03-23' "
                         "where ipeds_id = '000002'")
            self.assertEqual(conn.execute(read).fetchone(), (100, "2026-03-23", False))
            conn.execute("update public.scorecard_summary set release_id = '2026-06-10', "
                         "is_current_release = true, avg_net_price = 200 where ipeds_id = '000002'")
            self.assertEqual(conn.execute(read).fetchone(), (200, "2026-06-10", True))
            conn.execute("set role anon")
            self.assertEqual(conn.execute(read).fetchone(), (200, "2026-06-10", True))
            self.assertEqual(conn.execute(
                "select has_table_privilege('public.school_merit_profile_cache', 'select'), "
                "has_table_privilege('public.school_merit_profile_cache', 'delete'), "
                "has_table_privilege('public.school_merit_profile', 'update')").fetchone(),
                (True, False, False))

    def load(self, conn):
        columns = ("release_id, csv_zip_file, csv_zip_sha256, csv_sha256, dictionary_sha256, "
                   "dictionary_released, dictionary_archive, csv_zip_archive")
        conn.execute(f"insert into public.scorecard_releases ({columns}, historical_registration) "
                     "values ('2026-03-23', 'f', 'h', 'h', 'h', '2026-03-23', 'a', 'a', 'x')")
        conn.execute(f"insert into public.scorecard_releases ({columns}, merged_zip_file, "
                     "merged_zip_sha256, merged_zip_url, is_current) "
                     "values ('2026-06-10', 'f', 'h', 'h', 'h', '2026-06-10', 'a', 'a', 'm', 'h', 'u', true)")

    def stats(self, conn):
        conn.execute("refresh materialized view concurrently public.site_stats_cache")
        return conn.execute(
            "select scorecard_institution_count, scorecard_data_year, "
            "scorecard_refreshed_at::date::text from public.site_stats_cache").fetchone()

    def test_counts_and_vintage_use_current_rows_only(self):
        self.apply()
        with psycopg.connect(self.url, autocommit=True) as conn:
            self.assertEqual(self.stats(conn), (2, "2023-24", "2027-01-01"))  # nothing loaded yet
            self.load(conn)
            conn.execute("update public.scorecard_summary set release_id = '2026-06-10', "
                         "is_current_release = true where ipeds_id = '000001'")
            conn.execute("update public.scorecard_summary set release_id = '2026-03-23' "
                         "where ipeds_id = '000002'")
            self.assertEqual(self.stats(conn), (1, "2022-23", "2026-12-13"))

            conn.execute("set role anon")
            for view in ("cds_scorecard", "school_merit_profile"):
                self.assertEqual(conn.execute(
                    f"select release_id, is_current_release, current_release_id "
                    f"from public.{view}").fetchone(), ("2026-03-23", False, "2026-06-10"), view)
            self.assertEqual(conn.execute(
                "select has_table_privilege('public.site_stats_cache', 'select'), "
                "has_table_privilege('public.site_stats_cache', 'delete')").fetchone(), (True, False))


class ApplyAgainTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.url = CLUSTER.new_database()
        result = migrate(self.url)
        self.assertEqual(result.returncode, 0, result.stderr)

        history = migrate(self.url, path=MIGRATIONS / "20261219120000_scorecard_history.sql")
        self.assertEqual(history.returncode, 0, history.stderr)
        everyone = june_rows()
        self.march_rows, self.june_rows = everyone[:-3], everyone[4:]
        self.march = self.release_dir("march", MARCH, self.march_rows, dt.date(2026, 3, 23))
        self.june = self.release_dir("june", JUNE, self.june_rows, dt.date(2026, 6, 10))
        self.merged = self.tmp / "College_Scorecard_Raw_Data_06102026.zip"
        with zipfile.ZipFile(self.merged, "w") as z:
            for path in FIXTURES.glob("MERGED*.csv"):
                z.write(path, path.name)

        # As production is: March values, no release_id.
        rows = [loader.build_row(r, "2022-23", "x") for r in self.march_rows]
        for row in rows:
            del row["release_id"], row["npc_url"]
        with psycopg.connect(self.url) as conn, conn.cursor() as cur:
            cur.executemany(loader._insert("scorecard_summary", list(rows[0])), rows)

    def release_dir(self, name, stem, rows, released):
        directory = self.tmp / name
        directory.mkdir()
        plain = write_csv(self.tmp / f"{name}-{CSV_NAME}", rows)
        with zipfile.ZipFile(directory / f"{stem}.zip", "w") as z:
            z.write(plain, f"{stem}.csv")
        write_dictionary(directory / "dictionary.xlsx", cohort_map(), released)
        return directory

    def apply(self, *extra, data_year="2022-23"):
        argv = ["--csv", str(self.june / f"{JUNE}.zip"),
                "--dictionary", str(self.june / "dictionary.xlsx"),
                "--release-date", "2026-06-10", "--merged-zip", str(self.merged),
                "--merged-url", "https://example.test/raw.zip",
                "--data-year", data_year, "--apply", "--env", str(self.tmp / "no.env"), *extra]
        env = {"SCORECARD_ADMIN_DATABASE_URL": self.url, "SUPABASE_URL": "https://example.test",
               "SUPABASE_SERVICE_ROLE_KEY": "unused"}
        out = io.StringIO()
        with patch.dict(os.environ, env), \
                patch.object(loader, "archive_file",
                             lambda path, digest, env: f"scorecard-archive/{digest}"), \
                contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = loader.main(argv, min_rows=5)
        return code, out.getvalue()

    def first_load(self):
        code, out = self.apply("--retained-release", str(self.march))
        self.assertEqual(code, 0, out)
        self.assertIn("Done. Release 2026-06-10", out)

    def contents(self):
        """Every column of every row, timestamps included, plus the row version,
        so an update that rewrites the same values still shows."""
        with psycopg.connect(self.url) as conn:
            return {t: sorted(map(str, conn.execute(
                f"select xmin::text, to_jsonb(t) from public.{t} t").fetchall())) for t in TABLES}

    def assert_refused(self, expected, *extra, **kwargs):
        before = self.contents()
        code, out = self.apply(*extra, **kwargs)
        self.assertEqual(code, 1, out)
        self.assertIn(expected, out)
        self.assertEqual(self.contents(), before)

    def test_history_includes_returning_schools_and_refuses_mutation(self):
        self.first_load()
        with psycopg.connect(self.url, autocommit=True) as conn:
            with conn.cursor() as cur:
                self.assertEqual(loader.backfill_history(cur, self.march),
                                 ("2026-03-23", len(self.march_rows)))
            self.assertEqual(conn.execute(
                "select count(*) from scorecard_history").fetchone(),
                (len(self.march_rows) + len(self.june_rows),))
            for statement in ("update scorecard_history set locale = 1",
                              "delete from scorecard_history", "truncate scorecard_history"):
                with self.assertRaisesRegex(psycopg.Error, "immutable"):
                    conn.execute(statement)
            conn.execute("set role anon")
            self.assertEqual(conn.execute(
                "select count(*) from scorecard_designations").fetchone(), (len(self.june_rows),))
            self.assertFalse(conn.execute(
                "select has_table_privilege('scorecard_history','insert')").fetchone()[0])

    def test_the_first_load_command_twice_writes_once(self):
        self.first_load()
        before = self.contents()
        code, out = self.apply("--retained-release", str(self.march))
        self.assertEqual(code, 0, out)
        self.assertIn("verified, nothing written", out)
        self.assertEqual(self.contents(), before)
        with psycopg.connect(self.url) as conn:
            self.assertEqual(conn.execute(
                "select count(*) filter (where is_current_release), "
                "count(*) filter (where not is_current_release) "
                "from public.scorecard_summary").fetchone(), (len(self.june_rows), 4))

    def test_a_later_load_without_the_retained_flag_is_verified_too(self):
        self.first_load()
        before = self.contents()
        code, out = self.apply()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.contents(), before)

    def test_changed_csv_bytes_under_the_same_release_are_refused(self):
        self.first_load()
        csv_zip = self.june / f"{JUNE}.zip"
        with zipfile.ZipFile(csv_zip) as z:
            data = z.read(f"{JUNE}.csv")
        with zipfile.ZipFile(csv_zip, "w") as z:
            z.writestr(f"{JUNE}.csv", data.replace(b"\r\n", b"\n"))  # same rows, different bytes
        self.assert_refused("2026-06-10 csv_sha256: stored",
                            "--retained-release", str(self.march))

    def test_changed_retained_release_is_refused(self):
        self.first_load()
        path = self.march / "dictionary.xlsx"
        with zipfile.ZipFile(path, "a") as z:
            z.writestr("extra.txt", "x")
        self.assert_refused("2026-03-23 dictionary_sha256: stored",
                            "--retained-release", str(self.march))

    def test_different_data_year_is_refused(self):
        self.first_load()
        self.assert_refused("scorecard_data_year:", data_year="2023-24")

    def test_a_stored_value_that_drifted_is_refused(self):
        self.first_load()
        with psycopg.connect(self.url) as conn:
            conn.execute("update public.scorecard_summary set locale = 99 "
                         "where is_current_release and locale is distinct from 99")
        self.assert_refused("check 5: LOCALE")

    def test_drifted_provenance_is_refused(self):
        self.first_load()
        with psycopg.connect(self.url) as conn:
            conn.execute("update public.scorecard_field_provenance set period_label = 'x' "
                         "where release_id = '2026-06-10' and column_name = 'enrollment'")
        self.assert_refused("provenance for enrollment differs")

    def test_a_broken_inventory_is_refused(self):
        self.first_load()
        with psycopg.connect(self.url) as conn:
            conn.execute("update public.scorecard_summary set release_id = null "
                         "where not is_current_release")
        self.assert_refused("rows have a null release_id")

    def test_a_superseded_release_is_refused(self):
        self.first_load()
        with psycopg.connect(self.url) as conn:
            conn.execute("update public.scorecard_releases set is_current = false")
        self.assert_refused("registered but is not the current release")


if __name__ == "__main__":
    unittest.main()
