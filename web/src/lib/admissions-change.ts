// Pure data and geometry for the Admissions over time chart on the school
// page: applicant, admitted and enrolled counts as the percentage change since
// one shared base year, plus the actual-counts ledger beside it.
//
// Like rate-trend.ts, everything is computed on the server and handed to the
// client island as plain data, so the first paint already has every line,
// marker, end label and the latest year's ledger. Positions are percentages of
// the plot area: lines live in an SVG with a 0–100 viewBox stretched to the
// box, and markers, labels and ticks are HTML at the same percentages, so text
// stays in real CSS pixels at every width.

import { DENSE_YEARS } from "./rate-trend";
import {
  formatPctChange,
  formatValue,
  pctChange,
  pctChangePanel,
  pctChangeTicks,
  valueAt,
  yearSlots,
  type ChartLine,
  type ChartPanel,
  type LineStyle,
  type PctLine,
} from "./trend-charts";

export type AcMarker = "circle" | "diamond" | "square";

export type AcSeries = {
  key: string;
  name: string;
  style: LineStyle;
  marker: AcMarker;
  /** One SVG path per run of two or more adjacent years (viewBox 0 0 100 100). */
  paths: string[];
};

export type AcPoint = {
  series: number;
  yearStart: number;
  /** Centre, percent of the plot width and height. */
  x: number;
  y: number;
  /** A circle on top of another marker at almost the same value: drawn smaller so both shapes show. */
  tight: boolean;
};

export type AcEndLabel = {
  series: number;
  yearStart: number;
  x: number;
  /** The end point's height, percent of the plot. */
  y: number;
  /** Vertical nudge in CSS pixels that keeps end labels apart; the label sits at calc(y% + offset px). */
  offset: number;
  text: string;
  /** "since 2023" when the lines have no shared base year. */
  since: string | null;
};

export type AcChange = { text: string; kind: "pct" | "base" | "none" };

export type AcRow = {
  key: string;
  name: string;
  style: LineStyle;
  /** Null for a line left off the chart. */
  marker: AcMarker | null;
  change: AcChange;
  /** "9,376 → 14,045", "9,376" or "Not reported". */
  counts: string;
  /** "since 2023" (no shared base) or "Not charted". */
  note: string | null;
};

export type AcSlot = {
  yearStart: number;
  x: number;
  /** Hidden among the year ticks at phone widths (long histories keep every few years). */
  tickThin: boolean;
  /** Ledger eyebrow, e.g. "Fall 2022 → Fall 2025". */
  heading: string;
  rows: AcRow[];
  /** "In Fall 2025, 14,045 students applied for 515 enrolled seats." */
  scale: string | null;
  option: string;
  /** Sentence announced when a reader chooses this year. */
  announce: string;
};

export type AcCallout =
  | { text: string; place: "above" | "below"; /** Left edge: column boundary, percent. */ left: number; y: number }
  | { text: string; place: "outside" };

export type AcModel = {
  sharedBaseYear: number | null;
  /** "Change since Fall 2022". */
  title: string;
  /** "Common Data Set, Fall 2022–2025". */
  source: string;
  callout: AcCallout;
  ticks: { y: number; text: string; zero: boolean }[];
  series: AcSeries[];
  points: AcPoint[];
  endLabels: AcEndLabel[];
  slots: AcSlot[];
  /** More than 8 years: short year ticks. */
  dense: boolean;
  defaultSlot: number;
  /** "Enrolled is not charted: ..." when a line has no positive count. */
  omittedNote: string | null;
  ariaLabel: string;
};

const MARKER: Record<LineStyle, AcMarker> = { ink: "circle", accent: "diamond", dashed: "square" };

/** Plot heights the label layout assumes: the phone plot (the smallest) and the desktop plot. */
export const AC_PLOT_HEIGHT = { narrow: 180, wide: 200 };
/** End labels: 12.5px mono, 16px line. Adjacent labels keep at least 18px between centres. */
export const END_LABEL_GAP = 18;
const END_LABEL_LINE = 16;
/** A "since 2023" label has a second 13px line. */
const END_LABEL_GAP_SINCE = 31;
const END_LABEL_LEFT = 9;
const CALLOUT_HEIGHT = 14;
const CALLOUT_INSET = 6;
/** Gap between the 0% rule and the callout: clears a marker (5px half-size) sitting on the rule. */
const CALLOUT_CLEAR = 7;
/**
 * Plot sizes (width × height in CSS px) the baseline callout must clear: the
 * plot at 320px, 375px and up to 640px viewports (phone height), and the
 * two-column and stacked desktop plots.
 */
const CALLOUT_SIZES = [
  { width: 150, height: AC_PLOT_HEIGHT.narrow },
  { width: 210, height: AC_PLOT_HEIGHT.narrow },
  { width: 470, height: AC_PLOT_HEIGHT.narrow },
  { width: 300, height: AC_PLOT_HEIGHT.wide },
  { width: 480, height: AC_PLOT_HEIGHT.wide },
  { width: 720, height: AC_PLOT_HEIGHT.wide },
];

/** 12.5px mono: every glyph is 0.6em wide, plus a little air. */
const endLabelWidth = (text: string) => text.length * 7.5 + 4;
/** 11px mono. */
const calloutWidth = (text: string) => text.length * 6.6 + 4;

type Box = { left: number; right: number; top: number; bottom: number };
const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/**
 * Spread label centres so neighbours are at least `gap` apart, keeping their
 * order and staying as close to where they want to be as the bounds allow.
 * `desired` must already be in top-to-bottom order.
 */
export function dodgeLabels(desired: readonly number[], gap: number, lo: number, hi: number): number[] {
  type Cluster = { first: number; last: number; top: number };
  const place = (c: Cluster) => {
    const k = c.last - c.first + 1;
    const mean = desired.slice(c.first, c.last + 1).reduce((s, v) => s + v, 0) / k;
    const span = (k - 1) * gap;
    c.top = Math.max(lo, Math.min(mean - span / 2, hi - span));
  };
  const clusters: Cluster[] = desired.map((d, i) => ({ first: i, last: i, top: d }));
  clusters.forEach(place);
  for (let merged = true; merged; ) {
    merged = false;
    for (let i = 0; i + 1 < clusters.length; i++) {
      const a = clusters[i];
      const b = clusters[i + 1];
      if (a.top + (a.last - a.first) * gap + gap > b.top + 1e-9) {
        const c = { first: a.first, last: b.last, top: 0 };
        place(c);
        clusters.splice(i, 2, c);
        merged = true;
        break;
      }
    }
  }
  const out: number[] = [];
  for (const c of clusters) for (let i = c.first; i <= c.last; i++) out.push(c.top + (i - c.first) * gap);
  return out;
}

function count(value: number): string {
  return formatValue(value, "count");
}

export function buildAdmissionsChange(panel: Pick<ChartPanel, "lines" | "septemberYear">): AcModel {
  const restricted = panel.septemberYear;
  const pct = pctChangePanel({
    lines: panel.lines.map((line) => {
      if (restricted == null || line.key !== "admitted") return line;
      const segments = line.segments.flatMap((points) => [
        points.filter((p) => p.yearStart < restricted),
        points.filter((p) => p.yearStart > restricted),
      ]).filter((points) => points.length);
      return { ...line, segments };
    }),
  });
  const shared = pct.sharedBaseYear;
  const slotYears = yearSlots(panel);
  const n = slotYears.length;
  const index = new Map(slotYears.map((y, i) => [y, i]));
  const xAt = (i: number) => Number((((i + 0.5) / n) * 100).toFixed(4));

  const tickValues = pctChangeTicks(pct.lines.flatMap((l) => l.segments.flat().map((p) => p.value)));
  const d0 = tickValues[0];
  const d1 = tickValues[tickValues.length - 1];
  const yAt = (v: number) => (d1 === d0 ? 50 : Number(((1 - (v - d0) / (d1 - d0)) * 100).toFixed(4)));
  const ticks = tickValues.map((t) => ({ y: yAt(t), text: formatPctChange(t), zero: t === 0 }));
  const zeroY = yAt(0);

  const series: AcSeries[] = pct.lines.map((line) => ({
    key: line.key,
    name: line.label,
    style: line.style,
    marker: MARKER[line.style],
    paths: line.segments
      .filter((s) => s.length >= 2)
      .map((s) => `M${s.map((p) => `${xAt(index.get(p.yearStart)!).toFixed(2)},${yAt(p.value).toFixed(2)}`).join(" L")}`),
  }));

  const points: AcPoint[] = [];
  pct.lines.forEach((line, si) => {
    for (const p of line.segments.flat()) {
      const y = yAt(p.value);
      const others = pct.lines
        .filter((o) => o !== line)
        .map((o) => valueAt(o, p.yearStart))
        .filter((v): v is number => v != null);
      const tight = series[si].marker === "circle" && others.some((v) => Math.abs(yAt(v) - y) < 3);
      points.push({ series: si, yearStart: p.yearStart, x: xAt(index.get(p.yearStart)!), y, tight });
    }
  });

  // ── End-of-line labels, dodged vertically at the smallest plot height ──
  const endLabels: AcEndLabel[] = pct.lines.flatMap((line, si) => {
    const last = line.segments.at(-1)?.at(-1);
    if (!last) return [];
    return [
      {
        series: si,
        yearStart: last.yearStart,
        x: xAt(index.get(last.yearStart)!),
        y: yAt(last.value),
        offset: 0,
        text: formatPctChange(last.value),
        since: shared == null ? `since ${line.baseYear}` : null,
      },
    ];
  });
  const gap = shared == null ? END_LABEL_GAP_SINCE : END_LABEL_GAP;
  const H = AC_PLOT_HEIGHT.narrow;
  for (const year of new Set(endLabels.map((l) => l.yearStart))) {
    const group = endLabels
      .filter((l) => l.yearStart === year)
      .sort((a, b) => a.y - b.y || a.series - b.series);
    const desired = group.map((l) => (l.y / 100) * H);
    const placed = dodgeLabels(desired, gap, -6, H - 4 - (gap - END_LABEL_GAP));
    group.forEach((l, i) => {
      l.offset = Number((placed[i] - desired[i]).toFixed(2));
    });
  }

  const callout = placeCallout(
    shared != null ? `Fall ${shared} = 0%` : "Each line = 0% in its first year",
    zeroY,
    n,
    points,
    endLabels,
    pct.lines,
    index,
    xAt,
    yAt,
  );

  // ── Ledger, one state per year ──
  const raw = (key: string) => panel.lines.find((l) => l.key === key);
  const tickStepNarrow = n <= DENSE_YEARS ? 1 : n <= 12 ? 2 : 3;
  const slots: AcSlot[] = slotYears.map((year, i) => {
    const heading =
      shared == null
        ? `Fall ${year}`
        : year === shared
          ? `Fall ${shared} (baseline)`
          : year > shared
            ? `Fall ${shared} → Fall ${year}`
            : `Fall ${year}, against Fall ${shared}`;
    const rows: AcRow[] = panel.lines.map((line) => ledgerRow(line, pct.lines.find((l) => l.key === line.key) ?? null, year, shared == null, year === restricted && line.key === "admitted"),
    );
    const applicants = raw("applicants");
    const enrolled = raw("enrolled");
    const a = applicants ? valueAt(applicants, year) : null;
    const e = enrolled ? valueAt(enrolled, year) : null;
    const scale =
      a != null && e != null && a > 0 && e > 0
        ? `In Fall ${year}, ${count(a)} students applied for ${count(e)} enrolled seats.`
        : null;
    const keep = i === 0 || i === n - 1 || (i % tickStepNarrow === 0 && n - 1 - i >= tickStepNarrow);
    const announce = `${heading}. ${rows
      .map((r) => [r.name, r.change.kind === "pct" ? r.change.text : r.change.kind === "base" ? "baseline" : null, r.note, r.counts].filter(Boolean).join(" "))
      .join(". ")}.`;
    return { yearStart: year, x: xAt(i), tickThin: !keep, heading, rows, scale, option: `Fall ${year}`, announce };
  });

  const first = slotYears[0];
  const lastYear = slotYears[n - 1];
  const title = shared != null ? `Change since Fall ${shared}` : "Change since first report";
  const omittedNote = pct.omitted.length
    ? `${listNames(pct.omitted.map((l) => l.label))} ${pct.omitted.length === 1 ? "is" : "are"} not charted: no year has a figure above zero to measure change from. The counts are in the table below.`
    : null;

  const ariaParts = pct.lines.map((line) => {
    const end = line.segments.at(-1)!.at(-1)!;
    const endCount = valueAt({ ...line, segments: line.counts }, end.yearStart);
    return `${line.label} ${formatPctChange(end.value)} by Fall ${end.yearStart}${
      shared == null ? ` since Fall ${line.baseYear}` : ""
    } (${count(line.baseValue)} to ${endCount == null ? "not reported" : count(endCount)})`;
  });
  const ariaLabel = `${title}${n > 0 ? `, Fall ${first} to Fall ${lastYear}` : ""}. ${ariaParts.join("; ")}.`;

  return {
    sharedBaseYear: shared,
    title,
    source: `Common Data Set, Fall ${first === lastYear ? first : `${first}–${lastYear}`}`,
    callout,
    ticks,
    series,
    points,
    endLabels,
    slots,
    dense: n > DENSE_YEARS,
    defaultSlot: n - 1,
    omittedNote,
    ariaLabel,
  };
}

function listNames(names: string[]): string {
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

function ledgerRow(line: ChartLine, plotted: PctLine | null, year: number, perLineBase: boolean, restricted: boolean): AcRow {
  const base = { key: line.key, name: line.label, style: line.style, marker: plotted ? MARKER[line.style] : null };
  const v = valueAt(line, year);
  if (restricted && v != null) {
    return { ...base, marker: null, change: { text: "", kind: "none" }, counts: count(v), note: "September only" };
  }
  if (!plotted) {
    return { ...base, change: { text: "", kind: "none" }, counts: v == null ? "Not reported" : count(v), note: "Not charted" };
  }
  if (v == null) return { ...base, change: { text: "", kind: "none" }, counts: "Not reported", note: null };
  const shared = plotted.baseYear;
  if (year === shared) return { ...base, change: { text: "Baseline", kind: "base" }, counts: count(v), note: null };
  const change: AcChange = { text: formatPctChange(pctChange(v, plotted.baseValue)), kind: "pct" };
  return {
    ...base,
    change,
    counts: year > shared ? `${count(plotted.baseValue)} → ${count(v)}` : count(v),
    note: perLineBase ? `since ${shared}` : null,
  };
}

/**
 * Where the "Fall 2022 = 0%" callout goes: just above or below the 0% rule,
 * starting at a column boundary, at the first place that clears every marker,
 * line, end label and the plot edges at every plot size. When nowhere inside
 * the plot is clear, it moves out of the plot, under the year axis.
 */
function placeCallout(
  text: string,
  zeroY: number,
  n: number,
  points: AcPoint[],
  endLabels: AcEndLabel[],
  lines: PctLine[],
  index: Map<number, number>,
  xAt: (i: number) => number,
  yAt: (v: number) => number,
): AcCallout {
  const w = calloutWidth(text);
  const candidates: { place: "above" | "below"; left: number }[] = [];
  for (let k = 0; k < n; k++) {
    const left = Number(((k / n) * 100).toFixed(4));
    candidates.push({ place: "above", left }, { place: "below", left });
  }
  // Sample every drawn line so text never sits on a stroke.
  const samples: { x: number; y: number }[] = [];
  for (const line of lines) {
    for (const seg of line.segments) {
      for (let j = 0; j + 1 < seg.length; j++) {
        const [a, b] = [seg[j], seg[j + 1]];
        const [xa, xb] = [xAt(index.get(a.yearStart)!), xAt(index.get(b.yearStart)!)];
        const [ya, yb] = [yAt(a.value), yAt(b.value)];
        for (let t = 0; t <= 24; t++) samples.push({ x: xa + ((xb - xa) * t) / 24, y: ya + ((yb - ya) * t) / 24 });
      }
    }
  }
  const clear = (c: { place: "above" | "below"; left: number }) =>
    CALLOUT_SIZES.every(({ width: W, height: H }) => {
      const zero = (zeroY / 100) * H;
      const left = (c.left / 100) * W + CALLOUT_INSET;
      const top = c.place === "above" ? zero - CALLOUT_CLEAR - CALLOUT_HEIGHT : zero + CALLOUT_CLEAR + 1;
      const box = { left, right: left + w, top, bottom: top + CALLOUT_HEIGHT };
      if (box.right > W || box.top < -20 || box.bottom > H - 2) return false;
      for (const p of points) {
        const cx = (p.x / 100) * W;
        const cy = (p.y / 100) * H;
        if (overlaps(box, { left: cx - 5, right: cx + 5, top: cy - 5, bottom: cy + 5 })) return false;
      }
      for (const l of endLabels) {
        const cx = (l.x / 100) * W + END_LABEL_LEFT;
        const cy = (l.y / 100) * H + l.offset;
        const h = l.since ? END_LABEL_GAP_SINCE - 2 : END_LABEL_LINE;
        if (overlaps(box, { left: cx, right: cx + endLabelWidth(l.since ?? l.text), top: cy - h / 2, bottom: cy + h / 2 }))
          return false;
      }
      for (const s of samples) {
        const sx = (s.x / 100) * W;
        const sy = (s.y / 100) * H;
        if (sx > box.left - 2 && sx < box.right + 2 && sy > box.top - 2 && sy < box.bottom + 2) return false;
      }
      return true;
    });
  const found = candidates.find(clear);
  return found ? { text, place: found.place, left: found.left, y: zeroY } : { text, place: "outside" };
}
