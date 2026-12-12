#!/usr/bin/env python3
"""#712: list every live extracted document whose served extraction read a
different file than the document holds now.

Read-only (GET requests only) and throttled, because the database host is
small: one request at a time, small pages, a pause between them, and no
artifact JSON beyond three recorded-hash paths of the served extractions.

"Served" is the newest canonical artifact, which the school pages read. A
second pick by producer precedence (the projection and the SQL view) is
checked where it differs.

    python tools/ops/extraction_source_audit.py --output scratch/source-audit/audit.json

Credentials: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY),
from the environment or --env. Exit 1 when a mismatch exists.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any, Callable, Optional

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "tools"))

from browser_backend.source_match import (  # noqa: E402
    artifact_time,
    canonical_source_sha,
    extraction_matches_source,
    recorded_source_sha,
)
from extraction_worker.db_guards import MemoryFloor, read_db_mem_available_mb  # noqa: E402

PRODUCER_RANK = {"tier1_xlsx": 1, "tier2_acroform": 2, "tier6_html": 3, "tier4_docling": 4}
PAGE = 1000
NOTES_BATCH = 50
ATTEMPTS = 3
USER_AGENT = "quadfile-pipeline/extraction-source-audit"
NOTES_COLUMNS = (
    "id,source_sha:notes->>source_sha256,"
    "source_artifact_sha:notes->source_artifact->>sha256,"
    "selection_latest_sha:notes->source_selection->>latest_sha256"
)

Fetch = Callable[[str, dict[str, str]], list[dict[str, Any]]]


def rest_fetch(url: str, key: str, delay: float) -> Fetch:
    def fetch(table: str, params: dict[str, str]) -> list[dict[str, Any]]:
        request = urllib.request.Request(
            f"{url.rstrip('/')}/rest/v1/{table}?{urllib.parse.urlencode(params, safe=',():->.*')}",
            headers={"apikey": key, "Authorization": f"Bearer {key}", "User-Agent": USER_AGENT},
        )
        for attempt in range(1, ATTEMPTS + 1):
            try:
                with urllib.request.urlopen(request, timeout=30) as response:
                    rows = json.load(response)
                break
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


def _newest(rows: list[dict[str, Any]]) -> dict[str, Any]:
    return max(rows, key=lambda r: (artifact_time(r["created_at"]), str(r["id"])))


def served_picks(canonicals: list[dict[str, Any]]) -> list[tuple[str, dict[str, Any]]]:
    newest = _newest(canonicals)
    picks = [("site", newest)]
    ranked = [c for c in canonicals if c.get("producer") in PRODUCER_RANK]
    if ranked:
        best = min(PRODUCER_RANK[c["producer"]] for c in ranked)
        by_rank = _newest([c for c in ranked if PRODUCER_RANK[c["producer"]] == best])
        if by_rank["id"] != newest["id"]:
            picks.append(("projection", by_rank))
    return picks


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


def audit(fetch: Fetch, floor: Optional[MemoryFloor] = None) -> dict[str, Any]:
    documents = pages(fetch, "cds_documents", {
        "select": "id,school_id,school_name,cds_year,detected_year,sub_institutional,source_sha256,"
                  "source_url,source_format,data_quality_flag,participation_status",
        "extraction_status": "eq.extracted",
        "removed_at": "is.null",
    })
    canonicals: dict[str, list] = defaultdict(list)
    for row in pages(fetch, "cds_artifacts", {
        "select": "id,document_id,producer,created_at,schema_version", "kind": "eq.canonical",
    }):
        canonicals[row["document_id"]].append(row)
    sources: dict[str, list] = defaultdict(list)
    for row in pages(fetch, "cds_artifacts", {
        "select": "id,document_id,sha256,created_at,storage_path", "kind": "eq.source",
    }):
        sources[row["document_id"]].append({**row, "kind": "source"})

    picks = {d["id"]: served_picks(canonicals[d["id"]]) for d in documents if canonicals.get(d["id"])}
    ids = sorted({c["id"] for chosen in picks.values() for _, c in chosen})
    recorded: dict[str, dict] = {}
    for start in range(0, len(ids), NOTES_BATCH):
        if floor and floor.wait() != "ok":
            raise SystemExit("database host is short of memory; stopping")
        batch = ids[start:start + NOTES_BATCH]
        for row in fetch("cds_artifacts", {"select": NOTES_COLUMNS, "id": f"in.({','.join(batch)})"}):
            recorded[row["id"]] = row

    mismatches = []
    for doc in documents:
        document_sources = sorted(sources.get(doc["id"], []), key=lambda s: artifact_time(s["created_at"]))
        for surface, pick in picks.get(doc["id"], []):
            canonical = {**pick, **recorded[pick["id"]]}
            if extraction_matches_source(canonical, doc.get("source_sha256"), document_sources):
                continue
            read_sha = canonical_source_sha(canonical, document_sources)
            mismatches.append({
                **{k: doc.get(k) for k in ("school_id", "school_name", "sub_institutional", "source_url",
                                           "source_format", "data_quality_flag", "participation_status")},
                "document_id": doc["id"],
                "year": doc.get("detected_year") or doc.get("cds_year"),
                "surface": surface,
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
    mismatches.sort(key=lambda m: (m["school_id"], str(m["year"]), m["document_id"], m["surface"]))
    return {
        "live_extracted_documents": len(documents),
        "with_a_canonical": len(picks),
        "mismatched_documents": len({m["document_id"] for m in mismatches}),
        "schools": len({m["school_id"] for m in mismatches}),
        "by_pattern": dict(Counter("+".join(m["patterns"]) for m in mismatches)),
        "mismatches": mismatches,
    }


def summary(report: dict[str, Any]) -> str:
    """Markdown for a pull request or an alert issue."""
    lines = [
        f"{report['mismatched_documents']} of {report['with_a_canonical']} live extracted documents "
        f"({report['schools']} schools) serve an extraction of another file.",
        "",
        "| Pattern | Rows |",
        "|---|---:|",
        *[f"| {k} | {v} |" for k, v in sorted(report["by_pattern"].items())],
        "",
        "| School | Year | Surface | Read | Document holds | Hash | Source rows (distinct) |",
        "|---|---|---|---|---|---|---:|",
        *[
            f"| {m['school_id']} | {m['year']} | {m['surface']} | `{str(m['extraction_source_sha256'])[:10]}` "
            f"| `{str(m['document_source_sha256'])[:10]}` | {m['hash_is']} "
            f"| {m['source_artifacts']} ({m['distinct_source_files']}) |"
            for m in report["mismatches"]
        ],
    ]
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--env", type=Path, help="A .env file with the credentials")
    parser.add_argument("--output", type=Path, help="Write the full JSON report here")
    parser.add_argument("--summary", type=Path, help="Write the markdown summary here")
    parser.add_argument("--delay", type=float, default=1.0, help="Seconds between requests")
    parser.add_argument("--memory-floor-mb", type=float, default=300)
    args = parser.parse_args()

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
    report = audit(rest_fetch(url, key, args.delay), floor)
    text = summary(report)
    print(text)
    for path, content in ((args.output, json.dumps(report, indent=1)), (args.summary, text)):
        if path:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content + "\n")
    return 1 if report["mismatched_documents"] else 0


if __name__ == "__main__":
    sys.exit(main())
