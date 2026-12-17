// Pure data and geometry for RateTrendChart: the line-and-point chart on the
// acceptance-rate, early-round and GPA pages.
//
// Everything is computed on the server and handed to the client island as
// plain data (numbers and strings), so the first paint already has every
// mark, label and the latest-year readout. Positions are percentages of the
// plot area: lines live in an SVG with a 0–100 viewBox stretched to the box,
// and markers, labels and ticks are HTML placed at the same percentages, so
// text is always real CSS pixels at any width.

import { niceLinearTicks } from "./trend-charts";

export type TrendFormat = "pct" | "gpa";
/** "zero": rates start at 0%. "fit": GPA averages hug the data. */
export type TrendDomain = "zero" | "fit";
export type TrendMarker = "circle" | "diamond";
/** ink = the page's primary series; accent = the comparison series. */
export type TrendTone = "ink" | "accent";

export type TrendSlotInput = {
  yearStart: number;
  /** A year with no usable figures at all; hasReport says whether a report is on file. */
  gap: null | { hasReport: boolean };
};

export type TrendSeriesInput = {
  key: string;
  /** Short name for the legend and readout, e.g. "Overall". */
  name: string;
  /** Legend definition after the name, e.g. "all first-year applicants, early and regular combined". */
  definition?: string;
  marker: TrendMarker;
  tone: TrendTone;
  /** Years with a usable value. A year left out is a missing point; it is never drawn as zero. */
  points: { yearStart: number; value: number; detail?: string }[];
};

export type GapKind = "not-usable" | "not-reported";

export type RtSlot = {
  yearStart: number;
  /** Centre of the year's column, percent of the plot width. */
  x: number;
  gap: GapKind | null;
  /** Hidden among the year ticks at phone widths (long histories keep every few years). */
  tickThin: boolean;
  /** Readout for this year, split into the year and one part per series. */
  readout: { year: string; parts: string[] };
  /** Text for the year in the select. */
  option: string;
};

export type RtLabel = {
  series: number;
  yearStart: number;
  x: number;
  y: number;
  text: string;
  place: "above" | "below" | "side";
  /** 1: latest year. 2: first year, low, high, sparse ED. 3: everything else. */
  priority: 1 | 2 | 3;
  /** Dropped at phone widths to avoid a collision with a higher-priority label. */
  thinNarrow: boolean;
  /** Dropped on long (more than 8 years) desktop charts for the same reason. */
  thinDense: boolean;
  /** First or last column: anchor the label inwards so it never runs into the y-axis gutter. */
  edge: "start" | "end" | null;
  /** At phone widths, centre the label over its point instead, because the inward anchor would cover a marker. */
  centreNarrow: boolean;
};

export type RtMarker = {
  series: number;
  yearStart: number;
  x: number;
  y: number;
  /** A circle drawn on top of a diamond at almost the same value: shrink it so both shapes show. */
  tight: boolean;
};

export type RtSeries = {
  key: string;
  name: string;
  definition: string | null;
  marker: TrendMarker;
  tone: TrendTone;
  /** One SVG path per run of two or more adjacent years (viewBox 0 0 100 100). */
  paths: string[];
  /** Years with a value, out of the years the first series has a value for. */
  coverage: { reported: number; of: number };
};

export type RtTick = { y: number; text: string };

export type RtModel = {
  slots: RtSlot[];
  series: RtSeries[];
  markers: RtMarker[];
  labels: RtLabel[];
  ticks: RtTick[];
  /** More than 8 years: short year ticks and thinned labels on desktop too. */
  dense: boolean;
  hasGap: boolean;
  /** "No usable figures", "Report not on file", or "Missing year" when both kinds occur. */
  gapLegend: string | null;
  /** Index into slots of the year the readout shows first: the latest. */
  defaultSlot: number;
};

export const DENSE_YEARS = 8;
/** Plot sizes the label thinning assumes: the narrowest phone (320px) and the desktop figure. */
const NARROW = { width: 236, height: 180 };
const WIDE = { width: 660, height: 200 };
const LABEL_HEIGHT = 16;
const LABEL_GAP = 5;
const MARKER_CLEAR = 6;

// ── Formatting ──────────────────────────────────────────────────────────────

/** Rates are 0–1 fractions; GPA values are on the school's scale. */
export function formatTrendValue(value: number, format: TrendFormat): string {
  if (format === "pct" && value > 0 && value < 0.0005) return "<0.1%";
  return format === "gpa" ? value.toFixed(2) : `${(value * 100).toFixed(1)}%`;
}

function decimalsFor(step: number): number {
  for (let d = 0; d <= 3; d++) {
    const scaled = step * 10 ** d;
    if (Math.abs(scaled - Math.round(scaled)) < 1e-9) return d;
  }
  return 3;
}

/** Axis text: as many decimals as the step needs, so no two ticks print the same and none is rounded off. */
export function formatTick(value: number, step: number, format: TrendFormat): string {
  if (format === "gpa") return value.toFixed(Math.max(2, decimalsFor(step)));
  return `${(value * 100).toFixed(decimalsFor(step * 100))}%`;
}

// ── Domain ──────────────────────────────────────────────────────────────────

/** Zero-based ticks for a rate: 0% up to a round ceiling at or above the highest value. Steps 1, 2 or 5 × 10^n. */
export function zeroTicks(max: number): number[] {
  const top = Math.min(1, Math.max(max, 0.01));
  const raw = top / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw - 1e-12) ?? 10 * mag;
  const ticks: number[] = [];
  for (let i = 0; i * step <= top + step - 1e-9; i++) {
    const t = Number((i * step).toPrecision(12));
    ticks.push(t);
    if (t >= top - 1e-9) break;
  }
  return ticks;
}

/** Data-hugging GPA ticks: a 0.05, 0.1 or 0.2 step, 3 to 5 lines, never forced to start at 0 or stop at 4.0. */
export function fitTicks(min: number, max: number): number[] {
  let lo = min;
  let hi = max;
  if (hi - lo < 0.1) {
    const mid = (lo + hi) / 2;
    lo = mid - 0.05;
    hi = mid + 0.05;
  }
  for (const step of [0.05, 0.1, 0.2, 0.25, 0.5, 1]) {
    const a = Math.floor(lo / step + 1e-9);
    const b = Math.ceil(hi / step - 1e-9);
    if (b - a + 1 <= 5) {
      const ticks: number[] = [];
      for (let i = a; i <= b; i++) ticks.push(Number((i * step).toFixed(4)));
      if (ticks.length < 3) ticks.push(Number(((b + 1) * step).toFixed(4)));
      return ticks;
    }
  }
  return niceLinearTicks(lo, hi);
}

// ── Model ───────────────────────────────────────────────────────────────────

/** Value labels are 12.5px mono: every glyph is 0.6em wide, plus a little air. */
function estimateWidth(text: string): number {
  return text.length * 7.5 + 4;
}

type Box = { left: number; right: number; top: number; bottom: number };

function overlaps(a: Box, b: Box): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function labelBox(label: RtLabel, size: { width: number; height: number }, edge = label.edge): Box {
  const cx = (label.x / 100) * size.width;
  const cy = (label.y / 100) * size.height;
  const w = estimateWidth(label.text);
  let left: number;
  if (label.place === "side") left = cx + MARKER_CLEAR + 2;
  else if (edge === "start") left = cx - 8;
  else if (edge === "end") left = cx + 8 - w;
  else left = cx - w / 2;
  let top: number;
  if (label.place === "above") top = cy - MARKER_CLEAR - LABEL_HEIGHT;
  else if (label.place === "below") top = cy + MARKER_CLEAR;
  else top = cy - LABEL_HEIGHT / 2;
  return { left, right: left + w, top, bottom: top + LABEL_HEIGHT };
}

function markerBox(marker: RtMarker, size: { width: number; height: number }): Box {
  const cx = (marker.x / 100) * size.width;
  const cy = (marker.y / 100) * size.height;
  // A 7px square turned 45° is 9.9px across; a circle is 8px plus its 1.5px halo (11px). Half of either, rounded: 5px.
  return { left: cx - 5, right: cx + 5, top: cy - 5, bottom: cy + 5 };
}

/**
 * Labels that keep their place at a plot size, highest priority first; the
 * rest are marked thin. With markers given (phone widths), a label may not
 * cover another series' marker either: an edge label first tries sitting
 * centred over its point, and a lower-priority label that still covers one
 * is dropped. The latest year's labels are never dropped.
 */
function thinLabels(
  labels: RtLabel[],
  size: { width: number; height: number },
  eligible: (l: RtLabel) => boolean,
  markers: RtMarker[] = [],
): { dropped: Set<RtLabel>; recentred: Set<RtLabel> } {
  const kept: Box[] = [];
  const dropped = new Set<RtLabel>();
  const recentred = new Set<RtLabel>();
  const order = [...labels].sort((a, b) => a.priority - b.priority || b.yearStart - a.yearStart);
  for (const label of order) {
    if (!eligible(label)) continue;
    const foreign = markers
      .filter((m) => !(m.series === label.series && m.yearStart === label.yearStart))
      .map((m) => markerBox(m, size));
    const blocked = (box: Box) => kept.some((k) => overlaps(k, box)) || foreign.some((m) => overlaps(m, box));
    const box = labelBox(label, size);
    if (!blocked(box)) {
      kept.push(box);
      continue;
    }
    if (label.edge && label.place !== "side") {
      const centred = labelBox(label, size, null);
      if (!blocked(centred)) {
        kept.push(centred);
        recentred.add(label);
        continue;
      }
    }
    if (label.priority === 1 && !kept.some((k) => overlaps(k, box))) kept.push(box);
    else dropped.add(label);
  }
  return { dropped, recentred };
}

function readoutPart(series: TrendSeriesInput, yearStart: number, format: TrendFormat, single: boolean): string {
  const point = series.points.find((p) => p.yearStart === yearStart);
  const name = series.name;
  if (!point) return `${name}: no usable figure`;
  const value = formatTrendValue(point.value, format);
  const detail = point.detail ? ` (${point.detail})` : "";
  return single && !name ? `${value}${detail}` : `${name} ${value}${detail}`;
}

export function gapText(kind: GapKind): string {
  return kind === "not-usable" ? "Report on file; counts not usable" : "Report not on file";
}

export function buildRateTrend({
  slots: slotInput,
  series: seriesInput,
  format,
  domain,
}: {
  /** Every year from the oldest to the newest, oldest first, gaps included. */
  slots: TrendSlotInput[];
  series: TrendSeriesInput[];
  format: TrendFormat;
  domain: TrendDomain;
}): RtModel {
  const n = slotInput.length;
  const xAt = (i: number) => Number((((i + 0.5) / n) * 100).toFixed(4));
  const index = new Map(slotInput.map((s, i) => [s.yearStart, i]));
  const values = seriesInput.flatMap((s) => s.points.map((p) => p.value));
  const tickValues =
    domain === "zero" ? zeroTicks(Math.max(...values, 0)) : fitTicks(Math.min(...values), Math.max(...values));
  const d0 = tickValues[0];
  const d1 = tickValues[tickValues.length - 1];
  const yAt = (v: number) => (d1 === d0 ? 50 : Number(((1 - (v - d0) / (d1 - d0)) * 100).toFixed(4)));
  const step = tickValues.length >= 2 ? tickValues[1] - tickValues[0] : 1;
  const ticks = tickValues.map((t) => ({ y: yAt(t), text: formatTick(t, step, format) }));
  const dense = n > DENSE_YEARS;
  const single = seriesInput.length === 1;

  const primaryYears = new Set(seriesInput[0]?.points.map((p) => p.yearStart) ?? []);
  const series: RtSeries[] = seriesInput.map((s) => {
    const byYear = new Map(s.points.map((p) => [p.yearStart, p.value]));
    // Runs of adjacent calendar slots that all have a value; a missing year ends the run.
    const runs: { i: number; v: number }[][] = [];
    let run: { i: number; v: number }[] = [];
    slotInput.forEach((slot, i) => {
      const v = slot.gap ? undefined : byYear.get(slot.yearStart);
      if (v == null) {
        if (run.length) runs.push(run);
        run = [];
      } else run.push({ i, v });
    });
    if (run.length) runs.push(run);
    const paths = runs
      .filter((r) => r.length >= 2)
      .map((r) => `M${r.map((p) => `${xAt(p.i).toFixed(2)},${yAt(p.v).toFixed(2)}`).join(" L")}`);
    const reported = s.points.filter((p) => primaryYears.has(p.yearStart)).length;
    return {
      key: s.key,
      name: s.name,
      definition: s.definition ?? null,
      marker: s.marker,
      tone: s.tone,
      paths,
      coverage: { reported: s === seriesInput[0] ? reported : s.points.length, of: primaryYears.size },
    };
  });

  const markers: RtMarker[] = [];
  const labels: RtLabel[] = [];
  seriesInput.forEach((s, si) => {
    const pts = s.points.filter((p) => index.has(p.yearStart)).sort((a, b) => a.yearStart - b.yearStart);
    const first = pts[0]?.yearStart;
    const last = pts[pts.length - 1]?.yearStart;
    const minV = Math.min(...pts.map((p) => p.value));
    const maxV = Math.max(...pts.map((p) => p.value));
    // Ties: the latest year holding the low or high is the one labelled.
    const minYear = [...pts].reverse().find((p) => p.value === minV)?.yearStart;
    const maxYear = [...pts].reverse().find((p) => p.value === maxV)?.yearStart;
    const sparse = si > 0 && pts.length <= 4;
    for (const p of pts) {
      const i = index.get(p.yearStart)!;
      const x = xAt(i);
      const y = yAt(p.value);
      const other = seriesInput
        .filter((o) => o !== s)
        .map((o) => o.points.find((q) => q.yearStart === p.yearStart))
        .find((q) => q != null);
      let place: RtLabel["place"] = "above";
      let tight = false;
      if (other) {
        const isHigher = p.value > other.value || (p.value === other.value && si === 0);
        place = isHigher ? "above" : "below";
        const gapPct = Math.abs(yAt(p.value) - yAt(other.value));
        tight = gapPct < 4 && s.marker === "circle";
        // A low value near the baseline: its label below would sit on the year ticks, so put it beside the marker.
        if (place === "below" && y > 88) place = "side";
      }
      markers.push({ series: si, yearStart: p.yearStart, x, y, tight });
      const priority: RtLabel["priority"] =
        p.yearStart === last ? 1 : p.yearStart === first || p.yearStart === minYear || p.yearStart === maxYear || sparse ? 2 : 3;
      labels.push({
        series: si,
        yearStart: p.yearStart,
        x,
        y,
        text: formatTrendValue(p.value, format),
        place,
        priority,
        thinNarrow: false,
        thinDense: false,
        centreNarrow: false,
        edge: i === 0 ? "start" : i === n - 1 && place !== "side" ? "end" : null,
      });
    }
  });

  // Phones always drop p3; long desktop charts drop p3 too. Among what is left, drop anything that would collide.
  const narrow = thinLabels(labels, NARROW, (l) => l.priority < 3, markers);
  const wide = thinLabels(labels, WIDE, (l) => (dense ? l.priority < 3 : true));
  for (const l of labels) {
    l.thinNarrow = narrow.dropped.has(l);
    l.centreNarrow = narrow.recentred.has(l);
    l.thinDense = wide.dropped.has(l);
  }

  // Year ticks at phone widths: every year up to 8, then every 2nd or 3rd, always the first and last.
  const tickStepNarrow = n <= DENSE_YEARS ? 1 : n <= 12 ? 2 : 3;
  const slots: RtSlot[] = slotInput.map((slot, i) => {
    const gap: GapKind | null = slot.gap ? (slot.gap.hasReport ? "not-usable" : "not-reported") : null;
    const keep = i === 0 || i === n - 1 || (i % tickStepNarrow === 0 && n - 1 - i >= tickStepNarrow);
    const year = `Fall ${slot.yearStart}`;
    const parts = gap ? [gapText(gap)] : seriesInput.map((s) => readoutPart(s, slot.yearStart, format, single));
    return {
      yearStart: slot.yearStart,
      x: xAt(i),
      gap,
      tickThin: !keep,
      readout: { year, parts },
      option: gap ? `${year} (no usable figures)` : year,
    };
  });

  const gapKinds = new Set(slots.flatMap((s) => (s.gap ? [s.gap] : [])));
  const gapLegend =
    gapKinds.size === 0
      ? null
      : gapKinds.size === 2
        ? "Missing year"
        : gapKinds.has("not-usable")
          ? "No usable figures"
          : "Report not on file";

  return {
    slots,
    series,
    markers,
    labels,
    ticks,
    dense,
    hasGap: gapKinds.size > 0,
    gapLegend,
    defaultSlot: n - 1,
  };
}

/** Slots from table rows (newest first, gaps named): oldest first for the chart. */
export function slotsFromRows(
  rows: readonly ({ kind: "year"; row: { yearStart: number } } | { kind: "gap"; yearStart: number; hasReport: boolean })[],
): TrendSlotInput[] {
  return rows
    .map((item) =>
      item.kind === "year"
        ? { yearStart: item.row.yearStart, gap: null }
        : { yearStart: item.yearStart, gap: { hasReport: item.hasReport } },
    )
    .sort((a, b) => a.yearStart - b.yearStart);
}
