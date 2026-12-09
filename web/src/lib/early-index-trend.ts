// PRD 042: how the Early Index colleges moved between the 2019-20 Common Data
// Set (the Fall 2019 class, the last admitted before COVID) and 2025-26.
//
// Pure module: the page passes in the ranked 2025-26 rows (the same rows the
// table shows) and each school's 2019-20 counts from school_trend_years, and
// this builds the fixed panel, the fitted lines and the medians. Both years go
// through the same computeEarlyIndexMetrics and computeEdShareOfClass the
// table uses, so a dot and its table row can never disagree.

import { saneEnrolledFirstYear } from "./admission-strategy";
import { computeEarlyIndexMetrics, computeEdShareOfClass, type EdShareOfClass, type PlanType } from "./early-rounds";
import type { EarlyIndexRow } from "./early-index-data";

export const TREND_BASELINE_YEAR = "2019-20";
export const TREND_CURRENT_YEAR = "2025-26";
export const TREND_CSV_PATH = "/early-index/early-index-trend.csv";
export const TREND_CSV_FILENAME = "quadfile-early-index-trend.csv";

/** One school's 2019-20 counts as school_trend_years holds them (C1 gate passed, C21 beside it). */
export type BaselineCounts = {
  schoolId: string;
  applied: number | null;
  admitted: number | null;
  enrolled: number | null;
  edApplicants: number | null;
  edAdmitted: number | null;
  documentId: string | null;
};

/** The 2019-20 plan as the school's own C21/C22 printed it (data/early-rounds/baseline-2019-20.json). */
export type BaselinePlan = {
  schoolId: string;
  /** Null when the form left every early-round date blank, so the plan can't be read from it. */
  planType: PlanType | null;
};

export type TrendYearPoint = {
  cdsYear: string;
  /** ED admit rate ÷ everyone else's. */
  earlyIndex: number;
  edRate: number;
  nonEdRate: number;
  classShare: EdShareOfClass;
  applied: number;
  admitted: number;
  enrolled: number;
  edApplicants: number;
  edAdmitted: number;
};

export type TrendSchool = {
  schoolId: string;
  name: string;
  current: TrendYearPoint;
  baseline: TrendYearPoint;
  planType2019: PlanType | null;
  planType2025: PlanType | null;
  /** Both plans are known and differ. */
  planChanged: boolean;
};

export type TrendSkipReason =
  | "No 2025–26 row in the table"
  | "No 2019–20 report on file"
  | "2019–20 admissions totals not usable"
  | "2019–20 first-year enrollment not reported"
  | "2019–20 early decision counts not usable"
  | "2019–20 extraction differs from the source file"
  | "2019–20 report on file but not yet read correctly"
  | "2019–20 report gives no early decision counts";

export type TrendSkip = {
  schoolId: string;
  name: string;
  reason: TrendSkipReason;
};

/** y = intercept + slope × ln(x), fitted by Theil–Sen. */
export type TrendFit = { slope: number; intercept: number };

export type TrendSummary = {
  x: number;
  y: number;
  /** Interquartile box: the middle half of the panel on each axis. */
  x25: number;
  x75: number;
  y25: number;
  y75: number;
};

export type EarlyIndexTrend = {
  panel: TrendSchool[];
  skipped: TrendSkip[];
  fit: { baseline: TrendFit; current: TrendFit } | null;
  summary: { baseline: TrendSummary; current: TrendSummary } | null;
};

/** The fewest schools that make a fitted line and a median worth drawing. */
export const TREND_MIN_PANEL = 8;

function point(
  cdsYear: string,
  counts: {
    applied: number;
    admitted: number;
    enrolled: number;
    edApplicants: number;
    edAdmitted: number;
  },
  classShare: EdShareOfClass,
): TrendYearPoint | null {
  const metrics = computeEarlyIndexMetrics(counts);
  if (metrics.earlyIndex == null || metrics.edRate == null || metrics.nonEdRate == null) return null;
  return {
    cdsYear,
    earlyIndex: metrics.earlyIndex,
    edRate: metrics.edRate,
    nonEdRate: metrics.nonEdRate,
    classShare,
    ...counts,
  };
}

/** The 2025-26 point, straight from the table row. */
function currentPoint(row: EarlyIndexRow): TrendYearPoint | null {
  if (row.enrolledFirstYear == null || row.edShareOfClass == null) return null;
  return point(
    row.cdsYear,
    {
      applied: row.applied,
      admitted: row.admitted,
      enrolled: row.enrolledFirstYear,
      edApplicants: row.edApplicants,
      edAdmitted: row.edAdmitted,
    },
    row.edShareOfClass,
  );
}

type BaselineResult = { ok: true; point: TrendYearPoint } | { ok: false; reason: TrendSkipReason };

/** The 2019-20 point, or why there isn't one. */
export function baselinePoint(counts: BaselineCounts | undefined): BaselineResult {
  if (!counts) return { ok: false, reason: "No 2019–20 report on file" };
  const { applied, admitted, edApplicants, edAdmitted } = counts;
  if (applied == null || admitted == null || applied <= 0 || admitted <= 0 || admitted > applied) {
    return { ok: false, reason: "2019–20 admissions totals not usable" };
  }
  const enrolled = saneEnrolledFirstYear(counts.enrolled, admitted, applied);
  if (enrolled == null) return { ok: false, reason: "2019–20 first-year enrollment not reported" };
  if (edApplicants == null || edAdmitted == null) {
    return { ok: false, reason: "2019–20 early decision counts not usable" };
  }
  // The 2019-20 form never printed an ED-enrolled count, so this is always the 95% estimate.
  const classShare = computeEdShareOfClass({
    cdsYear: TREND_BASELINE_YEAR,
    applied,
    admitted,
    enrolledFirstYear: enrolled,
    edAdmitted,
    exactEdEnrolled: null,
  });
  if (!classShare) return { ok: false, reason: "2019–20 early decision counts not usable" };
  const built = point(TREND_BASELINE_YEAR, { applied, admitted, enrolled, edApplicants, edAdmitted }, classShare);
  return built ? { ok: true, point: built } : { ok: false, reason: "2019–20 early decision counts not usable" };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Linear-interpolated quantile (the same rule as numpy's default and Excel's PERCENTILE.INC). */
export function quantile(values: readonly number[], q: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/**
 * Theil–Sen fit of y on ln(x): the slope is the median of every pairwise
 * slope, the intercept the median of y − slope·ln(x). One school far out on
 * x (Northeastern's 8.8×) moves a median, not the line.
 */
export function theilSenLog(points: readonly { x: number; y: number }[]): TrendFit {
  const slopes: number[] = [];
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      const dx = Math.log(points[j].x) - Math.log(points[i].x);
      if (dx !== 0) slopes.push((points[j].y - points[i].y) / dx);
    }
  }
  const slope = slopes.length ? median(slopes) : 0;
  const intercept = median(points.map((p) => p.y - slope * Math.log(p.x)));
  return { slope, intercept };
}

function summarize(points: readonly TrendYearPoint[]): TrendSummary {
  const xs = points.map((p) => p.earlyIndex);
  const ys = points.map((p) => p.classShare.share);
  return {
    x: median(xs),
    y: median(ys),
    x25: quantile(xs, 0.25),
    x75: quantile(xs, 0.75),
    y25: quantile(ys, 0.25),
    y75: quantile(ys, 0.75),
  };
}

/** The 2025-26 plan: today's plan with this cycle's change backed out. */
function planType2025(row: EarlyIndexRow, plan2026: PlanType | null, changedThisCycle: boolean): PlanType | null {
  if (!changedThisCycle) return plan2026 ?? row.planType;
  return null;
}

/**
 * Only schools with a usable 2025-26 table row and a usable 2019-20 report go
 * into either line or either median, so the arrow compares the same colleges.
 */
/**
 * True when the five 2019-20 counts read from the site's data equal the counts
 * read by hand from the school's file. A college whose extraction differs (a
 * margin note read as a count, a lost table) is skipped rather than drawn.
 */
export function matchesSourceReading(extracted: BaselineCounts, source: BaselineCounts | undefined): boolean {
  if (!source || extracted.documentId !== source.documentId) return false;
  const keys = ["applied", "admitted", "enrolled", "edApplicants", "edAdmitted"] as const;
  return keys.every((key) => (extracted[key] ?? null) === (source[key] ?? null));
}

export function buildEarlyIndexTrend({
  rows2025_26,
  baseline,
  sourceReadings,
  plans2019,
  plans2025 = new Map(),
}: {
  rows2025_26: readonly EarlyIndexRow[];
  baseline: ReadonlyMap<string, BaselineCounts>;
  /** Counts read by hand from each 2019-20 file; when given, a college is drawn only if its extraction matches. */
  sourceReadings?: ReadonlyMap<string, BaselineCounts>;
  plans2019: ReadonlyMap<string, BaselinePlan>;
  /** A 2025-26 plan where it differs from the row's (this cycle's change backed out); absent = the row's plan. */
  plans2025?: ReadonlyMap<string, PlanType | null>;
}): EarlyIndexTrend {
  const panel: TrendSchool[] = [];
  const skipped: TrendSkip[] = [];
  for (const row of rows2025_26) {
    const current = currentPoint(row);
    if (!current) {
      skipped.push({
        schoolId: row.schoolId,
        name: row.name,
        reason: "No 2025–26 row in the table",
      });
      continue;
    }
    const extracted = baseline.get(row.schoolId);
    const base = baselinePoint(extracted);
    if (base.ok && extracted && sourceReadings && !matchesSourceReading(extracted, sourceReadings.get(row.schoolId))) {
      skipped.push({
        schoolId: row.schoolId,
        name: row.name,
        reason: "2019–20 extraction differs from the source file",
      });
      continue;
    }
    if (!base.ok) {
      // A hand reading with early decision counts means the school did report
      // them: the gap is in our extraction, not in the school's file.
      const source = sourceReadings?.get(row.schoolId);
      const readable = source != null && source.edApplicants != null && source.edAdmitted != null;
      skipped.push({
        schoolId: row.schoolId,
        name: row.name,
        reason: readable
          ? "2019–20 report on file but not yet read correctly"
          : source
            ? "2019–20 report gives no early decision counts"
            : base.reason,
      });
      continue;
    }
    const plan2019 = plans2019.get(row.schoolId)?.planType ?? null;
    const plan2025 = plans2025.has(row.schoolId)
      ? (plans2025.get(row.schoolId) ?? null)
      : planType2025(row, row.planType, row.newPlan);
    panel.push({
      schoolId: row.schoolId,
      name: row.name,
      current,
      baseline: base.point,
      planType2019: plan2019,
      planType2025: plan2025,
      planChanged: plan2019 != null && plan2025 != null && plan2019 !== plan2025,
    });
  }
  panel.sort((a, b) => a.name.localeCompare(b.name));
  skipped.sort((a, b) => a.name.localeCompare(b.name));
  if (panel.length < TREND_MIN_PANEL) return { panel, skipped, fit: null, summary: null };
  const xy = (pick: (s: TrendSchool) => TrendYearPoint) =>
    panel.map((s) => ({ x: pick(s).earlyIndex, y: pick(s).classShare.share }));
  return {
    panel,
    skipped,
    fit: {
      baseline: theilSenLog(xy((s) => s.baseline)),
      current: theilSenLog(xy((s) => s.current)),
    },
    summary: {
      baseline: summarize(panel.map((s) => s.baseline)),
      current: summarize(panel.map((s) => s.current)),
    },
  };
}

/** "1.9×" to "2.4×": the multiple with one decimal. */
export function formatMultiple(value: number): string {
  return `${value.toFixed(1)}×`;
}

/** "38.2%": one decimal. */
export function formatShare(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

// ── CSV ─────────────────────────────────────────────────────────────────────

export const TREND_CSV_HEADER = [
  "school_id",
  "school_name",
  "in_panel",
  "skip_reason",
  "plan_type_2019_20",
  "plan_type_2025_26",
  "plan_changed",
  "early_index_2019_20",
  "ed_share_of_class_2019_20",
  "ed_share_of_class_basis_2019_20",
  "applied_2019_20",
  "admitted_2019_20",
  "enrolled_2019_20",
  "ed_applicants_2019_20",
  "ed_admitted_2019_20",
  "early_index_2025_26",
  "ed_share_of_class_2025_26",
  "ed_share_of_class_basis_2025_26",
  "applied_2025_26",
  "admitted_2025_26",
  "enrolled_2025_26",
  "ed_applicants_2025_26",
  "ed_admitted_2025_26",
] as const;

function csvCell(value: string | number | boolean | null | undefined): string {
  if (value == null) return "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function fixedOrBlank(value: number | null | undefined, digits: number): string {
  return value != null && Number.isFinite(value) ? value.toFixed(digits) : "";
}

/**
 * One row per college in the panel, then one per skipped college with the
 * reason. Values are unrounded enough (4 decimals for shares, 2 for
 * multiples) that the medians on the page reproduce from the file.
 */
export function buildEarlyIndexTrendCsv(trend: EarlyIndexTrend, names: ReadonlyMap<string, string>): string {
  const lines = [TREND_CSV_HEADER.join(",")];
  const yearCells = (p: TrendYearPoint) => [
    fixedOrBlank(p.earlyIndex, 4),
    fixedOrBlank(p.classShare.share, 4),
    p.classShare.basis,
    p.applied,
    p.admitted,
    p.enrolled,
    p.edApplicants,
    p.edAdmitted,
  ];
  for (const s of trend.panel) {
    lines.push(
      [
        s.schoolId,
        names.get(s.schoolId) ?? s.name,
        "yes",
        null,
        s.planType2019,
        s.planType2025,
        // Blank when either year's plan is unknown (Haverford 2019-20 left its dates blank): "no" would be a claim.
        s.planType2019 == null || s.planType2025 == null ? null : s.planChanged ? "yes" : "no",
        ...yearCells(s.baseline),
        ...yearCells(s.current),
      ]
        .map(csvCell)
        .join(","),
    );
  }
  for (const s of trend.skipped) {
    lines.push([s.schoolId, names.get(s.schoolId) ?? s.name, "no", s.reason].map(csvCell).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

// ── Headline and written summary (page, share image) ────────────────────────

export type TrendHeadlineFacts = {
  n: number;
  shareUp: number;
  multipleUp: number;
  medianShare: [number, number];
  medianMultiple: [number, number];
};

export function trendFacts(trend: EarlyIndexTrend): TrendHeadlineFacts | null {
  if (!trend.summary) return null;
  return {
    n: trend.panel.length,
    shareUp: trend.panel.filter((s) => s.current.classShare.share > s.baseline.classShare.share).length,
    multipleUp: trend.panel.filter((s) => s.current.earlyIndex > s.baseline.earlyIndex).length,
    medianShare: [trend.summary.baseline.y, trend.summary.current.y],
    medianMultiple: [trend.summary.baseline.x, trend.summary.current.x],
  };
}

/**
 * The headline says only what the numbers show: it names the class-share
 * rise when most colleges and the median rose, and falls back to a plain
 * label otherwise, so a data refresh can never leave a stale claim on top.
 */
export function trendHeadline(facts: TrendHeadlineFacts): string {
  const [before, after] = facts.medianShare;
  if (facts.shareUp * 2 > facts.n && after > before) {
    return `Since 2019, early decision has filled more of the first-year class at ${facts.shareUp} of ${facts.n} colleges`;
  }
  if ((facts.n - facts.shareUp) * 2 > facts.n && after < before) {
    return `Since 2019, early decision has filled less of the first-year class at ${facts.n - facts.shareUp} of ${facts.n} colleges`;
  }
  return "How early decision has shifted since 2019";
}

/** The written equivalent of the chart: the median shift in numbers, then how many colleges moved each way. */
export function trendSummaryText(facts: TrendHeadlineFacts): string {
  const [shareBefore, shareAfter] = facts.medianShare;
  const [multBefore, multAfter] = facts.medianMultiple;
  return (
    `Across the ${facts.n} colleges with usable reports for both years, the median college filled an estimated ` +
    `${formatShare(shareBefore)} of its first-year class through early decision in 2019–20 and ` +
    `${formatShare(shareAfter)} in 2025–26. Its early decision applicants were admitted at ` +
    `${formatMultiple(multBefore)} the rate of everyone else in 2019–20 and ${formatMultiple(multAfter)} in 2025–26. ` +
    `${facts.shareUp} of the ${facts.n} colleges filled a larger share of their class through early decision, and ` +
    `the early decision multiple rose at ${facts.multipleUp} of them.`
  );
}
