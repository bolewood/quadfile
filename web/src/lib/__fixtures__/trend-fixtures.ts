// Real-shaped inputs for the PRD 041 trend builder tests (trend-gates.test.ts,
// trend-years.test.ts). Test-only; nothing in the app imports this.
import type { BrowserCounts, HistoryExtract } from "../acceptance-history";
import type { IpedsHistoryFact, SchoolTrendInput, TrendManifestDocument } from "../trend-gates";
import type { FieldValue } from "../types";

export function vals(entries: Record<string, number | string>): Record<string, FieldValue> {
  return Object.fromEntries(Object.entries(entries).map(([id, value]) => [id, { value: String(value) }]));
}

export function doc(schoolId: string, year: string, overrides: Partial<TrendManifestDocument> = {}): TrendManifestDocument {
  return {
    document_id: `${schoolId}-${year}`,
    school_id: schoolId,
    ipeds_id: "100001",
    canonical_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: `${schoolId}/${year}/cds.pdf`,
    source_format: "pdf_flat",
    participation_status: "published",
    removed_at: null,
    ...overrides,
  };
}

/** C1 counts in the 2025-26 numbering, with the totals and the rows by sex that add up to them. */
export function c1Values2526(applied: number, admitted: number, enrolled: number | null): Record<string, number> {
  const half = (n: number) => Math.floor(n / 2);
  const out: Record<string, number> = {
    "C.101": half(applied), "C.102": applied - half(applied), "C.103": 0, "C.116": applied,
    "C.104": half(admitted), "C.105": admitted - half(admitted), "C.106": 0, "C.117": admitted,
  };
  if (enrolled != null) {
    Object.assign(out, { "C.107": half(enrolled), "C.108": enrolled - half(enrolled), "C.109": 0, "C.118": enrolled });
  }
  return out;
}

/** A 2025-26-template extract (the numbering every year from 2025-26 uses, and Tier 4 legacy extracts). */
export function extract2526(
  c1: [number, number, number | null] | null,
  extra: Record<string, number | string> = {},
): HistoryExtract {
  return {
    values: vals({ ...(c1 ? c1Values2526(...c1) : {}), ...extra }),
    schemaVersion: "2025-26",
    producer: "tier4_docling",
    markdown: null,
  };
}

/** A 2024-25-template extract: B.2201 holds the retention rate, C1 totals are C.117–C.119. */
export function extract2425(extra: Record<string, number | string>): HistoryExtract {
  return { values: vals(extra), schemaVersion: "2024-25", producer: "tier2_acroform", markdown: null };
}

export function ipedsFact(
  field_key: string,
  data_year: number,
  value_numeric: number | null,
  overrides: Partial<IpedsHistoryFact> = {},
): IpedsHistoryFact {
  return {
    field_key,
    data_year,
    collection_year: `${data_year}-${String((data_year + 1) % 100).padStart(2, "0")}`,
    value_numeric,
    release_type: "final",
    quality_flag: "reported",
    created_at: "2026-06-01T00:00:00Z",
    ...overrides,
  };
}

export type FederalFact = SchoolTrendInput["federalFacts"][number];

/** Current IPEDS admissions facts as school_facts_unified returns them to the hub. */
export function federalAdmissions(year: number, applied: number, admitted: number, extra: FederalFact[] = []): FederalFact[] {
  return [
    { field_key: "applicants_total", value_numeric: applied, value_label: null, data_year: year },
    { field_key: "admissions_total", value_numeric: admitted, value_label: null, data_year: year },
    { field_key: "open_admissions_policy", value_numeric: null, value_label: "No", data_year: year },
    ...extra,
  ];
}

/** A school input with nothing in it; tests fill what they need. */
export function schoolInput(schoolId: string, overrides: Partial<SchoolTrendInput> = {}): SchoolTrendInput {
  return {
    schoolId,
    documents: [],
    extracts: new Map(),
    browserByDocument: new Map<string, BrowserCounts>(),
    federalFacts: [],
    ipedsHistory: [],
    scorecard: null,
    ...overrides,
  };
}
