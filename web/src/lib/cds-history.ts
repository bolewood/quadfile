import raw from "../data/cds-history.json";
import { comparable, reportedFall, sharesFall, standsApart } from "./annual-links";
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
  admissions2023?: boolean;
  annualCells?: Record<string, string | null>;
  subsections?: (number | null)[];
  // Single answers checked against the original's pages. They are not a history
  // topic and claim no edition pointer. `replaces` is the extracted text at
  // review time (null: no cell), kept as the correction record.
  // The browser projection (2024-25 on) does not read these: extend approved.py
  // before adding cells to a filing it covers.
  cells?: Record<string, { value: number; status: "Reported"; pages: number[]; replaces: string | null }>;
  schema?: string;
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
    note?: string;
    withhold?: string[];
  }[];
};

// The public manifest controls visibility. Re-review a replacement before
// attaching the previous observations to a different document or correction.
const schools = raw as unknown as Record<string, Record<string, Filing>>;
export type HistoryManifest = Pick<ManifestRow, "document_id" | "school_id" | "removed_at" |
  "participation_status" | "data_quality_flag" | "canonical_year" |
  "source_storage_path" | "source_url" | "school_name">;

// The archive key ends in the digest of the original and its file extension.
// Reprocessing unchanged bytes cannot invalidate an editorial decision.
export function approvedFiling(doc: HistoryManifest) {
  const filing = doc.school_id && doc.document_id && schools[doc.school_id]?.[doc.document_id];
  const filename = doc.source_storage_path?.split("/").pop();
  if (filing && doc.participation_status === "published" && !doc.removed_at &&
      isPubliclyListedDocument(doc) && doc.canonical_year === filing.year &&
      filename?.match(/^([a-f0-9]{64})[.](?:pdf|xlsx?|html|docx)$/)?.[1] === filing.pdf)
    return filing;
}

export function cdsHistory(school: string, documents: HistoryManifest[]) {
  return documents.flatMap(doc => {
    const id = doc.document_id;
    const filing = approvedFiling(doc);
    if (!id || doc.school_id !== school || !filing) return [];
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
    counts: Object.fromEntries(Object.entries(r.fields).filter(([key, f]) => !key.startsWith("annual_") && typeof f?.value === "number")
      .map(([key, f]) => [key, { value: f!.value, basis: f!.status, inputs: f!.inputs }])),
    policy: r.fields.policy?.value,
    reason: r.reason,
    note: r.note,
    document: r.id,
    pages: r.pages,
    source: r.source.source_url,
    locations: r.locations,
    sourceHash: r.source.source_sha256,
    pdfHash: r.locations ? undefined : r.source.source_sha256,
    editionHash: r.editionHash,
  }));
}

// Single reviewed answers only. The trend builder applies these before its
// gates, so a cell the extraction missed still has to pass them.
export function reviewedCells(doc: HistoryManifest, values: Record<string, FieldValue>) {
  const cells = approvedFiling(doc)?.cells;
  if (!cells) return values;
  return { ...values, ...Object.fromEntries(Object.entries(cells).map(([id, cell]) => [id, {
    value: String(cell.value), value_type: "Number", verification: "approved_history", source: "reported",
  }])) };
}

// A null mapping removes a misplaced legacy count. Keep other cells intact.
// `served` is false when no extraction of the current file is shown (pending, or
// #712: it read another file). Single reviewed cells then stay out, as in trends.
export function annualValues(doc: ManifestRow, values: Record<string, FieldValue>, served = true) {
  const filing = approvedFiling(doc);
  if (!filing?.annualCells && !filing?.admissions2023 && !filing?.subsections && !filing?.cells) return values;
  const rows = filing.topics;
  const result: Record<string, FieldValue> = { ...(served ? reviewedCells(doc, values) : values) };
  function assign(id: string, cell?: Count) {
    if (typeof cell?.value === "number" || cell?.value === "Yes" || cell?.value === "No") {
      result[id] = { value: String(cell.value), value_type: typeof cell.value === "number" ? "Number" : "YN",
        verification: "approved_history",
        source: cell.status === "Calculated" ? "calculated" : "reported" };
    } else {
      delete result[id];
    }
  }

  for (const [id, ref] of Object.entries(filing.annualCells ?? {})) {
    if (ref === null) {
      delete result[id];
      continue;
    }
    const [topic, key] = ref.split(".");
    const cell = rows.find(r => r.topic === topic)?.fields[key];
    if (cell) assign(id, cell);
  }
  if (filing.admissions2023) {
    for (const [id, field] of Object.entries(result)) {
      if (/^C\.(1\d{2}|21\d{2})$/.test(id)) result[id] = { ...field, labelSchema: "2024-25" };
    }
  }
  filing.subsections?.forEach((value, i) =>
    assign("I." + (309 + i), { value, status: "Reported" }));
  return result;
}

// Keep the existing trend gates, periods and provenance. Only replace the
// numeric projection when the approved observation covers that very filing.
// A C1 review also has to describe the row's own fall, and no other report's:
// otherwise the row is dropped, or left alone when the review names no fall.
export function approvedTrends(trends: import("./trend-years").SchoolTrendYearRow[], history: ReturnType<typeof cdsHistory>) {
  if (!history.length) return trends;
  type Row = (typeof trends)[number];
  const suppressed = (row: Row): Row => ({ ...row, gate_status: "suppressed", gate_reason: "conflicting_source", value_numeric: null });
  return trends.map(row => {
    if (row.source !== "cds" || row.gate_status !== "passed") return row;
    const topic = row.metric_key.startsWith("ed_") ? "C21" : "C1";
    const point = history.find(r => r.topic === topic && r.school === row.school_id &&
      r.id === row.source_document_id && r.source.edition === row.academic_year &&
      Number(r.source.edition.slice(0, 4)) === row.year_start);
    if (!point) return row;
    if (point.withhold?.includes(row.metric_key)) return suppressed(row);
    const reviewed = (key: string) => {
      const value = point.fields[key === "applicants" ? "applied" : key]?.value;
      return typeof value === "number" ? value : null;
    };
    if (topic === "C21") {
      const value = reviewed(row.metric_key.replace(/^ed_/, ""));
      return value == null ? row : { ...row, value_numeric: value };
    }
    const pair = { admit_rate: ["admitted", "applicants"], enrolled_share: ["enrolled", "admitted"] }[row.metric_key as string];
    if (!pair && !["applicants", "admitted", "enrolled"].includes(row.metric_key)) return row;
    const fall = reportedFall(point.period);
    if (fall != null && (fall !== row.year_start || sharesFall(point, fall, history))) return suppressed(row);
    if (!pair) {
      const value = reviewed(row.metric_key);
      return fall == null || value == null ? row : { ...row, value_numeric: value };
    }
    // A rate needs both counts on the page's own evidence: reviewed, passed by
    // the gate and not held. Yield outlives a dispute that names other measures.
    const stands = fall != null && (row.metric_key === "admit_rate" ? comparable : standsApart)(point);
    const stored = pair.map(key => trends.find(r => r.metric_key === key && r.source === "cds" && r.gate_status === "passed" &&
      r.source_document_id === row.source_document_id && r.year_start === row.year_start)?.value_numeric);
    if (!stands || stored.some(v => v == null) || pair.some(key => point.withhold?.includes(key))) return suppressed(row);
    const [top, bottom] = pair.map(reviewed);
    if (top != null && bottom != null)
      return bottom > 0 && top >= 0 && top <= bottom ? { ...row, value_numeric: top / bottom } : suppressed(row);
    // Half a reviewed pair: the stored rate stands only while neither count moved.
    return [top, bottom].every((v, i) => v == null || v === stored[i]) ? row : suppressed(row);
  });
}

// A legacy extraction is unnecessary for a reviewed original. Reuse its
// approved C21 pair on the year summary and the dedicated history page.
export function approvedEd(history: ReturnType<typeof cdsHistory>, document: string, year: string) {
  const point = history.find(r => r.id === document && r.source.edition === year && r.topic === "C21");
  // A reviewed hold must also clear any older year-based summary.
  if (point?.withhold?.some(k => k === "ed_applicants" || k === "ed_admitted")) return null;
  const applied = point?.fields.applied?.value;
  const admitted = point?.fields.admitted?.value;
  return typeof applied === "number" && typeof admitted === "number" && point?.share != null
    ? { applied, admitted, rate: point.share } : undefined;
}

// Strategy rows can outlive a source decision in a server cache. Clear both
// operands before deriving any rates, class shares, multipliers or seat counts.
export function reviewedStrategy<T extends {
  documentId: string;
  cdsYear: string;
  edApplicants: number | null;
  edAdmitted: number | null;
}>(row: T, history: ReturnType<typeof cdsHistory>) {
  return approvedEd(history, row.documentId, row.cdsYear) === null
    ? { ...row, edApplicants: null, edAdmitted: null }
    : row;
}

// Keep gate omissions. An approved correction may narrow a disclosure, never
// restore a count that a publication check withheld.
export function approvedC1(counts: import("./c1-headline-totals").C1HeadlineTotals, history: ReturnType<typeof cdsHistory>) {
  const point = history.find(r => r.topic === "C1");
  if (!point) return counts;
  const result = { ...counts };
  for (const key of ["applied", "admitted", "enrolled"] as const) {
    const value = point.fields[key]?.value;
    if (result[key] != null && typeof value === "number") result[key] = value;
  }
  if (point.withhold?.includes("applicants")) result.applied = null;
  if (point.withhold?.includes("admitted")) result.admitted = null;
  if (point.withhold?.includes("enrolled")) result.enrolled = null;
  return result;
}

// An annual table can reconstruct a deleted total from an incomplete breakdown.
export function annualHolds(filing: Filing | undefined, held?: import("./source-check-cells").Withheld) {
  if (!filing?.topics.some(t => t.topic === "C1" && t.withhold?.length)) return held;
  const cells = new Map(held?.cells);
  for (const [key, ref] of Object.entries(filing?.annualCells ?? {})) {
    if (ref === null && /^C\.1\d\d$/.test(key) && !cells.has(key)) cells.set(key, "source_check_stored_wrong");
  }
  return cells.size ? { stages: held?.stages ?? new Map(), cells } : held;
}
