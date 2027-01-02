import { admissionsScope } from "@/lib/admissions-scope";
// Pure server-runnable data & geometry for EarlyDecisionChart: an aligned
// two-panel stack showing C21 ED acceptance rate above ED applicants and admits.
//
// Reads only C21 counts from row.ed (never overall schoolwide totals), windows
// to up to 8 calendar slots ending at the latest usable C21 fall, and preserves
// strict linear proportions from zero on both axes.

import { academicYearLabel, type AcceptanceYear } from "./acceptance-history";
import { pct, reportYear } from "./acceptance-rate-copy";
import type { AcceptanceTableRow } from "@/components/AcceptanceRateTable";

export const ED_CHART_MIN_USABLE = 3;
export const ED_CHART_WINDOW_YEARS = 8;

export type EdChartTick = {
  value: number;
  /** Offset from bottom of the panel (0 = baseline, 100 = ceiling), so SVG uses 100 - yPct. */
  yPct: number;
  long: string;
  short: string;
};

export type EdChartSlot = {
  index: number;
  year: string;
  yearStart: number;
  report: string;
  /** Center X position (0–100%). */
  xPct: number;
  gap: null | { hasReport: boolean };
  ed: null | {
    applied: number;
    admitted: number;
    rate: number;
    ratePct: string;
    appliedText: string;
    admittedText: string;
    admitLabel: string;
    /** Top-panel Y position from top (0 = ceiling, 100 = 0%). */
    rateY: number;
    /** Strictly proportional bar height in bottom panel (0–100%), zero artificial floor. */
    appliedPct: number;
    /** Strictly proportional inset height in bottom panel (0–100%), zero artificial floor. */
    admittedPct: number;
    labelPlace: "above" | "below";
    labelEdge: "start" | "end" | null;
    /** Always show on resting desktop view when short history (<=5) or first/last usable endpoint. */
    showDesktop: boolean;
    /** Always show on resting mobile view when short history (<=4) or first/last usable endpoint. */
    showMobile: boolean;
  };
  ariaLabel: string;
};

export type EdChartGapRun = {
  startIdx: number;
  endIdx: number;
  leftPct: number;
  widthPct: number;
  label: string;
  shortLabel: string;
  singleYear: boolean;
};

export type EdChartModel = {
  schoolName: string;
  slots: EdChartSlot[];
  paths: string[];
  rateTicks: EdChartTick[];
  countTicks: EdChartTick[];
  rateCeiling: number;
  countCeiling: number;
  gapRuns: EdChartGapRun[];
  defaultSlot: number;
  narrowBarCap: boolean;
  truncated: boolean;
  firstYearStart: number;
  lastYearStart: number;
  totalUsableCount: number;
  ariaSummary: string;
};

type UsableRow = {
  kind: "year";
  row: AcceptanceYear & { ed: NonNullable<AcceptanceYear["ed"]> };
};

function decimalsFor(step: number): number {
  for (let d = 0; d <= 3; d++) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 3;
}

function formatRateTick(value: number, step: number): string {
  return `${(value * 100).toFixed(decimalsFor(step * 100))}%`;
}

const RATE_CEILINGS_SMALL = [0.02, 0.05, 0.1];
const RATE_CEILINGS = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.8, 1.0];

/** Three zero-anchored rate ticks [0, top/2, top] cleanly clearing the school's peak ED rate. */
export function sparseZeroRateTicks(maxRate: number): EdChartTick[] {
  const safeMax = Number.isFinite(maxRate) && maxRate > 0 ? Math.min(1, maxRate) : 0.01;
  const candidates = safeMax <= 0.05 ? RATE_CEILINGS_SMALL : RATE_CEILINGS;
  const top = Math.min(1, candidates.find((c) => c >= safeMax * 1.05 - 1e-9) ?? 1.0);
  const step = top / 2;
  return [0, step, top].map((value) => ({
    value,
    yPct: (value / top) * 100,
    long: formatRateTick(value, step),
    short: formatRateTick(value, step),
  }));
}

function formatCompactCount(n: number): string {
  if (n === 0) return "0";
  if (n >= 1_000_000) {
    const m = n / 1_000_000;
    return Number.isInteger(m) ? `${m}M` : `${Number(m.toFixed(1))}M`;
  }
  if (n >= 1000) {
    const k = n / 1000;
    return Number.isInteger(k) ? `${k}k` : `${Number(k.toFixed(1))}k`;
  }
  return n.toLocaleString("en-US");
}

const COUNT_MULTIPLIERS = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10];

/** Three zero-anchored count ticks [0, top/2, top] cleanly above peak ED applicant volume. */
export function sparseZeroCountTicks(maxApplied: number): EdChartTick[] {
  const target = Math.max(10, Math.ceil(maxApplied * 1.04));
  const mag = 10 ** Math.floor(Math.log10(target));
  let top = 10 * mag;
  for (const m of COUNT_MULTIPLIERS) {
    const candidate = Math.round(m * mag);
    if (candidate >= target && candidate % 2 === 0) {
      top = candidate;
      break;
    }
  }
  const mid = top / 2;
  return [0, mid, top].map((value) => ({
    value,
    yPct: (value / top) * 100,
    long: value.toLocaleString("en-US"),
    short: formatCompactCount(value),
  }));
}

function gapRange(startYear: number, endYear: number): string {
  if (startYear === endYear) return String(startYear);
  return `${startYear}–${String(endYear % 100).padStart(2, "0")}`;
}

export function buildEarlyDecisionChartModel(
  schoolName: string,
  rows: readonly AcceptanceTableRow[],
  schoolId?: string,
): EdChartModel | null {
  const usableAll = rows.filter(
    (item): item is UsableRow => item.kind === "year" && item.row.ed != null,
  );
  if (usableAll.length < ED_CHART_MIN_USABLE) return null;

  const newest = Math.max(...usableAll.map((item) => item.row.yearStart));
  const windowMin = newest - (ED_CHART_WINDOW_YEARS - 1);

  const usableInWindow = usableAll.filter(
    (item) => item.row.yearStart >= windowMin && item.row.yearStart <= newest,
  );
  if (usableInWindow.length < ED_CHART_MIN_USABLE) return null;

  const oldestInWindow = Math.min(...usableInWindow.map((item) => item.row.yearStart));
  const byYearStart = new Map<number, AcceptanceTableRow>();
  for (const item of rows) {
    const ys = item.kind === "year" ? item.row.yearStart : item.yearStart;
    if (ys >= oldestInWindow && ys <= newest && !byYearStart.has(ys)) {
      byYearStart.set(ys, item);
    }
  }

  // Chronological calendar slots (oldest on the left, newest on the right).
  const rawSlots: {
    yearStart: number;
    year: string;
    gap: null | { hasReport: boolean };
    ed: NonNullable<AcceptanceYear["ed"]> | null;
  }[] = [];

  for (let ys = oldestInWindow; ys <= newest; ys++) {
    const item = byYearStart.get(ys);
    if (item && item.kind === "year" && item.row.ed != null) {
      rawSlots.push({
        yearStart: ys,
        year: item.row.year,
        gap: null,
        ed: item.row.ed,
      });
    } else if (item && item.kind === "gap") {
      rawSlots.push({
        yearStart: ys,
        year: item.year,
        gap: { hasReport: item.hasReport },
        ed: null,
      });
    } else {
      rawSlots.push({
        yearStart: ys,
        year: academicYearLabel(ys),
        gap: { hasReport: false },
        ed: null,
      });
    }
  }

  const maxRate = Math.max(...usableInWindow.map((item) => item.row.ed.rate));
  const maxApplied = Math.max(...usableInWindow.map((item) => item.row.ed.applied));
  const rateTicks = sparseZeroRateTicks(maxRate);
  const countTicks = sparseZeroCountTicks(maxApplied);
  const rateCeiling = rateTicks[rateTicks.length - 1].value;
  const countCeiling = countTicks[countTicks.length - 1].value;

  const firstUsableIdx = rawSlots.findIndex((s) => s.ed != null);
  const lastUsableIdx = rawSlots.length - 1;
  const usableCount = usableInWindow.length;
  const n = rawSlots.length;

  const slots: EdChartSlot[] = rawSlots.map((raw, i) => {
    const xPct = Number((((i + 0.5) / n) * 100).toFixed(4));
    const report = reportYear(raw.year);
    if (!raw.ed) {
      const hasReport = raw.gap?.hasReport ?? false;
      return {
        index: i,
        year: raw.year,
        yearStart: raw.yearStart,
        report,
        xPct,
        gap: { hasReport },
        ed: null,
        ariaLabel: hasReport
          ? `Fall ${raw.yearStart}: ${report} report on file, ED counts not usable`
          : `Fall ${raw.yearStart}: report not on file`,
      };
    }

    const rateY = Number(((1 - raw.ed.rate / rateCeiling) * 100).toFixed(4));
    const appliedPct = Number(((raw.ed.applied / countCeiling) * 100).toFixed(4));
    const admittedPct = Number(((raw.ed.admitted / countCeiling) * 100).toFixed(4));
    const ratePct = pct(raw.ed.rate);
    const appliedText = raw.ed.applied.toLocaleString("en-US");
    const admitLabel = admissionsScope(schoolId, raw.year) ? "admitted for September" : "admitted";
    const admittedText = raw.ed.admitted.toLocaleString("en-US");
    const isEndpoint = i === firstUsableIdx || i === lastUsableIdx;

    return {
      index: i,
      year: raw.year,
      yearStart: raw.yearStart,
      report,
      xPct,
      gap: null,
      ed: {
        applied: raw.ed.applied,
        admitted: raw.ed.admitted,
        rate: raw.ed.rate,
        ratePct,
        appliedText,
        admittedText,
        admitLabel,
        rateY,
        appliedPct,
        admittedPct,
        labelPlace: rateY < 18 ? "below" : "above",
        labelEdge: i === 0 ? "start" : i === n - 1 ? "end" : null,
        showDesktop: usableCount <= 5 || isEndpoint,
        showMobile: usableCount <= 4 || isEndpoint,
      },
      ariaLabel: `Fall ${raw.yearStart}: ${admittedText} ${admitLabel} of ${appliedText} ED applicants (${ratePct})`,
    };
  });

  // Rate polyline segments: connect consecutive adjacent usable years; never bridge gaps.
  const paths: string[] = [];
  let run: EdChartSlot[] = [];
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.ed) {
      run.push(slot);
    } else {
      if (run.length >= 2) {
        paths.push(`M${run.map((p) => `${p.xPct.toFixed(2)},${p.ed!.rateY.toFixed(2)}`).join(" L")}`);
      }
      run = [];
    }
  }
  if (run.length >= 2) {
    paths.push(`M${run.map((p) => `${p.xPct.toFixed(2)},${p.ed!.rateY.toFixed(2)}`).join(" L")}`);
  }

  // Group contiguous interior gaps so multi-year gaps get a single quiet label.
  const gapRuns: EdChartGapRun[] = [];
  let gStart: number | null = null;
  for (let i = 0; i <= slots.length; i++) {
    const isGap = i < slots.length && slots[i].gap != null;
    if (isGap && gStart == null) {
      gStart = i;
    } else if (!isGap && gStart != null) {
      const gEnd = i - 1;
      const slice = slots.slice(gStart, gEnd + 1);
      const allMissingReport = slice.every((s) => s.gap && !s.gap.hasReport);
      const range = gapRange(slice[0].yearStart, slice[slice.length - 1].yearStart);
      const singleYear = slice.length === 1;
      gapRuns.push({
        startIdx: gStart,
        endIdx: gEnd,
        leftPct: Number(((gStart / n) * 100).toFixed(4)),
        widthPct: Number((((gEnd - gStart + 1) / n) * 100).toFixed(4)),
        label: allMissingReport ? `Not reported, ${range}` : `No usable ED counts, ${range}`,
        shortLabel: singleYear
          ? allMissingReport ? "No file" : "No C21"
          : allMissingReport ? `No file, ${range}` : `No C21, ${range}`,
        singleYear,
      });
      gStart = null;
    }
  }

  const ariaSummary = `${schoolName} early decision rate, applicants, and admits from Fall ${oldestInWindow} to Fall ${newest}: ${slots
    .map((s) => s.ariaLabel)
    .join("; ")}.`;

  return {
    schoolName,
    slots,
    paths,
    rateTicks,
    countTicks,
    rateCeiling,
    countCeiling,
    gapRuns,
    defaultSlot: lastUsableIdx,
    narrowBarCap: n <= 4,
    truncated: usableAll.some((item) => item.row.yearStart < oldestInWindow),
    firstYearStart: oldestInWindow,
    lastYearStart: newest,
    totalUsableCount: usableAll.length,
    ariaSummary,
  };
}
