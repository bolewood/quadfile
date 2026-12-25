// Offline preview of one filing's reviewed cells (`cells` in
// web/src/data/cds-history.json). Reads a private snapshot file, prints what
// the cells change, and stops on any mismatch. No network, no writes.
//   node --import ./tools/trends/register-ts.mjs tools/trends/preview_reviewed_cells.ts <snapshot.json>
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { approvedFiling, reviewedCells, type HistoryManifest } from "../../web/src/lib/cds-history.ts";
import { mergeFallbackValues, type MergeableArtifact } from "../../web/src/lib/extract-merge.ts";
import { extractionMatchesSource, type SourceRow } from "../../web/src/lib/source-match.ts";
import { buildSchoolTrendRows, type TrendManifestDocument } from "../../web/src/lib/trend-gates.ts";
import type { FieldValue } from "../../web/src/lib/types.ts";

export type Snapshot = {
  /** The cds_manifest row. */
  document: TrendManifestDocument & HistoryManifest;
  /** cds_documents.source_sha256. */
  source_sha256: string | null;
  /** Newest canonical cds_artifacts row, and the newest tier4_llm_fallback row or null. */
  canonical: MergeableArtifact & { created_at: string };
  fallback: MergeableArtifact | null;
  /** Every kind=source row of the document. */
  sources: SourceRow[];
  /** The school_insights row, or null when the school has none. */
  insight: { review_status: string; public_visible: boolean } | null;
};

const text = (values: Record<string, FieldValue>, id: string) =>
  (values[id]?.value_decoded ?? values[id]?.value ?? "").trim() || null;

export async function preview(s: Snapshot) {
  const { document: doc, canonical } = s;
  const filing = approvedFiling(doc);
  if (!filing?.cells) throw new Error("no reviewed cells for this school, document, year, file and public status");
  if (s.source_sha256 !== filing.pdf) throw new Error("the document now holds another file");
  if (doc.extraction_status !== "extracted") throw new Error("the document is not extracted");
  const newestFirst = [...s.sources].sort((a, b) => b.created_at.localeCompare(a.created_at));
  if (!(await extractionMatchesSource(canonical, filing.pdf, async (at) => newestFirst.filter((r) => r.created_at <= at))))
    throw new Error("the extraction read another file");
  if (s.insight === undefined) throw new Error("the snapshot has no insight entry (null when the school has none)");
  if (s.insight?.public_visible) throw new Error("the summary is still public: suppress it first");

  const before = mergeFallbackValues(canonical, s.fallback);
  const cells = Object.entries(filing.cells).map(([id, cell]) => {
    if (text(before, id) !== cell.replaces)
      throw new Error(`${id} holds ${text(before, id)}, reviewed against ${cell.replaces}`);
    return { id, before: cell.replaces, after: String(cell.value), pages: cell.pages };
  });

  const notes = canonical.notes as { schema_version?: string; markdown?: string } | null;
  const trend = (values: Record<string, FieldValue>) => new Map(buildSchoolTrendRows({
    schoolId: doc.school_id as string, documents: [doc], browserByDocument: new Map(),
    extracts: new Map([[doc.document_id as string, {
      values, schemaVersion: notes?.schema_version ?? null, producer: canonical.producer,
      producerVersion: canonical.producer_version, markdown: notes?.markdown ?? null,
    }]]),
    federalFacts: [], ipedsHistory: [], scorecard: null,
  }).rows.map((r) => [r.metric_key as string, { value: r.value_numeric, gate: r.gate_status, reason: r.gate_reason }]));
  const [old, next] = [trend(before), trend(reviewedCells(doc, before))];
  const trends = [...new Set([...old.keys(), ...next.keys()])]
    .filter((key) => JSON.stringify(old.get(key)) !== JSON.stringify(next.get(key)))
    .map((metric) => ({ metric, before: old.get(metric) ?? null, after: next.get(metric) ?? null }));
  return { school_id: doc.school_id, document_id: doc.document_id, year: doc.canonical_year, cells, trends };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await preview(JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 2));
  } catch (error) {
    console.error(`STOP: ${(error as Error).message}`);
    process.exit(1);
  }
}
