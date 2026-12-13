#!/usr/bin/env python3
"""#715 staged publication on a real Postgres: approved content stays live until its replacement is approved.

Starts its own throwaway cluster, applies the migrations as written over the stand-ins of
tools/browser_backend/run_source_match_sql.py, and removes it. No network, no credentials, no existing database.
The review.py checks run the CLI's real commands and replay what it would send to PostgREST as SQL.

    python tools/insights/run_drafts_sql.py

Needs initdb, pg_ctl and psql. Exits 1 on any failed check."""
import io
import json
import os
import subprocess
import sys
import tempfile
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "tools/browser_backend"), str(ROOT / "tools/insights")]

import review  # noqa: E402
from run_source_match_sql import MIGRATIONS, SCHEMA, Db, binary, lit, seed_school, uid  # noqa: E402

NEW_MIGRATION = "20261217120000_school_insight_drafts.sql"
BEFORE = [name for name in MIGRATIONS if name != NEW_MIGRATION]
H0, H1, H2 = "0" * 64, "1" * 64, "2" * 64

failures: list[str] = []


def check(name: str, got: object, want: object) -> None:
    if got != want:
        failures.append(f"{name}: got {got!r}, want {want!r}")


def rows(db: Db, table: str, school: str | None = None) -> str:
    """Every column of the school's rows (all rows without one), as JSON text."""
    where = f"where school_id = '{school}'" if school else ""
    return db.run(f"select coalesce(jsonb_agg(to_jsonb(t) order by school_id), '[]') from {table} t {where};")


def live(db: Db, school: str) -> list[str]:
    return [rows(db, "school_insights", school), rows(db, "school_fact_sheets", school)]


def draft(db: Db, school: str) -> dict | None:
    found = json.loads(rows(db, "school_insight_drafts", school))
    return found[0] if found else None


class Fields(dict):
    """A draft's columns; None for each when there is no draft, so a missing one fails its check, not the run."""

    def __missing__(self, key: str) -> None:
        return None


def column(db: Db, school: str) -> Fields:
    return Fields(draft(db, school) or {})


def state(db: Db, school: str) -> str:
    return db.run(f"select public_visible::text || ' ' || review_status || ' ' || paragraph_text from school_insights "
                  f"where school_id = '{school}';")


def bundle(db: Db, school: str, hash_: str, text: str | None = "new", public: bool = False, status: str | None = None,
           flags: list[str] | None = None, docs: list[str] | None = None, reason: str | None = None) -> str:
    sheet = {"school_id": school, "input_hash": hash_, "ranked_signals_json": [],
             "fact_sheet_json": {"source_document_ids": docs or [], "source_summary": "s", "facts": [], "marker": hash_}}
    if reason:
        sheet["no_paragraph_reason"] = reason
    insight = None if text is None else {
        "school_id": school, "input_hash": hash_, "paragraph_text": text, "tagged_text": text, "writer_kind": "llm",
        "writer_model": "m", "judge_kind": "jev_decisions", "judge_verdict": "pass", "judge_confidence": 0.99,
        "flag_reasons": flags or [], "review_status": status or ("approved" if public else "pending"),
        "public_visible": public, "source_summary": "s2"}
    return db.run(f"select replace_school_insight_bundle('{school}', {lit(sheet)}::jsonb, "
                  f"{lit(insight) + '::jsonb' if insight else 'null'});", ok=False)


class Response(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False


def cli(db: Db, argv: list[str]) -> tuple[int, str]:
    """review.py's real commands over the database: GET reads rows, PATCH and rpc run as SQL."""
    def value(v: object) -> str:
        if isinstance(v, list):
            return "array[" + ",".join(lit(x) for x in v) + "]::text[]" if all(isinstance(x, str) for x in v) else lit(v)
        return str(v).lower() if isinstance(v, bool) else lit(v)

    def opener(req, timeout=None):
        url = urllib.parse.urlsplit(req.full_url)
        table = url.path.split("/rest/v1/", 1)[1]
        query = dict(urllib.parse.parse_qsl(url.query))
        where = " and ".join(f"{k} = {lit(v[3:])}" for k, v in query.items() if v.startswith("eq.")) or "true"
        body = json.loads(req.data) if req.data else None
        if table.startswith("rpc/"):
            args = ", ".join(f"{k} => {lit(v)}" for k, v in body.items())
            got = db.run(f"set role service_role; select {table[4:]}({args});", ok=False)
            if got.startswith("ERROR"):
                raise review.ReviewError(got)
            return Response(json.dumps(got).encode())
        if body is not None:
            sets = ", ".join(f"{k} = {value(v)}" for k, v in body.items())
            got = db.run(f"with u as (update {table} set {sets} where {where} returning *) "
                         "select coalesce(jsonb_agg(to_jsonb(u)), '[]') from u;")
        else:
            got = db.run(f"select coalesce(jsonb_agg(to_jsonb(t)), '[]') from {table} t where {where};")
        return Response(got.encode())

    out = io.StringIO()
    env = {"SUPABASE_URL": "https://db.invalid", "SUPABASE_SERVICE_ROLE_KEY": "k"}
    code = review.main(argv, env=env, opener=opener, out=out)
    return code, out.getvalue()


def publish(db: Db, n: int, school: str) -> str:
    """A school with a public approved paragraph written from one document."""
    return seed_school(db, n, school, "a")


def staged(db: Db) -> None:
    def unchanged(name: str, school: str, before: list[str]) -> None:
        check(f"{name}: the live row and its fact sheet are unchanged", live(db, school), before)

    # 1. failed generation: no paragraph, and a failed paragraph
    publish(db, 1, "gen")
    before = live(db, "gen")
    check("a run with no paragraph returns draft", bundle(db, "gen", H1, text=None, reason="writer_failed"), "draft")
    unchanged("1 no paragraph", "gen", before)
    d = column(db, "gen")
    check("its draft records the hash, the reason and its own sheet",
          [d["status"], d["input_hash"], d["paragraph_text"], d["flag_reasons"], (d["fact_sheet_json"] or {}).get("marker")],
          ["failed", H1, None, ["writer_failed"], H1])
    publish(db, 2, "genfail")
    before = live(db, "genfail")
    check("a failed paragraph returns draft", bundle(db, "genfail", H1, status="failed"), "draft")
    unchanged("1 failed paragraph", "genfail", before)
    check("its draft is failed", column(db, "genfail")["status"], "failed")

    # 3. pending draft
    publish(db, 3, "pend")
    before = live(db, "pend")
    check("a pending redraft returns draft", bundle(db, "pend", H1), "draft")
    unchanged("3 pending", "pend", before)
    check("the draft is pending with its own sheet", [column(db, "pend")["status"], (column(db, "pend")["fact_sheet_json"] or {}).get("marker")], ["pending", H1])
    check("anon cannot read drafts", db.run("set role anon; select count(*) from school_insight_drafts;", ok=False)[:5], "ERROR")
    check("anon still reads the live paragraph", db.run("set role anon; select count(*) from school_insights where school_id = 'pend';"), "1")
    for call in (f"replace_school_insight_bundle('pend', '{{}}')", f"promote_school_insight_draft('pend', '{H1}', now(), '{{}}')",
                 f"drop_stale_school_insight_draft('pend', '{H1}')"):
        check(f"anon cannot call {call.split('(')[0]}", "permission denied" in db.run(f"set role anon; select {call};", ok=False), True)

    # 2. rejected draft (review.py reject)
    code, _ = cli(db, ["reject", "pend"])
    check("reject is a dry run by default", [code, column(db, "pend")["status"]], [0, "pending"])
    code, _ = cli(db, ["reject", "pend", "--apply"])
    check("2 reject marks the draft", [code, column(db, "pend")["status"]], [0, "rejected"])
    unchanged("2 rejected", "pend", before)
    d = column(db, "pend")
    got = db.run(f"select promote_school_insight_draft('pend', '{H1}', '{d['updated_at']}', '{{\"review_status\":\"approved\"}}');", ok=False)
    check("the database refuses to promote a rejected draft", "was rejected" in got, True)
    unchanged("2 rejected, promote refused", "pend", before)

    # 4. the #743 flag, then redrafts over changed facts (unchanged facts: pipeline.test.ts)
    refreshed = publish(db, 4, "again")
    db.run(f"update cds_documents set source_sha256 = 'b' where id = '{refreshed}';")
    flagged = live(db, "again")
    check("4 the refresh flags and keeps it public", state(db, "again"), "true approved p")
    for attempt in ("first", "second"):
        check(f"4 {attempt} redraft after a refresh", bundle(db, "again", H1), "draft")
        unchanged(f"4 {attempt}", "again", flagged)

    # 6. approve swaps, reject leaves alone (reject is above)
    publish(db, 5, "swap")
    bundle(db, "swap", H1, text="next", docs=[uid(5)])
    before = live(db, "swap")
    code, out = cli(db, ["approve", "swap"])
    check("approve is a dry run by default", [code, live(db, "swap")], [0, before])
    code, out = cli(db, ["approve", "swap", "--apply"])
    check(f"6 approve succeeds ({out[-300:]})", code, 0)
    check("6 the draft is live", state(db, "swap"), "true approved next")
    check("6 with its input hash and fact sheet", db.run(
        "select i.input_hash || ' ' || f.input_hash || ' ' || (f.fact_sheet_json ->> 'marker') from school_insights i "
        "join school_fact_sheets f using (school_id) where school_id = 'swap';"), f"{H1} {H1} {H1}")
    check("6 and the draft is gone", draft(db, "swap"), None)

    # a newer draft than the one read is never promoted
    publish(db, 6, "race")
    bundle(db, "race", H1)
    read = column(db, "race")
    bundle(db, "race", H1, text="newer")
    got = db.run(f"select promote_school_insight_draft('race', '{H1}', '{read['updated_at']}', '{{\"review_status\":\"approved\"}}');", ok=False)
    check("a stale approve is refused", ["changed since it was read" in got, state(db, "race")], [True, "true approved p"])

    # a no-paragraph draft never pairs the old text with the new sheet
    d = column(db, "gen")
    got = db.run(f"select promote_school_insight_draft('gen', '{H1}', '{d['updated_at']}', '{{\"review_status\":\"approved\"}}');", ok=False)
    check("an empty draft cannot be approved", ["has no paragraph" in got, live(db, "gen")[1].count(H0)], [True, 1])
    with tempfile.NamedTemporaryFile("w", suffix=".txt") as text:
        text.write("Rewritten by the operator.")
        text.flush()
        code, out = cli(db, ["edit", "gen", "--text-file", text.name, "--skip-checks", "--apply"])
    check(f"edit of an empty draft publishes the operator's text with the new sheet ({out[-300:]})",
          [code, state(db, "gen"), H1 in live(db, "gen")[1], draft(db, "gen")], [0, "true edited Rewritten by the operator.", True, None])

    # 5. suppression is immediate, by either route, and takes the draft with it
    wrong = publish(db, 7, "wrong")
    bundle(db, "wrong", H1, docs=[wrong])
    check("5 invalidate 'suppressed' hides in the same transaction", db.run(
        f"begin; select invalidate_document_derived_data('{wrong}', 'suppressed'); "
        "select public_visible::text || ' ' || review_status from school_insights where school_id = 'wrong'; commit;").strip(), "false suppressed")
    check("5 and deletes the draft written beside it", draft(db, "wrong"), None)

    publish(db, 8, "cli")
    bundle(db, "cli", H1)
    code, out = cli(db, ["suppress", "cli", "--reason", "wrong price", "--apply"])
    check(f"5 review.py suppress hides ({out[-300:]})", [code, state(db, "cli")], [0, "false suppressed p"])
    check("5 and rejects the draft", column(db, "cli")["status"], "rejected")
    code, _ = cli(db, ["approve", "cli", "--apply"])
    check("5 approving afterwards does not publish the rejected draft", column(db, "cli")["paragraph_text"], "new")

    held = publish(db, 9, "hold-call")
    bundle(db, "hold-call", H1, docs=[held])
    db.run(f"select invalidate_document_derived_data('{held}');")
    check("the operator's hold deletes the draft", [state(db, "hold-call"), draft(db, "hold-call")], ["false pending p", None])

    # ADR 0008: a takedown reaches drafts, including one that only quotes the document
    gone = publish(db, 10, "takedown")
    bundle(db, "takedown", H1, docs=[gone])
    publish(db, 11, "quoter")
    bundle(db, "quoter", H1, docs=[gone])
    db.run(f"update cds_documents set participation_status = 'withdrawn' where id = '{gone}';")
    check("a takedown hides the live paragraph and deletes its draft", [state(db, "takedown"), draft(db, "takedown")], ["false suppressed p", None])
    check("and deletes another school's draft that quotes the document, leaving that paragraph",
          [state(db, "quoter"), draft(db, "quoter")], ["true approved p", None])

    # 7. an operator hold survives a run with no paragraph
    kept = publish(db, 12, "held")
    db.run(f"select invalidate_document_derived_data('{kept}');")
    before = live(db, "held")
    check("7 a run with no paragraph on a held row", bundle(db, "held", H1, text=None), "draft")
    unchanged("7 held", "held", before)
    check("7 the hold is still there", "source_file_changed" in before[0], True)
    publish(db, 13, "supp")
    db.run("update school_insights set review_status = 'suppressed', public_visible = false where school_id = 'supp';")
    before = live(db, "supp")
    bundle(db, "supp", H1, text=None)
    unchanged("a suppression survives a run with no paragraph", "supp", before)

    # An auto-published result replaces the live row and clears the draft.
    publish(db, 14, "auto")
    bundle(db, "auto", H1)
    check("a public result is published", bundle(db, "auto", H2, text="fresh", public=True), "published")
    check("it replaces the live row and sheet and clears the draft",
          [state(db, "auto"), H2 in live(db, "auto")[1], draft(db, "auto")], ["true approved fresh", True, None])

    # With no public live row, as before this change.
    check("a first draft goes to the live table", [bundle(db, "first", H1), state(db, "first"), draft(db, "first")], ["hidden", "false pending new", None])
    check("a redraft of a hidden row replaces it", [bundle(db, "first", H2, text="again"), state(db, "first")], ["hidden", "false pending again"])
    check("no paragraph removes a plain hidden row", [bundle(db, "first", H1, text=None), state(db, "first"), draft(db, "first")], ["fact_sheet_only", "", None])

    # the stale draft
    publish(db, 15, "revert")
    bundle(db, "revert", H1)
    check("a draft is not stale against a hash the live sheet does not hold", db.run(f"select drop_stale_school_insight_draft('revert', '{H2}');"), "0")
    check("it is once the data is back to the live sheet's", db.run(f"select drop_stale_school_insight_draft('revert', '{H0}');"), "1")
    check("the draft is gone", draft(db, "revert"), None)


def migration_keeps_rows(db: Db, sql: str) -> None:
    """8: apply the migration over a seeded database and compare every column."""
    publish(db, 100, "m-public")
    for n, school, status, flags in ((101, "m-pending", "pending", "{first_paragraph}"), (102, "m-failed", "failed", "{}"),
                                     (103, "m-suppressed", "suppressed", "{takedown}"), (104, "m-held", "pending", "{source_file_changed}")):
        publish(db, n, school)
        db.run(f"update school_insights set review_status = '{status}', public_visible = false, flag_reasons = '{flags}' where school_id = '{school}';")
    before = [rows(db, "school_insights"), rows(db, "school_fact_sheets")]
    db.run(sql)
    check("8 the migration changes no existing school_insights row", rows(db, "school_insights"), before[0])
    check("8 nor any fact sheet", rows(db, "school_fact_sheets"), before[1])
    check("8 the seed was there to compare", len(json.loads(before[0])), 5)


def main() -> int:
    with tempfile.TemporaryDirectory(prefix="pg715-") as tmp:
        data = os.path.join(tmp, "data")
        subprocess.run([binary("initdb"), "-D", data, "-U", "postgres", "--auth=trust"], check=True, capture_output=True)
        pg_ctl = [binary("pg_ctl"), "-D", data, "-w"]
        options = f"-c listen_addresses='' -c unix_socket_directories='{tmp}'"
        subprocess.run(pg_ctl + ["-o", options, "-l", os.path.join(tmp, "log"), "start"], check=True, capture_output=True)
        try:
            db = Db(tmp)
            db.run(SCHEMA)
            # As on Supabase: new tables are granted to anon unless a migration revokes it.
            db.run("alter default privileges in schema public grant select on tables to anon, authenticated;"
                   "alter role service_role bypassrls; grant usage on schema public to anon, service_role;")
            for name in BEFORE:
                db.run((ROOT / "supabase/migrations" / name).read_text())
            migration_keeps_rows(db, (ROOT / "supabase/migrations" / NEW_MIGRATION).read_text())
            staged(db)
        finally:
            subprocess.run(pg_ctl + ["-m", "immediate", "stop"], check=False, capture_output=True)
    for failure in failures:
        print("FAIL", failure)
    print(f"insight drafts SQL (#715): {len(failures)} failures")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
