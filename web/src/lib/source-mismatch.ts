// #712: which documents hold extractions, none of which read the current file.
// Their stored rows (school_browser_rows, cds_fields, the merit view, trend
// rows) must not be shown. The rule itself is source-match.ts.
import {
  CANONICAL_MATCH_SELECT,
  extractionMatchesSource,
  fromMatchRow,
  newestSources,
  type SourceRow,
} from "./source-match";

const PAGE = 500;
const IDS_PER_REQUEST = 100;

type MatchRow = Record<string, unknown> & { id: string; document_id: string; created_at: string };

// The caller passes its own Supabase client: the site's and the friendly API's
// differ, and importing either here would build it in every importer.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type SourceClient = { from(table: string): any };

function check(error: { message: string } | null, context: string) {
  if (error) throw new Error(`${context}: ${error.message}`);
}

export async function sourcesAtOrBefore(client: SourceClient, documentId: string, createdAt: string): Promise<SourceRow[]> {
  return newestSources(async (from, to) => {
    const { data, error } = await client
      .from("cds_artifacts")
      .select("sha256,created_at")
      .eq("document_id", documentId)
      .eq("kind", "source")
      .lte("created_at", createdAt)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to);
    check(error, "Failed to fetch source artifacts");
    return (data as SourceRow[] | null) ?? [];
  });
}

function recordsNoHash(notes: unknown): boolean {
  const n = (notes ?? {}) as { source_sha256?: unknown; source_artifact?: { sha256?: unknown } | null };
  return !n.source_sha256 && !n.source_artifact?.sha256;
}

/** Every source row of these documents, newest first. */
async function sourceRows(client: SourceClient, documentIds: string[]): Promise<Map<string, SourceRow[]>> {
  const out = new Map<string, SourceRow[]>();
  for (let from = 0; documentIds.length > 0; from += PAGE) {
    const { data, error } = await client
      .from("cds_artifacts")
      .select("document_id,sha256,created_at")
      .in("document_id", documentIds)
      .eq("kind", "source")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + PAGE - 1);
    check(error, "Failed to fetch source artifacts");
    const rows = (data as (SourceRow & { document_id: string })[] | null) ?? [];
    for (const row of rows) out.set(row.document_id, [...(out.get(row.document_id) ?? []), row]);
    if (rows.length < PAGE) break;
  }
  return out;
}

/**
 * The ids among `documentIds` whose canonicals all read another file. A
 * document with no canonical is not listed: it has no extraction to judge.
 * Throws when a read fails, so a caller never shows rows it could not check.
 */
export async function mismatchedDocumentIds(
  client: SourceClient,
  documentIds: readonly (string | null | undefined)[],
): Promise<Set<string>> {
  const ids = Array.from(new Set(documentIds.filter((id): id is string => Boolean(id))));
  const mismatched = new Set<string>();
  for (let start = 0; start < ids.length; start += IDS_PER_REQUEST) {
    const batch = ids.slice(start, start + IDS_PER_REQUEST);
    const byDocument = new Map<string, MatchRow[]>();
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await client
        .from("cds_artifacts")
        .select(CANONICAL_MATCH_SELECT)
        .in("document_id", batch)
        .eq("kind", "canonical")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + PAGE - 1);
      check(error, "Failed to fetch canonical source hashes");
      const rows = (data as MatchRow[] | null) ?? [];
      for (const row of rows) byDocument.set(row.document_id, [...(byDocument.get(row.document_id) ?? []), row]);
      if (rows.length < PAGE) break;
    }
    if (byDocument.size === 0) continue;
    const { data, error } = await client.from("cds_documents").select("id,source_sha256").in("id", [...byDocument.keys()]);
    check(error, "Failed to fetch document source hashes");
    const held = new Map(
      ((data as { id: string; source_sha256: string | null }[] | null) ?? []).map((d) => [d.id, d.source_sha256]),
    );
    // Documents with a canonical that records no hash are attributed by date;
    // their source rows are read once for the batch.
    const unrecorded = [...byDocument]
      .filter(([, rows]) => rows.some((row) => recordsNoHash(fromMatchRow(row).notes)))
      .map(([documentId]) => documentId);
    const sources = await sourceRows(client, unrecorded);
    for (const [documentId, canonicals] of byDocument) {
      let matches = false;
      for (const row of canonicals) {
        // Timestamps compare as the strings the database returned, which keeps microseconds.
        matches = await extractionMatchesSource(fromMatchRow(row), held.get(documentId), async (at) =>
          (sources.get(documentId) ?? []).filter((source) => source.created_at <= at),
        );
        if (matches) break;
      }
      if (!matches) mismatched.add(documentId);
    }
  }
  return mismatched;
}

/** `rows` without those of a mismatched document, named by `key`. */
export async function withoutMismatched<T>(
  client: SourceClient,
  rows: T[],
  key: keyof T & string = "document_id" as keyof T & string,
): Promise<T[]> {
  const idOf = (row: T) => (row[key] == null ? null : String(row[key]));
  const mismatched = await mismatchedDocumentIds(client, rows.map(idOf));
  return mismatched.size === 0 ? rows : rows.filter((row) => !mismatched.has(idOf(row) as string));
}
