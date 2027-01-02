import { checkDocument, gatedYearFacts } from "./acceptance-history-data";
import { academicYearStart } from "./acceptance-history";
import { isAcceptancePilotSchool } from "./acceptance-pilot";
import { readC1Totals, type C1HeadlineTotals } from "./c1-headline-totals";
import { gateC1Counts, ipedsAdmissions, type IpedsAdmissions } from "./c1-hub-gate";
import { annualValues, approvedC1, approvedFiling, cdsHistory } from "./cds-history";
import {
  fetchExtract,
  fetchSchoolDocuments,
  fetchSchoolFederalFacts,
  fetchSchoolYearFacts,
} from "./queries";
import { factsForYear, servedFacts, type SchoolYearFacts } from "./school-summary";
import { applySourceChecks } from "./source-checks";
import type { ArtifactNotes, FieldValue, ManifestRow, SchoolFactUnifiedRow } from "./types";

// The admissions counts an annual report may show. The year page and its share
// image both read them here, so a gate, hold or reviewed correction reaches both.

// Same name as the school hub (its newest report), so year pages for years
// that exist under two slugs don't switch between a school's two names.
// The summary only quotes rows for documents the school pages serve.
export async function schoolContext(
  schoolId: string,
  fallbackName: string | null,
): Promise<{ name: string; facts: SchoolYearFacts[]; docs: ManifestRow[]; federalFacts: SchoolFactUnifiedRow[] }> {
  const [schoolDocs, facts, federalFacts] = await Promise.all([
    fetchSchoolDocuments(schoolId),
    fetchSchoolYearFacts(schoolId),
    fetchSchoolFederalFacts(schoolId),
  ]);
  return {
    name: schoolDocs?.[0]?.school_name ?? fallbackName ?? "Unknown school",
    facts: servedFacts(facts ?? [], (schoolDocs ?? []).map((doc) => doc.document_id)),
    docs: schoolDocs ?? [],
    federalFacts: federalFacts ?? [],
  };
}

/** Gate for documents with no projected row (older years). */
export type AnnualGate = { pilot: boolean; ipeds: IpedsAdmissions };

/** Counts the hub shows for this document; undefined when it has no projected row. */
export function projectedC1(
  doc: Pick<ManifestRow, "document_id">,
  facts: SchoolYearFacts | null,
  administrativeUnit: boolean,
): C1HeadlineTotals | undefined {
  if (administrativeUnit) return { applied: null, admitted: null, enrolled: null };
  return facts && facts.document_id === doc.document_id
    ? { applied: facts.applied, admitted: facts.admitted, enrolled: facts.enrolledFirstYear }
    : undefined;
}

/** One report's values and its gated, reviewed and source-checked C1 counts. Null when nothing of it is readable. */
export async function annualReport(
  doc: ManifestRow,
  year: string,
  { gate, gatedC1 }: { gate: AnnualGate; gatedC1?: C1HeadlineTotals },
) {
  const isExtracted = doc.extraction_status === "extracted";
  if (!(isExtracted || approvedFiling(doc)?.annualCells) || !doc.document_id) return null;
  const extract = isExtracted
    ? await fetchExtract(doc.document_id, doc.school_id ?? "")
    : { canonical: null, mergedValues: {} as Record<string, FieldValue>, sourceMismatch: false };
  const { canonical, mergedValues } = extract;
  const sourceMismatch = extract.sourceMismatch === true;
  const notes = canonical?.notes as ArtifactNotes | null;
  const values = annualValues(doc, mergedValues, canonical != null);
  const yearStart = academicYearStart(doc.canonical_year);
  const reading = readC1Totals({
    values,
    schemaVersion: notes?.schema_version ?? null,
    producer: canonical?.producer ?? null,
    yearStart,
    markdown: notes?.markdown ?? null,
  });
  let c1: C1HeadlineTotals = gatedC1 ??
    (reading.totals && yearStart != null
      ? gateC1Counts({ pilot: gate.pilot, yearStart, projection: null, resolver: reading.totals, ipeds: gate.ipeds }).counts
      : null) ??
    { applied: null, admitted: null, enrolled: null };
  if (!sourceMismatch && !gate.ipeds.administrativeUnit)
    c1 = approvedC1(c1, cdsHistory(doc.school_id ?? "", [doc]));
  const checked = await checkDocument(doc.document_id, doc.school_id ?? "", doc.canonical_year ?? year);
  if (checked) c1 = applySourceChecks(c1, checked.decided, !gate.ipeds.administrativeUnit);
  return { canonical, notes, values, sourceMismatch, c1, checked };
}

/** What a year's share image may draw from its first document: the year page's figures, or nothing. */
export async function shareImageReport(schoolId: string, year: string, docs: ManifestRow[]) {
  const doc = docs[0];
  if (!doc) return null;
  const { docs: schoolDocs, facts, federalFacts } = await schoolContext(schoolId, doc.school_name);
  const ipedsId = docs.find((d) => d.ipeds_id)?.ipeds_id ?? null;
  const ipeds = ipedsAdmissions(federalFacts, ipedsId);
  const current = await gatedYearFacts(factsForYear(facts, year).current, schoolDocs, { schoolId, ipedsId, federalFacts });
  const report = await annualReport(doc, year, {
    gate: { pilot: isAcceptancePilotSchool(schoolId), ipeds },
    gatedC1: projectedC1(doc, current, ipeds.administrativeUnit),
  });
  return report && !report.sourceMismatch ? report : null;
}
