#!/usr/bin/env python3
"""Load data/college-acronyms.json into public.institution_search_alias.

Standalone: it does not need a Scorecard directory reload. Dry run is the
default and never writes.

  # Offline: validate the file and print counts.
  python3 tools/acronyms/load_acronyms.py

  # Compare with what the database holds (read-only).
  python3 tools/acronyms/load_acronyms.py --db-url "$DATABASE_URL"

  # Replace every row and rebuild institution_cds_coverage, in one transaction.
  python3 tools/acronyms/load_acronyms.py --db-url "$DATABASE_URL" --apply --refresh

--apply needs migration 20261210120000_institution_search_alias.sql on the
target database. Apply it from main only, after the pull request merges.
The database URL may also come from QUADFILE_DATABASE_URL or DATABASE_URL.
With neither, and PGHOST set, it connects with the libpq PG* variables
(PGHOST, PGPORT, PGDATABASE, PGUSER, PGPASSWORD), which keeps the password out
of the command line.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path
from typing import Any, Optional

HERE = Path(__file__).resolve().parent
REPO_ROOT = HERE.parents[1]
DATA_PATH = REPO_ROOT / "data" / "college-acronyms.json"

SOURCES = {"ialias", "edu", "curated"}
IPEDS_RE = re.compile(r"^[0-9]{6}$")
TOKEN_RE = re.compile(r"^[a-z0-9&]+( [a-z0-9&]+)*$")


class InvalidDataset(ValueError):
    pass


def rows_from_dataset(data: dict[str, Any]) -> list[dict[str, str]]:
    """Flatten and validate: one {ipeds_id, alias, source} per token."""
    rows: list[dict[str, str]] = []
    seen: set[tuple[str, str]] = set()
    problems: list[str] = []
    for ipeds_id, school in sorted((data.get("schools") or {}).items()):
        if not IPEDS_RE.match(ipeds_id):
            problems.append(f"{ipeds_id}: not a 6-digit IPEDS UNITID")
        if not school.get("school_id"):
            problems.append(f"{ipeds_id}: missing school_id")
        for a in school.get("aliases") or []:
            token, source = a.get("token", ""), a.get("source", "")
            if not TOKEN_RE.match(token) or len(token) > 30:
                problems.append(f"{ipeds_id}: bad token {token!r}")
            if source not in SOURCES:
                problems.append(f"{ipeds_id}: bad source {source!r} for {token!r}")
            if (ipeds_id, token) in seen:
                problems.append(f"{ipeds_id}: duplicate token {token!r}")
            seen.add((ipeds_id, token))
            rows.append({"ipeds_id": ipeds_id, "alias": token, "source": source})
    if problems:
        raise InvalidDataset("; ".join(problems[:20]) + (f" (+{len(problems) - 20} more)" if len(problems) > 20 else ""))
    return rows


def diff(current: list[dict[str, str]], wanted: list[dict[str, str]]) -> dict[str, Any]:
    cur = {(r["ipeds_id"], r["alias"]): r["source"] for r in current}
    new = {(r["ipeds_id"], r["alias"]): r["source"] for r in wanted}
    return {
        "added": sorted(set(new) - set(cur)),
        "removed": sorted(set(cur) - set(new)),
        "source_changed": sorted(k for k in set(cur) & set(new) if cur[k] != new[k]),
    }


def database_url(arg: Optional[str]) -> Optional[str]:
    """A URI, "" to connect with the libpq PG* variables (PGHOST set), or None for offline."""
    url = arg or os.environ.get("QUADFILE_DATABASE_URL") or os.environ.get("DATABASE_URL")
    if url:
        return url
    return "" if os.environ.get("PGHOST") else None


def connect(url: str) -> Any:
    try:
        import psycopg  # type: ignore
    except ImportError as exc:  # pragma: no cover - environment dependent
        raise SystemExit("psycopg is required with --db-url (pip install 'psycopg[binary]')") from exc
    return psycopg.connect(url, connect_timeout=15)


def read_current(conn: Any) -> Optional[list[dict[str, str]]]:
    """Rows in the table now, or None if the migration has not run."""
    with conn.cursor() as cur:
        cur.execute("select to_regclass('public.institution_search_alias') is not null")
        if not cur.fetchone()[0]:
            return None
        cur.execute("select ipeds_id, alias, source from public.institution_search_alias")
        return [{"ipeds_id": i, "alias": a, "source": s} for i, a, s in cur.fetchall()]


def unknown_ipeds(conn: Any, rows: list[dict[str, str]]) -> list[str]:
    wanted = sorted({r["ipeds_id"] for r in rows})
    with conn.cursor() as cur:
        cur.execute("select ipeds_id from public.institution_directory where ipeds_id = any(%s)", (wanted,))
        found = {r[0] for r in cur.fetchall()}
    return [i for i in wanted if i not in found]


def apply(conn: Any, rows: list[dict[str, str]], refresh: bool) -> dict[str, Any]:
    """Replace all rows (and optionally refresh coverage) in one transaction."""
    out: dict[str, Any] = {}
    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("select public.replace_institution_search_aliases(%s::jsonb)", (json.dumps(rows),))
            out["rows_written"] = cur.fetchone()[0]
            if refresh:
                cur.execute("select rows_written, duration_ms from public.refresh_institution_cds_coverage()")
                written, ms = cur.fetchone()
                out["coverage_rows"] = written
                out["coverage_ms"] = ms
    return out


def main(argv: Optional[list[str]] = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, default=DATA_PATH)
    ap.add_argument("--db-url", help="PostgreSQL URI (or QUADFILE_DATABASE_URL / DATABASE_URL)")
    ap.add_argument("--apply", action="store_true", help="write; without it nothing changes")
    ap.add_argument("--refresh", action="store_true", help="with --apply, also run refresh_institution_cds_coverage()")
    ap.add_argument("--dry-run", action="store_true", help="the default; kept for explicit commands")
    args = ap.parse_args(argv)
    if args.apply and args.dry_run:
        ap.error("--apply and --dry-run together")
    if args.refresh and not args.apply:
        ap.error("--refresh needs --apply")

    try:
        rows = rows_from_dataset(json.loads(args.data.read_text()))
    except InvalidDataset as exc:
        print(f"error: {args.data}: {exc}", file=sys.stderr)
        return 1
    by_source = Counter(r["source"] for r in rows)
    print(
        f"{args.data.name}: {len(rows)} aliases on {len({r['ipeds_id'] for r in rows})} schools "
        f"({', '.join(f'{s} {by_source[s]}' for s in sorted(by_source))})"
    )

    url = database_url(args.db_url)
    if url is None:
        if args.apply:
            print("error: --apply needs --db-url, QUADFILE_DATABASE_URL, DATABASE_URL or the PG* variables", file=sys.stderr)
            return 2
        print("dry run (offline): no database URL, nothing compared or written")
        return 0

    with connect(url) as conn:
        current = read_current(conn)
        if current is None:
            print("institution_search_alias does not exist yet: apply migration 20261210120000 from main first")
            return 0 if not args.apply else 2
        missing = unknown_ipeds(conn, rows)
        if missing:
            print(f"error: {len(missing)} ipeds_id not in institution_directory: {', '.join(missing[:10])}", file=sys.stderr)
            return 1
        d = diff(current, rows)
        print(
            f"database has {len(current)}; would add {len(d['added'])}, remove {len(d['removed'])}, "
            f"change source of {len(d['source_changed'])}"
        )
        for label in ("added", "removed"):
            if d[label]:
                print(f"  {label} (first 15): {', '.join(f'{i}:{a}' for i, a in d[label][:15])}")
        if not args.apply:
            print("dry run: nothing written; add --apply to replace the rows")
            return 0
        result = apply(conn, rows, args.refresh)
        print(f"applied: {json.dumps(result)}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
