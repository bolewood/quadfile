"""The shared latest-report cases against the Python mirror and against the
real migration SQL on a throwaway Postgres (issue #709)."""

from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import tempfile
import unittest
from glob import glob
from pathlib import Path

from tools.common.latest_report import (
    LISTED_QUALITY_FLAGS,
    latest_valid_reports,
    report_documents,
    report_year,
    retired_aliases,
)

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "tests/fixtures/latest_report_cases.json").read_text())
MIGRATION = (ROOT / "supabase/migrations/20261215000000_latest_valid_report.sql").read_text()
DOC_COLUMNS = (
    "id text, school_id text, school_name text, ipeds_id text, sub_institutional text, cds_year text, "
    "detected_year text, extraction_status text, participation_status text, removed_at timestamptz, "
    "data_quality_flag text, source_url text, source_format text, discovered_at timestamptz, "
    "source_modification_date timestamptz, source_creation_date timestamptz, source_http_last_modified timestamptz"
)


def postgres_bin() -> Path | None:
    found = shutil.which("initdb")
    if found:
        return Path(found).parent
    versions = sorted(glob("/usr/lib/postgresql/*/bin/initdb"))
    return Path(versions[-1]).parent if versions else None


def definition_sql() -> str:
    """The retired list and the two views, as the migration creates them."""
    start = MIGRATION.index("create or replace function public.cds_retired_school_aliases()")
    end = MIGRATION.index("revoke all on function public.cds_retired_school_aliases()")
    return MIGRATION[start:end]


def freshness_sql() -> str:
    """The escalation-clock function, as the migration creates it."""
    start = MIGRATION.index("create or replace function public.publish_alert_freshness_anchors")
    return MIGRATION[start:MIGRATION.index("revoke all on function public.publish_alert_freshness_anchors")]


def freshness_expected() -> dict[str, str]:
    """Each school's clock: its latest valid whole-institution report's own
    timestamp, which the test sets from the document's number."""
    whole = [d for d in CASES["documents"] if d["sub_institutional"] is None]
    docs = report_documents(whole, CASES["crosswalk"])
    return {s: d["id"] for s, d in latest_valid_reports(docs).items()}


class Expectations:
    def check(self, got: dict[str, tuple[str, str]]):
        for school, want in CASES["expected"].items():
            with self.subTest(school=school, why=want["why"]):
                expected = None if want["year"] is None else (want["year"], want["document_id"])
                self.assertEqual(got.get(school), expected)


class PythonMirror(Expectations, unittest.TestCase):
    def test_cases(self):
        docs = report_documents(CASES["documents"], CASES["crosswalk"])
        self.check({s: (report_year(d), d["id"]) for s, d in latest_valid_reports(docs).items()})

    def test_sql_retired_list_matches_the_redirect_corpus(self):
        start = MIGRATION.index("returns table (alias text)")
        block = MIGRATION[start:MIGRATION.index("$$;", start)]
        self.assertEqual(set(re.findall(r"\('([a-z0-9-]+)'\)", block)), retired_aliases())

    def test_listed_flags_match_the_site(self):
        source = (ROOT / "web/src/lib/public-documents.ts").read_text()
        block = re.search(r"PUBLIC_LISTED_QUALITY_FLAGS = \[([^\]]*)\]", source).group(1)
        site = set(re.findall(r'"([a-z_]+)"', block))
        listed = re.search(r"in \(([^)]*)\) as is_valid", MIGRATION).group(1)
        self.assertEqual(set(re.findall(r"'([a-z_]+)'", listed)), site)
        self.assertEqual(set(LISTED_QUALITY_FLAGS), site)


def coverage_ctes() -> str:
    """The CTEs the coverage refresh takes its years from, as the migration has them."""
    body = MIGRATION[MIGRATION.index("create or replace function public.refresh_institution_cds_coverage()"):]
    return body[body.index("    -- Years, documents and aliases"):body.index("    queue_latest as (")].rstrip().rstrip(",")


class Sql(Expectations, unittest.TestCase):
    """CI runners ship Postgres, so there a missing server is a failure."""

    def test_cases(self):
        bin_dir = postgres_bin()
        if bin_dir is None:
            if os.environ.get("CI"):
                self.fail("no initdb found: the SQL definition was not tested")
            self.skipTest("no local Postgres (initdb)")
        with tempfile.TemporaryDirectory(prefix="cds-pg-", dir="/tmp") as tmp:
            data = f"{tmp}/data"
            env = {**os.environ, "LC_ALL": "C"}

            def run(*args: str, **kw) -> str:
                out = subprocess.run(args, capture_output=True, text=True, env=env, **kw)
                self.assertEqual(out.returncode, 0, out.stderr)
                return out.stdout

            run(str(bin_dir / "initdb"), "-D", data, "-U", "postgres", "--auth=trust", "--encoding=UTF8")
            run(str(bin_dir / "pg_ctl"), "-D", data, "-w", "-l", f"{tmp}/log", "-o",
                f"-k {tmp} -c listen_addresses=''", "start")
            try:
                sql = (
                    "create role anon; create role authenticated; create role service_role;\n"
                    f"create table public.cds_documents ({DOC_COLUMNS});\n"
                    "create table public.institution_slug_crosswalk (ipeds_id text, school_id text, alias text, is_primary boolean);\n"
                )
                for table, rows in (("cds_documents", CASES["documents"]),
                                    ("institution_slug_crosswalk", CASES["crosswalk"])):
                    sql += (f"insert into public.{table} select * from "
                            f"json_populate_recordset(null::public.{table}, $j${json.dumps(rows)}$j$);\n")
                sql += "update public.cds_documents set discovered_at = date '2000-01-01' + right(id, 12)::int;\n"
                sql += definition_sql()
                sql += freshness_sql()
                pairs = "select coalesce(json_object_agg(school_id, json_build_array({}, {})), '{{}}') from {};\n"
                sql += "\n" + pairs.format("report_year", "document_id", "public.cds_latest_valid_report")
                sql += "with " + coverage_ctes() + "\n" + pairs.format(
                    "latest_extracted_year", "latest_document_id", "cds_extracted")
                sql += ("select json_object_agg(school_id, (freshness_at::date - date '2000-01-01')) "
                        "from public.publish_alert_freshness_anchors(array(select school_id "
                        "from public.cds_documents union select school_id "
                        "from public.institution_slug_crosswalk));\n")
                out = run(str(bin_dir / "psql"), "-h", tmp, "-U", "postgres", "-d", "postgres",
                          "-v", "ON_ERROR_STOP=1", "-qAt", input=sql)
                view, coverage, clocks = (json.loads(line) for line in out.strip().splitlines()[-3:])
                self.assertEqual({s: int(n) for s, n in clocks.items()},
                                 {s: int(i[-12:]) for s, i in freshness_expected().items()})
                self.check({s: tuple(v) for s, v in view.items()})
                # The coverage refresh reaches the same answer wherever the
                # chosen document is extracted; it names no other.
                extracted = {d["id"] for d in CASES["documents"] if d["extraction_status"] == "extracted"}
                for school, want in CASES["expected"].items():
                    if want["document_id"] in extracted:
                        with self.subTest(coverage=school):
                            self.assertEqual(tuple(coverage.get(school, ())), (want["year"], want["document_id"]))
            finally:
                run(str(bin_dir / "pg_ctl"), "-D", data, "-m", "immediate", "stop")


if __name__ == "__main__":
    unittest.main()
