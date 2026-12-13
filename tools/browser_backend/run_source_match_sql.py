#!/usr/bin/env python3
"""#712 on a real Postgres: the match rule's shared cases, the serving view, the derived-data invalidation and the
refresh transaction. Starts its own throwaway cluster in a temporary directory, applies the migrations as written over
stand-ins for the tables they touch, and removes it. No network, no credentials, no existing database.

    python tools/browser_backend/run_source_match_sql.py

Needs initdb, pg_ctl and psql (PATH, or the newest /usr/lib/postgresql/*/bin). Exits 1 on any failed check."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "tools/browser_backend/fixtures/source_match_cases.json").read_text())["cases"]
MIGRATIONS = [
    "20261204120000_school_trend_years.sql",
    "20261204130000_school_insights.sql",
    "20261214130000_selected_extraction_source_match.sql",
    "20261214130100_source_change_clears_derived_data.sql",
    "20261216000000_source_change_keeps_summaries.sql",
    "20261217120000_school_insight_drafts.sql",
]

SCHEMA = """
create role anon; create role authenticated; create role service_role;
create schema extensions; create extension pgcrypto schema extensions;
create table public.cds_documents (
  id uuid primary key, school_id text, cds_year text, source_url text, source_sha256 text, extraction_status text,
  participation_status text default 'published', removed_at timestamptz, source_gone_at timestamptz,
  source_provenance text, source_http_last_modified timestamptz, last_verified_at timestamptz, data_quality_flag text);
create table public.cds_artifacts (
  id uuid primary key default gen_random_uuid(), document_id uuid references public.cds_documents (id), kind text,
  producer text, producer_version text, schema_version text, storage_path text, sha256 text,
  notes jsonb default '{}', created_at timestamptz default now());
create table public.cds_fields (document_id uuid, field_id text);
create table public.school_browser_rows (document_id uuid);
create table public.scorecard_releases (release_id text, is_current boolean);
create table public.scorecard_summary (ipeds_id text, scorecard_data_year text, earnings_6yr_median text, earnings_8yr_median text, earnings_10yr_median text, earnings_10yr_p25 text, earnings_10yr_p75 text, median_debt_completers text, median_debt_monthly_payment text, avg_net_price text, net_price_0_30k text, net_price_30k_48k text, net_price_48k_75k text, net_price_75k_110k text, net_price_110k_plus text, graduation_rate_6yr text, pell_grant_rate text, federal_loan_rate text, retention_rate_ft text, release_id text, is_current_release text);
create materialized view public.school_merit_profile_cache as select
  document_id, null::text as school_id, null::text as school_name, null::text as sub_institutional, null::text as ipeds_id, null::text as canonical_year, null::text as year_start, null::text as schema_version, null::text as source_format, null::text as producer, null::text as producer_version, null::text as data_quality_flag, null::text as archive_url, null::text as first_year_ft_students, null::text as all_ft_undergrads, null::text as need_grants_total, null::text as non_need_grants_total, null::text as aid_recipients_first_year_ft, null::text as aid_recipients_all_ft, null::text as avg_aid_package_first_year_ft, null::text as avg_aid_package_all_ft, null::text as avg_need_grant_first_year_ft, null::text as avg_need_grant_all_ft, null::text as avg_need_self_help_first_year_ft, null::text as avg_need_self_help_all_ft, null::text as non_need_aid_recipients_first_year_ft, null::text as avg_non_need_grant_first_year_ft, null::text as non_need_aid_recipients_all_ft, null::text as avg_non_need_grant_all_ft, null::text as non_need_aid_share_first_year_ft, null::text as non_need_aid_share_all_ft, null::text as institutional_need_aid_nonresident, null::text as institutional_non_need_aid_nonresident, null::text as avg_international_aid, null::text as institutional_aid_academics, null::text as merit_criteria_academics, null::text as need_criteria_academics, null::text as cds_merit_core_count, null::text as cds_merit_field_count, null::text as merit_profile_quality
from public.school_browser_rows;
create view public.school_merit_profile with (security_invoker = true) as select
  c.document_id, c.school_id, c.school_name, c.sub_institutional, c.ipeds_id, c.canonical_year, c.year_start, c.schema_version, c.source_format, c.producer, c.producer_version, c.data_quality_flag, c.archive_url, c.first_year_ft_students, c.all_ft_undergrads, c.need_grants_total, c.non_need_grants_total, c.aid_recipients_first_year_ft, c.aid_recipients_all_ft, c.avg_aid_package_first_year_ft, c.avg_aid_package_all_ft, c.avg_need_grant_first_year_ft, c.avg_need_grant_all_ft, c.avg_need_self_help_first_year_ft, c.avg_need_self_help_all_ft, c.non_need_aid_recipients_first_year_ft, c.avg_non_need_grant_first_year_ft, c.non_need_aid_recipients_all_ft, c.avg_non_need_grant_all_ft, c.non_need_aid_share_first_year_ft, c.non_need_aid_share_all_ft, c.institutional_need_aid_nonresident, c.institutional_non_need_aid_nonresident, c.avg_international_aid, c.institutional_aid_academics, c.merit_criteria_academics, c.need_criteria_academics, c.cds_merit_core_count, c.cds_merit_field_count, c.merit_profile_quality, sc.scorecard_data_year, sc.earnings_6yr_median, sc.earnings_8yr_median, sc.earnings_10yr_median, sc.earnings_10yr_p25, sc.earnings_10yr_p75, sc.median_debt_completers, sc.median_debt_monthly_payment, sc.avg_net_price, sc.net_price_0_30k, sc.net_price_30k_48k, sc.net_price_48k_75k, sc.net_price_75k_110k, sc.net_price_110k_plus, sc.graduation_rate_6yr, sc.pell_grant_rate, sc.federal_loan_rate, sc.retention_rate_ft, sc.release_id, sc.is_current_release,
  (select r.release_id from public.scorecard_releases r where r.is_current) as current_release_id
from public.school_merit_profile_cache c left join public.scorecard_summary sc on sc.ipeds_id = c.ipeds_id;
create function public.cds_overlay_serve_classes() returns text[] language sql as $$ select '{}'::text[] $$;
"""

failures: list[str] = []


def check(name: str, got: object, want: object) -> None:
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


def binary(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    for directory in sorted(Path("/usr/lib/postgresql").glob("*/bin"), reverse=True):
        if (directory / name).exists():
            return str(directory / name)
    raise SystemExit(f"{name} not found")


def lit(value: object) -> str:
    if value is None:
        return "null"
    text = json.dumps(value) if isinstance(value, (dict, list)) else str(value)
    return "'" + text.replace("'", "''") + "'"


def uid(n: int) -> str:
    return f"00000000-0000-0000-0000-{n:012d}"


class Db:
    def __init__(self, socket: str) -> None:
        self.args = [binary("psql"), "-h", socket, "-U", "postgres", "-d", "postgres", "-X", "-At", "-q",
                     "-v", "ON_ERROR_STOP=1"]

    def run(self, sql: str, ok: bool = True) -> str:
        out = subprocess.run(self.args, input=sql, capture_output=True, text=True)
        if ok and out.returncode != 0:
            raise SystemExit(f"psql failed: {out.stderr[-800:]}\n{sql[:400]}")
        return out.stdout.strip() if out.returncode == 0 else "ERROR " + out.stderr.strip().split("\n")[0]

    def document(self, n: int, sha: object, school: str = "s") -> str:
        self.run(f"insert into cds_documents (id, school_id, cds_year, source_sha256) values "
                 f"('{uid(n)}', '{school}', '2025-26', {lit(sha)});")
        return uid(n)

    def artifact(self, document: str, kind: str, created_at: str, notes: object = None, sha: object = None,
                 producer: str = "tier4_docling", id_: str | None = None) -> None:
        self.run(f"insert into cds_artifacts (id, document_id, kind, producer, sha256, notes, created_at) values "
                 f"({lit(id_) if id_ else 'gen_random_uuid()'}, '{document}', '{kind}', '{producer}', {lit(sha)}, "
                 f"{lit(notes or {})}, '{created_at}');")


def shared_cases(db: Db) -> None:
    for i, case in enumerate(CASES):
        for order, sources in (("", case["sources"]), (" (reversed)", list(reversed(case["sources"])))):
            document = db.document(1000 + i * 2 + bool(order), case["document_sha"], school="case")
            for source in sources:
                db.artifact(document, "source", source["created_at"], sha=source["sha256"])
            canonical = case["canonical"]
            got = db.run(f"select public.cds_extraction_matches_source('{document}', {lit(case['document_sha'])}, "
                         f"{lit(canonical['notes'])}::jsonb, '{canonical['created_at']}');")
            check(case["name"] + order, got == "t", case["matches"])


def view(db: Db) -> None:
    def served(document: str) -> str:
        return db.run(f"select base_producer from cds_selected_extraction_result where document_id = '{document}';")

    ranked = db.document(1, "new")
    db.artifact(ranked, "canonical", "2026-06-01", {"source_sha256": "old", "values": {}}, producer="tier1_xlsx")
    db.artifact(ranked, "canonical", "2026-05-01", {"source_sha256": "new", "values": {}}, producer="tier4_docling")
    check("view: the mismatched higher-ranked canonical is dropped and the lower-ranked match wins", served(ranked), "tier4_docling")

    reverted = db.document(2, "a")
    db.artifact(reverted, "canonical", "2026-01-01", {"source_sha256": "a", "values": {}}, producer="tier2_acroform")
    db.artifact(reverted, "canonical", "2026-02-01", {"source_sha256": "b", "values": {}}, producer="tier2_acroform")
    check("view: A, B, A serves the read of A", served(reverted), "tier2_acroform")

    only_old = db.document(3, "new")
    db.artifact(only_old, "canonical", "2026-05-01", {"source_sha256": "old", "values": {}})
    check("view: nothing when every canonical read another file", served(only_old), "")


def seed_school(db: Db, n: int, school: str, sha: object) -> str:
    """A document with fields, a browser row, CDS, held and federal trend rows, and a published paragraph."""
    document = db.document(n, sha, school)
    zeros = "0" * 64
    db.run(f"""
insert into cds_fields values ('{document}', 'C.1201');
insert into school_browser_rows values ('{document}');
insert into school_trend_years (school_id, ipeds_id, metric_key, academic_year, year_start, value_numeric, unit, source,
  source_year_label, gate_status, gate_reason, is_level_only, combined_filing, source_document_id) values
  ('{school}', '1', 'admit_rate', '2025-26', 2025, 0.5, 'rate', 'cds', '2025-26 CDS', 'passed', 'unchanged', false, false, '{document}'),
  ('{school}', '1', 'admit_rate', '2023-24', 2023, null, 'rate', 'cds', '2023-24 CDS', 'suppressed', 'held_source_check_708', false, false, '{document}'),
  ('{school}', '1', 'avg_net_price', '2022-23', 2022, 1, 'usd', 'scorecard', '2022-23', 'passed', 'unchanged', true, false, null);
insert into school_fact_sheets (school_id, input_hash, fact_sheet_json, ranked_signals_json)
  values ('{school}', '{zeros}', '{{"source_document_ids":["{document}"]}}', '[]');
insert into school_insights (school_id, input_hash, paragraph_text, tagged_text, writer_kind, writer_model, judge_kind,
  judge_verdict, flag_reasons, review_status, public_visible, published_at, source_summary, updated_with_cds_year)
  values ('{school}', '{zeros}', 'p', 'p', 'clause_composer', 'm', 'code_only', 'skipped', '{{}}', 'approved', true, now(), 's', '2025-26');
""")
    return document


def derived(db: Db, document: str, school: str) -> list[str]:
    return db.run(f"""
select (select count(*) from cds_fields where document_id = '{document}');
select (select count(*) from school_browser_rows where document_id = '{document}');
select string_agg(source_year_label, ',' order by year_start) from school_trend_years where school_id = '{school}';
select count(*) from school_fact_sheets where school_id = '{school}';
select public_visible::text || ' ' || review_status || ' ' || array_to_string(flag_reasons, ',') from school_insights where school_id = '{school}';
""").split("\n")


KEPT = ["1", "1", "2022-23,2023-24 CDS,2025-26 CDS", "1", "true approved"]
# A source change (the trigger) clears the document's rows but leaves the paragraph and its fact sheet (#715).
FLAGGED = ["0", "0", "2022-23,2023-24 CDS", "1", "true approved source_refreshed"]
# The operator's hold hides the paragraph and drops the fact sheet.
CLEARED = ["0", "0", "2022-23,2023-24 CDS", "0", "false pending source_file_changed"]


def invalidation(db: Db) -> None:
    # The daily page sweep finds a refresh by the source row's created_at (test_revalidate_pages).
    swept = seed_school(db, 16, "swept", "a")
    db.run(f"select refresh_document_source('{swept}', 'u', 'b', 'p', 'archiver', '1');")
    check("a refresh writes a source row dated now, which the page sweep reads", db.run(
        f"select count(*) from cds_artifacts where document_id = '{swept}' and kind = 'source' "
        "and sha256 = 'b' and created_at > now() - interval '1 minute';"), "1")

    # The column is NOT NULL today; a row without a reason must still not survive if that changes.
    unreasoned = seed_school(db, 15, "no-reason", "a")
    db.run("alter table school_trend_years alter column gate_reason drop not null;")
    db.run(f"update school_trend_years set gate_reason = null where source_document_id = '{unreasoned}' and year_start = 2025;")
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{unreasoned}';")
    check("a trend row with no gate reason is cleared too", derived(db, unreasoned, "no-reason"), FLAGGED)

    first = seed_school(db, 10, "first-hash", None)
    db.run(f"update cds_documents set source_sha256 = 'a' where id = '{first}';")
    check("a first hash (backfill) clears nothing", derived(db, first, "first-hash"), KEPT)

    changed = seed_school(db, 11, "changed", "a")
    db.run("refresh materialized view public.school_merit_profile_cache;")
    merit = f"select count(*) from public.school_merit_profile where document_id = '{changed}';"
    check("the merit view shows the document", db.run(merit), "1")
    db.run(f"update cds_documents set source_sha256 = 'a', source_url = 'u' where id = '{changed}';")
    check("the same hash again clears nothing", derived(db, changed, "changed"), KEPT)
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{changed}';")
    check("A to B clears the derived data and keeps the published paragraph", derived(db, changed, "changed"), FLAGGED)
    check("and the merit view drops it before the cache is refreshed", db.run(merit), "0")
    stamp = "select updated_at from school_insights where school_id = 'changed';"
    before = db.run(stamp)
    db.run(f"update cds_documents set source_sha256 = 'c' where id = '{changed}';")
    check("a second change does not repeat the flag", derived(db, changed, "changed"), FLAGGED)
    check("or touch the paragraph again", db.run(stamp), before)

    draft = seed_school(db, 17, "draft", "a")
    db.run("update school_insights set review_status = 'pending', public_visible = false where school_id = 'draft';")
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{draft}';")
    check("a refresh never turns a pending draft into an operator hold", derived(db, draft, "draft")[-1], "false pending source_refreshed")

    held = seed_school(db, 14, "held", "a")
    db.run(f"select public.invalidate_document_derived_data('{held}');")
    check("the operator's call still holds the paragraph", derived(db, held, "held"), CLEARED)

    failed = seed_school(db, 13, "failed", "a")
    db.run("update school_insights set review_status = 'failed', public_visible = false where school_id = 'failed';")
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{failed}';")
    check("a failed draft stays failed", derived(db, failed, "failed")[-1], "false failed source_refreshed")

    wrong = seed_school(db, 12, "known-wrong", "a")
    db.run(f"select public.invalidate_document_derived_data('{wrong}', 'suppressed');")
    check("a known-wrong document suppresses", derived(db, wrong, "known-wrong")[-1], "false suppressed source_file_changed")
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{wrong}';")
    check("a later change does not downgrade a suppression", derived(db, wrong, "known-wrong")[-1], "false suppressed source_file_changed,source_refreshed")
    check("a null mode is refused", db.run(f"select public.invalidate_document_derived_data('{wrong}', null);", ok=False)[:5], "ERROR")

    check("anon cannot invalidate", db.run(f"set role anon; select public.invalidate_document_derived_data('{wrong}');", ok=False)[:5], "ERROR")


def refresh(db: Db) -> None:
    def state(document: str) -> str:
        return db.run(f"""select source_sha256 || ' ' || coalesce(removed_at::date::text, 'live') || ' ' ||
(select count(*) from cds_artifacts a where a.document_id = d.id and a.kind = 'source') from cds_documents d where id = '{document}';""")

    def call(document: str, sha: str, relist: bool, ok: bool = True) -> str:
        return db.run(f"select public.refresh_document_source('{document}', 'u', '{sha}', 'p', 'archiver', '1', "
                      f"p_relist => {str(relist).lower()});", ok=ok)

    for n, flag, relist, want in ((20, None, True, "b live 1"), (21, "wrong_file", True, "b 2026-01-01 1"),
                                  (22, "blank_template", True, "b 2026-01-01 1"), (23, "low_coverage", True, "b live 1"),
                                  (24, None, False, "b 2026-01-01 1")):
        document = db.document(n, "a", school=f"refresh-{n}")
        db.run(f"update cds_documents set removed_at = '2026-01-01', data_quality_flag = {lit(flag)} where id = '{document}';")
        call(document, "b", relist)
        check(f"refresh flag={flag} relist={relist}", state(document), want)

    atomic = seed_school(db, 30, "atomic", "a")
    db.run("alter table cds_artifacts add constraint no_boom check (sha256 is distinct from 'boom');")
    check("a failed source insert fails the call", call(atomic, "boom", True, ok=False)[:5], "ERROR")
    check("and leaves the hash and the derived data as they were", [state(atomic), derived(db, atomic, "atomic")], ["a live 0", KEPT])


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="pg712-") as tmp:
        data = os.path.join(tmp, "data")
        subprocess.run([binary("initdb"), "-D", data, "-U", "postgres", "--auth=trust"], check=True, capture_output=True)
        pg_ctl = [binary("pg_ctl"), "-D", data, "-w"]
        options = f"-c listen_addresses='' -c unix_socket_directories='{tmp}'"
        subprocess.run(pg_ctl + ["-o", options, "-l", os.path.join(tmp, "log"), "start"], check=True, capture_output=True)
        try:
            db = Db(tmp)
            db.run(SCHEMA)
            for name in MIGRATIONS:
                db.run((ROOT / "supabase/migrations" / name).read_text())
            shared_cases(db)
            view(db)
            invalidation(db)
            refresh(db)
        finally:
            subprocess.run(pg_ctl + ["-m", "immediate", "stop"], check=False, capture_output=True)
    for failure in failures:
        print("FAIL", failure)
    print(f"source-match SQL: {len(CASES)} shared cases both ways, view, invalidation, refresh; {len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
