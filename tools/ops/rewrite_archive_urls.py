#!/usr/bin/env python3
"""Rewrite stored archive URLs from collegedata.fyi to quadfile.org (issue #709).

The projections wrote `archive_url` with the site origin of the day. They use
tools/common/site.py SITE_ORIGIN now, so only rows not re-projected since the
rename still carry the old domain. The old URLs redirect, so this is tidying.

Stored in: school_browser_rows.archive_url, cds_fields.archive_url and
cds_field_change_events.from_archive_url / to_archive_url.

cds_fields goes before the change events, which copy their URL from it.

Dry run by default: it only reads, and fails on any old URL it could not
rewrite. `--apply` writes, after appending each row's key, old and new URL to the
journal (`--journal`). One request at a time with
a pause after each, because the database is small; cds_fields (about 500,000
rows) is only ever read by document_id, never scanned.

    python tools/ops/rewrite_archive_urls.py            # counts
    python tools/ops/rewrite_archive_urls.py --apply    # rewrite
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Callable, TextIO

REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from tools.common.site import SITE_ORIGIN, runtime_api_origin  # noqa: E402

OLD_PREFIXES = ("https://www.collegedata.fyi/", "https://collegedata.fyi/")
OLD_LIKE = "*collegedata.fyi*"
PAGE = 1000
USER_AGENT = "quadfile-pipeline/rewrite-archive-urls"


def new_url(url: str) -> str:
    """The same path on the new origin. Raises on an old-domain URL in a shape
    this tool does not know, so nothing is counted as handled and left alone."""
    for prefix in OLD_PREFIXES:
        if url.startswith(prefix):
            return f"{SITE_ORIGIN}/{url[len(prefix):]}"
    raise ValueError(f"unexpected old-domain URL: {url}")


class Rest:
    def __init__(self, url: str, key: str, pause: float, opener: Callable[..., Any] = urllib.request.urlopen):
        self.base, self.key, self.pause, self.opener = url.rstrip("/") + "/rest/v1/", key, pause, opener

    def request(self, path: str, *, method: str = "GET", body: Any = None, prefer: str = "") -> tuple[Any, str]:
        headers = {"apikey": self.key, "Authorization": f"Bearer {self.key}", "User-Agent": USER_AGENT,
                   "Content-Type": "application/json"}
        if prefer:
            headers["Prefer"] = prefer
        data = None if body is None else json.dumps(body).encode()
        with self.opener(urllib.request.Request(self.base + path, data=data, method=method, headers=headers),
                         timeout=60) as response:
            raw = response.read()
            content_range = response.headers.get("Content-Range") or ""
        time.sleep(self.pause)
        return (json.loads(raw) if raw else None), content_range

    def pages(self, path: str) -> list[dict[str, Any]]:
        rows: list[dict[str, Any]] = []
        while True:
            page, _ = self.request(f"{path}&limit={PAGE}&offset={len(rows)}")
            rows.extend(page)
            if len(page) < PAGE:
                return rows

    def count(self, path: str) -> int:
        _, content_range = self.request(f"{path}&limit=1", prefer="count=exact")
        total = content_range.rsplit("/", 1)[-1]
        if not total.isdigit():
            raise RuntimeError(f"no exact count for {path.split('?')[0]} ({content_range!r})")
        return int(total)


def swap(rest: Rest, table: str, column: str, match: dict[str, str], old: str, journal: TextIO | None,
         ids: list[dict[str, str]] | None = None) -> None:
    """Rewrite the rows that hold exactly `old` in `column`. Without a journal
    (a dry run) only check that the URL can be rewritten. With one, record every
    row's key, old and new URL before the write, so it can be put back."""
    new = new_url(old)
    if journal is None:
        return
    for row_id in ids or [match]:
        journal.write(json.dumps({"table": table, "column": column, "id": row_id, "old": old, "new": new}) + "\n")
    journal.flush()
    os.fsync(journal.fileno())
    query = urllib.parse.urlencode({**{k: f"eq.{v}" for k, v in match.items()}, column: f"eq.{old}"})
    rest.request(f"{table}?{query}", method="PATCH", body={column: new}, prefer="return=minimal")


def run(rest: Rest, journal: TextIO | None) -> dict[str, int]:
    """Count the old URLs; with a journal, rewrite them."""
    counts: dict[str, int] = {}

    browser = rest.pages("school_browser_rows?select=document_id,archive_url&order=document_id")
    old = [r for r in browser if "collegedata.fyi" in (r["archive_url"] or "")]
    counts["school_browser_rows"] = len(old)
    counts["school_browser_rows_total"] = len(browser)
    for row in old:
        swap(rest, "school_browser_rows", "archive_url", {"document_id": row["document_id"]}, row["archive_url"], journal)

    # cds_fields holds 2024-25 and later: ask about each document that can be there.
    documents = {r["document_id"] for r in browser}
    documents |= {r["id"] for r in rest.pages(
        "cds_documents?select=id&extraction_status=eq.extracted"
        "&or=(cds_year.gte.2024,detected_year.gte.2024)&order=id")}
    fields = docs_with_old = 0
    for document_id in sorted(documents):
        where = f"cds_fields?select=archive_url&document_id=eq.{document_id}&archive_url=like.{OLD_LIKE}"
        total = rest.count(where)
        if not total:
            continue
        docs_with_old += 1
        fields += total
        rows = rest.pages(
            f"cds_fields?select=schema_version,field_id,archive_url&document_id=eq.{document_id}"
            f"&archive_url=like.{OLD_LIKE}&order=schema_version,field_id")
        by_url: dict[str, list[dict[str, str]]] = {}
        for row in rows:
            by_url.setdefault(row["archive_url"], []).append(
                {"document_id": document_id, "schema_version": row["schema_version"], "field_id": row["field_id"]})
        for old_url, ids in by_url.items():
            swap(rest, "cds_fields", "archive_url", {"document_id": document_id}, old_url, journal, ids)
        if journal is not None and rest.count(where):
            raise RuntimeError(f"cds_fields rewrite left old URLs for {document_id}")
    counts.update(cds_fields=fields, cds_fields_documents=docs_with_old, cds_fields_documents_checked=len(documents))

    for column in ("from_archive_url", "to_archive_url"):
        rows = rest.pages(f"cds_field_change_events?select=id,{column}&{column}=like.{OLD_LIKE}&order=id")
        counts[f"cds_field_change_events.{column}"] = len(rows)
        for row in rows:
            swap(rest, "cds_field_change_events", column, {"id": row["id"]}, row[column], journal)
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--apply", action="store_true", help="write; without it nothing changes")
    parser.add_argument("--pause", type=float, default=3.0, help="seconds after each request")
    parser.add_argument("--journal", type=Path, help="rollback record, appended before each write",
                        default=REPO_ROOT / "scratch/rewrite-archive-urls" / f"journal-{int(time.time())}.jsonl")
    args = parser.parse_args(argv)
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not key:
        print("SUPABASE_SERVICE_ROLE_KEY is required", file=sys.stderr)
        return 1
    rest = Rest(runtime_api_origin(), key, args.pause)
    if args.apply:
        args.journal.parent.mkdir(parents=True, exist_ok=True)
        with args.journal.open("a", encoding="utf-8") as journal:
            counts = run(rest, journal)
    else:
        counts = run(rest, None)
    print(json.dumps({"applied": args.apply, "old_domain_rows": counts,
                      "journal": str(args.journal) if args.apply else None}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
