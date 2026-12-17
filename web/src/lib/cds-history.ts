import { storageUrl } from "./format";
import { isPubliclyListedDocument } from "./public-documents";
import type { FieldValue, ManifestRow } from "./types";

type Count = {
  value: number | string | null;
  status: string;
  inputs?: { label: string; value: number }[];
};
type Filing = {
  archived?: boolean;
  annualSections?: boolean;
  admissions2023?: boolean;
  annualCells?: Record<string, string | null>;
  subsections?: (number | null)[];
  artifact: string | null;
  year: string;
  pdf: string;
  edition: string;
  topics: {
    topic: string;
    fields: Record<string, Count | undefined>;
    share: number | null;
    period: string | null;
    pages: number[];
    locations?: string[];
    path: string | null;
    reason: string | null;
  }[];
};

// The public manifest controls visibility. Re-review a replacement before
// attaching the previous observations to a different document or correction.
// Keep the large generated dataset out of TypeScript's inferred types.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const schools: Record<string, Record<string, Filing>> = require("../data/cds-history.json");
export function cdsHistory(school: string, documents: ManifestRow[]) {
  const filings = schools[school];
  if (!filings) return [];
  return documents.flatMap(doc => {
    const id = doc.document_id;
    const filing = id && filings[id];
    if (!id || !filing || doc.school_id !== school || doc.removed_at ||
        doc.participation_status !== "published" || !isPubliclyListedDocument(doc) ||
        doc.latest_canonical_artifact_id !== filing.artifact ||
        (filing.artifact === null && !doc.source_storage_path?.includes(filing.pdf)) ||
        doc.canonical_year !== filing.year) return [];
    const source = {
      institution: doc.school_name,
      edition: filing.year,
      source_url: filing.archived ? storageUrl(doc.source_storage_path) : doc.source_url,
      source_sha256: filing.pdf,
    };
    return filing.topics.map(row => ({ ...row, school, id, source, editionHash: filing.edition }));
  });
}

export function historyFacts(rows: ReturnType<typeof cdsHistory>) {
  return rows.map(r => ({
    report: r.source.edition,
    topic: r.topic,
    period: r.period,
    share: r.share,
    counts: Object.fromEntries(Object.entries(r.fields).filter(([, f]) => typeof f?.value === "number")
      .map(([key, f]) => [key, { value: f!.value, basis: f!.status, inputs: f!.inputs }])),
    policy: r.fields.policy?.value,
    reason: r.reason,
    document: r.id,
    pages: r.pages,
    source: r.source.source_url,
    locations: r.locations,
    sourceHash: r.source.source_sha256,
    pdfHash: r.locations ? undefined : r.source.source_sha256,
    editionHash: r.editionHash,
  }));
}

// Apply only approved cells for this artifact. A null mapping removes a
// misplaced legacy count. Unmapped fields retain their usual publication rules.
export function annualValues(
  doc: ManifestRow, artifact: string | undefined, values: Record<string, FieldValue>,
) {
  const school = doc.school_id;
  if (!school || !doc.document_id || !artifact || artifact !== doc.latest_canonical_artifact_id) return values;
  const filing = schools[school]?.[doc.document_id];
  if (!filing?.annualSections && !filing?.annualCells && !filing?.admissions2023) return values;
  const rows = cdsHistory(school, [doc]);
  if (!rows.length) return values;

  const result = { ...values };
  function assign(id: string, cell?: Count) {
    if (typeof cell?.value === "number") {
      result[id] = { value: String(cell.value), value_type: "Number", verification: "approved_history",
        source: cell.status === "Calculated" ? "calculated" : "reported" };
    } else {
      delete result[id];
    }
  }

  const admissions = rows.find(r => r.topic === "C1");
  for (const [id, key] of Object.entries(filing.annualCells ?? {})) {
    const topic = id.startsWith("C.21") ? "C21" : id.startsWith("C.20") ? "C2" : "C1";
    assign(id, key ? rows.find(r => r.topic === topic)?.fields[key] : undefined);
  }
  // The 2023-24 C1 and C21 cells use the 2024-25 numbering and labels.
  if (filing.admissions2023) {
    ["applied", "admitted", "enrolled"].forEach((key, i) => {
      const cell = admissions?.fields[key];
      if (typeof cell?.value === "number") assign("C." + (117 + i), cell);
    });
    for (const [id, field] of Object.entries(result)) {
      if (/^C\.(1\d{2}|21\d{2})$/.test(id)) result[id] = { ...field, labelSchema: "2024-25" };
    }
  }
  const row = rows.find(r => r.topic === "I3");
  if (!filing.annualSections || !row) return result;
  const bands = ["2-9", "10-19", "20-29", "30-39", "40-49", "50-99", "100+", "total"];
  bands.forEach((band, i) => {
    assign("I." + (301 + i), row.fields[band]);
    if (filing.subsections) {
      const sub = "I." + (309 + i);
      if (filing.subsections[i] == null) delete result[sub];
      else result[sub] = { value: String(filing.subsections[i]), source: "reported" };
    }
  });
  return result;
}

// Keep the existing trend gates, periods and provenance. Only replace the
// numeric projection when the approved observation covers that very filing.
export function approvedTrends(trends: import("./trend-years").SchoolTrendYearRow[], history: ReturnType<typeof cdsHistory>) {
  if (!history.length) return trends;
  return trends.map(row => {
    if (row.source !== "cds" || row.gate_status !== "passed") return row;
    const topic = row.metric_key.startsWith("ed_") ? "C21" : "C1";
    const point = history.find(r => r.topic === topic && r.school === row.school_id &&
      r.id === row.source_document_id && r.source.edition === row.academic_year &&
      Number(r.source.edition.slice(0, 4)) === row.year_start);
    if (!point) return row;
    const key = row.metric_key.replace(/^ed_/, "");
    const value = key === "admit_rate" ? point.share :
      point.fields[key === "applicants" ? "applied" : key]?.value;
    return typeof value === "number" ? { ...row, value_numeric: value } : row;
  });
}

// A legacy extraction is unnecessary for a reviewed original. Reuse its
// approved C21 pair on the year summary and the dedicated history page.
export function approvedEd(history: ReturnType<typeof cdsHistory>, document: string, year: string) {
  const point = history.find(r => r.id === document && r.source.edition === year && r.topic === "C21");
  const applied = point?.fields.applied?.value;
  const admitted = point?.fields.admitted?.value;
  return typeof applied === "number" && typeof admitted === "number" && point?.share != null
    ? { applied, admitted, rate: point.share } : null;
}
