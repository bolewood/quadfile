#!/usr/bin/env python3
"""Load scorecard_summary from the College Scorecard Most-Recent
Institution-Level CSV, with per-column provenance (PRD 050).

The Scorecard CSV has ~3,400 columns; this script stores 39 of them (from 45
source variables, see ``columns.py``), one row per UNITID. It refuses to write
a release whose periods it cannot establish from that release's own data
dictionary (checks 1-4 in ``validate.py``), and rolls the load back unless every
stored value reads back equal to the CSV (check 5).

Usage:
    # Dry run: every check, nothing written.
    python tools/scorecard/refresh_summary.py \\
      --csv Most-Recent-Cohorts-Institution_06102026.zip \\
      --release-date 2026-06-10 \\
      --dictionary CollegeScorecardDataDictionary.xlsx \\
      --merged-zip College_Scorecard_Raw_Data_06102026.zip \\
      --previous-release scratch/scorecard/previous \\
      --data-year 2022-23 --dry-run

    # Apply: the same command with --apply instead of --dry-run.

``--previous-release`` is a directory holding the previous load's dated CSV (or
zip) and its dictionary .xlsx. Omit it only for the first load through this
loader.

Requirements:
  - --dry-run: Python only, no packages, no network
  - --apply: pip install 'psycopg[binary]' supabase python-dotenv
  - --apply env: SCORECARD_ADMIN_DATABASE_URL (direct or session-mode
    PostgreSQL URI, so the load is one transaction), SUPABASE_URL and
    SUPABASE_SERVICE_ROLE_KEY (to archive the dictionary)

Scorecard downloads:
  https://collegescorecard.ed.gov/data/
Data dictionary:
  https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import sys
import urllib.parse
import zipfile
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tools.scorecard import validate  # noqa: E402
from tools.scorecard.columns import BOOL_COLUMNS, COLUMNS, source_variables  # noqa: E402
from tools.scorecard.dictionary import DictionaryError, read_dictionary  # noqa: E402

# Integer columns (the CSV writes some as "37.0").
INT_COLS = {
    "earnings_6yr_median", "earnings_8yr_median", "earnings_10yr_median",
    "earnings_10yr_p25", "earnings_10yr_p75",
    "median_debt_completers", "median_debt_noncompleters",
    "cumulative_debt_p90", "median_debt_pell",
    "avg_net_price", "net_price_0_30k", "net_price_30k_48k",
    "net_price_48k_75k", "net_price_75k_110k", "net_price_110k_plus",
    "enrollment", "median_family_income", "carnegie_basic", "locale",
    "endowment_end", "instructional_expenditure_fte", "faculty_salary_avg",
}

# Numeric (float) columns. Scorecard ships rates as 0-1 decimals already.
NUMERIC_COLS = {
    "median_debt_monthly_payment",
    "graduation_rate_4yr", "graduation_rate_6yr", "graduation_rate_8yr",
    "grad_rate_pell", "transfer_out_rate",
    "repayment_rate_3yr", "default_rate_3yr",
    "pell_grant_rate", "federal_loan_rate", "first_generation_share",
    "female_share", "retention_rate_ft",
}

# Declared scale of the numeric(p,s) columns in scorecard_summary.
NUMERIC_SCALE = {name: 4 for name in NUMERIC_COLS} | {"median_debt_monthly_payment": 2}

DICTIONARY_BUCKET = "sources"
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _coerce(value: str | None, col: str) -> Any:
    """Cast a raw CSV value to the column's type. Missing values and both
    privacy-suppression tokens ('PS', 'PrivacySuppressed') become None."""
    if validate.is_null(value):
        return None
    value = value.strip()
    if col in BOOL_COLUMNS:
        try:
            return bool(int(value))
        except ValueError:
            return None
    if col in INT_COLS:
        try:
            return int(float(value))
        except ValueError:
            return None
    if col in NUMERIC_COLS:
        try:
            return float(value)
        except ValueError:
            return None
    return value


def http_url(value: str | None) -> str | None:
    """NPCURL is untrusted text: keep it only if it is an http(s) URL."""
    if validate.is_null(value):
        return None
    value = value.strip()
    if any(c.isspace() or not c.isprintable() for c in value):
        return None
    try:
        parsed = urllib.parse.urlsplit(value)
        host = parsed.hostname
    except ValueError:
        return None
    return value if parsed.scheme in ("http", "https") and host else None


def normalize_unitid(value: str) -> str | None:
    """Zero-pad to the canonical 6-digit NCES form, so '1234' matches
    '001234' in schools.yaml."""
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return None
    return f"{number:06d}" if number > 0 else None


def build_row(raw: dict[str, str], data_year: str, release_id: str) -> dict[str, Any] | None:
    """One Scorecard CSV row as a scorecard_summary row, or None without a UNITID."""
    ipeds = normalize_unitid(raw.get("UNITID"))
    if ipeds is None:
        return None
    out: dict[str, Any] = {
        "ipeds_id": ipeds,
        "scorecard_data_year": data_year,
        "release_id": release_id,
        "npc_url": http_url(raw.get("NPCURL")),
    }
    for column in COLUMNS:
        out[column.name] = _coerce(validate.expected_value(column, raw), column.name)
    return out


def as_stored(row: dict[str, Any]) -> dict[str, Any]:
    """What the database column types would hold, for the dry run's check 5."""
    out = dict(row)
    for name, scale in NUMERIC_SCALE.items():
        if out.get(name) is not None:
            out[name] = Decimal(repr(out[name])).quantize(Decimal(1).scaleb(-scale), ROUND_HALF_UP)
    return out


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def load_previous(directory: Path) -> tuple[validate.Previous, Path, Path]:
    dictionaries = [p for p in directory.glob("*.xlsx") if not p.name.startswith("~")]
    files = [p for p in directory.iterdir()
             if p.name.startswith("Most-Recent") and validate.release_stamp(p)]
    if len(dictionaries) != 1 or len(files) != 1:
        raise validate.InputError(
            f"{directory}: needs exactly one dictionary .xlsx and one dated Most-Recent "
            f"CSV or zip (found {len(dictionaries)} and {len(files)})"
        )
    previous = validate.Previous(
        validate.release_stamp(files[0]),
        validate.read_csv(files[0], source_variables()),
        read_dictionary(dictionaries[0]),
    )
    return previous, files[0], dictionaries[0]


def provenance_rows(release_id: str, periods: dict[str, validate.ColumnPeriod]) -> list[dict]:
    rows = []
    for p in periods.values():
        column = p.column
        if p.period.kind == "unverified":
            verified_by = "unverified"
        elif column.kind == "as_of":
            verified_by = "dictionary"  # check 4 exempts identity columns
        else:
            verified_by = "dictionary+values"
        rows.append({
            "release_id": release_id,
            "column_name": column.name,
            "source_variables": list(column.variables),
            "merged_file": p.merged_file,
            "cohort_map_text": p.cohort_map_text,
            "period_kind": p.period.kind,
            "period_label": p.period.label,
            "cohort_label": column.cohort_label,
            "population_label": column.population_label,
            "dollar_basis": column.dollar_basis,
            "dollar_year": p.period.dollar_year,
            "verified_by": verified_by,
        })
    return rows


def _insert(table: str, keys: list[str]) -> str:
    return (f"insert into public.{table} ({', '.join(keys)}) "
            f"values ({', '.join(f'%({k})s' for k in keys)})")


def upload_dictionary(path: Path, digest: str, env: dict[str, str]) -> str:
    """Archive the dictionary: federal files are replaced in place. The path is
    named by content, so re-uploading the same file is harmless."""
    from supabase import create_client

    client = create_client(env["SUPABASE_URL"], env["SUPABASE_SERVICE_ROLE_KEY"])
    key = f"scorecard/dictionaries/{digest}.xlsx"
    client.storage.from_(DICTIONARY_BUCKET).upload(
        key, path.read_bytes(), {"content-type": XLSX_TYPE, "upsert": "true"})
    return f"{DICTIONARY_BUCKET}/{key}"


def write_release(
    conn: Any,
    release: dict[str, Any],
    provenance: list[dict],
    rows: list[dict[str, Any]],
    expected: dict[str, dict[str, str]],
    baseline: dict[str, str] | None,
) -> None:
    """Write one release in one transaction. Any failure, check 5 included,
    rolls the whole release back."""
    release_id = release["release_id"]
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("lock table public.scorecard_releases in exclusive mode")
        cur.execute("select release_id, csv_sha256, dictionary_sha256 "
                    "from public.scorecard_releases where is_current")
        current = cur.fetchone()
        given = tuple(baseline.values()) if baseline else None
        if (tuple(current) if current else None) != given:
            raise validate.InputError(
                f"--previous-release must be the current load: database has "
                f"{current[0] if current else 'none'}, got {given[0] if given else 'none'} "
                "(release id, CSV and dictionary hashes must all match)"
            )

        record = dict(release)
        if record["restated_columns"] is not None:
            record["restated_columns"] = json.dumps(record["restated_columns"])
        cur.execute(_insert("scorecard_releases", list(record)), record)
        cur.executemany(_insert("scorecard_field_provenance", list(provenance[0])), provenance)

        keys = list(rows[0])
        updates = ", ".join(f"{k} = excluded.{k}" for k in keys if k != "ipeds_id")
        cur.executemany(
            f"{_insert('scorecard_summary', keys)} "
            f"on conflict (ipeds_id) do update set {updates}, refreshed_at = now()",
            rows,
        )

        names = [c.name for c in COLUMNS]
        cur.execute(f"select ipeds_id, npc_url, {', '.join(names)} "
                    "from public.scorecard_summary where release_id = %s", (release_id,))
        stored = {r[0]: dict(zip(names, r[2:]), npc_url=r[1]) for r in cur.fetchall()}
        failures, _ = validate.check5(expected, stored)
        bad_urls = sum(stored.get(r["ipeds_id"], {}).get("npc_url") != r["npc_url"] for r in rows)
        if bad_urls:
            failures.append(f"check 5: NPCURL: {bad_urls:,} stored values differ")
        if failures:
            raise validate.InputError("\n".join(failures))

        cur.execute("update public.scorecard_releases set is_current = false where is_current")
        cur.execute("update public.scorecard_releases set is_current = true where release_id = %s",
                    (release_id,))
        cur.execute("select count(*) from public.scorecard_summary "
                    "where release_id is distinct from %s", (release_id,))
        print(f"{cur.fetchone()[0]:,} scorecard_summary rows are not in this release.",
              file=sys.stderr)


def cds_ipeds_ids(cur: Any) -> set[str]:
    cur.execute("select distinct ipeds_id from public.cds_documents where ipeds_id is not null")
    return {str(r[0]) for r in cur.fetchall()}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__,
                                     formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--csv", required=True, type=Path,
                        help="Dated Most-Recent-Cohorts-Institution_MMDDYYYY .zip or .csv")
    parser.add_argument("--dictionary", required=True, type=Path,
                        help="CollegeScorecardDataDictionary.xlsx shipped with this release")
    parser.add_argument("--release-date", required=True, type=dt.date.fromisoformat,
                        help="YYYY-MM-DD; must equal the CSV file name's date stamp")
    parser.add_argument("--merged-zip", required=True, type=Path,
                        help="Raw data zip with the MERGED files (a directory works for --dry-run)")
    parser.add_argument("--previous-release", type=Path,
                        help="Directory with the previous load's CSV and dictionary")
    parser.add_argument("--data-year", required=True, help="Legacy scorecard_data_year label")
    parser.add_argument("--errata-dictionary", metavar="REASON",
                        help="Load a federal errata dictionary dated after the CSV")
    parser.add_argument("--restated-period", nargs=2, action="append", default=[],
                        metavar=("COLUMN", "REASON"),
                        help="The Department restated this column's period in place")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--dry-run", action="store_true", help="Run every check, write nothing (default)")
    mode.add_argument("--apply", action="store_true", help="Write the release")
    parser.add_argument("--env", default=str(REPO_ROOT / ".env"), help=".env path")
    parser.add_argument("--only-cds", action="store_true",
                        help="Only write rows whose ipeds_id is referenced in cds_documents")
    return parser


def main(argv: list[str] | None = None, min_rows: int = validate.MIN_ROWS) -> int:
    """``min_rows`` is for small test fixtures only; the command line has no flag for it."""
    args = build_parser().parse_args(argv)
    try:
        return run(args, min_rows)
    except (validate.InputError, DictionaryError, OSError, zipfile.BadZipFile) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


def run(args: argparse.Namespace, min_rows: int) -> int:
    unknown = sorted({c for c, _ in args.restated_period} - {c.name for c in COLUMNS})
    if unknown:
        raise validate.InputError(f"--restated-period: unknown column {', '.join(unknown)}")
    if args.apply and not zipfile.is_zipfile(args.merged_zip):
        raise validate.InputError("--apply needs the raw data .zip for --merged-zip")

    needed = [*source_variables(), *validate.population_variables(),
              *validate.check4_variables(), "NPCURL"]
    print(f"Reading {args.csv} ...", file=sys.stderr)
    raw = validate.read_csv(args.csv, needed)
    print(f"  {len(raw):,} rows", file=sys.stderr)
    dictionary = read_dictionary(args.dictionary)
    previous = None
    if args.previous_release:
        previous, previous_csv, previous_dictionary = load_previous(args.previous_release)

    restated = dict(args.restated_period)
    periods, fail1 = validate.check1(dictionary)
    fail2 = validate.check2_dates(args.release_date, args.csv, dictionary, previous,
                                  args.errata_dictionary)
    fail3, counts3 = validate.check3(raw, min_rows)
    results, fail4 = validate.check4(raw, periods, args.merged_zip, min_rows)
    counts2 = None
    if previous:
        passed = {v for v, r in results.items() if not r.unexplained}
        more, counts2 = validate.check2_values(
            raw, dictionary, previous, passed, restated, min_rows=min_rows)
        fail2 += more

    release_id = args.release_date.isoformat()
    rows: dict[str, dict[str, Any]] = {}
    expected: dict[str, dict[str, str]] = {}
    for record in raw.values():
        row = build_row(record, args.data_year, release_id)
        if row is not None:
            rows[row["ipeds_id"]] = row
            expected[row["ipeds_id"]] = record
    fail5, counts5 = validate.check5(expected, {k: as_stored(v) for k, v in rows.items()})

    print_summary(args, dictionary, periods, counts2, counts3, results, counts5,
                  rows, raw, (fail1, fail2, fail3, fail4, fail5))
    failures = [*fail1, *fail2, *fail3, *fail4]
    if not args.apply:
        failures += fail5
    for failure in failures:
        print(f"FAIL {failure}", file=sys.stderr)
    if failures:
        print(f"{len(failures)} failures. Nothing written.", file=sys.stderr)
        return 1
    if not args.apply:
        print(f"Dry run passed. --apply would write {len(rows):,} rows.", file=sys.stderr)
        return 0

    import psycopg
    from dotenv import load_dotenv

    load_dotenv(args.env)
    missing = [k for k in ("SCORECARD_ADMIN_DATABASE_URL", "SUPABASE_URL",
                           "SUPABASE_SERVICE_ROLE_KEY") if not os.environ.get(k)]
    if missing:
        raise validate.InputError(f"--apply needs {', '.join(missing)}")

    baseline = None
    if previous:
        baseline = {
            "release_id": previous.release_date.isoformat(),
            "csv_sha256": sha256(previous_csv),
            "dictionary_sha256": sha256(previous_dictionary),
        }
    digest = sha256(args.dictionary)
    release = {
        "release_id": release_id,
        "csv_file": args.csv.name,
        "csv_sha256": sha256(args.csv),
        "dictionary_sha256": digest,
        "dictionary_released": dictionary.released,
        "errata_reason": args.errata_dictionary if dictionary.released > args.release_date else None,
        "baseline_release_id": baseline["release_id"] if baseline else None,
        "restated_columns": restated or None,
        "dictionary_archive": upload_dictionary(args.dictionary, digest, dict(os.environ)),
    }
    with psycopg.connect(os.environ["SCORECARD_ADMIN_DATABASE_URL"], autocommit=True) as conn:
        if args.only_cds:
            with conn.cursor() as cur:
                keep = cds_ipeds_ids(cur)
            rows = {k: v for k, v in rows.items() if k in keep}
            expected = {k: expected[k] for k in rows}
        try:
            write_release(conn, release, provenance_rows(release_id, periods),
                          list(rows.values()), expected, baseline)
        except psycopg.Error as exc:
            raise validate.InputError(f"database write failed and was rolled back: {exc}") from exc
    print(f"Done. Release {release_id}: {len(rows):,} rows.", file=sys.stderr)
    return 0


def print_summary(args, dictionary, periods, counts2, counts3, results, counts5,
                  rows, raw, failures) -> None:
    def verdict(i: int) -> str:
        return "PASS" if not failures[i] else f"FAIL ({len(failures[i])})"

    print(f"Release {args.release_date}, dictionary released {dictionary.released}")
    print(f"check 1 {verdict(0)}: {len(periods)} of {len(COLUMNS)} columns "
          f"({len(source_variables())} variables) have a parsed period")
    if counts2 is None:
        print(f"check 2 {verdict(1)}: dates only; no previous release "
              "(baseline_release_id = null)")
    else:
        print(f"check 2 {verdict(1)}: {counts2['compared']} variables compared, "
              f"{counts2['exempt_as_of']} identity variables exempt")
    print(f"check 3 {verdict(2)}: {counts3['within_1']:,} of {counts3['tested']:,} schools "
          f"with all brackets within $1 ({counts3['with_average']:,} report an average)")
    total = {k: sum(r.counts[k] for r in results.values())
             for k in ("roll_num", "roll_ps", "blank_explained")}
    print(f"check 4 {verdict(3)}: {len(results)} variables compared, "
          f"{sum(r.unexplained for r in results.values()):,} unexplained; roll-ups "
          f"{total['roll_num']:,} numeric, {total['roll_ps']:,} suppressed; "
          f"{total['blank_explained']} missing values explained by a new OPEID")
    print(f"  {'variable':20} {'merged':7} {'numeric':>7} {'exact':>6} {'exact%':>7} {'roll':>5} "
          f"{'ps_exact':>8} {'ps_roll':>7} {'blank_ok':>8} {'unexpl':>6}")
    for v, r in sorted(results.items(), key=lambda i: (i[1].merged_file, i[0])):
        c = r.counts
        share = f"{c['exact_num'] / r.numeric:.2%}" if r.numeric else "-"
        print(f"  {v:20} {r.merged_file:7} {r.numeric:>7} {c['exact_num']:>6} {share:>7} "
              f"{c['roll_num']:>5} {c['exact_ps']:>8} {c['roll_ps']:>7} "
              f"{c['blank_explained']:>8} {r.unexplained:>6}")
    when = "simulated from column types" if not args.apply else "simulated; re-run on read-back"
    print(f"check 5 {verdict(4)} ({when}): {counts5['rows']:,} rows, "
          f"{counts5['values_differ']:,} values differ from the CSV")
    kept = sum(r["npc_url"] is not None for r in rows.values())
    present = sum(not validate.is_null(r["NPCURL"]) for r in raw.values())
    print(f"NPCURL: {kept:,} kept of {present:,} non-empty")


if __name__ == "__main__":
    sys.exit(main())
