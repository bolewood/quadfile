#!/usr/bin/env python3
"""#712 rollout: re-project documents that have held more than one source file.

A stored projection (cds_fields, school_browser_rows) does not record which
file it was made from. Rows written before the source-change trigger existed
can therefore come from a replaced file while the document still has an older
extraction of its current one. Re-projecting reads only extractions of the
current file.

    python tools/ops/reproject_changed_sources.py --env .env            # list, write nothing
    python tools/ops/reproject_changed_sources.py --env .env --apply    # run it

One document at a time, with a database memory check before each request.
Finished documents go to ``<state-dir>/done.tsv`` and are skipped on the next
run, so a stopped run is resumed by running it again. A document that would
lose its Browse row or more than a fifth of its fields is not written; it is
listed in ``held.tsv`` for a person (``--allow-drops`` with ``--only`` writes
it). ``schools.txt`` lists the schools to rebuild trends for and revalidate.

Documents of a school with trend rows the owner holds by hand are skipped and
listed in ``owner.tsv``: writing their projection makes the daily workflow
rebuild that school's trends, which would overwrite the hold.

Exit 0 finished, 1 finished with held documents, 2 stopped.
"""
from __future__ import annotations

import argparse
import os
import sys
import time
from collections import defaultdict
from pathlib import Path
from typing import Any, Callable, Optional

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tools"))

from tools.ops.extraction_source_audit import offset_pages, pages, rest_fetch  # noqa: E402
from extraction_worker.db_guards import MemoryFloor, read_db_mem_available_mb  # noqa: E402

KEEP_SHARE = 0.8

Fetch = Callable[[str, dict], list]


def candidates(fetch: Fetch) -> list[dict[str, Any]]:
    """Live documents with more than one source file and a stored projection."""
    live = {d["id"]: d for d in pages(fetch, "cds_documents", {"select": "id,school_id", "removed_at": "is.null"})}
    shas: dict[str, set] = defaultdict(set)
    for row in pages(fetch, "cds_artifacts", {"select": "id,document_id,sha256", "kind": "eq.source"}):
        if row.get("sha256"):
            shas[row["document_id"]].add(row["sha256"])
    browser = {r["document_id"] for r in offset_pages(
        fetch, "school_browser_rows", {"select": "document_id", "order": "document_id"})}
    out = []
    for document_id in sorted(live):
        if len(shas.get(document_id, ())) < 2:
            continue
        fields = offset_pages(fetch, "cds_fields", {
            "select": "field_id", "document_id": f"eq.{document_id}", "order": "field_id"})
        if fields or document_id in browser:
            out.append({"id": document_id, "school_id": live[document_id]["school_id"],
                        "fields": len(fields), "browser_row": document_id in browser})
    return out


def drops(stored: dict[str, Any], fields: int, browser_row: bool) -> bool:
    return (stored["browser_row"] and not browser_row) or fields < stored["fields"] * KEEP_SHARE


def split_held(found: list[dict[str, Any]], held_by_hand: set[str]) -> tuple[list, list]:
    """(to write, left for the owner)."""
    return ([d for d in found if d["school_id"] not in held_by_hand],
            [d for d in found if d["school_id"] in held_by_hand])


def _read_ids(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}
    return {line.split("\t")[1]: line.split("\t")[0] for line in path.read_text().splitlines() if line}


def run(
    found: list[dict[str, Any]],
    project: Callable[[dict[str, Any], bool], Optional[tuple[int, bool]]],
    state_dir: Path,
    allow_drops: bool = False,
    wait: Callable[[], bool] = lambda: True,
    delay: float = 0.0,
    out: Callable[[str], None] = print,
) -> int:
    """``project(document, allow_drops)`` returns None when it held the document."""
    state_dir.mkdir(parents=True, exist_ok=True)
    done_path, held_path = state_dir / "done.tsv", state_dir / "held.tsv"
    done = _read_ids(done_path)
    held: list[str] = []
    for document in found:
        if document["id"] in done:
            continue
        if not wait():
            out("database memory stayed below the floor; run again to resume")
            return 2
        result = project(document, allow_drops)
        line = f"{document['school_id']}\t{document['id']}\n"
        if result is None:
            held.append(line)
        else:
            with done_path.open("a") as handle:
                handle.write(line)
        time.sleep(delay)
    held_path.write_text("".join(held))
    out(f"{len(_read_ids(done_path))} re-projected in all, {len(held)} held this run")
    return 1 if held else 0


def write_school_list(state_dir: Path) -> None:
    schools = sorted(set(_read_ids(state_dir / "done.tsv").values()))
    (state_dir / "schools.txt").write_text("".join(f"{s}\n" for s in schools))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--env", type=Path, help="A .env file with the credentials")
    parser.add_argument("--apply", action="store_true", help="Write; the default only lists")
    parser.add_argument("--state-dir", type=Path, default=ROOT / "scratch" / "reproject")
    parser.add_argument("--only", action="append", default=[], help="Just this document id (repeatable)")
    parser.add_argument("--exclude", action="append", default=[], help="Never this document id (repeatable)")
    parser.add_argument("--allow-drops", action="store_true", help="With --only: write even if fields are lost")
    parser.add_argument("--delay", type=float, default=6.0, help="Seconds between documents")
    parser.add_argument("--memory-floor-mb", type=float, default=300)
    args = parser.parse_args()
    if args.allow_drops and not args.only:
        parser.error("--allow-drops needs --only")
    if args.env:
        for line in args.env.read_text().splitlines():
            name, sep, value = line.partition("=")
            if sep and not name.lstrip().startswith("#"):
                os.environ.setdefault(name.strip(), value.strip().strip("\"'"))
    url, key = os.environ.get("SUPABASE_URL"), os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        raise SystemExit("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required")
    floor = MemoryFloor(args.memory_floor_mb, 600, lambda: read_db_mem_available_mb(url, key))
    fetch = rest_fetch(url, key, 0.2, floor)

    found = [d for d in candidates(fetch)
             if d["id"] not in args.exclude and (not args.only or d["id"] in args.only)]
    print(f"{len(found)} documents: {sum(d['browser_row'] for d in found)} with a Browse row, "
          f"{sum(d['fields'] > 0 for d in found)} with cds_fields")
    held_by_hand = {r["school_id"] for r in offset_pages(fetch, "school_trend_years", {
        "select": "school_id", "gate_reason": "like.held_source_check*",
        "order": "school_id,metric_key,source,year_start"})}
    found, for_owner = split_held(found, held_by_hand)
    args.state_dir.mkdir(parents=True, exist_ok=True)
    (args.state_dir / "owner.tsv").write_text("".join(f"{d['school_id']}\t{d['id']}\n" for d in for_owner))
    print(f"{len(for_owner)} left for the owner (hand-held trend rows), {len(found)} to write")
    if not args.apply:
        return 0

    from browser_backend import project_browser_data as projection

    client = projection.make_client()
    definitions = projection.load_schema_definitions()

    def project(document: dict[str, Any], allow_drops: bool) -> Optional[tuple[int, bool]]:
        docs = projection.fetch_documents(client, document["id"])
        if not docs:
            raise RuntimeError(f"{document['id']}: no cds_manifest row")
        hold = None if allow_drops else lambda rows, browser: drops(document, len(rows), browser is not None)
        return projection.project_document(client, docs[0], definitions, True, hold=hold)

    code = run(found, project, args.state_dir, args.allow_drops, lambda: floor.wait() == "ok", args.delay)
    write_school_list(args.state_dir)
    return code


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:  # stopped, not finished; done.tsv keeps the progress
        print(f"stopped: {type(error).__name__}: {error}", file=sys.stderr)
        sys.exit(2)
