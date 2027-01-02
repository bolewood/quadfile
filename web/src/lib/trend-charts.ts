// PRD 041 trend charts: pure data and geometry for TrendCharts.tsx.
//
// Each panel has its own year axis: IPEDS usually ends a year before the
// CDS, so cost and aid are never forced onto one shared axis. Lines come
// straight from trendSeries() segments: a gap year or a source switch starts
// a new segment, and paths are built one subpath per segment, so nothing is
// ever interpolated across a missing year.

import { CPI_U_BASE_YEAR, toBaseYearDollars } from "./cpi-u";
import { trendSeries, type SchoolTrendYearRow, type TrendMetricKey } from "./trend-years";
import type { SchoolControl } from "./metric-band";

export type ChartPoint = { yearStart: number; value: number };
export type LineStyle = "ink" | "accent" | "dashed";
export type ChartLine = { key: TrendMetricKey; label: string; style: LineStyle; segments: ChartPoint[][] };
export type ValueFormat = "count" | "rate" | "usd";
/** What the group toggle may do to a panel: dollars (as published or CPI-U adjusted), or nothing. */
export type PanelTransform = "dollars" | null;
export type YearAxis = "fall" | "academic";

export type ChartPanel = {
  septemberYear?: number;
  id: string;
  title: string;
  sourceLabel: string;
  axis: YearAxis;
  format: ValueFormat;
  transform: PanelTransform;
  lines: ChartLine[];
};

export type ChartMode = "nominal" | "cpi";

export const MIN_CHART_YEARS = 2;

function linesFrom(
  rows: readonly SchoolTrendYearRow[],
  specs: { key: TrendMetricKey; label: string; style: LineStyle }[],
): ChartLine[] {
  return specs
    .map((spec) => ({
      ...spec,
      segments: trendSeries(rows, spec.key).segments.map((segment) =>
        segment.points.map((p) => ({ yearStart: p.yearStart, value: p.value })),
      ),
    }))
    .filter((line) => line.segments.length > 0);
}

export function pointCount(line: ChartLine): number {
  return line.segments.reduce((n, segment) => n + segment.length, 0);
}

/** Distinct years any line in the panel has a value for. */
export function panelYears(panel: Pick<ChartPanel, "lines">): number[] {
  return Array.from(new Set(panel.lines.flatMap((line) => line.segments.flat().map((p) => p.yearStart)))).sort(
    (a, b) => a - b,
  );
}

/** Every year from the first to the last, so a missing year keeps its slot on the axis. */
export function yearSlots(panel: Pick<ChartPanel, "lines">): number[] {
  const years = panelYears(panel);
  if (years.length === 0) return [];
  const out: number[] = [];
  for (let y = years[0]; y <= years[years.length - 1]; y++) out.push(y);
  return out;
}

export function academicLabel(yearStart: number): string {
  return `${yearStart}–${String((yearStart + 1) % 100).padStart(2, "0")}`;
}

export function yearLabel(yearStart: number, axis: YearAxis): string {
  return axis === "fall" ? `Fall ${yearStart}` : academicLabel(yearStart);
}

function spanLabel(years: number[], axis: YearAxis): string {
  if (years.length === 0) return "";
  const first = yearLabel(years[0], axis);
  const last = yearLabel(years[years.length - 1], axis);
  return first === last ? first : `${first} to ${last}`;
}

export type AdmissionsChartData = { counts: ChartPanel; years: number[] };

/**
 * Admissions over time: applicant, admitted and enrolled counts. Null without
 * two gated years. The admit rate and enrolled share are not charted here:
 * the metric band above already draws each with its own line and change, and
 * on one shared 0–100% axis a selective school's admit rate reads as flat (#631).
 */
export function admissionsChartData(rows: readonly SchoolTrendYearRow[]): AdmissionsChartData | null {
  const counts: ChartPanel = {
    id: "admissions-counts",
    title: "Applicants, admitted and enrolled",
    sourceLabel: "",
    axis: "fall",
    format: "count",
    transform: null,
    lines: linesFrom(rows, [
      { key: "applicants", label: "Applicants", style: "ink" },
      { key: "admitted", label: "Admitted", style: "accent" },
      { key: "enrolled", label: "Enrolled", style: "dashed" },
    ]),
  };
  const years = panelYears(counts);
  if (years.length < MIN_CHART_YEARS) return null;
  counts.sourceLabel = `Common Data Set, ${spanLabel(years, "fall")}`;
  return { counts, years };
}

export type CostAidChartData = { sticker: ChartPanel | null; grant: ChartPanel | null };

/** Cost and aid: IPEDS sticker price and CDS H.211 grant, each on its own axis. Null when neither has two years. */
export function costAidChartData(rows: readonly SchoolTrendYearRow[], control: SchoolControl): CostAidChartData | null {
  const isPublic = control === "public";
  const sticker: ChartPanel = {
    id: "cost-sticker",
    title: isPublic ? "Sticker price, in-state and out-of-state" : "Published sticker price",
    sourceLabel: "",
    axis: "academic",
    format: "usd",
    transform: "dollars",
    lines: linesFrom(
      rows,
      isPublic
        ? [
            { key: "sticker_price_in_state", label: "In-state", style: "ink" },
            { key: "sticker_price_out_of_state", label: "Out-of-state", style: "accent" },
          ]
        : [{ key: "sticker_price_in_state", label: "Published sticker price", style: "ink" }],
    ),
  };
  const grant: ChartPanel = {
    id: "cost-grant",
    title: "Average need-based grant (students receiving need-based aid)",
    sourceLabel: "",
    axis: "academic",
    format: "usd",
    transform: "dollars",
    lines: linesFrom(rows, [{ key: "avg_need_grant", label: "Average need-based grant", style: "ink" }]),
  };
  sticker.sourceLabel = `IPEDS, ${spanLabel(panelYears(sticker), "academic")}`;
  grant.sourceLabel = `Common Data Set, ${spanLabel(panelYears(grant), "academic")}`;
  const out = {
    sticker: panelYears(sticker).length >= MIN_CHART_YEARS ? sticker : null,
    grant: panelYears(grant).length >= MIN_CHART_YEARS ? grant : null,
  };
  return out.sticker || out.grant ? out : null;
}

// ── Modes ───────────────────────────────────────────────────────────────────

export type PlottedPanel = {
  lines: ChartLine[];
  format: ValueFormat;
  /** Years left out of an adjusted line because CPI-U has no average for them yet. */
  unadjusted: number[];
};

/** Split a segment wherever a point was removed, so dropping a year leaves a break, not a bridge. */
function mapSegments(segments: ChartPoint[][], f: (p: ChartPoint) => number | null): ChartPoint[][] {
  const out: ChartPoint[][] = [];
  for (const segment of segments) {
    let run: ChartPoint[] = [];
    for (const p of segment) {
      const v = f(p);
      if (v == null || !Number.isFinite(v)) {
        if (run.length) out.push(run);
        run = [];
      } else run.push({ yearStart: p.yearStart, value: v });
    }
    if (run.length) out.push(run);
  }
  return out;
}

export function plotPanel(panel: ChartPanel, mode: ChartMode | null, baseYear: number = CPI_U_BASE_YEAR): PlottedPanel {
  if (panel.transform === "dollars" && mode === "cpi") {
    const unadjusted = new Set<number>();
    const lines = panel.lines.map((line) => ({
      ...line,
      segments: mapSegments(line.segments, (p) => {
        const v = toBaseYearDollars(p.value, p.yearStart, baseYear);
        if (v == null) unadjusted.add(p.yearStart);
        return v;
      }),
    }));
    return { lines, format: "usd", unadjusted: Array.from(unadjusted).sort((a, b) => a - b) };
  }
  return { lines: panel.lines, format: panel.format, unadjusted: [] };
}

// ── Percentage change (Admissions over time) ────────────────────────────────
//
// Applicant, admitted and enrolled counts are charted as the percentage change
// from one shared base year, so every line is read against the same 0% rule.
// The base is a calendar year, never a line's first point: when Applicants
// start in 2022 and Enrolled in 2023, both lines are measured from 2023, and
// Applicants' 2022 point plots below or above 0% relative to it.

export type PctLine = ChartLine & {
  /** The year this line's 0% comes from. Equal to the panel's shared base year unless it has none. */
  baseYear: number;
  /** The unrounded count in the base year. */
  baseValue: number;
  /** Raw counts, kept for the exact-value ledger. */
  counts: ChartPoint[][];
};

export type PctChangePanel = {
  /** The earliest year every charted line has a positive count; null when no year has them all. */
  sharedBaseYear: number | null;
  lines: PctLine[];
  /** Lines with no positive count to measure change from: left off the chart, kept in the table. */
  omitted: ChartLine[];
};

function positiveYears(line: ChartLine): number[] {
  return line.segments
    .flat()
    .filter((p) => p.value > 0)
    .map((p) => p.yearStart)
    .sort((a, b) => a - b);
}

/** The earliest calendar year in which every line with a positive count has one; null if there is none. */
export function sharedBaseYear(lines: readonly ChartLine[]): number | null {
  const sets = lines.map((line) => new Set(positiveYears(line))).filter((s) => s.size > 0);
  if (sets.length === 0) return null;
  const candidates = Array.from(sets[0]).sort((a, b) => a - b);
  return candidates.find((year) => sets.every((s) => s.has(year))) ?? null;
}

/** Percentage change of `value` from `base`, from unrounded counts. */
export function pctChange(value: number, base: number): number {
  return (value / base - 1) * 100;
}

export function pctChangePanel(panel: Pick<ChartPanel, "lines">): PctChangePanel {
  const shared = sharedBaseYear(panel.lines);
  const lines: PctLine[] = [];
  const omitted: ChartLine[] = [];
  for (const line of panel.lines) {
    const baseYear = shared ?? positiveYears(line)[0];
    const baseValue = baseYear == null ? null : valueAt(line, baseYear);
    if (baseYear == null || baseValue == null || !(baseValue > 0)) {
      omitted.push(line);
      continue;
    }
    lines.push({
      ...line,
      baseYear,
      baseValue,
      counts: line.segments,
      segments: mapSegments(line.segments, (p) => pctChange(p.value, baseValue)),
    });
  }
  return { sharedBaseYear: shared, lines, omitted };
}

const MINUS = "−";

/**
 * "+50%", "0%", "−35%" (a true minus sign). Rounded to a whole percent, and
 * never "+0%" or "−0%". Above +995% the change is shown as a multiple ("×12")
 * so a four-digit percentage never runs out of the label gutter.
 */
export function formatPctChange(pct: number): string {
  const rounded = Math.round(pct);
  if (rounded === 0) return "0%";
  if (rounded > 995) return `×${Math.round(1 + pct / 100)}`;
  return rounded > 0 ? `+${rounded}%` : `${MINUS}${Math.abs(rounded)}%`;
}

/** A change domain never spans less than this many points, so a flat school reads as flat. */
export const PCT_MIN_SPAN = 20;

/**
 * Signed ticks for a percentage-change axis: always includes 0, spans at
 * least −10% to +10% when the data is nearly flat, never caps at 100%, and
 * gives 4 to 6 round ticks.
 */
export function pctChangeTicks(values: readonly number[]): number[] {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  if (hi - lo < PCT_MIN_SPAN) {
    lo = Math.min(lo, -PCT_MIN_SPAN / 2);
    hi = Math.max(hi, PCT_MIN_SPAN / 2);
  }
  let best: number[] = [];
  for (const target of [5, 4, 6, 3]) {
    const ticks = niceLinearTicks(lo, hi, target);
    if (ticks.length >= 4 && ticks.length <= 6) return ticks;
    if (best.length === 0 || Math.abs(ticks.length - 5) < Math.abs(best.length - 5)) best = ticks;
  }
  return best;
}

// ── Geometry ────────────────────────────────────────────────────────────────

/** Round tick steps (1, 2, 2.5, 5 × 10^n) covering [min, max]. */
export function niceLinearTicks(min: number, max: number, target = 4): number[] {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return [];
  if (min === max) {
    const pad = Math.abs(min) * 0.1 || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = start; t <= end + step / 1e6; t += step) ticks.push(Number(t.toPrecision(12)));
  return ticks;
}

export type Geometry = {
  width: number;
  height: number;
  margin: { top: number; right: number; bottom: number; left: number };
  x: (yearStart: number) => number;
  y: (value: number) => number;
  ticks: number[];
  slots: number[];
  slotWidth: number;
};

export const CHART_WIDTH = 360;
export const CHART_HEIGHT = 200;

export function panelGeometry(
  plotted: PlottedPanel,
  slots: number[],
  { width = CHART_WIDTH, height = CHART_HEIGHT }: { width?: number; height?: number } = {},
): Geometry {
  const margin = { top: 12, right: 14, bottom: 26, left: 52 };
  const values = plotted.lines.flatMap((line) => line.segments.flat().map((p) => p.value));
  const hi = values.length ? Math.max(...values) : 1;
  // Nothing to plot (every dollar year lacks a CPI-U average): no axis, rather than invented $0 to $1 gridlines.
  // Dollars and counts start at zero.
  const ticks = values.length === 0 ? [] : niceLinearTicks(0, hi);
  const d0 = ticks[0];
  const d1 = ticks[ticks.length - 1];
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const slotWidth = slots.length > 0 ? innerW / slots.length : innerW;
  const x = (yearStart: number) => margin.left + (slots.indexOf(yearStart) + 0.5) * slotWidth;
  const y = (v: number) => {
    if (ticks.length === 0) return margin.top + innerH / 2;
    return margin.top + (d1 === d0 ? innerH / 2 : (1 - (v - d0) / (d1 - d0)) * innerH);
  };
  return { width, height, margin, x, y, ticks, slots, slotWidth };
}

/** One SVG subpath per segment; a one-point segment yields no path (it is drawn as a dot). */
export function linePaths(segments: ChartPoint[][], g: Pick<Geometry, "x" | "y">): string[] {
  return segments
    .filter((segment) => segment.length >= 2)
    .map((segment) => `M${segment.map((p) => `${g.x(p.yearStart).toFixed(1)},${g.y(p.value).toFixed(1)}`).join(" L")}`);
}

// ── Formatting ──────────────────────────────────────────────────────────────

/** Distance between ticks, so axis labels can keep a decimal when steps are finer than one point. */
export function tickStep(ticks: readonly number[]): number | null {
  return ticks.length >= 2 ? ticks[1] - ticks[0] : null;
}

export function formatValue(
  value: number,
  format: ValueFormat,
  { axis = false, step = null }: { axis?: boolean; step?: number | null } = {},
): string {
  if (format === "rate") {
    if (!axis) return `${(value * 100).toFixed(1)}%`;
    // Steps under one point (rates at or below 2%) need a decimal, or labels repeat.
    return step != null && step < 0.01 ? `${(value * 100).toFixed(1)}%` : `${Math.round(value * 100)}%`;
  }
  if (format === "usd") {
    if (axis && Math.abs(value) >= 1000) return `$${Number((value / 1000).toFixed(1))}k`;
    return `$${Math.round(value).toLocaleString("en-US")}`;
  }
  if (axis && Math.abs(value) >= 1000) {
    return Math.abs(value) >= 1_000_000 ? `${Number((value / 1_000_000).toFixed(1))}M` : `${Number((value / 1000).toFixed(1))}k`;
  }
  return Math.round(value).toLocaleString("en-US");
}

/** The value a line has in a year, if any. */
export function valueAt(line: ChartLine, yearStart: number): number | null {
  for (const segment of line.segments) for (const p of segment) if (p.yearStart === yearStart) return p.value;
  return null;
}
