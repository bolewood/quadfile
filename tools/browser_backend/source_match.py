"""The one rule for whether an extraction may be served (#712): it was made
from the source file the document holds now (cds_documents.source_sha256).

The TypeScript copy is web/src/lib/source-match.ts; the SQL copy is in the
cds_selected_extraction_result view. All three run the cases in
fixtures/source_match_cases.json.

Rows are cds_artifacts rows. The recorded hashes are read from ``notes``, or,
for readers that select them as columns, from ``source_sha``,
``source_artifact_sha`` and ``source_selection``.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Iterable, Optional

# The narrow select for judging canonicals without their values.
MATCH_COLUMNS = (
    "source_sha:notes->>source_sha256,source_artifact_sha:notes->source_artifact->>sha256,"
    "source_selection:notes->source_selection"
)


def artifact_time(value: Any) -> datetime:
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def _get(row: dict[str, Any], column: str, *path: str) -> Optional[str]:
    if row.get(column):
        return str(row[column])
    value: Any = row.get("notes")
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    return str(value) if value else None


def recorded_shas(canonical: dict[str, Any]) -> set[str]:
    """The hashes the artifact says it read; two different ones prove nothing."""
    found = (
        _get(canonical, "source_sha", "source_sha256"),
        _get(canonical, "source_artifact_sha", "source_artifact", "sha256"),
    )
    return {sha for sha in found if sha}


def source_at_or_before(created_at: Any, rows: Iterable[dict[str, Any]]) -> Optional[str]:
    """sha256 of the source artifact archived most recently at or before
    ``created_at``. None when those tied at that instant name more than one
    file, whatever order they are given in."""
    written_at = artifact_time(created_at)
    earlier = [
        (artifact_time(r["created_at"]), r.get("sha256") or None)
        for r in rows
        if r.get("kind") == "source" and artifact_time(r["created_at"]) <= written_at
    ]
    if not earlier:
        return None
    newest = max(at for at, _ in earlier)
    shas = {sha for at, sha in earlier if at == newest}
    return shas.pop() if len(shas) == 1 else None


def extraction_matches_source(
    canonical: dict[str, Any],
    document_sha: Optional[str],
    rows: Iterable[dict[str, Any]],
) -> bool:
    """True when ``canonical`` read the document's current file. ``rows`` holds
    the document's source artifacts (needed only when nothing is recorded).

    One other recorded hash counts: the worker's verified equivalence, where it
    read an earlier fillable file because the current flattened reprint holds
    the same values. No hash to compare means not served."""
    if not document_sha:
        return False
    recorded = recorded_shas(canonical)
    if not recorded:
        return source_at_or_before(canonical["created_at"], rows) == document_sha
    if len(recorded) > 1:
        return False
    read = recorded.pop()
    if read == document_sha:
        return True
    selection = canonical.get("source_selection")
    if selection is None:
        notes = canonical.get("notes")
        selection = notes.get("source_selection") if isinstance(notes, dict) else None
    return (
        isinstance(selection, dict)
        and selection.get("reason") == "flattened_reprint_same_data"
        and selection.get("needs_review") is False
        and selection.get("chosen_sha256") == read
        and selection.get("latest_sha256") == document_sha
    )
