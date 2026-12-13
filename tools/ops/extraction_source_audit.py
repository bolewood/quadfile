#!/usr/bin/env python3
"""#712: check that nothing on the site comes from another file than the
document holds now. Three checks:

* live extracted documents with no extraction of their current file;
* stored Browse rows and trend values read from such a file;
* refreshed documents that are still hidden: flagged ones a new file arrived
  for, and ones pending longer than --aged-days.

Read-only (GET requests only) and throttled, because the database host is
small: one request at a time, a memory check before each, and no artifact JSON
beyond the recorded-hash fields. The server cancels a long statement itself
(the API's authenticator role has statement_timeout=8s; anon has 3s), and a
cancelled read is not retried.

    python tools/ops/extraction_source_audit.py --output scratch/source-audit/audit.json

Credentials: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY),
from the environment or --env. Exit 0 clean, 1 something found, 2 the audit
did not finish.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable, Optional

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

from browser_backend.source_match import (  # noqa: E402
    MATCH_COLUMNS,
    artifact_order,
    artifact_time,
    canonical_source_sha,
    extraction_matches_source,
    recorded_source_sha,
)
from extraction_worker.db_guards import MemoryFloor, read_db_mem_available_mb  # noqa: E402

PAGE = 1000
NOTES_BATCH = 50
ATTEMPTS = 3
USER_AGENT = "quadfile-pipeline/extraction-source-audit"
NOTES_COLUMNS = f"id,{MATCH_COLUMNS}"
HIDDEN_FLAGS = ("wrong_file", "blank_template")

Fetch = Callable[[str, dict[str, str]], list[dict[str, Any]]]


def rest_fetch(url: str, key: str, delay: float, floor: Optional[MemoryFloor] = None) -> Fetch:
    def fetch(table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        request = urllib.request.Request(
            f"{url.rstrip('/')}/rest/v1/{table}?{urllib.parse.urlencode(params, safe=',():->.*')}",
            headers={"apikey": key, "Authorization": f"Bearer {key}", "User-Agent": USER_AGENT},
        )
        if floor and floor.wait() != "ok":
            raise RuntimeError("database memory stayed below the floor; run again later")
        for attempt in range(1, ATTEMPTS + 1):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    rows = json.load(response)
                break
            except urllib.error.HTTPError:  # the server answered; a cancelled statement must not be re-run
                raise
            except OSError:  # a dropped connection; the read is safe to repeat
                if attempt == ATTEMPTS:
                    raise
                time.sleep(10 * attempt)
        time.sleep(delay)
        return rows

    return fetch


def pages(fetch: Fetch, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
    """Every row, paged on id so no page repeats or skips one."""
    out: list[dict[str, Any]] = []
    last: Optional[str] = None
    while True:
        query = {**params, "order": "id", "limit": str(PAGE)}
        if last:
            query["id"] = f"gt.{last}"
        rows = fetch(table, query)
        out.extend(rows)
        if len(rows) < PAGE:
            return out
        last = rows[-1]["id"]


def offset_pages(fetch: Fetch, table: str, params: dict[str, str]) -> list[dict[str, Any]]:
    """For tables without an id: every row, in the unique order ``params`` names."""
    out: list[dict[str, Any]] = []
    while True:
        rows = fetch(table, {**params, "limit": str(PAGE), "offset": str(len(out))})
        out.extend(rows)
        if len(rows) < PAGE:
            return out


def _plain_hash(value: Optional[str]) -> str:
    return str(value or "").strip().lower().removeprefix("sha256:").removeprefix("\\x")


def classify(document_sha: Optional[str], read_sha: Optional[str], sources: list[dict[str, Any]]) -> list[str]:
    """The patterns a mismatch shows. More than one can apply."""
    shas = {s.get("sha256") for s in sources}
    out = []
    if not document_sha:
        out.append("document_has_no_hash")
    elif read_sha and _plain_hash(read_sha) == _plain_hash(document_sha):
        out.append("hash_format_difference")
    if document_sha and document_sha not in shas:
        out.append("document_hash_without_source_artifact")
    if not read_sha:
        out.append("no_source_at_or_before_extraction")
    if len(shas) > 1:
        out.append("several_files_for_one_year")
    return out or ["other"]


def audit(fetch: Fetch, now: Optional[datetime] = None, aged_days: int = 14) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    documents = pages(fetch, "cds_documents", {
        "select": "id,school_id,school_name,cds_year,detected_year,sub_institutional,source_sha256,"
                  "source_url,source_format,data_quality_flag,participation_status,extraction_status,removed_at",
    })
    by_id = {d["id"]: d for d in documents}
    canonicals: dict[str, list] = defaultdict(list)
    for row in pages(fetch, "cds_artifacts", {
        "select": "id,document_id,producer,producer_version,created_at,schema_version", "kind": "eq.canonical",
    }):
        canonicals[row["document_id"]].append(row)
    for rows in canonicals.values():
        rows.sort(key=artifact_order, reverse=True)
    sources: dict[str, list] = defaultdict(list)
    for row in pages(fetch, "cds_artifacts", {
        "select": "id,document_id,sha256,created_at,storage_path", "kind": "eq.source",
    }):
        sources[row["document_id"]].append({**row, "kind": "source"})
    for rows in sources.values():
        rows.sort(key=artifact_order)

    browser_rows = offset_pages(fetch, "school_browser_rows", {
        "select": "document_id,producer,producer_version,schema_version", "order": "document_id",
    })
    trend_rows = offset_pages(fetch, "school_trend_years", {
        "select": "source_document_id", "source": "eq.cds", "gate_status": "eq.passed",
        "order": "school_id,metric_key,source,year_start",
    })

    recorded: dict[str, dict] = {}

    def read_hashes(rows: list[dict[str, Any]]) -> None:
        ids = sorted({r["id"] for r in rows} - recorded.keys())
        for start in range(0, len(ids), NOTES_BATCH):
            batch = ids[start:start + NOTES_BATCH]
            for row in fetch("cds_artifacts", {"select": NOTES_COLUMNS, "id": f"in.({','.join(batch)})"}):
                recorded[row["id"]] = row

    def matches(canonical: dict[str, Any]) -> bool:
        doc = by_id[canonical["document_id"]]
        return extraction_matches_source(
            {**canonical, **recorded[canonical["id"]]}, doc.get("source_sha256"), sources.get(doc["id"], []))

    live = [d for d in documents if d.get("removed_at") is None and d.get("extraction_status") == "extracted"]
    checked = [d["id"] for d in live]
    checked += [r["document_id"] for r in browser_rows]
    checked += [r["source_document_id"] for r in trend_rows]
    checked = [i for i in dict.fromkeys(checked) if i in by_id and canonicals.get(i)]
    # The newest extraction of each first: usually it matches, and the older ones are not read at all.
    read_hashes([canonicals[i][0] for i in checked])
    suspects = [i for i in checked if not matches(canonicals[i][0])]
    read_hashes([c for i in suspects for c in canonicals[i]])
    mismatched = {i for i in suspects if not any(matches(c) for c in canonicals[i])}

    mismatches = []
    for doc in live:
        if doc["id"] not in mismatched:
            continue
        pick = canonicals[doc["id"]][0]
        canonical = {**pick, **recorded[pick["id"]]}
        document_sources = sources.get(doc["id"], [])
        read_sha = canonical_source_sha(canonical, document_sources)
        mismatches.append({
            **{k: doc.get(k) for k in ("school_id", "school_name", "sub_institutional", "source_url",
                                       "source_format", "data_quality_flag", "participation_status")},
            "document_id": doc["id"],
            "year": doc.get("detected_year") or doc.get("cds_year"),
            "canonical_id": pick["id"],
            "producer": pick.get("producer"),
            "canonical_created_at": pick.get("created_at"),
            "hash_is": "recorded" if recorded_source_sha(canonical) else "inferred",
            "extraction_source_sha256": read_sha,
            "document_source_sha256": doc.get("source_sha256"),
            "source_artifacts": len(document_sources),
            "distinct_source_files": len({s.get("sha256") for s in document_sources}),
            "patterns": classify(doc.get("source_sha256"), read_sha, document_sources),
            "extraction_source_path": next(
                (s["storage_path"] for s in document_sources if s.get("sha256") == read_sha), None),
            "document_source_path": next(
                (s["storage_path"] for s in document_sources
                 if s.get("sha256") == doc.get("source_sha256")), None),
        })
    mismatches.sort(key=lambda m: (m["school_id"], str(m["year"]), m["document_id"]))

    def stored(document_id: str, kind: str) -> dict[str, Any]:
        doc = by_id[document_id]
        return {"kind": kind, "document_id": document_id, "school_id": doc.get("school_id"),
                "year": doc.get("detected_year") or doc.get("cds_year")}

    # A Browse row names the extractor that made it, not the artifact: it is stale when every extraction it
    # could have come from read another file.
    stale: list[dict[str, Any]] = []
    for row in browser_rows:
        document_id = row["document_id"]
        if document_id not in by_id or not canonicals.get(document_id):
            continue
        made_by = [c for c in canonicals[document_id]
                   if all(c.get(k) == row.get(k) for k in ("producer", "producer_version", "schema_version"))]
        if document_id in mismatched:
            stale.append(stored(document_id, "browser_row"))
        elif made_by:
            # Also when the newest one could have made it: after A -> B -> A the row may still be B's,
            # while an older extraction of A keeps the document itself matching.
            read_hashes(made_by[:1])  # usually already read and matching
            if not matches(made_by[0]):
                read_hashes(made_by[1:])
            if not any(matches(c) for c in made_by):
                stale.append(stored(document_id, "browser_row"))
    stale += [stored(i, "trend_years")
              for i in sorted({r["source_document_id"] for r in trend_rows} & mismatched)]

    waiting = []
    cutoff = now - timedelta(days=aged_days)
    for doc in documents:
        if doc.get("extraction_status") != "extraction_pending" or not canonicals.get(doc["id"]):
            continue
        arrived = max((artifact_time(s["created_at"]) for s in sources.get(doc["id"], [])), default=None)
        if arrived is None or arrived <= artifact_time(canonicals[doc["id"]][0]["created_at"]):
            continue  # no file newer than the last extraction
        if doc.get("removed_at") and doc.get("data_quality_flag") in HIDDEN_FLAGS:
            waiting.append({**stored(doc["id"], "hidden_refreshed"), "flag": doc["data_quality_flag"],
                            "file_arrived": arrived.date().isoformat()})
        elif doc.get("removed_at") is None and arrived < cutoff:
            waiting.append({**stored(doc["id"], "aged_pending"), "flag": doc.get("data_quality_flag"),
                            "file_arrived": arrived.date().isoformat()})

    return {
        "live_extracted_documents": len(live),
        "with_a_canonical": sum(1 for d in live if canonicals.get(d["id"])),
        "mismatched_documents": len({m["document_id"] for m in mismatches}),
        "schools": len({m["school_id"] for m in mismatches}),
        "by_pattern": dict(Counter("+".join(m["patterns"]) for m in mismatches)),
        "mismatches": mismatches,
        "stale_stored_rows": stale,
        "waiting": waiting,
    }


def summary(report: dict[str, Any]) -> str:
    """Markdown for a pull request or an alert issue."""
    lines = [
        f"{report['mismatched_documents']} of {report['with_a_canonical']} live extracted documents "
        f"({report['schools']} schools) have no extraction of the file they hold.",
        "",
        "| Pattern | Rows |",
        "|---|---:|",
        *[f"| {k} | {v} |" for k, v in sorted(report["by_pattern"].items())],
        "",
        "| School | Year | Read | Document holds | Hash | Source rows (distinct) |",
        "|---|---|---|---|---|---:|",
        *[
            f"| {m['school_id']} | {m['year']} | `{str(m['extraction_source_sha256'])[:10]}` "
            f"| `{str(m['document_source_sha256'])[:10]}` | {m['hash_is']} "
            f"| {m['source_artifacts']} ({m['distinct_source_files']}) |"
            for m in report["mismatches"]
        ],
    ]
    for title, key in (("Stored values read from another file", "stale_stored_rows"),
                       ("Refreshed documents still hidden", "waiting")):
        rows = report[key]
        lines += ["", f"## {title}: {len(rows)}"]
        if rows:
            lines += ["", "| School | Year | What | Document |", "|---|---|---|---|",
                      *[f"| {r['school_id']} | {r['year']} | {r['kind']} | {r['document_id']} |" for r in rows]]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--env", type=Path, help="A .env file with the credentials")
    parser.add_argument("--output", type=Path, help="Write the full JSON report here")
    parser.add_argument("--summary", type=Path, help="Write the markdown summary here")
    parser.add_argument("--delay", type=float, default=1.0, help="Seconds between requests")
    parser.add_argument("--memory-floor-mb", type=float, default=300)
    parser.add_argument("--aged-days", type=int, default=14, help="Report documents pending longer than this")
    args = parser.parse_args()
    try:
        return run(args)
    except (Exception, SystemExit) as error:  # not a finding: exit 2 so the alarm is not raised for it
        print(f"audit did not finish: {type(error).__name__}: {error}", file=sys.stderr)
        return 2


def run(args: argparse.Namespace) -> int:

    env = dict(os.environ)
    if args.env:
        for line in args.env.read_text().splitlines():
            name, sep, value = line.partition("=")
            if sep and not name.lstrip().startswith("#"):
                env.setdefault(name.strip(), value.strip().strip("\"'"))
    url = env.get("SUPABASE_URL")
    service_key = env.get("SUPABASE_SERVICE_ROLE_KEY")
    key = service_key or env.get("SUPABASE_ANON_KEY")
    if not url or not key:
        raise SystemExit("SUPABASE_URL and a key are required")

    floor = None
    if service_key:
        floor = MemoryFloor(args.memory_floor_mb, 600, lambda: read_db_mem_available_mb(url, service_key))
    report = audit(rest_fetch(url, key, args.delay, floor), aged_days=args.aged_days)
    text = summary(report)
    print(text)
    for path, content in ((args.output, json.dumps(report, indent=1)), (args.summary, text)):
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content + "\n")
    return 1 if report["mismatched_documents"] or report["stale_stored_rows"] or report["waiting"] else 0


if __name__ == "__main__":
    sys.exit(main())
