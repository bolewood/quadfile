import type { SiteStats } from "./types";

/**
 * Conservative floor baselines used only when live stats are unavailable
 * (e.g., offline unit tests without Supabase credentials). In production,
 * every consumer passes live `fetchSiteStats()` so thresholds roll over
 * automatically everywhere at once.
 */
export const ARCHIVE_SCALE_FALLBACK = {
  total_documents: 6300,
  total_schools: 750,
  scorecard_institution_count: 6300,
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
  /** Floored to nearest 100: e.g. "6,300" / "6,300+" (null only when explicitly absent) */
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
  const docs =
    stats?.total_documents && stats.total_documents > 0
      ? stats.total_documents
      : ARCHIVE_SCALE_FALLBACK.total_documents;
  const schools =
    stats?.total_schools && stats.total_schools > 0
      ? stats.total_schools
      : ARCHIVE_SCALE_FALLBACK.total_schools;
  const federal =
    stats?.scorecard_institution_count && stats.scorecard_institution_count > 0
      ? stats.scorecard_institution_count
      : ARCHIVE_SCALE_FALLBACK.scorecard_institution_count;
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
    federal: formatThresholdNumber(federal, 100),
    federalPlus: formatThresholdPlus(federal, 100),
    dataPoints: formatThresholdNumber(fields, fieldStep),
    dataPointsPlus: formatThresholdPlus(fields, fieldStep),
    browserRows: formatThresholdNumber(browserRows, 100),
    browserRowsPlus: formatThresholdPlus(browserRows, 100),
    browserSchools: formatThresholdNumber(browserSchools, 50),
    browserSchoolsPlus: formatThresholdPlus(browserSchools, 50),
  };
}
