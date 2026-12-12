// The one rule for whether an extraction may be served (#712): it was made
// from the source file the document holds now (cds_documents.source_sha256).
// The Python copy is tools/browser_backend/source_match.py; the SQL copy is in
// the cds_selected_extraction_result view. Keep them the same.
//
// Pure (no Supabase, React or Next imports) so tools/trends/ can import it.

/** Artifact columns the rule reads. ArtifactRow satisfies it. */
export type SourcedArtifact = { notes?: unknown; created_at: string };

type SourceNotes = {
  source_sha256?: unknown;
  source_artifact?: { sha256?: unknown } | null;
  source_selection?: { latest_sha256?: unknown } | null;
};

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/**
 * True when `canonical` read the document's current file.
 *
 * An artifact that records what it read is judged on that record alone:
 * `notes.source_sha256` (or `notes.source_artifact.sha256`), or
 * `notes.source_selection.latest_sha256`, which the worker writes when it read
 * an earlier fillable file in place of the current flattened reprint.
 *
 * One that records nothing is attributed to the source archived most recently
 * at or before it was written; `sourceAtOrBefore` returns that source's
 * sha256. It is only called in that case. No match, or no hash to compare,
 * means not served.
 */
export async function extractionMatchesSource(
  canonical: SourcedArtifact,
  documentSha: string | null | undefined,
  sourceAtOrBefore: (createdAt: string) => Promise<string | null>,
): Promise<boolean> {
  if (!documentSha) return false;
  const notes = (canonical.notes ?? {}) as SourceNotes;
  const read = text(notes.source_sha256) ?? text(notes.source_artifact?.sha256);
  if (read) return read === documentSha || text(notes.source_selection?.latest_sha256) === documentSha;
  return (await sourceAtOrBefore(canonical.created_at)) === documentSha;
}
