import type { SiteStats } from "./types";

// Distinct, reviewed college-edition pairs. Raw file totals include duplicates
// and unusable reports. Update the figures and date together (PRD 051).
export const ARCHIVE_INVENTORY = {
  asOf: "2026-12-15",
  reports: 6541,
  schools: 750,
  federal: 6272,
} as const;

export const inventoryDate = new Date(ARCHIVE_INVENTORY.asOf).toLocaleDateString(
  "en-US", { timeZone: "UTC", year: "numeric", month: "long", day: "numeric" },
);

const ARCHIVE_SCALE_FALLBACK = {
  queryable_field_count: 500000,
  browser_primary_row_count: 1000,
  browser_school_count: 600,
} as const;

/** Floor a positive count down to the nearest `step` (returns `n` when `n < step`). */
export function floorThreshold(n: number, step: number): number {
  if (!Number.isFinite(n) || n <= 0) return 0;
  if (step <= 1 || n < step) return Math.floor(n);
  return Math.floor(n / step) * step;
}

/** Formatted floored number without a trailing "+", e.g. 6390 step 100 -> "6,300". */
export function formatThresholdNumber(n: number, step: number): string {
  return floorThreshold(n, step).toLocaleString("en-US");
}

/** Formatted floored threshold with a trailing "+", e.g. 760 step 50 -> "750+". */
export function formatThresholdPlus(n: number, step: number): string {
  return `${formatThresholdNumber(n, step)}+`;
}

export interface RoundedArchiveScale {
  /** Floored to nearest 100: e.g. "6,300" / "6,300+" */
  documents: string;
  documentsPlus: string;
  /** Floored to nearest 50: e.g. "750" / "750+" */
  schools: string;
  schoolsPlus: string;
  /** Floored to nearest 100: e.g. "6,300" / "6,300+" (empty when unavailable) */
  federal: string;
  federalPlus: string;
  /** Floored to nearest 50,000 (>=100k) or 10,000 (<100k): e.g. "500,000+" */
  dataPoints: string;
  dataPointsPlus: string;
  /** Floored to nearest 100: e.g. "1,100+" */
  browserRows: string;
  browserRowsPlus: string;
  /** Floored to nearest 50: e.g. "600+" */
  browserSchools: string;
  browserSchoolsPlus: string;
}

/**
 * Single source of truth for rounded public archive counts across `/`, `/about`,
 * and `/api`. Exact live counts belong exclusively on `/pipeline-observation`.
 */
export function archiveScaleFromStats(
  stats: Partial<SiteStats> | null | undefined,
): RoundedArchiveScale {
  const { reports: docs, schools } = ARCHIVE_INVENTORY;
  const live = stats?.scorecard_institution_count;
  const federal = live && Number.isSafeInteger(live) && live > 0
    ? Math.min(live, ARCHIVE_INVENTORY.federal)
    : 0;
  const fields =
    stats?.queryable_field_count && stats.queryable_field_count > 0
      ? stats.queryable_field_count
      : ARCHIVE_SCALE_FALLBACK.queryable_field_count;
  const browserRows =
    stats?.browser_primary_row_count && stats.browser_primary_row_count > 0
      ? stats.browser_primary_row_count
      : ARCHIVE_SCALE_FALLBACK.browser_primary_row_count;
  const browserSchools =
    stats?.browser_school_count && stats.browser_school_count > 0
      ? stats.browser_school_count
      : ARCHIVE_SCALE_FALLBACK.browser_school_count;

  const fieldStep = fields >= 100_000 ? 50_000 : 10_000;

  return {
    documents: formatThresholdNumber(docs, 100),
    documentsPlus: formatThresholdPlus(docs, 100),
    schools: formatThresholdNumber(schools, 50),
    schoolsPlus: formatThresholdPlus(schools, 50),
    federal: federal ? formatThresholdNumber(federal, 100) : "",
    federalPlus: federal ? formatThresholdPlus(federal, 100) : "",
    dataPoints: formatThresholdNumber(fields, fieldStep),
    dataPointsPlus: formatThresholdPlus(fields, fieldStep),
    browserRows: formatThresholdNumber(browserRows, 100),
    browserRowsPlus: formatThresholdPlus(browserRows, 100),
    browserSchools: formatThresholdNumber(browserSchools, 50),
    browserSchoolsPlus: formatThresholdPlus(browserSchools, 50),
  };
}
