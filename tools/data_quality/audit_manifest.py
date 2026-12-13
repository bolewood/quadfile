#!/usr/bin/env python3
"""Flag documents with data-quality issues that aren't extraction bugs.

Queries cds_artifacts for canonical artifacts and flags documents where:
  - schema_fields_populated < 5 (low_coverage; blank_template when no field was read
    and the archived file is an empty form)
  - All field values are empty/zero (boilerplate document)

A Tier 4 document is judged on its served set: the base plus the LLM
fallback and template overlay the projection merges onto it (#437). The
companions are read only for documents the base alone would flag.

Outputs a JSON report and optionally writes data_quality_flag to cds_documents.

Usage:
    python tools/data_quality/audit_manifest.py                 # report only
    python tools/data_quality/audit_manifest.py --write          # report + persist flags
    python tools/data_quality/audit_manifest.py --school yale    # single school
"""

import argparse
import json
import os
import sys
import time
from pathlib import Path

from supabase import ClientOptions, create_client

LOW_FIELD_THRESHOLD = 5


def _served_helpers():
    """The worker's served-set functions; imported lazily (the worker pulls in the extractors)."""
    worker_dir = str(Path(__file__).resolve().parent.parent / "extraction_worker")
    if worker_dir not in sys.path:
        sys.path.insert(0, worker_dir)
    from worker import fetch_served_companions, served_canonical
    return fetch_served_companions, served_canonical


def served_field_count(sb, artifact: dict) -> int:
    """Populated fields of the served set for one stored canonical artifact."""
    fetch_served_companions, served_canonical = _served_helpers()
    notes = artifact.get("notes") or {}
    canonical = {
        **notes,
        "producer": artifact.get("producer") or notes.get("producer"),
        "producer_version": artifact.get("producer_version") or notes.get("producer_version"),
        "schema_version": artifact.get("schema_version") or notes.get("schema_version"),
    }
    companions = fetch_served_companions(sb, artifact["document_id"], canonical)
    served = served_canonical(artifact["document_id"], canonical, companions, artifact.get("id"))
    stats = served.get("stats") or {}
    return int(stats.get("schema_fields_populated", len(served.get("values") or {})) or 0)


def zero_field_flag(sb, document_id: str, pause=time.sleep) -> str | None:
    """``blank_template`` or ``low_coverage`` from the document's newest archived
    file, or None (write nothing) when it cannot be fetched."""
    _served_helpers()  # puts the worker on sys.path
    from worker import download_source, fetch_latest_source_artifact, file_is_blank

    try:
        source = fetch_latest_source_artifact(sb, document_id)
        if not source:
            return None
        data = download_source(sb, source["storage_path"])
    except Exception as e:
        print(f"  {document_id}: source not read ({type(e).__name__}); left unflagged", file=sys.stderr)
        return None
    pause(1.0)  # the database and storage are small
    return "blank_template" if file_is_blank(data) else "low_coverage"


def main():
    parser = argparse.ArgumentParser(description="Audit manifest for data-quality issues")
    parser.add_argument("--env", default=".env", help="Path to .env file")
    parser.add_argument("--write", action="store_true", help="Persist flags to cds_documents")
    parser.add_argument("--school", default=None, help="Filter to a single school_id")
    parser.add_argument("--json-output", default=None, help="Write JSON report to file")
    args = parser.parse_args()

    from dotenv import load_dotenv  # only the CLI needs it

    load_dotenv(args.env)
    url = os.environ["SUPABASE_URL"]
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or os.environ["SUPABASE_ANON_KEY"]
    sb = create_client(
        url, key, options=ClientOptions(headers={"User-Agent": "quadfile-pipeline/audit-manifest"})
    )

    # Fetch canonical artifacts in small batches to avoid statement timeout.
    # The notes JSONB is large, so we fetch in pages of 200.
    data = []
    page_size = 200
    offset = 0
    while True:
        batch = sb.table("cds_artifacts").select(
            "id, document_id, notes, producer, producer_version, schema_version"
        ).eq("kind", "canonical").order(
            "created_at", desc=True
        ).range(offset, offset + page_size - 1).execute().data or []
        data.extend(batch)
        print(f"  fetched {len(data)} artifacts...", end="\r")
        if len(batch) < page_size:
            break
        offset += page_size
    print(f"Found {len(data)} canonical artifacts        ")

    # Build a map of document_id -> artifact
    doc_artifacts: dict[str, dict] = {}
    for row in data:
        doc_id = row["document_id"]
        # Keep the most recent artifact per document (data is unordered)
        if doc_id not in doc_artifacts:
            doc_artifacts[doc_id] = row

    # Fetch document metadata
    doc_query = sb.table("cds_documents").select(
        "id, school_id, school_name, cds_year, extraction_status, detected_year, data_quality_flag"
    )
    if args.school:
        doc_query = doc_query.eq("school_id", args.school)
    docs = doc_query.execute().data or []

    flagged = []
    for doc in docs:
        doc_id = doc["id"]
        artifact = doc_artifacts.get(doc_id)
        if not artifact:
            continue

        notes = artifact.get("notes") or {}
        stats = notes.get("stats") or {}
        values = notes.get("values") or {}
        fields_populated = stats.get("schema_fields_populated", len(values))
        if fields_populated < LOW_FIELD_THRESHOLD and artifact.get("producer") == "tier4_docling":
            fields_populated = served_field_count(sb, artifact)

        reason = None
        if fields_populated == 0 and args.write and doc.get("data_quality_flag"):
            continue  # nothing would be written, so the file is not fetched
        if fields_populated == 0:
            # Zero fields says nothing about the file: ask the file.
            reason = zero_field_flag(sb, doc_id)
        elif fields_populated < LOW_FIELD_THRESHOLD:
            reason = "low_coverage"

        if reason:
            flagged.append({
                "document_id": doc_id,
                "school_id": doc["school_id"],
                "school_name": doc["school_name"],
                "year": doc.get("detected_year") or doc.get("cds_year"),
                "fields_populated": fields_populated,
                "producer": artifact.get("producer"),
                "reason": reason,
            })

    # Report
    print(f"\nFlagged: {len(flagged)} documents")
    for f in flagged:
        print(f"  {f['school_name']} ({f['year']}): {f['reason']} ({f['fields_populated']} fields)")

    # Write JSON report
    if args.json_output:
        with open(args.json_output, "w") as fp:
            json.dump(flagged, fp, indent=2)
        print(f"\nReport written to {args.json_output}")

    # Persist flags
    if args.write and flagged:

        print(f"\nWriting data_quality_flag to {len(flagged)} documents...")
        for f in flagged:
            # Unflagged rows only: a flag already there was set by the worker
            # with the file in hand, or by a person.
            sb.table("cds_documents").update(
                {"data_quality_flag": f["reason"]}
            ).eq("id", f["document_id"]).is_("data_quality_flag", "null").execute()
        print("Done.")
    elif args.write and not flagged:
        print("\nNo documents to flag.")

    # Summary
    print(f"\nSummary: {len(flagged)} flagged out of {len(doc_artifacts)} artifacts checked")
    if flagged:
        by_reason = {}
        for f in flagged:
            by_reason[f["reason"]] = by_reason.get(f["reason"], 0) + 1
        for reason, count in sorted(by_reason.items()):
            print(f"  {reason}: {count}")

    return 0 if not flagged else 1


if __name__ == "__main__":
    sys.exit(main())
