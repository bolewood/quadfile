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
export type ValueFormat = "count" | "rate" | "usd" | "index";
/** What the group toggle may do to a panel: counts (indexed or log) or dollars (nominal or CPI-U). */
export type PanelTransform = "counts" | "dollars" | null;
export type YearAxis = "fall" | "academic";

export type ChartPanel = {
  id: string;
  title: string;
  sourceLabel: string;
  axis: YearAxis;
  format: ValueFormat;
  transform: PanelTransform;
  lines: ChartLine[];
};

export type ChartMode = "indexed" | "log" | "nominal" | "cpi";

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

export type AdmissionsChartData = { counts: ChartPanel | null; rates: ChartPanel | null; years: number[] };

/** Admissions over time. Each panel needs two gated years of its own; null when neither has them. */
export function admissionsChartData(rows: readonly SchoolTrendYearRow[]): AdmissionsChartData | null {
  const counts: ChartPanel = {
    id: "admissions-counts",
    title: "Applicants, admitted and enrolled",
    sourceLabel: "",
    axis: "fall",
    format: "count",
    transform: "counts",
    lines: linesFrom(rows, [
      { key: "applicants", label: "Applicants", style: "ink" },
      { key: "admitted", label: "Admitted", style: "accent" },
      { key: "enrolled", label: "Enrolled", style: "dashed" },
    ]),
  };
  const rates: ChartPanel = {
    id: "admissions-rates",
    title: "Share admitted and share who enrolled",
    sourceLabel: "",
    axis: "fall",
    format: "rate",
    transform: null,
    lines: linesFrom(rows, [
      { key: "admit_rate", label: "Share of applicants admitted", style: "ink" },
      { key: "enrolled_share", label: "Share of admitted students who enrolled", style: "accent" },
    ]),
  };
  const shown = [counts, rates].filter((panel) => panelYears(panel).length >= MIN_CHART_YEARS);
  if (shown.length === 0) return null;
  for (const panel of shown) panel.sourceLabel = `Common Data Set, ${spanLabel(panelYears(panel), "fall")}`;
  const years = Array.from(new Set(shown.flatMap((panel) => panelYears(panel)))).sort((a, b) => a - b);
  return {
    counts: shown.includes(counts) ? counts : null,
    rates: shown.includes(rates) ? rates : null,
    years,
  };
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
  scale: "linear" | "log";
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

/** Each line divided by its own first plotted value, times 100. */
export function indexLine(line: ChartLine): ChartLine {
  const first = line.segments[0]?.[0]?.value;
  if (!first) return { ...line, segments: [] };
  return { ...line, segments: mapSegments(line.segments, (p) => (p.value / first) * 100) };
}

export function plotPanel(panel: ChartPanel, mode: ChartMode | null, baseYear: number = CPI_U_BASE_YEAR): PlottedPanel {
  if (panel.transform === "counts" && mode === "indexed") {
    return { lines: panel.lines.map(indexLine), format: "index", scale: "linear", unadjusted: [] };
  }
  if (panel.transform === "counts" && mode === "log") {
    return {
      lines: panel.lines.map((line) => ({ ...line, segments: mapSegments(line.segments, (p) => (p.value > 0 ? p.value : null)) })),
      format: "count",
      scale: "log",
      unadjusted: [],
    };
  }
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
    return { lines, format: "usd", scale: "linear", unadjusted: Array.from(unadjusted).sort((a, b) => a - b) };
  }
  return { lines: panel.lines, format: panel.format, scale: "linear", unadjusted: [] };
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

/** 1-2-5 ticks per decade covering [min, max] on a log axis. */
export function logTicks(min: number, max: number): number[] {
  const lo = Math.floor(Math.log10(min));
  const hi = Math.ceil(Math.log10(max));
  const all: number[] = [];
  for (let e = lo; e <= hi; e++) for (const m of [1, 2, 5]) all.push(m * 10 ** e);
  const below = all.filter((t) => t <= min).at(-1) ?? all[0];
  const above = all.find((t) => t >= max) ?? all[all.length - 1];
  const ticks = all.filter((t) => t >= below && t <= above);
  // Keep labels readable: drop the 2s and 5s when the range spans many decades.
  return ticks.length > 7 ? ticks.filter((t) => Math.log10(t) % 1 === 0 || t === below || t === above) : ticks;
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
  const lo = values.length ? Math.min(...values) : 0;
  const hi = values.length ? Math.max(...values) : 1;
  let ticks: number[];
  // Nothing to plot (every dollar year lacks a CPI-U average): no axis, rather than invented $0 to $1 gridlines.
  if (values.length === 0) ticks = [];
  else if (plotted.scale === "log") ticks = logTicks(Math.max(lo, 1), Math.max(hi, 1));
  // Dollars and rates start at zero; an index is read against 100, so it hugs the data.
  else if (plotted.format === "index") ticks = niceLinearTicks(Math.min(lo, 100), Math.max(hi, 100));
  else ticks = niceLinearTicks(0, hi);
  const d0 = ticks[0];
  const d1 = ticks[ticks.length - 1];
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const slotWidth = slots.length > 0 ? innerW / slots.length : innerW;
  const x = (yearStart: number) => margin.left + (slots.indexOf(yearStart) + 0.5) * slotWidth;
  const t = (v: number) => (plotted.scale === "log" ? Math.log10(v) : v);
  const y = (v: number) => {
    if (ticks.length === 0) return margin.top + innerH / 2;
    const [a, b] = [t(d0), t(d1)];
    return margin.top + (b === a ? innerH / 2 : (1 - (t(v) - a) / (b - a)) * innerH);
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
  if (format === "index") return axis ? String(Math.round(value)) : value.toFixed(0);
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
