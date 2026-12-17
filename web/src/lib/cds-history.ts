import published from "@/data/cds-history.json";
import type { FieldValue, ManifestRow } from "./types";

type Count = {
  value: number | string | null;
  status: string;
  inputs?: { label: string; value: number }[];
};
type Filing = {
  annualSections?: boolean;
  subsections?: (number | null)[];
  artifact: string;
  year: string;
  pdf: string;
  edition: string;
  topics: {
    topic: string;
    fields: Record<string, Count | undefined>;
    share: number | null;
    period: string | null;
    pages: number[];
    path: string | null;
    reason: string | null;
  }[];
};

// The public manifest controls visibility. Re-review a replacement before
// attaching the previous observations to a different document or correction.
const schools: Record<string, Record<string, Filing>> = published;
export function cdsHistory(school: string, documents: ManifestRow[]) {
  const filings = schools[school];
  if (!filings) return [];
  return documents.flatMap(doc => {
    const id = doc.document_id;
    const filing = id && filings[id];
    if (!id || !filing || doc.school_id !== school || doc.removed_at ||
        doc.participation_status !== "published" || doc.data_quality_flag ||
        doc.latest_canonical_artifact_id !== filing.artifact ||
        doc.canonical_year !== filing.year) return [];
    const source = {
      institution: doc.school_name,
      edition: filing.year,
      source_url: doc.source_url,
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
    pdfHash: r.source.source_sha256,
    editionHash: r.editionHash,
  }));
}

// Only use section rows cleared for annual publication. Never carry a displaced
// legacy cell into a blank band or treat subsections as sections.
export function annualSectionValues(
  doc: ManifestRow, artifact: string | undefined, values: Record<string, FieldValue>,
) {
  const school = doc.school_id;
  if (!school || !doc.document_id || !artifact || artifact !== doc.latest_canonical_artifact_id) return values;
  const filing = schools[school]?.[doc.document_id];
  if (!filing?.annualSections) return values;
  const row = cdsHistory(school, [doc]).find(r => r.topic === "I3");
  if (!row) return values;

  const result = { ...values };
  const bands = ["2-9", "10-19", "20-29", "30-39", "40-49", "50-99", "100+", "total"];
  bands.forEach((band, i) => {
    const cell = row.fields[band];
    const id = "I." + (301 + i);
    if (typeof cell?.value === "number") {
      result[id] = { value: String(cell.value), source: cell.status === "Calculated" ? "calculated" : "reported" };
    } else {
      delete result[id];
    }
    if (filing.subsections) {
      const sub = "I." + (309 + i);
      if (filing.subsections[i] == null) delete result[sub];
      else result[sub] = { value: String(filing.subsections[i]), source: "reported" };
    }
  });
  return result;
}
