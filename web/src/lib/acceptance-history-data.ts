import { approvedC1, approvedEd, cdsHistory } from "./cds-history";
import { mapWithConcurrency } from "./map-with-concurrency";
import { overlayServeClassesFromEnv, overlayServeKey } from "./overlay-serving";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import type { MetadataRoute } from "next";
import {
  SCHOOL_DATA_REVALIDATE_SECONDS,
  SCHOOL_DATA_TAG,
  schoolCacheTag,
} from "./school-cache-tags";
import { fetchExtract, fetchSchoolDocuments, fetchSchoolYearFactsUnchecked, fetchSourceSha256 } from "./queries";
import { inExtractBatch } from "./extract-batch";
import { applySourceChecks, decideSourceChecks, type CheckedMetric } from "./source-checks";
import { withheldC1Cells, type Withheld, type WithheldReason } from "./source-check-cells";
import sourceCheckRecords from "../data/source-checks.json";
import type { SchoolYearFacts } from "./school-summary";
import type { C1HeadlineTotals } from "./c1-headline-totals";
import { gateC1Counts, ipedsAdmissions, type GateReason } from "./c1-hub-gate";
import {
  academicYearStart,
  buildAcceptanceHistory,
  isHistoryCandidate,
  c1GateInputs,
  type AcceptanceHistory,
  type BrowserCounts,
  type HistoryExtract,
} from "./acceptance-history";
import {
  ACCEPTANCE_PILOT_INDEXABLE,
  ACCEPTANCE_PILOT_SCHOOLS,
  acceptancePageDecision,
  acceptanceSitemapEntries,
  isAcceptancePilotSchool,
} from "./acceptance-pilot";
import {
  EARLY_DECISION_INDEXABLE,
  earlyDecisionPageDecision,
  earlyDecisionSitemapEntries,
} from "./early-decision-pilot";
import {
  GPA_INDEXABLE,
  GPA_SCHOOLS,
  gpaPageDecision,
  gpaSitemapEntries,
  isGpaSchool,
} from "./gpa-pilot";
import { buildGpaHistory, type GpaHistory } from "./c11-gpa";
import type { ArtifactNotes, FieldValue, ManifestRow, SchoolFactUnifiedRow } from "./types";

function toHistoryExtract({
  canonical,
  mergedValues,
}: Awaited<ReturnType<typeof fetchExtract>>): HistoryExtract | null {
  if (!canonical) return null;
  const notes = canonical.notes as ArtifactNotes | null;
  return {
    values: mergedValues,
    schemaVersion: notes?.schema_version ?? null,
    producer: canonical.producer ?? null,
    producerVersion: canonical.producer_version ?? null,
    markdown: notes?.markdown ?? null,
  };
}

const fetchHistoryExtract = cache(async function fetchHistoryExtract(
  documentId: string,
  schoolId: string,
): Promise<HistoryExtract | null> {
  return toHistoryExtract(await fetchExtract(documentId, schoolId));
});

/** The counts a page may show for one document, after any check of its file (#708). */
export async function sourceCheckedCounts<T extends C1HeadlineTotals>(
  counts: T,
  documentId: string,
  schoolId: string,
  canonicalYear: string,
  release = true,
): Promise<T> {
  const checked = await checkDocument(documentId, schoolId, canonicalYear);
  return checked ? applySourceChecks(counts, checked.decided, release) : counts;
}

/** The record rule run for one document; null, with no read, when nothing was checked. */
export async function checkDocument(documentId: string, schoolId: string, canonicalYear: string) {
  const checks = sourceCheckRecords.filter((check) => check.document_id === documentId);
  if (checks.length === 0) return null;
  const [extract, sha256] = await Promise.all([fetchHistoryExtract(documentId, schoolId), fetchSourceSha256(documentId)]);
  const { decided, verdicts } = decideSourceChecks(checks, { documentId, canonicalYear, extract, sha256 });
  return { decided, verdicts, extract };
}

/**
 * The C1 cells the year page's table and the downloads blank for one document
 * (#729), from its `checkDocument` result. Raw cells are only ever withheld,
 * never replaced. Undefined when nothing is held.
 */
export function withheldCells(
  checked: Awaited<ReturnType<typeof checkDocument>>,
  canonicalYear: string,
  values: Record<string, FieldValue>,
  layoutSchemaVersion: string | null | undefined,
): Withheld | undefined {
  if (!checked) return undefined;
  const { decided, verdicts, extract } = checked;
  const stages = new Map<CheckedMetric, WithheldReason>();
  for (const [metric, value] of decided) {
    if (value != null) continue;
    stages.set(metric, verdicts.get(metric) === "wrong_document" ? "source_check_wrong_document" : "source_check_stored_wrong");
  }
  if (stages.size === 0) return undefined;
  return withheldC1Cells(
    stages,
    values,
    {
      schemaVersion: extract?.schemaVersion ?? null,
      producer: extract?.producer ?? null,
      yearStart: academicYearStart(canonicalYear),
    },
    layoutSchemaVersion,
  );
}

export type SchoolAcceptanceHistory = {
  /** Hub display name: the newest report's name. */
  schoolName: string | null;
  documents: ManifestRow[];
  history: AcceptanceHistory;
  gpa: GpaHistory;
};

/** Alias-aware (via fetchSchoolDocuments); the candidate years' cold extracts are read in groups of up to four. */
export const fetchAcceptanceHistory = cache(async function fetchAcceptanceHistory(
  schoolId: string,
): Promise<SchoolAcceptanceHistory> {
  return unstable_cache(
    async () => {
      const [documents, facts] = await Promise.all([
        fetchSchoolDocuments(schoolId),
        fetchSchoolYearFactsUnchecked(schoolId),
      ]);
      const candidates = documents.filter(isHistoryCandidate);
      // Load reports in bounded groups, preserving source and overlay decisions per filing.
      const reads = await inExtractBatch(candidates.map((doc) => doc.document_id as string), (id) =>
        fetchExtract(id, schoolId),
      );
      const extracts = reads.map(toHistoryExtract);
      // #712: a filing whose extraction read another file gives no projected
      // counts either.
      const stale = new Set(candidates.filter((_, i) => reads[i].sourceMismatch).map((doc) => doc.document_id));
      const browserByDocument = new Map<string, BrowserCounts>();
      for (const row of facts) {
        if (!row.document_id || stale.has(row.document_id)) continue;
        browserByDocument.set(row.document_id, {
          applied: row.applied,
          admitted: row.admitted,
          enrolled: row.enrolledFirstYear,
          edApplicants: row.edApplicants,
          edAdmitted: row.edAdmitted,
        });
      }
      const pairs = candidates.map((doc, i) => ({ doc, extract: extracts[i] }));
      const history = buildAcceptanceHistory(pairs, browserByDocument);
      const approved = cdsHistory(schoolId, candidates.filter(doc => !stale.has(doc.document_id)));
      const years = await Promise.all(
        history.years.map(async (original) => {
          const ed = approvedEd(approved, original.documentId, original.year);
          const row = ed === undefined ? original : { ...original, ed };
          const stored = approvedC1({ applied: row.applied, admitted: row.admitted, enrolled: row.enrolled },
            approved.filter(r => r.id === row.documentId));
          if (stored.applied == null)
            return { year: row.year, documentId: row.documentId, reason: "conflicting applicant counts" };
          const counts = await sourceCheckedCounts(stored, row.documentId, schoolId, row.year);
          const { applied, admitted, enrolled } = counts;
          if (applied === row.applied && admitted === row.admitted && enrolled === row.enrolled) return row;
          if (applied == null || admitted == null) {
            return { year: row.year, documentId: row.documentId, reason: "withheld after a check of the school's file" };
          }
          return { ...row, applied, admitted, enrolled, rate: admitted / applied,
            yieldRate: enrolled != null ? enrolled / admitted : null };
        }),
      );
      return {
        schoolName: documents[0]?.school_name ?? null,
        documents,
        history: {
          ...history,
          years: years.flatMap((row) => ("reason" in row ? [] : [row])),
          excluded: [...history.excluded, ...years.flatMap((row) => ("reason" in row ? [row] : []))],
        },
        gpa: buildGpaHistory(pairs),
      };
    },
    ["fetchAcceptanceHistory", schoolId === "bates" ? "approved-admissions-c21" : "approved-admissions", schoolId, overlayServeKey(overlayServeClassesFromEnv())],
    {
      revalidate: SCHOOL_DATA_REVALIDATE_SECONDS,
      tags: [SCHOOL_DATA_TAG, schoolCacheTag(schoolId)],
    },
  )();
});

/**
 * One fact, one number: the school's printed C1 counts for one document,
 * read the same way the acceptance-rate page reads them (readAcceptanceYear
 * with the projected row as fallback). Cached per document, so a hub or
 * year page costs at most one extra artifact read. Null when the extract
 * has no usable reading; callers then keep the projected row.
 */
const printedCountsForDocument = cache(async function printedCountsForDocument(
  schoolId: string,
  documentId: string,
  canonicalYear: string,
  applied: number | null,
  admitted: number | null,
  enrolled: number | null,
) {
  try {
    const extract = await fetchHistoryExtract(documentId, schoolId);
    return c1GateInputs(documentId, canonicalYear, extract, { applied, admitted, enrolled });
  } catch (error) {
    console.warn(`printedCountsForDocument: ${String(error)}`);
    return null;
  }
});

/**
 * The facts row a hub, meta description, or year page shows for one year:
 * the projected row, with its C1 counts replaced, kept, or withheld by the
 * gate (c1-hub-gate): pilot schools take the printed totals; elsewhere a
 * changed number must be corroborated by IPEDS. Administrative units show
 * none. Costs at most one cached artifact read.
 */
export async function gatedYearFacts(
  row: SchoolYearFacts | null,
  documents: Pick<ManifestRow, "document_id" | "extraction_status">[],
  context: { schoolId: string; ipedsId: string | null; federalFacts: SchoolFactUnifiedRow[] },
): Promise<(SchoolYearFacts & { c1Reason: GateReason }) | null> {
  if (!row) return null;
  const ipeds = ipedsAdmissions(context.federalFacts, context.ipedsId ?? row.ipeds_id);
  const doc = row.document_id ? documents.find((d) => d.document_id === row.document_id) : undefined;
  const inputs = doc && doc.extraction_status === "extracted" && row.document_id
    ? await printedCountsForDocument(context.schoolId, row.document_id, row.canonical_year, row.applied, row.admitted, row.enrolledFirstYear)
    : null;
  const decision = gateC1Counts({
    pilot: isAcceptancePilotSchool(context.schoolId),
    yearStart: row.yearStart ?? Number(row.canonical_year.slice(0, 4)),
    projection: inputs ? inputs.projection : { applied: row.applied, admitted: row.admitted, enrolled: row.enrolledFirstYear },
    resolver: inputs?.resolver ?? null,
    ipeds,
  });
  const approved = doc && !ipeds.administrativeUnit
    ? cdsHistory(context.schoolId, [doc as ManifestRow]) : [];
  const gated = approvedC1({
    applied: decision.counts?.applied ?? null,
    admitted: decision.counts?.admitted ?? null,
    enrolled: decision.counts?.enrolled ?? null,
  }, approved);
  const counts = row.document_id
    ? await sourceCheckedCounts(gated, row.document_id, context.schoolId, row.canonical_year, !ipeds.administrativeUnit)
    : gated;
  const ed = row.document_id ? approvedEd(approved, row.document_id, row.canonical_year) : undefined;
  return {
    ...row,
    calculatedAdmissions: approved.some(r => r.topic === "C1" &&
      [r.fields.applied, r.fields.admitted].some(cell => cell?.status === "Calculated")),
    ...(ed !== undefined && { edApplicants: ed?.applied ?? null, edAdmitted: ed?.admitted ?? null }),
    applied: counts.applied,
    admitted: counts.admitted,
    enrolledFirstYear: counts.enrolled,
    // The rate is always recomputed from the gated counts, never a stored value.
    acceptanceRate: null,
    c1Reason: decision.reason,
  };
}

/** True when /schools/{id}/acceptance-rate renders. Never throws; the hub calls it. */
export const fetchAcceptancePageServed = cache(async function fetchAcceptancePageServed(
  schoolId: string,
): Promise<boolean> {
  if (!isAcceptancePilotSchool(schoolId)) return false;
  try {
    const { history } = await fetchAcceptanceHistory(schoolId);
    return acceptancePageDecision(schoolId, history).kind !== "not-found";
  } catch (error) {
    console.warn(`fetchAcceptancePageServed: ${String(error)}`);
    return false;
  }
});

/**
 * How many schools the sitemap checks at once. Each check reads one extract
 * per report year, so checking every pilot school together sent about 700
 * database reads in 20 seconds on every build (production, preview and CI),
 * enough to time out the small database and drop pages from the sitemap.
 */
const SITEMAP_SCHOOL_CONCURRENCY = 3;

export async function acceptanceRateSitemap(
  indexable: boolean = ACCEPTANCE_PILOT_INDEXABLE,
): Promise<MetadataRoute.Sitemap> {
  if (!indexable) return [];
  const served = await mapWithConcurrency(ACCEPTANCE_PILOT_SCHOOLS, SITEMAP_SCHOOL_CONCURRENCY, async (id) =>
    (await fetchAcceptancePageServed(id)) ? id : null,
  );
  return acceptanceSitemapEntries(
    served.filter((id): id is string => id != null),
    indexable,
  );
}

/**
 * True when the school's early-round page renders (/early-decision or
 * /early-action, PRD 042). Read from data/early-rounds/ in git: no database
 * read, so the hub and year pages can call it freely. Never throws.
 */
export const fetchEarlyDecisionPageServed = cache(async function fetchEarlyDecisionPageServed(
  schoolId: string,
): Promise<boolean> {
  return earlyDecisionPageDecision(schoolId).kind !== "not-found";
});

/** Every early-round page, from data/early-rounds/ with zero per-school database reads. */
export async function earlyDecisionSitemap(
  indexable: boolean = EARLY_DECISION_INDEXABLE,
): Promise<MetadataRoute.Sitemap> {
  return earlyDecisionSitemapEntries(undefined, indexable);
}

/** True when /schools/{id}/gpa renders. Never throws; the hub calls it. */
export const fetchGpaPageServed = cache(async function fetchGpaPageServed(
  schoolId: string,
): Promise<boolean> {
  if (!isGpaSchool(schoolId)) return false;
  try {
    const { gpa } = await fetchAcceptanceHistory(schoolId);
    return gpaPageDecision(schoolId, gpa).kind !== "not-found";
  } catch (error) {
    console.warn(`fetchGpaPageServed: ${String(error)}`);
    return false;
  }
});

export async function gpaSitemap(
  indexable: boolean = GPA_INDEXABLE,
): Promise<MetadataRoute.Sitemap> {
  if (!indexable) return [];
  const served = await mapWithConcurrency(GPA_SCHOOLS, SITEMAP_SCHOOL_CONCURRENCY, async (id) =>
    (await fetchGpaPageServed(id)) ? id : null,
  );
  return gpaSitemapEntries(
    served.filter((id): id is string => id != null),
    indexable,
  );
}
