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

    # Apply: the same command with --apply instead of --dry-run, the .zip for
    # --csv and --merged-zip, and --merged-url (and --csv-zip-url) naming where the
    # files were downloaded from.

``--previous-release`` is a directory holding the previous load's dated CSV (or
zip) and its dictionary .xlsx. Omit it only for the first load through this
loader.

``--retained-release`` is a directory of the same shape for the release that the
existing rows were loaded from before this loader. It is for that first load
only. Schools in it that this release dropped keep their values from it; it is
registered as a historical release (not a validated load), in the same
transaction.

Requirements:
  - --dry-run: Python only, no packages, no network
  - --apply: pip install 'psycopg[binary]' supabase python-dotenv
  - --apply env: SCORECARD_ADMIN_DATABASE_URL (direct or session-mode
    PostgreSQL URI without a password, so the load is one transaction),
    PGPASSWORD, SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (to archive the
    dictionary and CSV zip)

Scorecard downloads:
  https://collegescorecard.ed.gov/data/
Data dictionary:
  https://collegescorecard.ed.gov/files/CollegeScorecardDataDictionary.xlsx
"""

from __future__ import annotations

import argparse
import collections
import csv
import dataclasses
import datetime as dt
import hashlib
import json
import os
import re
import sys
import urllib.parse
import zipfile
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT))

from tools.scorecard import validate  # noqa: E402
from tools.scorecard.columns import (  # noqa: E402
    BOOL_COLUMNS, COLUMNS, Column, source_variables, to_column_type)
from tools.scorecard.dictionary import DictionaryError, Period, read_dictionary  # noqa: E402

ARCHIVE_BUCKET = "scorecard-archive"
ARCHIVE_MAX_BYTES = 50 * 1024 * 1024  # the bucket's file_size_limit
XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def _coerce(value: str | None, column: Column) -> Any:
    """Cast a raw CSV value to the column's type. Missing values and both
    privacy-suppression tokens ('PS', 'PrivacySuppressed') become None."""
    if validate.is_null(value):
        return None
    value = value.strip()
    if column.name == "school_name":
        return value
    try:
        if column.name in BOOL_COLUMNS:
            return bool(int(value))
        number = to_column_type(Decimal(value), column.sql_type)
    except (ValueError, InvalidOperation):
        return None  # check 5 fails on a value dropped or overflowing here
    return number if column.sql_type.startswith("numeric") else int(number)


_HOSTNAME = re.compile(r"[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+")


def npc_link(value: str | None) -> tuple[str | None, str]:
    """NPCURL is untrusted text. Returns (URL to store, 'kept' | 'prefixed' |
    'rejected' | 'empty'). https:// is added only when the value starts with a
    bare hostname; the result must be http(s), with a dotted host, no userinfo
    and no whitespace or control characters."""
    if validate.is_null(value):
        return None, "empty"
    url = value.strip()
    prefixed = bool(_HOSTNAME.fullmatch(re.split(r"[/?#]", url, maxsplit=1)[0]))
    if prefixed:
        url = "https://" + url
    if any(c.isspace() or not c.isprintable() for c in url):
        return None, "rejected"
    try:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname
        parsed.port  # raises on a port that is not a number
    except ValueError:
        return None, "rejected"
    if parsed.scheme not in ("http", "https") or "@" in parsed.netloc or not host or "." not in host:
        return None, "rejected"
    return url, "prefixed" if prefixed else "kept"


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
        "npc_url": npc_link(raw.get("NPCURL"))[0],
    }
    for column in COLUMNS:
        # The loader makes its own public/private pick so check 5 can catch a
        # wrong one.
        first, last = column.variables[0], column.variables[-1]
        out[column.name] = _coerce(raw[last if validate.is_null(raw[first]) else first], column)
    return out


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def load_previous(
    directory: Path, variables: list[str] | None = None,
) -> tuple[validate.Previous, Path, Path]:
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
        validate.read_csv(files[0], variables or source_variables()),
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


@dataclasses.dataclass
class Retained:
    """The release that existing rows came from, and the schools in it that the
    release being loaded dropped."""
    release: dict[str, Any]
    provenance: list[dict]
    rows: list[dict[str, Any]]          # dropped schools only
    expected: dict[str, dict[str, str]]  # their CSV rows
    observations: list[dict]          # all schools, including returning ones
    all_ids: set[str]                   # every UNITID in that release


def historical_provenance(release_id: str, dictionary: Any) -> tuple[list[dict], list[str]]:
    """Provenance for a release registered after the fact, from that release's
    own dictionary. A column this loader cannot parse is stored with an unknown
    period, never with another release's. Values are not compared with merged
    files, so nothing is 'dictionary+values'. Returns (rows, unknown columns)."""
    periods, _ = validate.check1(dictionary)
    for column in COLUMNS:
        if column.name not in periods:
            entries = [e for v in column.variables if (e := dictionary.cohort_map.get(v))]
            files = {e.merged_file for e in entries}
            periods[column.name] = validate.ColumnPeriod(
                column, Period("unverified", ""),
                " | ".join(dict.fromkeys(e.text for e in entries)),
                files.pop() if len(files) == 1 else None)
    rows = provenance_rows(release_id, periods)
    for row in rows:
        if row["verified_by"] != "unverified":
            row["verified_by"] = "dictionary"
    return rows, sorted(r["column_name"] for r in rows if r["verified_by"] == "unverified")


def historical_note(unknown: list[str]) -> str:
    note = ("Registered after the fact to record where retained rows came from. Not a "
            "validated load: checks 1-4 did not gate it, and the load did not compare its "
            "values with merged files.")
    if unknown:
        note += (" Period unknown, because this loader has no parser for this release's "
                 f"wording: {', '.join(unknown)}.")
    return note


def inventory(new_ids: set[str], old_ids: set[str]) -> dict[str, int]:
    """What scorecard_summary holds after loading new_ids over old_ids."""
    return {
        "in_both": len(new_ids & old_ids),
        "added": len(new_ids - old_ids),
        "retained": len(old_ids - new_ids),
        "total": len(new_ids | old_ids),
        "current": len(new_ids),
    }


INVENTORY_LABELS = {
    "in_both": "In both releases (new values)", "added": "Added in the new release",
    "retained": "Retained from the older release", "total": "Total stored",
    "current": "Current records", "null_release_id": "Null release_id",
}


def print_inventory(counts: dict[str, int], file: Any = None) -> None:
    for key, label in INVENTORY_LABELS.items():
        if key in counts:
            print(f"  {label:34} {counts[key]:>7,}", file=file)


def check_inventory(
    stored: list[tuple[str | None, bool]],
    release_id: str,
    release_rows: int,
    registered: set[str],
    retained: dict[str, int],
) -> tuple[list[str], dict[str, int]]:
    """``stored`` is (release_id, is_current_release) for every
    scorecard_summary row; ``retained`` is {release_id: rows} that this load
    itself retained."""
    by_release = collections.Counter(r for r, _ in stored)
    nulls = by_release.pop(None, 0)
    new = by_release.pop(release_id, 0)
    old = sum(by_release.values())
    current = sum(1 for _, is_current in stored if is_current)
    counts = {"retained": old, "total": len(stored), "current": current,
              "null_release_id": nulls}
    failures = []
    if len(stored) != release_rows + old:
        failures.append(f"total {len(stored):,} is not the release's {release_rows:,} rows "
                        f"plus {old:,} retained")
    if new != release_rows:
        failures.append(f"{new:,} rows carry {release_id}, the release has {release_rows:,}")
    if current != release_rows:
        failures.append(f"{current:,} rows are marked current, the release has {release_rows:,}")
    wrong = sum(1 for r, is_current in stored if is_current != (r == release_id))
    if wrong:
        failures.append(f"{wrong:,} rows have is_current_release wrong for their release_id")
    if nulls:
        failures.append(f"{nulls:,} rows have a null release_id")
    unregistered = sorted(set(by_release) - registered)
    if unregistered:
        failures.append(f"retained rows name unregistered releases: {', '.join(unregistered)}")
    for old_id, n in retained.items():
        if by_release[old_id] != n:
            failures.append(f"{by_release[old_id]:,} rows are retained from {old_id}, expected {n:,}")
    return [f"inventory: {f}" for f in failures], counts


def require_passwordless(url: str) -> None:
    """The password goes in PGPASSWORD, so it can't end up in a URL, a process
    list or an error message."""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme not in ("postgresql", "postgres"):
        raise validate.InputError("SCORECARD_ADMIN_DATABASE_URL must be a postgresql:// URI")
    if parsed.password is not None or "password" in urllib.parse.parse_qs(parsed.query):
        raise validate.InputError(
            "SCORECARD_ADMIN_DATABASE_URL must not contain a password; set PGPASSWORD")


def _insert(table: str, keys: list[str]) -> str:
    return (f"insert into public.{table} ({', '.join(keys)}) "
            f"values ({', '.join(f'%({k})s' for k in keys)})")


def archive_file(path: Path, digest: str, env: dict[str, str]) -> str:
    """Keep a federal source file: they are replaced in place upstream. The path
    is named by content, so re-uploading the same file is harmless."""
    from supabase import create_client

    client = create_client(env["SUPABASE_URL"], env["SUPABASE_SERVICE_ROLE_KEY"])
    suffix = path.suffix.lower()
    key = f"{digest}{suffix}"
    content_type = XLSX_TYPE if suffix == ".xlsx" else "application/zip"
    client.storage.from_(ARCHIVE_BUCKET).upload(
        key, path.read_bytes(), {"content-type": content_type, "upsert": "true"})
    return f"{ARCHIVE_BUCKET}/{key}"


def previous_conversion(column: Column, raw: dict[str, str]) -> Any:
    """What the loader before PRD 050 would have left in the column: it truncated
    int columns, and only '', 'NULL', 'NA' and 'PrivacySuppressed' made it fall
    back from the public variable to the private one."""
    value = raw[column.variables[0]].strip()
    if value in ("", "NULL", "NA", "PrivacySuppressed"):
        value = raw[column.variables[-1]].strip()
    if column.name == "school_name":
        return value
    try:
        if column.name in BOOL_COLUMNS:
            return bool(int(value))
        if column.sql_type.startswith("numeric"):
            return to_column_type(Decimal(repr(float(value))), column.sql_type)
        return int(float(value))
    except (ValueError, InvalidOperation):
        return None


def conversion_changes(rows: dict, expected: dict) -> dict[str, collections.Counter]:
    """column -> {new minus old: count} for every value the new conversion changes."""
    changes: dict[str, collections.Counter] = collections.defaultdict(collections.Counter)
    for ipeds_id, row in rows.items():
        for column in COLUMNS:
            old = previous_conversion(column, expected[ipeds_id])
            new = row[column.name]
            if old != new:
                numbers = old is not None and new is not None and not isinstance(new, str)
                changes[column.name][new - old if numbers else f"{old!r} -> {new!r}"] += 1
    return changes


HISTORY_COLUMNS = ["ipeds_id", "release_id", "npc_url", *(c.name for c in COLUMNS)]


def history_rows(cur, release_id):
    cur.execute(f"select {', '.join(HISTORY_COLUMNS)} from public.scorecard_history "
                "where release_id = %s", (release_id,))
    return {row[0]: tuple(row) for row in cur.fetchall()}


def save_history(cur, release_id, rows, *, verify_only=False):
    """An identical replay is a read. Never repair a partial snapshot in place."""
    expected = {row["ipeds_id"]: tuple(row[k] for k in HISTORY_COLUMNS) for row in rows}
    if not rows or len(expected) != len(rows) or any(r["release_id"] != release_id for r in rows):
        raise validate.InputError(f"invalid history identities for {release_id}")
    stored = history_rows(cur, release_id)
    if not stored and not verify_only:
        cur.executemany(_insert("scorecard_history", HISTORY_COLUMNS), rows)
        stored = history_rows(cur, release_id)
    if expected != stored:
        raise validate.InputError(f"history differs from the source for {release_id}")


def backfill_history(cur, directory):
    """Rebuild from the registered private files using the original release ID."""
    previous, csv_path, dictionary_path = load_previous(directory, [*source_variables(), "NPCURL"])
    rid = previous.release_date.isoformat()
    cur.execute("select csv_sha256, csv_zip_sha256, dictionary_sha256 from "
                "public.scorecard_releases where release_id = %s for update", (rid,))
    if cur.fetchone() != (validate.csv_sha256(csv_path), sha256(csv_path), sha256(dictionary_path)):
        raise validate.InputError(f"archive hashes differ for {rid}")
    rows, expected = [], {}
    for raw in previous.rows.values():
        row = build_row(raw, "", rid)
        if row is not None:
            rows.append(row)
            expected[row["ipeds_id"]] = raw
    failures, _ = validate.check5(expected, {r["ipeds_id"]: r for r in rows})
    if failures:
        raise validate.InputError("; ".join(failures))
    save_history(cur, rid, rows)
    return rid, len(rows)


def _upsert(cur: Any, rows: list[dict[str, Any]], keep: tuple[str, ...] = (), touch: str = "") -> None:
    """``keep`` columns are written on insert but left alone on an existing row."""
    keys = list(rows[0])
    updates = ", ".join(f"{k} = excluded.{k}" for k in keys if k not in ("ipeds_id", *keep))
    cur.executemany(
        f"{_insert('scorecard_summary', keys)} "
        f"on conflict (ipeds_id) do update set {updates}{touch}",
        rows,
    )


def _insert_release(cur: Any, release: dict[str, Any], provenance: list[dict]) -> None:
    record = dict(release)
    if record.get("restated_columns") is not None:
        record["restated_columns"] = json.dumps(record["restated_columns"])
    cur.execute(_insert("scorecard_releases", list(record)), record)
    cur.executemany(_insert("scorecard_field_provenance", list(provenance[0])), provenance)


def _read_back(cur: Any, release_id: str, rows: list[dict], expected: dict) -> list[str]:
    """Check 5 on the rows as stored."""
    names = [c.name for c in COLUMNS]
    cur.execute(f"select ipeds_id, npc_url, {', '.join(names)} "
                "from public.scorecard_summary where release_id = %s", (release_id,))
    stored = {r[0]: dict(zip(names, r[2:]), npc_url=r[1]) for r in cur.fetchall()}
    failures, _ = validate.check5(expected, stored)
    bad_urls = sum(stored.get(r["ipeds_id"], {}).get("npc_url") != r["npc_url"] for r in rows)
    if bad_urls:
        failures.append(f"check 5: NPCURL: {bad_urls:,} stored values differ")
    return failures


def _stored_record(cur: Any, sql: str, params: tuple) -> list[dict[str, Any]]:
    cur.execute(sql, params)
    rows = cur.fetchall()
    names = [d[0] for d in cur.description] if rows else []
    return [dict(zip(names, r)) for r in rows]


def _registration_differences(cur: Any, release: dict[str, Any],
                              provenance: list[dict]) -> list[str]:
    """How a stored release and its provenance differ from what this run would
    write. ``loaded_at`` and ``is_current`` are the only columns not compared."""
    release_id = release["release_id"]
    found = _stored_record(
        cur, "select * from public.scorecard_releases where release_id = %s", (release_id,))
    if not found:
        return [f"{release_id} is not registered"]
    differences = []
    for name, value in found[0].items():
        if name in ("loaded_at", "is_current"):
            continue
        given = release.get(name)
        if name == "release_id" or name == "dictionary_released":
            value, given = str(value), str(given)
        if value != given:
            differences.append(f"{release_id} {name}: stored {value!r}, this run has {given!r}")
    stored = {r["column_name"]: r for r in _stored_record(
        cur, "select * from public.scorecard_field_provenance where release_id = %s",
        (release_id,))}
    wanted = {r["column_name"]: r for r in provenance}
    differences += [f"{release_id} provenance for {name} differs"
                    for name in sorted(set(stored) | set(wanted))
                    if stored.get(name) != wanted.get(name)]
    return differences


def _inventory_failures(cur: Any, release_id: str, release_rows: int,
                        retained: Retained | None) -> list[str]:
    cur.execute("select release_id from public.scorecard_releases")
    registered = {r[0] for r in cur.fetchall()}
    cur.execute("select release_id, is_current_release from public.scorecard_summary")
    failures, counts = check_inventory(
        cur.fetchall(), release_id, release_rows, registered,
        {retained.release["release_id"]: len(retained.rows)} if retained else {})
    print("Inventory read back:", file=sys.stderr)
    print_inventory(counts, sys.stderr)
    return failures


def _verify_loaded(
    cur: Any,
    release: dict[str, Any],
    provenance: list[dict],
    rows: list[dict[str, Any]],
    expected: dict[str, dict[str, str]],
    retained: Retained | None,
) -> None:
    """The release is already registered. Raise unless the database holds
    exactly what this run would write. Nothing is written either way."""
    release_id = release["release_id"]
    differences = _registration_differences(cur, release, provenance)
    if retained:
        differences += _registration_differences(cur, retained.release, retained.provenance)
    save_history(cur, release_id, rows, verify_only=True)
    if retained:
        save_history(cur, retained.release["release_id"], retained.observations, verify_only=True)
    differences += _read_back(cur, release_id, rows, expected)
    if retained:
        differences += _read_back(cur, retained.release["release_id"],
                                  retained.rows, retained.expected)
    cur.execute("select ipeds_id, scorecard_data_year from public.scorecard_summary "
                "where release_id = %s", (release_id,))
    years = dict(cur.fetchall())
    wrong_year = sum(years.get(r["ipeds_id"]) != r["scorecard_data_year"] for r in rows)
    if wrong_year:
        differences.append(f"scorecard_data_year: {wrong_year:,} stored values differ")
    differences += _inventory_failures(cur, release_id, len(rows), retained)
    if differences:
        raise validate.InputError("\n".join(
            [f"release {release_id} is already loaded and does not match this run. "
             "Nothing written.", *differences]))


def write_release(
    conn: Any,
    release: dict[str, Any],
    provenance: list[dict],
    rows: list[dict[str, Any]],
    expected: dict[str, dict[str, str]],
    baseline: dict[str, str] | None,
    retained: Retained | None = None,
) -> bool:
    """Write one release in one transaction. Any failure, check 5 and the
    inventory included, rolls the whole release back. If the release is already
    the current one and matches, verify it, write nothing and return False."""
    release_id = release["release_id"]
    with conn.transaction(), conn.cursor() as cur:
        cur.execute("lock table public.scorecard_releases in exclusive mode")
        cur.execute("select is_current from public.scorecard_releases where release_id = %s",
                    (release_id,))
        loaded = cur.fetchone()
        if loaded:
            if not loaded[0]:
                raise validate.InputError(
                    f"release {release_id} is registered but is not the current release. "
                    "Nothing written.")
            _verify_loaded(cur, release, provenance, rows, expected, retained)
            return False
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

        if retained:
            cur.execute("select ipeds_id from public.scorecard_summary")
            before = {r[0] for r in cur.fetchall()}
            if before and before != retained.all_ids:
                raise validate.InputError(
                    "--retained-release is not what the database holds: "
                    f"{len(before - retained.all_ids):,} stored schools are not in it and "
                    f"{len(retained.all_ids - before):,} of its schools are not stored")
            _insert_release(cur, retained.release, retained.provenance)
            save_history(cur, retained.release["release_id"], retained.observations)
            # Rewritten from that release's file, so they pass check 5 like any
            # other row. Their load date and legacy year label stay as they were.
            if retained.rows:
                _upsert(cur, retained.rows, keep=("scorecard_data_year",))

        if current:
            cur.execute("lock table public.scorecard_summary in share row exclusive mode")
            cur.execute(f"select {', '.join(HISTORY_COLUMNS)} from public.scorecard_summary "
                        "where is_current_release")
            live = {row[0]: tuple(row) for row in cur.fetchall()}
            if not live or live != history_rows(cur, current[0]):
                raise validate.InputError("backfill the current Scorecard history before replacing it")
        _insert_release(cur, release, provenance)
        save_history(cur, release_id, rows)
        _upsert(cur, rows, touch=", refreshed_at = now()")

        failures = _read_back(cur, release_id, rows, expected)
        if retained:
            failures += _read_back(cur, retained.release["release_id"],
                                   retained.rows, retained.expected)
        if failures:
            raise validate.InputError("\n".join(failures))

        cur.execute("update public.scorecard_releases set is_current = false where is_current")
        cur.execute("update public.scorecard_releases set is_current = true where release_id = %s",
                    (release_id,))
        cur.execute("update public.scorecard_summary "
                    "set is_current_release = coalesce(release_id = %s, false)", (release_id,))

        failures = _inventory_failures(cur, release_id, len(rows), retained)
        if failures:
            raise validate.InputError("\n".join(failures))
        print("Inventory assertion passed.", file=sys.stderr)
    return True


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
    parser.add_argument("--merged-url",
                        help="Where --merged-zip was downloaded from (required with --apply)")
    parser.add_argument("--csv-zip-url", help="Where the CSV zip was downloaded from")
    parser.add_argument("--accept-november-2026-designation-loss", action="store_true",
                        help="Accept null PBI and HSI only for the reviewed June to November "
                             "2026 transition. No historical values are copied forward.")
    parser.add_argument("--previous-release", type=Path,
                        help="Directory with the previous load's CSV and dictionary")
    parser.add_argument("--retained-release", type=Path,
                        help="First load only: directory with the CSV and dictionary of the "
                             "release the existing rows came from")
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
    return parser


def main(argv: list[str] | None = None, min_rows: int = validate.MIN_ROWS) -> int:
    """``min_rows`` is for small test fixtures only; the command line has no flag for it."""
    args = build_parser().parse_args(argv)
    try:
        return run(args, min_rows)
    except (validate.InputError, DictionaryError, OSError, zipfile.BadZipFile) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1


NOVEMBER_2026_CSV_SHA256 = "f6337c0038c0eee635d56d05ffb3e9a58105984af63c2e69b4230ced93a8c072"
NOVEMBER_2026_DICTIONARY_SHA256 = "8d258487f252aedc8c87bace61556446d49245bfe374734548bd861118e5cc4c"


def source_header(path):
    if path.suffix.lower() == ".csv":
        with path.open(encoding="utf-8-sig", newline="") as file:
            return set(next(csv.reader(file)))
    with validate._open_member(path, r"Most-Recent[^/]*\.csv") as file:
        return set(next(csv.reader(file)))


def review_coverage(args, raw, dictionary, previous):
    """Return release-specific column overrides and any blocking losses."""
    overrides = set()
    if args.accept_november_2026_designation_loss:
        if not (previous and previous.release_date == dt.date(2026, 6, 10)
                and args.release_date == dt.date(2026, 11, 2)
                and validate.csv_sha256(args.csv) == NOVEMBER_2026_CSV_SHA256
                and sha256(args.dictionary) == NOVEMBER_2026_DICTIONARY_SHA256
                and all(v in dictionary.cohort_map and dictionary.cohort_map[v].text == "NA"
                        and all(row[v] == "NA" for row in raw.values()) for v in ("PBI", "HSI"))):
            raise validate.InputError("designation exception requires the reviewed November "
                                      "files, June baseline and wholly unavailable PBI/HSI")
        overrides = {"predominantly_black", "hispanic_serving"}

    failures = []
    if previous:
        losses = validate.coverage_losses(raw, previous.rows)
        for name, (lost, known, gained) in losses.items():
            print(f"Coverage loss {name}: {lost:,} of {known:,} returning institutions, {gained:,} gained")
            if name in overrides:
                continue
            # Separate normal cohort turnover from a shrinking field. A loss
            # of half the old observations blocks even if gains offset it.
            if lost * 2 >= known or (known >= validate.MIN_ROWS and (lost - gained) * 10 >= known):
                failures.append(f"check 2: {name}: lost {lost:,} of {known:,} known values")
        if overrides and any(losses.get(n) != (5801, 5801, 0) for n in overrides):
            raise validate.InputError("designation losses differ from the reviewed June baseline")
    columns = tuple(dataclasses.replace(c, unverified_reason="Unavailable in November 2026")
                    if c.name in overrides else c for c in COLUMNS)
    return columns, failures


def run(args: argparse.Namespace, min_rows: int) -> int:
    unknown = sorted({c for c, _ in args.restated_period} - {c.name for c in COLUMNS})
    if unknown:
        raise validate.InputError(f"--restated-period: unknown column {', '.join(unknown)}")
    if args.apply:
        if not zipfile.is_zipfile(args.merged_zip):
            raise validate.InputError("--apply needs the raw data .zip for --merged-zip")
        if not zipfile.is_zipfile(args.csv) or args.csv.stat().st_size > ARCHIVE_MAX_BYTES:
            raise validate.InputError(
                "--apply needs the CSV release .zip for --csv: it is archived, and the "
                "unzipped file is over the 50 MB limit")
        for flag, url in (("--merged-url", args.merged_url), ("--csv-zip-url", args.csv_zip_url)):
            if (url or flag == "--merged-url") and not str(url).startswith("https://"):
                raise validate.InputError(f"--apply needs an https:// URL for {flag}")

    needed = [*source_variables(), *validate.population_variables(),
              *validate.check4_variables(), "NPCURL"]
    print(f"Reading {args.csv} ...", file=sys.stderr)
    raw = validate.read_csv(args.csv, needed)
    print(f"  {len(raw):,} rows", file=sys.stderr)
    dictionary = read_dictionary(args.dictionary)
    previous = None
    if args.previous_release:
        previous, previous_csv, previous_dictionary = load_previous(args.previous_release)
        before, after = source_header(previous_csv), source_header(args.csv)
        for label, names in (("added", after - before), ("removed", before - after)):
            print(f"Federal columns {label} ({len(names)}): {', '.join(sorted(names)) or 'none'}")

    restated = dict(args.restated_period)
    columns, losses = review_coverage(args, raw, dictionary, previous)
    periods, fail1 = validate.check1(dictionary, columns)
    fail2 = validate.check2_dates(args.release_date, args.csv, dictionary, previous,
                                  args.errata_dictionary)
    fail2 += losses
    fail3, counts3 = validate.check3(raw, min_rows)
    results, fail4 = validate.check4(raw, periods, args.merged_zip, min_rows)
    counts2 = None
    if previous:
        passed = {v for v, r in results.items() if not r.unexplained}
        more, counts2 = validate.check2_values(
            raw, dictionary, previous, passed, restated, min_rows=min_rows)
        fail2 += more

    old = old_csv = old_dictionary = None
    if args.retained_release:
        if previous:
            raise validate.InputError(
                "--retained-release is for the first load; it can't be used with "
                "--previous-release")
        old, old_csv, old_dictionary = load_previous(
            args.retained_release, [*source_variables(), "NPCURL"])
        if old.release_date >= args.release_date:
            raise validate.InputError("--retained-release must be older than --release-date")
        if old.dictionary.released != old.release_date:
            raise validate.InputError(
                f"--retained-release: the dictionary reads 'Released {old.dictionary.released}', "
                f"the CSV is dated {old.release_date}")
        if args.apply and not zipfile.is_zipfile(old_csv):
            raise validate.InputError("--apply needs the retained release's CSV .zip")

    release_id = args.release_date.isoformat()
    rows: dict[str, dict[str, Any]] = {}
    expected: dict[str, dict[str, str]] = {}
    for record in raw.values():
        row = build_row(record, args.data_year, release_id)
        if row is not None:
            rows[row["ipeds_id"]] = row
            expected[row["ipeds_id"]] = record
    # Before the write this compares the rows as built; write_release repeats it
    # on the values read back from the database.
    fail5, counts5 = validate.check5(expected, rows)

    old_rows: dict[str, dict[str, Any]] = {}
    old_expected: dict[str, dict[str, str]] = {}
    old_observations = []
    old_ids: set[str] = set()
    if old:
        for record in old.rows.values():
            row = build_row(record, args.data_year, old.release_date.isoformat())
            if row is None:
                continue
            old_observations.append(row)
            old_ids.add(row["ipeds_id"])
            if row["ipeds_id"] not in rows:
                old_rows[row["ipeds_id"]] = row
                old_expected[row["ipeds_id"]] = record
        fail5 += validate.check5(old_expected, old_rows)[0]

    print_summary(args, dictionary, periods, counts2, counts3, results, counts5,
                  rows, expected, raw, (fail1, fail2, fail3, fail4, fail5))
    if old:
        old_provenance, unknown = historical_provenance(
            old.release_date.isoformat(), old.dictionary)
        print(f"Retained release {old.release_date} (historical registration, not a validated "
              f"load): dictionary released {old.dictionary.released}; "
              f"{len(COLUMNS) - len(unknown)} of {len(COLUMNS)} columns have a period, unknown: "
              f"{', '.join(unknown) or 'none'}")
        print(f"  csv_zip_sha256 ({old_csv.name}): "
              f"{sha256(old_csv) if zipfile.is_zipfile(old_csv) else 'none (not a zip)'}")
        print(f"  csv_sha256: {validate.csv_sha256(old_csv)}")
        print(f"  dictionary_sha256: {sha256(old_dictionary)}")
        changed = conversion_changes(old_rows, old_expected)
        print("  retained values that differ from the truncating loader: "
              + (", ".join(f"{name} {sum(d.values()):,}" for name, d in sorted(changed.items()))
                 or "none"))
        print("Inventory from the two files:")
        print_inventory({**inventory(set(rows), old_ids), "null_release_id": 0})
    elif previous:
        print("Inventory from the two files (rows retained by earlier loads are only in the "
              "database):")
        previous_ids = {i for r in previous.rows.values() if (i := normalize_unitid(r["UNITID"]))}
        print_inventory(inventory(set(rows), previous_ids))
    else:
        print("Inventory: no older release given. Over existing rows, --apply rolls back unless "
              "every row ends with a release_id (see --retained-release).")
    failures = [*fail1, *fail2, *fail3, *fail4, *fail5]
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
    require_passwordless(os.environ["SCORECARD_ADMIN_DATABASE_URL"])

    retained = None
    if old:
        digest = sha256(old_dictionary)
        zipped = sha256(old_csv)
        _, unknown = historical_provenance(old.release_date.isoformat(), old.dictionary)
        retained = Retained(
            {
                "release_id": old.release_date.isoformat(),
                "csv_zip_file": old_csv.name,
                "csv_zip_sha256": zipped,
                "csv_sha256": validate.csv_sha256(old_csv),
                "dictionary_sha256": digest,
                "dictionary_released": old.dictionary.released,
                "dictionary_archive": archive_file(old_dictionary, digest, dict(os.environ)),
                "csv_zip_archive": archive_file(old_csv, zipped, dict(os.environ)),
                "historical_registration": historical_note(unknown),
            },
            old_provenance, list(old_rows.values()), old_expected, old_observations, old_ids)

    baseline = None
    if previous:
        baseline = {
            "release_id": previous.release_date.isoformat(),
            "csv_sha256": validate.csv_sha256(previous_csv),
            "dictionary_sha256": sha256(previous_dictionary),
        }
    digest = sha256(args.dictionary)
    release = {
        "release_id": release_id,
        "csv_zip_file": args.csv.name,
        "csv_zip_sha256": sha256(args.csv),
        "csv_sha256": validate.csv_sha256(args.csv),
        "dictionary_sha256": digest,
        "dictionary_released": dictionary.released,
        "errata_reason": args.errata_dictionary if dictionary.released > args.release_date else None,
        "baseline_release_id": baseline["release_id"] if baseline else None,
        "restated_columns": restated or None,
        "dictionary_archive": archive_file(args.dictionary, digest, dict(os.environ)),
        "csv_zip_url": args.csv_zip_url,
        "merged_zip_file": args.merged_zip.name,
        "merged_zip_sha256": sha256(args.merged_zip),
        "merged_zip_url": args.merged_url,
    }
    release["csv_zip_archive"] = archive_file(args.csv, release["csv_zip_sha256"], dict(os.environ))
    with psycopg.connect(os.environ["SCORECARD_ADMIN_DATABASE_URL"], autocommit=True) as conn:
        try:
            written = write_release(conn, release, provenance_rows(release_id, periods),
                                    list(rows.values()), expected, baseline, retained)
        except psycopg.Error as exc:
            raise validate.InputError(f"database write failed and was rolled back: {exc}") from exc
    if written:
        print(f"Done. Release {release_id}: {len(rows):,} rows.", file=sys.stderr)
    else:
        print(f"Release {release_id} is already loaded and matches this run: verified, "
              "nothing written.", file=sys.stderr)
    _record_load_heartbeat(release_id, args.data_year, len(rows), Path(args.env))
    return 0


def _record_load_heartbeat(release_id: str, vintage: str, row_count: int, env_path: Path) -> None:
    """Record the operator `scorecard_load` heartbeat after a successful apply.

    Never fails a completed load: when Supabase REST credentials are absent
    (e.g., local throwaway Postgres tests), returns quietly.
    """
    from tools.ops import record_heartbeat as hb

    env = hb.load_env(env_path)
    supabase_url = os.environ.get("SUPABASE_URL") or env.get("SUPABASE_URL") or ""
    service_role_key = (
        os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
        or env.get("SUPABASE_SERVICE_ROLE_KEY")
        or ""
    )
    if not supabase_url or not service_role_key:
        return
    try:
        hb.post_heartbeat(
            supabase_url=supabase_url,
            service_role_key=service_role_key,
            station_id="scorecard_load",
            status="ok",
            trigger="operator",
            summary={"vintage": vintage, "release_id": release_id, "rows": row_count},
            error_code="none",
        )
        print(f"Recorded scorecard_load heartbeat (release_id={release_id}, rows={row_count:,}).", file=sys.stderr)
    except Exception as exc:  # noqa: BLE001 — heartbeat must never fail a committed load
        print(f"Warning: scorecard_load heartbeat failed: {exc}", file=sys.stderr)


def print_summary(args, dictionary, periods, counts2, counts3, results, counts5,
                  rows, expected, raw, failures) -> None:
    def verdict(i: int) -> str:
        return "PASS" if not failures[i] else f"FAIL ({len(failures[i])})"

    print(f"Release {args.release_date}, dictionary released {dictionary.released}")
    unavailable = [name for name, p in periods.items() if p.period.kind == "unverified"]
    if unavailable:
        print("No verified period: " + ", ".join(unavailable))
    print(f"check 1 {verdict(0)}: {len(periods) - len(unavailable)} of {len(COLUMNS)} columns "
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
    print(f"check 5 {verdict(4)} (rows as built; --apply repeats it on read-back): "
          f"{counts5['rows']:,} rows, "
          f"{counts5['values_differ']:,} values differ from the CSV, "
          f"{counts5['overflows']:,} overflow their column")
    changes = conversion_changes(rows, expected)
    print("changed by the new column conversion (against the truncating loader): "
          + ("; ".join(
              f"{name} " + ", ".join(
                  f"{n:,} values by {d:+}" if isinstance(d, int) else f"{n:,} values {d}"
                  for d, n in deltas.items())
              for name, deltas in sorted(changes.items())) or "none")
          + f"; the other {len(COLUMNS) - len(changes)} columns are unchanged")
    def of_zip(path: Path) -> str:
        if path.is_dir():
            return "none (a directory was given)"
        return sha256(path) if zipfile.is_zipfile(path) else "none (not a zip)"

    print(f"csv_zip_sha256 ({args.csv.name}): {of_zip(args.csv)}")
    print(f"csv_sha256 (the CSV inside it): {validate.csv_sha256(args.csv)}")
    print(f"dictionary_sha256 ({args.dictionary.name}): {sha256(args.dictionary)}")
    print(f"merged_zip_sha256 ({args.merged_zip.name}): {of_zip(args.merged_zip)}")
    links = collections.Counter()
    rejected = []
    for record in raw.values():
        status = npc_link(record["NPCURL"])[1]
        links[status] += 1
        if status == "rejected" and len(rejected) < 5:
            rejected.append(f"{record['UNITID']}: {record['NPCURL']!r}")
    print(f"NPCURL: {links['kept'] + links['prefixed']:,} stored ({links['kept']:,} as written, "
          f"{links['prefixed']:,} with https:// added), {links['rejected']:,} rejected, "
          f"{links['empty']:,} empty")
    for example in rejected:
        print(f"  rejected {example}")


if __name__ == "__main__":
    sys.exit(main())
