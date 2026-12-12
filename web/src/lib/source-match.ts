// The one rule for whether an extraction may be served (#712): it was made
// from the source file the document holds now (cds_documents.source_sha256).
// The Python copy is tools/browser_backend/source_match.py; the SQL copy is in
// the cds_selected_extraction_result view. All three run the cases in
// tools/browser_backend/fixtures/source_match_cases.json.
//
// Pure (no Supabase, React or Next imports) so tools/trends/ can import it.

/** Artifact columns the rule reads. ArtifactRow satisfies it. */
export type SourcedArtifact = { notes?: unknown; created_at: string };

/** A source artifact, newest first as the readers query them. */
export type SourceRow = { sha256?: string | null; created_at: string };

/** Readers fetch this many source rows; more ties than this fail closed. */
export const SOURCE_TIE_LIMIT = 50;

/** The narrow select for judging canonicals without their values. */
export const CANONICAL_MATCH_SELECT =
  "id,document_id,created_at,source_sha:notes->>source_sha256," +
  "source_artifact_sha:notes->source_artifact->>sha256,source_selection:notes->source_selection";

type Selection = {
  reason?: unknown;
  needs_review?: unknown;
  chosen_sha256?: unknown;
  latest_sha256?: unknown;
} | null;

type SourceNotes = {
  source_sha256?: unknown;
  source_artifact?: { sha256?: unknown } | null;
  source_selection?: Selection;
};

const text = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

/** A CANONICAL_MATCH_SELECT row in the shape the rule reads. */
export function fromMatchRow<T extends Record<string, unknown>>(row: T): T & SourcedArtifact {
  if (row.notes) return row as T & SourcedArtifact;
  return {
    ...row,
    notes: {
      source_sha256: row.source_sha,
      source_artifact: { sha256: row.source_artifact_sha },
      source_selection: row.source_selection,
    },
  } as unknown as T & SourcedArtifact;
}

/**
 * The hash of the newest rows in `rows` (newest first, all at or before the
 * canonical). Null when those tied at the newest timestamp name more than one
 * file: an id order would pick one, but proves nothing. Timestamps are compared
 * as the strings the database returned, which keeps microseconds.
 */
function newestSha(rows: SourceRow[]): string | null {
  if (rows.length === 0) return null;
  const tied = rows.filter((row) => row.created_at === rows[0].created_at);
  if (tied.length >= SOURCE_TIE_LIMIT) return null;
  const shas = new Set(tied.map((row) => text(row.sha256)));
  return shas.size === 1 ? [...shas][0] : null;
}

/**
 * True when `canonical` read the document's current file.
 *
 * An artifact that records what it read (`notes.source_sha256` or
 * `notes.source_artifact.sha256`; the two must agree) is judged on that record.
 * One other hash counts: the worker's verified equivalence, where it read an
 * earlier fillable file because the current flattened reprint holds the same
 * values (`flattened_reprint_same_data`, not marked for review, naming both
 * files).
 *
 * One that records nothing is attributed to the source archived most recently
 * at or before it was written; `sourcesAtOrBefore` returns those rows newest
 * first (at most SOURCE_TIE_LIMIT). No match, or no hash to compare, means not
 * served.
 */
export async function extractionMatchesSource(
  canonical: SourcedArtifact,
  documentSha: string | null | undefined,
  sourcesAtOrBefore: (createdAt: string) => Promise<SourceRow[]>,
): Promise<boolean> {
  if (!documentSha) return false;
  const notes = (canonical.notes ?? {}) as SourceNotes;
  const own = text(notes.source_sha256);
  const nested = text(notes.source_artifact?.sha256);
  if (own && nested && own !== nested) return false;
  const read = own ?? nested;
  if (!read) return newestSha(await sourcesAtOrBefore(canonical.created_at)) === documentSha;
  if (read === documentSha) return true;
  const selection = notes.source_selection;
  return (
    selection?.reason === "flattened_reprint_same_data" &&
    selection.needs_review === false &&
    selection.chosen_sha256 === read &&
    selection.latest_sha256 === documentSha
  );
}
