import { compareCdsYearDesc, isCanonicalCdsYear } from "./format";
import { isPubliclyListedDocument } from "./public-documents";

/**
 * A school's latest valid report (#709, docs/latest-valid-report.md). Mirror of
 * the SQL view `cds_latest_valid_report` and of tools/common/latest_report.py;
 * tests/fixtures/latest_report_cases.json runs against all three.
 *
 * `docs` are the school's public manifest rows after the alias merge
 * (`mergeAliasDocuments`). `canonical_year` is `coalesce(detected_year,
 * cds_year)`. A report is any listed, dated document: the flags that exclude
 * one are exactly the flags public-documents.ts hides.
 */
export function latestValidReport<
  T extends {
    canonical_year: string | null;
    sub_institutional: string | null;
    data_quality_flag?: string | null;
    extraction_status?: string | null;
    document_id?: string | null;
  },
>(docs: T[]): T | null {
  const extracted = (doc: T) => (doc.extraction_status === "extracted" ? 0 : 1);
  const valid = docs.filter((doc) => isPubliclyListedDocument(doc) && isCanonicalCdsYear(doc.canonical_year));
  valid.sort(
    (a, b) =>
      compareCdsYearDesc(a.canonical_year, b.canonical_year) ||
      // Within a year, the whole institution's filing wins over a sub-institution's.
      Number(a.sub_institutional != null) - Number(b.sub_institutional != null) ||
      extracted(a) - extracted(b) ||
      (a.document_id ?? "").localeCompare(b.document_id ?? ""),
  );
  return valid[0] ?? null;
}
