// Gated first-year (C1) counts for every year of one school, through the
// site's own code: PRD 031 history (acceptance-history.ts, which reads C1 via
// c1-headline-totals.ts) and the hub gate (c1-hub-gate.ts). Nothing here
// re-derives a C1 rule; this file only wires inputs the way
// web/src/lib/acceptance-history-data.ts does, one year at a time.

import { createHash } from "node:crypto";
import {
  buildAcceptanceHistory,
  isHistoryCandidate,
  type BrowserCounts,
  type HistoryDocument,
  type HistoryExtract,
} from "../../../web/src/lib/acceptance-history.ts";
import { gateC1Counts, ipedsAdmissions, type GateReason } from "../../../web/src/lib/c1-hub-gate.ts";
import { isAcceptancePilotSchool } from "../../../web/src/lib/acceptance-pilot.ts";
import type { FieldValue } from "../../../web/src/lib/types.ts";

export type IpedsRow = {
  ipeds_id: string;
  field_key: string;
  data_year: number;
  value_numeric: number | null;
  value_label: string | null;
  source_title?: string | null;
  release_type?: string | null;
};

export type ArtifactRow = {
  id: string;
  kind: string | null;
  producer: string | null;
  producer_version: string | null;
  schema_version: string | null;
  created_at: string;
  values: Record<string, FieldValue> | null;
  notes_schema_version: string | null;
  markdown: string | null;
  base_artifact_id: string | null;
  base_producer_version: string | null;
  markdown_sha256: string | null;
  cleaner_version: string | null;
};

/** Same rule as fallbackMatchesCanonical in web/src/lib/queries.ts (not importable: it pulls in Next). */
export function fallbackMatches(canonical: ArtifactRow | null, fallback: ArtifactRow | null): boolean {
  if (!canonical || !fallback || canonical.producer !== "tier4_docling") return false;
  if (fallback.producer !== "tier4_llm_fallback") return false;
  if (fallback.base_artifact_id) {
    return (
      fallback.base_artifact_id === canonical.id &&
      (!fallback.base_producer_version || fallback.base_producer_version === canonical.producer_version)
    );
  }
  if (!canonical.markdown || !fallback.markdown_sha256) return false;
  return (
    fallback.markdown_sha256 === createHash("sha256").update(canonical.markdown, "utf8").digest("hex") &&
    (fallback.cleaner_version ?? "") === (canonical.producer_version ?? "")
  );
}

/** fetchExtract (Mode B) + fetchHistoryExtract: fallback values under canonical values. */
export function extractFromArtifacts(rows: ArtifactRow[]): HistoryExtract | null {
  const newest = (pred: (r: ArtifactRow) => boolean) =>
    [...rows].filter(pred).sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ?? null;
  const canonical = newest((r) => r.kind === "canonical");
  if (!canonical) return null;
  const fallback = newest((r) => r.producer === "tier4_llm_fallback");
  const fallbackValues = fallbackMatches(canonical, fallback) ? (fallback?.values ?? {}) : {};
  return {
    values: { ...fallbackValues, ...(canonical.values ?? {}) },
    schemaVersion: canonical.notes_schema_version ?? null,
    producer: canonical.producer ?? null,
    markdown: canonical.markdown ?? null,
  };
}

/**
 * IPEDS admissions facts for one fall, shaped like the hub's federal facts.
 * ipedsAdmissions() takes the first row per field_key, so it must be handed
 * a single year: the same fall when loaded, else the fall before (the gate
 * accepts both, with different tolerances).
 */
export function ipedsForFall(rows: IpedsRow[], yearStart: number) {
  // ADM counts: the same fall, else the fall before.
  const countKeys = new Set(["applicants_total", "admissions_total"]);
  const counts = (year: number) => rows.filter((r) => countKeys.has(r.field_key) && r.data_year === year);
  const hasCounts = (xs: IpedsRow[]) => xs.some((r) => r.field_key === "applicants_total" && r.value_numeric != null);
  let slice = counts(yearStart);
  let usedYear: number | null = yearStart;
  if (!hasCounts(slice)) {
    slice = counts(yearStart - 1);
    usedYear = hasCounts(slice) ? yearStart - 1 : null;
  }
  // HD attributes are picked separately: the same year, else the latest year
  // that has the attribute, so an administrative unit or an open-admission
  // school without ADM counts never loses its flag.
  const attrs: IpedsRow[] = [];
  for (const key of ["open_admissions_policy", "sector", "degree_granting_status"]) {
    const withKey = rows.filter((r) => r.field_key === key);
    const row = withKey.find((r) => r.data_year === yearStart) ?? [...withKey].sort((a, b) => b.data_year - a.data_year)[0];
    if (row) attrs.push(row);
  }
  slice = [...slice, ...attrs];
  return {
    usedYear,
    facts: slice.map((r) => ({
      field_key: r.field_key,
      value_numeric: r.value_numeric,
      value_label: r.value_label,
      data_year: r.data_year,
    })),
  };
}

export type GatedC1Year = {
  year: string;
  yearStart: number;
  documentId: string;
  /** Null when suppressed. */
  applied: number | null;
  admitted: number | null;
  enrolled: number | null;
  status: "shown" | "suppressed_by_gate" | "excluded_by_history";
  /** Gate reason code, or the history's exclusion reason. */
  reason: GateReason | string;
  historySource: string | null;
  ipedsYearUsed: number | null;
};

export type C1Input = {
  schoolId: string;
  ipedsId: string | null;
  /** Documents in the order the school page lists them (newest first). */
  documents: HistoryDocument[];
  extracts: ReadonlyMap<string, HistoryExtract | null>;
  browserByDocument: ReadonlyMap<string, BrowserCounts>;
  ipeds: IpedsRow[];
};

/** Every candidate year, newest first, with what the site would show for it. */
export function gatedC1Years(input: C1Input): GatedC1Year[] {
  const candidates = input.documents
    .filter(isHistoryCandidate)
    .map((doc) => ({ doc, extract: input.extracts.get(doc.document_id as string) ?? null }));
  const history = buildAcceptanceHistory(candidates, input.browserByDocument);
  const pilot = isAcceptancePilotSchool(input.schoolId);
  const out: GatedC1Year[] = [];

  for (const row of history.years) {
    const browser = input.browserByDocument.get(row.documentId) ?? null;
    const { usedYear, facts } = ipedsForFall(input.ipeds, row.yearStart);
    const ipeds = ipedsAdmissions(facts as never, input.ipedsId);
    const decision = gateC1Counts({
      pilot,
      yearStart: row.yearStart,
      projection: browser ? { applied: browser.applied, admitted: browser.admitted, enrolled: browser.enrolled } : null,
      resolver: row.source === "projection" ? null : { applied: row.applied, admitted: row.admitted, enrolled: row.enrolled },
      ipeds,
    });
    out.push({
      year: row.year,
      yearStart: row.yearStart,
      documentId: row.documentId,
      applied: decision.counts?.applied ?? null,
      admitted: decision.counts?.admitted ?? null,
      enrolled: decision.counts?.enrolled ?? null,
      status: decision.counts ? "shown" : "suppressed_by_gate",
      reason: decision.reason,
      historySource: row.source,
      ipedsYearUsed: usedYear,
    });
  }
  for (const ex of history.excluded) {
    const yearStart = Number(ex.year.slice(0, 4));
    out.push({
      year: ex.year,
      yearStart,
      documentId: ex.documentId,
      applied: null,
      admitted: null,
      enrolled: null,
      status: "excluded_by_history",
      reason: ex.reason,
      historySource: null,
      ipedsYearUsed: null,
    });
  }
  return out.sort((a, b) => b.yearStart - a.yearStart);
}
