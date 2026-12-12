/** Quality flags omitted from public school, year, and manifest listings.

blank_template and wrong_file rows stay in cds_documents / PostgREST for
transparency. low_coverage rows stay listed and count as reports: these two
flags are also the only ones latest-report.ts excludes.
To hide a row from the public API as well, set removed_at from main
after merge (not from a feature branch):

  update cds_documents
     set removed_at = now()
   where id = '<document_id>'
     and data_quality_flag = 'blank_template';
*/
// Documents with these participation_status values are excluded from every
// public-facing manifest query. 'withdrawn' = takedown per ADR 0008.
// 'verified_absent' = school is publicly known not to publish CDS.
// blank_template and wrong_file rows are hidden separately via excludeHiddenQualityDocuments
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

export const PUBLIC_HIDDEN_QUALITY_FLAGS = ["blank_template", "wrong_file"] as const;

export type PublicQualityFlag = (typeof PUBLIC_HIDDEN_QUALITY_FLAGS)[number];

export function isPubliclyListedDocument(doc: {
  data_quality_flag?: string | null;
}): boolean {
  const flag = doc.data_quality_flag ?? "";
  return !(PUBLIC_HIDDEN_QUALITY_FLAGS as readonly string[]).includes(flag);
}

export function excludeHiddenQualityDocuments<
  T extends { data_quality_flag?: string | null },
>(docs: T[]): T[] {
  return docs.filter(isPubliclyListedDocument);
}
