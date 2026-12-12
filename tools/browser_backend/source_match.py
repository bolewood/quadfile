"""The one rule for whether an extraction may be served (#712): it was made
from the source file the document holds now (cds_documents.source_sha256).

The TypeScript copy is web/src/lib/source-match.ts; the SQL copy is in the
cds_selected_extraction_result view. Keep them the same.

Rows are cds_artifacts rows. The recorded hashes are read from ``notes``, or,
for readers that select them as columns, from ``source_sha``,
``source_artifact_sha`` and ``selection_latest_sha``.
"""
from __future__ import annotations

from datetime import datetime
from typing import Any, Iterable, Optional


def artifact_time(value: Any) -> datetime:
    return datetime.fromisoformat(str(value).replace("Z", "+00:00"))


def _get(row: dict[str, Any], column: str, *path: str) -> Optional[str]:
    if row.get(column):
        return str(row[column])
    value: Any = row.get("notes")
    for key in path:
        value = value.get(key) if isinstance(value, dict) else None
    return str(value) if value else None


def recorded_source_sha(canonical: dict[str, Any]) -> Optional[str]:
    return (
        _get(canonical, "source_sha", "source_sha256")
        or _get(canonical, "source_artifact_sha", "source_artifact", "sha256")
    )


def source_at_or_before(created_at: Any, rows: Iterable[dict[str, Any]]) -> Optional[str]:
    """sha256 of the source artifact archived most recently at or before
    ``created_at``. Rows written at the same instant keep the order given."""
    sources = sorted(
        ((artifact_time(r["created_at"]), r.get("sha256")) for r in rows if r.get("kind") == "source"),
        key=lambda item: item[0],
    )
    written_at = artifact_time(created_at)
    current_then = [sha for archived_at, sha in sources if archived_at <= written_at]
    return current_then[-1] if current_then else None


def canonical_source_sha(canonical: dict[str, Any], rows: Iterable[dict[str, Any]]) -> Optional[str]:
    """The source file a canonical was made from: the hash it records, or
    failing that the source current when it was written."""
    return recorded_source_sha(canonical) or source_at_or_before(canonical["created_at"], rows)


def extraction_matches_source(
    canonical: dict[str, Any],
    document_sha: Optional[str],
    rows: Iterable[dict[str, Any]],
) -> bool:
    """True when ``canonical`` read the document's current file. ``rows`` holds
    the document's source artifacts (needed only when nothing is recorded).

    ``source_selection.latest_sha256`` counts: the worker writes it when it
    read an earlier fillable file in place of the current flattened reprint.
    No hash to compare means not served."""
    if not document_sha:
        return False
    if canonical_source_sha(canonical, rows) == document_sha:
        return True
    return bool(recorded_source_sha(canonical)) and (
        _get(canonical, "selection_latest_sha", "source_selection", "latest_sha256") == document_sha
    )
