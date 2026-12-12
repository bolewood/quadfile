#!/usr/bin/env python3
"""Rewrite stored archive URLs from collegedata.fyi to quadfile.org (issue #709).

The projections wrote `archive_url` with the site origin of the day. They use
tools/common/site.py SITE_ORIGIN now, so only rows not re-projected since the
rename still carry the old domain. The old URLs redirect, so this is tidying.

Stored in: school_browser_rows.archive_url, cds_fields.archive_url and
cds_field_change_events.from_archive_url / to_archive_url.

cds_fields goes before the change events, which copy their URL from it.

Dry run by default: it only reads. `--apply` writes. One request at a time with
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
from typing import Any, Callable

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


def swap(rest: Rest, table: str, column: str, match: dict[str, str], old: str, apply: bool) -> None:
    """Rewrite the rows that hold exactly `old` in `column`."""
    if not apply:
        return
    query = urllib.parse.urlencode({**{k: f"eq.{v}" for k, v in match.items()}, column: f"eq.{old}"})
    rest.request(f"{table}?{query}", method="PATCH", body={column: new_url(old)}, prefer="return=minimal")


def run(rest: Rest, apply: bool) -> dict[str, int]:
    counts: dict[str, int] = {}

    browser = rest.pages("school_browser_rows?select=document_id,archive_url&order=document_id")
    old = [r for r in browser if "collegedata.fyi" in (r["archive_url"] or "")]
    counts["school_browser_rows"] = len(old)
    counts["school_browser_rows_total"] = len(browser)
    for row in old:
        swap(rest, "school_browser_rows", "archive_url", {"document_id": row["document_id"]}, row["archive_url"], apply)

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
        while apply and total:
            page, _ = rest.request(f"{where}&limit=1")
            swap(rest, "cds_fields", "archive_url", {"document_id": document_id}, page[0]["archive_url"], apply)
            remaining = rest.count(where)
            if remaining >= total:
                raise RuntimeError(f"cds_fields rewrite made no progress for {document_id}")
            total = remaining
    counts.update(cds_fields=fields, cds_fields_documents=docs_with_old, cds_fields_documents_checked=len(documents))

    for column in ("from_archive_url", "to_archive_url"):
        rows = rest.pages(f"cds_field_change_events?select=id,{column}&{column}=like.{OLD_LIKE}&order=id")
        counts[f"cds_field_change_events.{column}"] = len(rows)
        for row in rows:
            swap(rest, "cds_field_change_events", column, {"id": row["id"]}, row[column], apply)
    return counts


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--apply", action="store_true", help="write; without it nothing changes")
    parser.add_argument("--pause", type=float, default=3.0, help="seconds after each request")
    args = parser.parse_args(argv)
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not key:
        print("SUPABASE_SERVICE_ROLE_KEY is required", file=sys.stderr)
        return 1
    counts = run(Rest(runtime_api_origin(), key, args.pause), args.apply)
    print(json.dumps({"applied": args.apply, "old_domain_rows": counts}, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
