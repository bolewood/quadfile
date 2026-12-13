/** Quality flags omitted from public school, year, and manifest listings.

Only no flag or low_coverage is listed (PUBLIC_LISTED_QUALITY_FLAGS), the same
rule latest-report.ts applies. Hidden rows stay in cds_documents / PostgREST
for transparency. To hide a row from the public API as well, set removed_at
from main after merge (not from a feature branch):

  update cds_documents
     set removed_at = now()
   where id = '<document_id>'
     and data_quality_flag = 'blank_template';
*/
// Documents with these participation_status values are excluded from every
// public-facing manifest query. 'withdrawn' = takedown per ADR 0008.
// 'verified_absent' = school is publicly known not to publish CDS.
// Flagged rows are hidden separately via excludeHiddenQualityDocuments
// (school, year, and manifest listings). To hide a row from PostgREST as
// well, set removed_at from main after merge — see the note above.
// Consumers who need the full manifest (audit, transparency log reconciliation)
// can query cds_documents directly via PostgREST.
export const PUBLIC_EXCLUDED_STATUSES = ["withdrawn", "verified_absent"];

/** False for a takedown (ADR 0008), a verified-absent row, or a removed row. */
export function isPublicParticipation(doc: {
  participation_status?: string | null;
  removed_at?: string | null;
}): boolean {
  return !PUBLIC_EXCLUDED_STATUSES.includes(doc.participation_status ?? "") && doc.removed_at == null;
}

// The flags a listed document may carry. Any other flag hides it, so a flag
// added later stays hidden until it is named here.
export const PUBLIC_LISTED_QUALITY_FLAGS = ["low_coverage"] as const;

export function isPubliclyListedDocument(doc: {
  data_quality_flag?: string | null;
}): boolean {
  const flag = doc.data_quality_flag ?? "";
  return !flag || (PUBLIC_LISTED_QUALITY_FLAGS as readonly string[]).includes(flag);
}

export function excludeHiddenQualityDocuments<
  T extends { data_quality_flag?: string | null },
>(docs: T[]): T[] {
  return docs.filter(isPubliclyListedDocument);
}
