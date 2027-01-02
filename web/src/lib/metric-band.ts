// PRD 041: the hub's metric band (replaces SchoolFactRibbon on /schools/[id]).
//
// Pure: turns public.school_trend_years rows (or, before that table is
// populated, the hub's existing inputs) into at most eight plain cells.
// MetricBand.tsx only renders what this returns.

import { netPriceShort, type NetPriceDetail, type OutOfStatePrice } from "@/lib/net-price-copy";
import { fallOfCdsYear, submitShareCaption } from "@/lib/submit-share";
import type { ScorecardSummary, SchoolFactUnifiedRow } from "./types";
import { releaseMonth, retainedReleaseId } from "./scorecard-release";
import type { SchoolAcademicProfile } from "./positioning";
import { admissionsScope } from "./admissions-scope";
import { acceptanceRateOf, type SchoolYearFacts } from "./school-summary";
import { pct } from "./acceptance-rate-copy";
import { formatCurrency } from "./format";
import { gateIpedsFact, IPEDS_HIDDEN_QUALITY, STICKER_PRICE_BOUNDS_USD } from "./trend-gates";
import {
  TREND_SPARKLINE_MIN_YEARS,
  segmentChange,
  trendSeries,
  type SchoolTrendYearRow,
  type TrendMetricKey,
  type TrendSeries,
  type TrendSource,
} from "./trend-years";

export type BandCellKey =
  | "admit_rate"
  | "enrolled_share"
  | "enrollment"
  | "grad_rate_6yr"
  | "sat"
  | "act"
  | "retention"
  | "sticker"
  | "net_price"
  | "need_grant"
  | "earnings";

export type BandRangeBar = { low: number; high: number; min: number; max: number; median?: number | null };

export type BandSparkline = {
  /** One run per segment, x = year start; a gap or source switch starts a new run. */
  segments: { x: number; y: number }[][];
  /** "2022–23 to 2025–26". */
  yearSpan: string;
  /** What the line shows, for its tooltip and screen readers: "Trend" or "Share sending the SAT". */
  label: string;
};

/** One of two equal-weight values inside a cell: in-state and out-of-state sticker price (decision D3: B). */
export type BandValueLine = {
  label: string;
  value: string;
  deltaText: string | null;
  sparkline: BandSparkline | null;
};

export type MetricBandCell = {
  key: BandCellKey;
  label: string;
  value: string;
  /** Per-source label printed next to the number: "2025-26 CDS", "2024-25 IPEDS", "Scorecard 2022-23". */
  sourceLabel: string;
  sourceHref: string | null;
  caption: string | null;
  /** Net price only: the cell's label opens the full population definition. */
  detail?: NetPriceDetail;
  deltaText: string | null;
  /** Shown when the line breaks on a change of source. */
  note: string | null;
  rangeBar: BandRangeBar | null;
  sparkline: BandSparkline | null;
  /** When set, the cell shows these lines with equal weight instead of its single value. */
  lines: BandValueLine[] | null;
};

export const MAX_BAND_CELLS = 8;

/**
 * Which cells win when a school has more than eight (PRD 041 decision D2).
 * Undergraduate enrollment and the six-year graduation rate follow the two
 * admissions cells (SEO audit, #622); need-based grant, retention and
 * earnings then show only when a cell ahead of them is missing.
 */
export const BAND_PRIORITY: readonly BandCellKey[] = [
  "admit_rate",
  "enrolled_share",
  "enrollment",
  "grad_rate_6yr",
  "sat",
  "act",
  "sticker",
  "net_price",
  "need_grant",
  "retention",
  "earnings",
];

/**
 * Reading order. Net price sits right after sticker price, and the grant is
 * kept away from sticker price (arrangeBandCells moves it when a missing cell
 * would bring them together), so the band never invites a reader to subtract
 * a grant some students get from a price every student is quoted.
 */
export const BAND_DISPLAY_ORDER: readonly BandCellKey[] = [
  "admit_rate",
  "enrolled_share",
  "enrollment",
  "grad_rate_6yr",
  "sat",
  "act",
  "sticker",
  "net_price",
  "retention",
  "need_grant",
  "earnings",
];

/** Column counts the band uses: four on wide screens, two on narrow ones (tokens.css .cd-band). */
export const BAND_LAYOUT_COLUMNS: readonly number[] = [4, 2];

/**
 * True when cells i and j are next to each other in reading order (what a
 * screen reader announces back to back), or side by side or one above the
 * other in any band layout.
 */
export function cellsTouch(i: number, j: number, count: number): boolean {
  if (i === j) return false;
  if (Math.abs(i - j) === 1) return true;
  for (const maxCols of BAND_LAYOUT_COLUMNS) {
    const cols = Math.min(maxCols, count);
    const [ri, ci, rj, cj] = [Math.floor(i / cols), i % cols, Math.floor(j / cols), j % cols];
    if (ri === rj && Math.abs(ci - cj) === 1) return true;
    if (ci === cj && Math.abs(ri - rj) === 1) return true;
  }
  return false;
}

/**
 * Pick at most eight cells by priority, put them in reading order, and keep
 * the need-based grant from touching sticker price: first by moving the grant
 * alone, then by moving both. Only with three or fewer cells is there no safe
 * layout; the grant is then left out of the band (the cost chart still shows it).
 */
export function arrangeBandCells<T extends { key: BandCellKey }>(cells: readonly T[]): T[] {
  const byKey = new Map(cells.map((cell) => [cell.key, cell]));
  const chosen = new Set(BAND_PRIORITY.filter((key) => byKey.has(key)).slice(0, MAX_BAND_CELLS));
  const ordered = BAND_DISPLAY_ORDER.filter((key) => chosen.has(key)).map((key) => byKey.get(key)!);
  const grantAt = ordered.findIndex((cell) => cell.key === "need_grant");
  if (grantAt === -1 || !chosen.has("sticker")) return ordered;
  const ok = (list: T[]) => {
    const g = list.findIndex((cell) => cell.key === "need_grant");
    const s = list.findIndex((cell) => cell.key === "sticker");
    return !cellsTouch(g, s, list.length);
  };
  if (ok(ordered)) return ordered;
  const grant = ordered[grantAt];
  const rest = ordered.filter((cell) => cell !== grant);
  // Nearest position to the default one, later positions first on a tie.
  const positions = Array.from({ length: rest.length + 1 }, (_, i) => i).sort(
    (a, b) => Math.abs(a - grantAt) - Math.abs(b - grantAt) || b - a,
  );
  for (const at of positions) {
    const candidate = [...rest.slice(0, at), grant, ...rest.slice(at)];
    if (ok(candidate)) return candidate;
  }
  // Move sticker price as well: try every pair of positions, least total
  // displacement from the reading order first (four cells: corners 0 and 3).
  const stickerAt = ordered.findIndex((cell) => cell.key === "sticker");
  const sticker = ordered[stickerAt];
  const others = ordered.filter((cell) => cell !== grant && cell !== sticker);
  let best: { list: T[]; cost: number } | null = null;
  for (let s = 0; s < ordered.length; s++) {
    for (let g = 0; g < ordered.length; g++) {
      if (s === g) continue;
      const list: T[] = [];
      let k = 0;
      for (let i = 0; i < ordered.length; i++) list.push(i === s ? sticker : i === g ? grant : others[k++]);
      if (!ok(list)) continue;
      const cost = Math.abs(s - stickerAt) + Math.abs(g - grantAt);
      if (!best || cost < best.cost) best = { list, cost };
    }
  }
  return best ? best.list : rest;
}

// ── Formatting ──────────────────────────────────────────────────────────────

const MINUS = "−";

/** "2022-23" → "2022–23". */
function academic(year: string): string {
  return year.replace("-", "–");
}

function wholePct(rate01: number): string {
  return `${Math.round(rate01 * 100)}%`;
}

/** Percentage-point change between two shown values, never a percent change. */
function pointsDelta(fromShown: number, toShown: number, since: string): string {
  const d = Math.round((toShown - fromShown) * 10) / 10;
  if (d === 0) return `No change since ${since}`;
  const size = Number.isInteger(d) ? String(Math.abs(d)) : Math.abs(d).toFixed(1);
  return `${d > 0 ? "+" : MINUS}${size} pts since ${since}`;
}

function dollarsDelta(from: number, to: number, since: string): string {
  const d = Math.round(to) - Math.round(from);
  if (d === 0) return `No change since ${since}`;
  return `${d > 0 ? "+" : MINUS}${formatCurrency(Math.abs(d))} since ${since}`;
}

type DeltaStyle = "pct1" | "pctWhole" | "usd";

/** Rates shown to one decimal (admit rate, enrolled share), so the delta uses the same rounding. */
function shownPct1(rate01: number): number {
  return Number((rate01 * 100).toFixed(1));
}

/** C1 and C9 describe a fall entering class; other CDS and IPEDS figures an academic year. */
const FALL_METRICS: ReadonlySet<TrendMetricKey> = new Set([
  "admit_rate",
  "enrolled_share",
  "sat_submit_rate",
  "act_submit_rate",
]);

/** The cell's line, change and break note from one series, when its history allows. */
function trendParts(
  series: TrendSeries,
  style: DeltaStyle,
): Pick<MetricBandCell, "sparkline" | "deltaText" | "note"> {
  const none = { sparkline: null, deltaText: null, note: null };
  if (series.isLevelOnly) return none;
  const points = series.segments.flatMap((segment) => segment.points);
  if (points.length < TREND_SPARKLINE_MIN_YEARS) return none;
  const scale = series.unit === "rate" ? 100 : 1;
  const sparkline: BandSparkline = {
    segments: series.segments.map((segment) => segment.points.map((p) => ({ x: p.yearStart, y: p.value * scale }))),
    yearSpan: `${academic(points[0].academicYear)} to ${academic(points[points.length - 1].academicYear)}`,
    label: "Trend",
  };
  // The line breaks at every gap and source switch, but the change runs over
  // the newest same-source run: across a missing year when the source stays
  // the same (so it matches the year span and the summary paragraph), never
  // across a change of source.
  const newestSource = series.segments[series.segments.length - 1].source;
  let runStart = series.segments.length - 1;
  while (runStart > 0 && series.segments[runStart - 1].source === newestSource) runStart--;
  const run = series.segments.slice(runStart);
  const change = segmentChange(series, { ...run[0], points: run.flatMap((segment) => segment.points) });
  let deltaText: string | null = null;
  if (change) {
    const since = FALL_METRICS.has(series.metric) ? `fall ${change.from.yearStart}` : academic(change.from.academicYear);
    if (style === "usd") deltaText = dollarsDelta(change.from.value, change.to.value, since);
    else if (style === "pct1") deltaText = pointsDelta(shownPct1(change.from.value), shownPct1(change.to.value), since);
    else deltaText = pointsDelta(Math.round(change.from.value * 100), Math.round(change.to.value * 100), since);
  }
  const sources = new Set(series.segments.map((segment) => segment.source));
  const note = sources.size > 1 ? sourceSwitchNote(series.segments.map((segment) => segment.source)) : null;
  return { sparkline, deltaText, note };
}

const SOURCE_WORDS: Record<TrendSource, string> = {
  cds: "the school's Common Data Set",
  ipeds: "federal IPEDS data",
  scorecard: "College Scorecard",
};

function sourceSwitchNote(order: TrendSource[]): string {
  const switches: string[] = [];
  for (let i = 1; i < order.length; i++) {
    if (order[i] !== order[i - 1]) switches.push(`from ${SOURCE_WORDS[order[i - 1]]} to ${SOURCE_WORDS[order[i]]}`);
  }
  return `Line breaks where the source changes ${switches.join(", then ")}.`;
}

export type SchoolControl = "public" | "private" | "unknown";

/** Public or private, from the IPEDS `control` (else `sector`) label the hub already loads. */
export function schoolControl(
  federalFacts: readonly Pick<SchoolFactUnifiedRow, "field_key" | "value_label">[] | null | undefined,
): SchoolControl {
  const label = (key: string) =>
    (federalFacts ?? []).find((fact) => fact.field_key === key)?.value_label?.trim().toLowerCase() ?? "";
  const text = label("control") || label("sector");
  if (text.startsWith("public")) return "public";
  if (text.startsWith("private")) return "private";
  return "unknown";
}

/**
 * "In-state" and "out-of-state" only for a confirmed public college; anyone
 * else publishes one price. A public college with both shows the two with
 * equal weight under "Sticker price" (decision D3: B).
 */
export function stickerLabel(control: SchoolControl, which: "in" | "out" | "both" = "in"): string {
  if (control !== "public") return "Published sticker price";
  if (which === "both") return "Sticker price";
  return which === "in" ? "In-state sticker price" : "Out-of-state sticker price";
}

const STICKER_CAPTION = "Living on campus, before aid";

type StickerPrice = {
  value: number;
  yearStart: number;
  academicYear: string;
  sourceYearLabel: string;
  sourceHref: string | null;
  /** Line and change, from the trend table only. */
  trend: Pick<MetricBandCell, "sparkline" | "deltaText" | "note"> | null;
};

/**
 * The sticker-price cell, shared by the trend and fallback paths. Public
 * colleges with both prices get two equal lines; each line names its own year
 * when the two years differ.
 */
function stickerCell(control: SchoolControl, inState: StickerPrice | null, outOfState: StickerPrice | null): MetricBandCell | null {
  if (control !== "public") {
    const price = inState ?? outOfState;
    if (!price) return null;
    return cell("sticker", {
      label: stickerLabel(control),
      value: formatCurrency(price.value),
      sourceLabel: price.sourceYearLabel,
      sourceHref: price.sourceHref,
      caption: STICKER_CAPTION,
      ...(price.trend ?? {}),
    });
  }
  if (inState && outOfState) {
    const newer = outOfState.yearStart > inState.yearStart ? outOfState : inState;
    const sameYear = inState.yearStart === outOfState.yearStart;
    const line = (label: string, price: StickerPrice): BandValueLine => ({
      label: sameYear || price === newer ? label : `${label} (${academic(price.academicYear)})`,
      value: formatCurrency(price.value),
      deltaText: price.trend?.deltaText ?? null,
      sparkline: price.trend?.sparkline ?? null,
    });
    const lines = [line("In-state", inState), line("Out-of-state", outOfState)];
    return cell("sticker", {
      label: stickerLabel(control, "both"),
      value: lines.map((l) => `${l.label} ${l.value}`).join(" \u00b7 "),
      sourceLabel: newer.sourceYearLabel,
      sourceHref: newer.sourceHref,
      caption: STICKER_CAPTION,
      note: inState.trend?.note ?? outOfState.trend?.note ?? null,
      lines,
    });
  }
  const price = inState ?? outOfState;
  if (!price) return null;
  return cell("sticker", {
    label: stickerLabel(control, inState ? "in" : "out"),
    value: formatCurrency(price.value),
    sourceLabel: price.sourceYearLabel,
    sourceHref: price.sourceHref,
    caption: STICKER_CAPTION,
    ...(price.trend ?? {}),
  });
}

const NEED_GRANT_LABEL = "Average need-based grant for students receiving need-based aid";
const EARNINGS_CAPTION = "Students who received federal aid";

export function netPriceHeading(control: SchoolControl): string {
  return control === "public" ? "Average in-state net price" : "Average net price";
}

function sourceHref(schoolId: string, source: TrendSource, academicYear: string, section: string): string {
  if (source === "cds") return `/schools/${schoolId}/${academicYear}#sec-${section}`;
  if (source === "ipeds") return "#federal-baseline-heading";
  return "#outcomes";
}

function cell(key: BandCellKey, fields: Partial<MetricBandCell> & Pick<MetricBandCell, "label" | "value" | "sourceLabel">): MetricBandCell {
  return {
    key,
    sourceHref: null,
    caption: null,
    deltaText: null,
    note: null,
    rangeBar: null,
    sparkline: null,
    lines: null,
    ...fields,
  };
}

// ── Enrollment and six-year graduation rate (#622) ─────────────────────────

/** The newest federal fact with a usable number, by data year. */
function newestFact(
  federalFacts: readonly SchoolFactUnifiedRow[] | null | undefined,
  key: string,
  ok: (v: number) => boolean,
): SchoolFactUnifiedRow | null {
  return (
    (federalFacts ?? [])
      .filter((f) => f.field_key === key && f.value_numeric != null && Number.isFinite(f.value_numeric) && ok(f.value_numeric))
      .sort((a, b) => a.data_year - b.data_year)
      .at(-1) ?? null
  );
}

/** True when the IPEDS sector label says four-year (or more). */
function isFourYear(federalFacts: readonly SchoolFactUnifiedRow[] | null | undefined): boolean {
  const sector =
    (federalFacts ?? [])
      .filter((f) => f.field_key === "sector" && f.value_label != null)
      .sort((a, b) => a.data_year - b.data_year)
      .at(-1)
      ?.value_label?.toLowerCase() ?? "";
  return /4-year|four-year/.test(sector);
}

export type EnrollmentGradFacts = {
  /** Undergraduate headcount. */
  undergradEnrollment: number | null;
  /** Total headcount, IPEDS only; null when not larger than the undergraduate count. */
  totalEnrollment: number | null;
  /** Fall term of the IPEDS count, e.g. 2024; null for Scorecard. */
  enrollmentFall: number | null;
  enrollmentSource: "ipeds" | "scorecard" | null;
  enrollmentSourceLabel: string | null;
  /** Six-year graduation rate as a fraction on [0, 1]. */
  gradRate6yr: number | null;
  gradRateSource: "ipeds" | "scorecard" | null;
  gradRateSourceLabel: string | null;
  /** Which IPEDS measure supplied the rate: bachelor's-seeking cohort or 150% of normal time at a four-year school. */
  gradRateMeasure: "bachelor_6yr" | "total_150pct" | "scorecard" | null;
};

/**
 * Undergraduate enrollment and the six-year graduation rate, from the IPEDS
 * facts the hub already loads, falling back to College Scorecard. IPEDS
 * stores rates as 0–100 percentages (DRVGR `unit="percent"`, like retention);
 * Scorecard stores fractions. Both come back as a fraction here. The IPEDS
 * 150%-of-normal-time rate is six years only at a four-year school, so it is
 * used only when the sector says four-year.
 */
export function enrollmentGradFacts({
  federalFacts,
  scorecard,
}: {
  federalFacts?: readonly SchoolFactUnifiedRow[] | null;
  scorecard?: ScorecardSummary | null;
}): EnrollmentGradFacts {
  const out: EnrollmentGradFacts = {
    undergradEnrollment: null,
    totalEnrollment: null,
    enrollmentFall: null,
    enrollmentSource: null,
    enrollmentSourceLabel: null,
    gradRate6yr: null,
    gradRateSource: null,
    gradRateSourceLabel: null,
    gradRateMeasure: null,
  };
  const ug = newestFact(federalFacts, "undergraduate_enrollment", (v) => v > 0);
  if (ug?.value_numeric != null) {
    out.undergradEnrollment = Math.round(ug.value_numeric);
    out.enrollmentFall = ug.data_year;
    out.enrollmentSource = "ipeds";
    out.enrollmentSourceLabel = `Fall ${ug.data_year} IPEDS`;
    const total = (federalFacts ?? []).find(
      (f) => f.field_key === "total_enrollment" && f.data_year === ug.data_year && f.value_numeric != null,
    )?.value_numeric;
    if (total != null && Number.isFinite(total) && Math.round(total) > out.undergradEnrollment) {
      out.totalEnrollment = Math.round(total);
    }
  } else if (scorecard?.enrollment != null && Number.isFinite(scorecard.enrollment) && scorecard.enrollment > 0) {
    out.undergradEnrollment = Math.round(scorecard.enrollment);
    out.enrollmentSource = "scorecard";
    out.enrollmentSourceLabel = scorecardSourceLabel(scorecard);
  }

  const pctOk = (v: number) => v > 0 && v <= 100;
  const bachelor = newestFact(federalFacts, "bachelor_6yr_grad_rate", pctOk);
  const total150 = isFourYear(federalFacts) ? newestFact(federalFacts, "graduation_rate_total_150pct", pctOk) : null;
  const ipedsRate = bachelor ?? total150;
  if (ipedsRate?.value_numeric != null) {
    out.gradRate6yr = ipedsRate.value_numeric / 100;
    out.gradRateSource = "ipeds";
    out.gradRateSourceLabel = `${ipedsRate.collection_year} IPEDS`;
    out.gradRateMeasure = bachelor ? "bachelor_6yr" : "total_150pct";
  } else if (scorecard?.graduation_rate_6yr != null && scorecard.graduation_rate_6yr > 0 && scorecard.graduation_rate_6yr <= 1) {
    out.gradRate6yr = scorecard.graduation_rate_6yr;
    out.gradRateSource = "scorecard";
    out.gradRateSourceLabel = scorecardSourceLabel(scorecard);
    out.gradRateMeasure = "scorecard";
  }
  return out;
}

function scorecardSourceLabel(scorecard: ScorecardSummary | null | undefined): string {
  const retained = retainedReleaseId(scorecard);
  return retained
    ? `Scorecard, ${releaseMonth(retained)} release`
    : `Scorecard ${scorecard?.scorecard_data_year}`;
}

const GRAD_RATE_CAPTIONS: Record<NonNullable<EnrollmentGradFacts["gradRateMeasure"]>, string> = {
  bachelor_6yr: "Full-time first-time bachelor's students",
  total_150pct: "Full-time first-time students, within 150% of normal time",
  scorecard: "Full-time first-time students",
};

/** The enrollment and graduation-rate cells; none for an administrative unit, whose figures are not one campus's. */
export function enrollmentGradCells({
  federalFacts,
  scorecard,
  administrativeUnit = false,
}: {
  federalFacts?: readonly SchoolFactUnifiedRow[] | null;
  scorecard?: ScorecardSummary | null;
  administrativeUnit?: boolean;
}): MetricBandCell[] {
  if (administrativeUnit) return [];
  const facts = enrollmentGradFacts({ federalFacts, scorecard });
  const cells: MetricBandCell[] = [];
  if (facts.undergradEnrollment != null && facts.enrollmentSourceLabel) {
    cells.push(
      cell("enrollment", {
        label: "Undergraduate enrollment",
        value: facts.undergradEnrollment.toLocaleString("en-US"),
        sourceLabel: facts.enrollmentSourceLabel,
        sourceHref: facts.enrollmentSource === "ipeds" ? "#federal-baseline-heading" : "#outcomes",
        caption: facts.totalEnrollment != null ? `${facts.totalEnrollment.toLocaleString("en-US")} total` : null,
      }),
    );
  }
  if (facts.gradRate6yr != null && facts.gradRateSourceLabel && facts.gradRateMeasure) {
    cells.push(
      cell("grad_rate_6yr", {
        label: "Graduate within six years",
        value: wholePct(facts.gradRate6yr),
        sourceLabel: facts.gradRateSourceLabel,
        sourceHref: facts.gradRateSource === "ipeds" ? "#federal-baseline-heading" : "#outcomes",
        caption: GRAD_RATE_CAPTIONS[facts.gradRateMeasure],
      }),
    );
  }
  return cells;
}

// A change spanning a scoped filing would imply comparable populations.
function admissionsTrend(school: string, series: TrendSeries) {
  const parts = trendParts(series, "pct1");
  const scoped = series.segments.some((s) =>
    s.source === "cds" && s.points.some((p) => admissionsScope(school, p.academicYear)));
  if (!scoped) return parts;
  const latest = series.latest;
  const current = latest?.source === "cds" && admissionsScope(school, latest.academicYear);
  return { sparkline: null, deltaText: null, note: current || parts.note };
}

// ── From school_trend_years ─────────────────────────────────────────────────

export function buildTrendBandCells({
  schoolId,
  schoolName,
  rows,
  control,
  outOfState,
  administrativeUnit = false,
  federalFacts,
  scorecard,
}: {
  schoolId: string;
  /** Named in the SAT and ACT captions. */
  schoolName: string;
  rows: readonly SchoolTrendYearRow[];
  control: SchoolControl;
  /** For the net price panel. */
  outOfState?: OutOfStatePrice | null;
  /** Belt and braces: the builder already suppresses CDS rows for administrative units. */
  administrativeUnit?: boolean;
  /** For the enrollment and graduation-rate cells, which school_trend_years does not carry. */
  federalFacts?: readonly SchoolFactUnifiedRow[] | null;
  scorecard?: ScorecardSummary | null;
}): MetricBandCell[] {
  const usable = administrativeUnit ? rows.filter((row) => row.source !== "cds") : rows;
  const series = (metric: TrendMetricKey) => trendSeries(usable, metric);
  const cells: MetricBandCell[] = [];

  const admit = series("admit_rate");
  if (admit.latest) {
    const applicants = series("applicants").latest;
    const admitted = series("admitted").latest;
    const sameYear = applicants && admitted && applicants.yearStart === admit.latest.yearStart && admitted.yearStart === admit.latest.yearStart;
    cells.push(
      cell("admit_rate", {
        label: "Share of applicants admitted",
        value: pct(admit.latest.value),
        sourceLabel: admit.latest.sourceYearLabel,
        sourceHref: sourceHref(schoolId, admit.latest.source, admit.latest.academicYear, "C"),
        caption: sameYear
          ? `${admitted.value.toLocaleString("en-US")} of ${applicants.value.toLocaleString("en-US")} applicants`
          : null,
        ...admissionsTrend(schoolId, admit),
      }),
    );
  }

  const share = series("enrolled_share");
  if (share.latest) {
    const enrolled = series("enrolled").latest;
    cells.push(
      cell("enrolled_share", {
        label: "Share of admitted students who enrolled",
        value: pct(share.latest.value),
        sourceLabel: share.latest.sourceYearLabel,
        sourceHref: sourceHref(schoolId, share.latest.source, share.latest.academicYear, "C"),
        caption:
          enrolled && enrolled.yearStart === share.latest.yearStart
            ? `${enrolled.value.toLocaleString("en-US")} enrolled`
            : null,
        ...admissionsTrend(schoolId, share),
      }),
    );
  }

  for (const test of ["sat", "act"] as const) {
    const low = series(`${test}_25`).latest;
    const high = series(`${test}_75`).latest;
    if (!low || !high || low.yearStart !== high.yearStart || low.value > high.value) continue;
    const name = test === "sat" ? "SAT" : "ACT";
    const submit = series(`${test}_submit_rate`);
    // The share for the range's own fall, or none.
    const share = submit.segments.flatMap((segment) => segment.points).find((p) => p.yearStart === low.yearStart)?.value;
    if (share === 0) continue;
    // The share's line and change only when they end in that same fall.
    const parts = submit.latest?.yearStart === low.yearStart ? trendParts(submit, "pctWhole") : { sparkline: null, deltaText: null, note: null };
    cells.push(
      cell(test, {
        label: `${name} 25th–75th`,
        value: `${low.value}–${high.value}`,
        sourceLabel: low.sourceYearLabel,
        sourceHref: sourceHref(schoolId, low.source, low.academicYear, "C"),
        caption: submitShareCaption({ test: name, school: schoolName, share, fall: low.yearStart }),
        rangeBar: test === "sat" ? { low: low.value, high: high.value, min: 400, max: 1600 } : { low: low.value, high: high.value, min: 1, max: 36 },
        sparkline: parts.sparkline ? { ...parts.sparkline, label: `Share sending the ${name}` } : null,
        // The line and change describe the share sending the test, not the scores.
        deltaText: parts.deltaText ? `Share sending: ${parts.deltaText.charAt(0).toLowerCase()}${parts.deltaText.slice(1)}` : null,
        note: parts.note,
      }),
    );
  }

  const retention = series("retention_rate");
  if (retention.latest) {
    cells.push(
      cell("retention", {
        label: "First-year students who return",
        value: wholePct(retention.latest.value),
        sourceLabel: retention.latest.sourceYearLabel,
        sourceHref: sourceHref(schoolId, retention.latest.source, retention.latest.academicYear, "B"),
        caption: "Full-time, for a second year",
        ...trendParts(retention, "pctWhole"),
      }),
    );
  }

  const stickerPrice = (metric: TrendMetricKey): StickerPrice | null => {
    const sticker = series(metric);
    const latest = sticker.latest;
    if (!latest) return null;
    return {
      value: latest.value,
      yearStart: latest.yearStart,
      academicYear: latest.academicYear,
      sourceYearLabel: latest.sourceYearLabel,
      sourceHref: sourceHref(schoolId, latest.source, latest.academicYear, "G"),
      trend: trendParts(sticker, "usd"),
    };
  };
  const sticker = stickerCell(control, stickerPrice("sticker_price_in_state"), stickerPrice("sticker_price_out_of_state"));
  if (sticker) cells.push(sticker);

  // Scorecard levels are single snapshots, not trends: no fall-2022 window.
  const level = (metric: TrendMetricKey) => trendSeries(usable, metric, { minYearStart: 0 }).latest;
  const net = level("avg_net_price");
  if (net) {
    cells.push(
      cell("net_price", {
        label: netPriceHeading(control),
        value: formatCurrency(net.value),
        // No year beside net price: the stored Scorecard year is wrong for it.
        sourceLabel: retainedReleaseId(scorecard) ? scorecardSourceLabel(scorecard) : "Scorecard",
        sourceHref: "#outcomes",
        caption: netPriceShort(control),
        detail: { control, outOfState },
      }),
    );
  }

  const grant = series("avg_need_grant");
  if (grant.latest) {
    cells.push(
      cell("need_grant", {
        label: NEED_GRANT_LABEL,
        value: formatCurrency(grant.latest.value),
        sourceLabel: grant.latest.sourceYearLabel,
        sourceHref: sourceHref(schoolId, grant.latest.source, grant.latest.academicYear, "H"),
        ...trendParts(grant, "usd"),
      }),
    );
  }

  const earnings = level("earnings_10yr_median");
  if (earnings) {
    cells.push(
      cell("earnings", {
        label: "Median earnings 10 years after entry",
        value: formatCurrency(earnings.value),
        sourceLabel:
          earnings.source === "scorecard" && retainedReleaseId(scorecard)
            ? scorecardSourceLabel(scorecard)
            : earnings.sourceYearLabel,
        sourceHref: "#outcomes",
        caption: EARNINGS_CAPTION,
      }),
    );
  }

  // Only when the trend rows gave the band something: an empty result is the
  // page's signal to use the fallback builder, which adds these cells itself.
  if (cells.length === 0) return [];
  // Trend rows can outlive the IPEDS table. Keep the source label when
  // FederalBaselineTable has no rows and therefore renders no heading.
  if (!federalFacts?.length) {
    for (const cell of cells) {
      if (cell.sourceHref === "#federal-baseline-heading") cell.sourceHref = null;
    }
  }
  cells.push(...enrollmentGradCells({ federalFacts, scorecard, administrativeUnit }));
  return arrangeBandCells(cells);
}

// ── Fallback: before school_trend_years has rows for this school ────────────

function validScore(n: number | null | undefined, min: number, max: number): number | null {
  if (n == null || !Number.isFinite(n) || n < min || n > max) return null;
  return Math.round(n);
}

const SCORE_RANGE = { sat: { min: 400, max: 1600 }, act: { min: 1, max: 36 } };

/**
 * One test's 25th–75th from a single filing: the facts year when it has both
 * bounds, else the academic profile's. Bounds from different falls are never
 * joined, and the share and median are that same fall's.
 */
export function pickTestRange(
  test: "sat" | "act",
  facts: SchoolYearFacts | null | undefined,
  profile: SchoolAcademicProfile | null | undefined,
): { low: number; high: number; median: number | null; share: number | null; year: string } | null {
  const { min, max } = SCORE_RANGE[test];
  for (const year of [facts?.canonical_year, profile?.cdsYear]) {
    if (!year) continue;
    const own = facts?.canonical_year === year ? facts : null;
    const other = profile?.cdsYear === year ? profile : null;
    const low = validScore(own?.[`${test}CompositeP25`], min, max) ?? validScore(other?.[`${test}CompositeP25`], min, max);
    const high = validScore(own?.[`${test}CompositeP75`], min, max) ?? validScore(other?.[`${test}CompositeP75`], min, max);
    if (low == null || high == null || low > high) continue;
    const mid = validScore(other?.[`${test}CompositeP50`], min, max);
    return {
      low,
      high,
      median: mid != null && mid >= low && mid <= high ? mid : null,
      share: own?.[`${test}SubmitRate`] ?? other?.[`${test}SubmitRate`] ?? null,
      year,
    };
  }
  return null;
}

/**
 * Latest values only, from the inputs the hub already loads. Only the latest
 * CDS year is gated in that data, so there is no sparkline or change here:
 * those wait for the gated table.
 */
export function buildFallbackBandCells({
  schoolId,
  schoolName,
  latestFacts,
  positioningSchool,
  scorecard,
  federalFacts,
  control,
  outOfState,
  administrativeUnit = false,
}: {
  schoolId: string;
  /** Named in the SAT and ACT captions. */
  schoolName: string;
  latestFacts: SchoolYearFacts | null;
  positioningSchool?: SchoolAcademicProfile | null;
  scorecard?: ScorecardSummary | null;
  federalFacts?: readonly SchoolFactUnifiedRow[];
  control: SchoolControl;
  /** For the net price panel. */
  outOfState?: OutOfStatePrice | null;
  /** Leaves out the campus-level enrollment and graduation-rate cells. */
  administrativeUnit?: boolean;
}): MetricBandCell[] {
  const cells: MetricBandCell[] = [];
  const cdsYear = latestFacts?.canonical_year ?? positioningSchool?.cdsYear ?? null;
  const cdsLabel = cdsYear ? `${cdsYear} CDS` : "CDS";
  const cdsHref = (section: string) => (cdsYear ? `/schools/${schoolId}/${cdsYear}#sec-${section}` : null);

  const admit = latestFacts ? acceptanceRateOf(latestFacts) : positioningSchool?.acceptanceRate ?? null;
  if (admit != null && admit > 0 && admit <= 1) {
    cells.push(
      cell("admit_rate", {
        label: "Share of applicants admitted",
        value: pct(admit),
        sourceLabel: cdsLabel,
        sourceHref: cdsHref("C"),
        note: admissionsScope(schoolId, cdsYear),
        caption:
          latestFacts?.applied && latestFacts.admitted != null
            ? `${latestFacts.admitted.toLocaleString("en-US")} of ${latestFacts.applied.toLocaleString("en-US")} applicants`
            : null,
      }),
    );
  }

  const admitted = latestFacts?.admitted ?? null;
  const enrolled = latestFacts?.enrolledFirstYear ?? null;
  if (admitted != null && enrolled != null && admitted > 0 && enrolled > 0 && enrolled <= admitted) {
    cells.push(
      cell("enrolled_share", {
        label: "Share of admitted students who enrolled",
        value: pct(enrolled / admitted),
        sourceLabel: cdsLabel,
        sourceHref: cdsHref("C"),
        note: admissionsScope(schoolId, cdsYear),
        caption: `${enrolled.toLocaleString("en-US")} enrolled`,
      }),
    );
  }

  cells.push(...enrollmentGradCells({ federalFacts, scorecard, administrativeUnit }));

  for (const [key, name] of [["sat", "SAT"], ["act", "ACT"]] as const) {
    const range = pickTestRange(key, latestFacts, positioningSchool);
    if (!range || range.share === 0) continue;
    const { low, high, median, share, year } = range;
    cells.push(
      cell(key, {
        label: `${name} 25th–75th`,
        value: `${low}–${high}`,
        sourceLabel: `${year} CDS`,
        sourceHref: `/schools/${schoolId}/${year}#sec-C`,
        caption: submitShareCaption({ test: name, school: schoolName, share, fall: fallOfCdsYear(year) }),
        rangeBar: { low, high, ...SCORE_RANGE[key], median },
      }),
    );
  }

  const ipedsRetention = (federalFacts ?? [])
    .filter((f) => f.field_key === "retention_rate_full_time" && f.value_numeric != null && f.value_numeric > 0 && f.value_numeric <= 100)
    .sort((a, b) => a.data_year - b.data_year)
    .at(-1);
  if (scorecard?.retention_rate_ft != null && scorecard.retention_rate_ft > 0 && scorecard.retention_rate_ft <= 1) {
    cells.push(
      cell("retention", {
        label: "First-year students who return",
        value: wholePct(scorecard.retention_rate_ft),
        sourceLabel: scorecardSourceLabel(scorecard),
        sourceHref: "#outcomes",
        caption: "Full-time, for a second year",
      }),
    );
  } else if (ipedsRetention?.value_numeric != null) {
    cells.push(
      cell("retention", {
        label: "First-year students who return",
        value: `${Math.round(ipedsRetention.value_numeric)}%`,
        sourceLabel: `${ipedsRetention.collection_year} IPEDS`,
        sourceHref: "#federal-baseline-heading",
        caption: "Full-time, for a second year",
      }),
    );
  }

  const ipedsPrice = (key: string): StickerPrice | null => {
    const fact = (federalFacts ?? [])
      .filter((f) => f.field_key === key && f.value_numeric != null)
      .sort((a, b) => a.data_year - b.data_year)
      .at(-1);
    const v = fact?.value_numeric ?? null;
    return fact && v != null && v >= STICKER_PRICE_BOUNDS_USD.min && v <= STICKER_PRICE_BOUNDS_USD.max
      ? {
          value: v,
          yearStart: fact.data_year,
          academicYear: fact.collection_year,
          sourceYearLabel: `${fact.collection_year} IPEDS`,
          sourceHref: "#federal-baseline-heading",
          trend: null,
        }
      : null;
  };
  const sticker = stickerCell(
    control,
    ipedsPrice("total_price_in_state_on_campus"),
    ipedsPrice("total_price_out_of_state_on_campus"),
  );
  if (sticker) cells.push(sticker);

  if (scorecard?.avg_net_price != null && scorecard.avg_net_price > 0) {
    cells.push(
      cell("net_price", {
        label: netPriceHeading(control),
        value: formatCurrency(scorecard.avg_net_price),
        sourceLabel: retainedReleaseId(scorecard) ? scorecardSourceLabel(scorecard) : "Scorecard",
        sourceHref: "#outcomes",
        caption: netPriceShort(control),
        detail: { control, outOfState },
      }),
    );
  }

  if (scorecard?.earnings_10yr_median != null && scorecard.earnings_10yr_median > 0) {
    cells.push(
      cell("earnings", {
        label: "Median earnings 10 years after entry",
        value: formatCurrency(scorecard.earnings_10yr_median),
        sourceLabel: scorecardSourceLabel(scorecard),
        sourceHref: "#outcomes",
        caption: EARNINGS_CAPTION,
      }),
    );
  }

  return arrangeBandCells(cells);
}

// ── Lightweight federal baseline strip for directory-only school pages ───────

function newestSharedIpedsAdmissions(
  federalFacts: readonly SchoolFactUnifiedRow[] | null | undefined,
): { rate: number; applied: number | null; admitted: number | null; yearLabel: string } | null {
  const usable = (facts: readonly SchoolFactUnifiedRow[], key: string) =>
    facts
      .filter(
        (f) =>
          f.field_key === key &&
          !IPEDS_HIDDEN_QUALITY.has(f.quality_flag ?? "") &&
          f.value_numeric != null &&
          Number.isFinite(f.value_numeric),
      )
      .sort((a, b) => a.data_year - b.data_year);

  const facts = federalFacts ?? [];
  const appsByYear = new Map(usable(facts, "applicants_total").map((f) => [f.data_year, f]));
  const admByYear = new Map(usable(facts, "admissions_total").map((f) => [f.data_year, f]));
  const sharedYears = [...appsByYear.keys()]
    .filter((y) => admByYear.has(y))
    .sort((a, b) => b - a);
  for (const year of sharedYears) {
    const aRow = appsByYear.get(year)!;
    const dRow = admByYear.get(year)!;
    const applied = aRow.value_numeric!;
    const admitted = dRow.value_numeric!;
    if (applied > 0 && admitted >= 0 && admitted <= applied) {
      return {
        rate: admitted / applied,
        applied: Math.round(applied),
        admitted: Math.round(admitted),
        yearLabel: `${aRow.collection_year} IPEDS`,
      };
    }
  }
  const directRate = usable(facts, "admit_rate_total")
    .filter((f) => f.value_numeric! > 0 && f.value_numeric! <= 100)
    .at(-1);
  if (directRate && directRate.value_numeric != null) {
    return {
      rate: directRate.value_numeric / 100,
      applied: null,
      admitted: null,
      yearLabel: `${directRate.collection_year} IPEDS`,
    };
  }
  return null;
}

/**
 * Up to four verified federal snapshot cells (IPEDS + College Scorecard) for
 * directory-only profiles that do not yet have a Common Data Set on file.
 * Never prints CDS terminology or unverified institutional claims.
 */
export function buildDirectoryFederalBandCells({
  control,
  federalFacts,
  scorecard,
  outOfState,
}: {
  control: SchoolControl;
  federalFacts?: readonly SchoolFactUnifiedRow[] | null;
  scorecard?: ScorecardSummary | null;
  outOfState?: OutOfStatePrice | null;
}): MetricBandCell[] {
  const cells: MetricBandCell[] = [];
  const adm = newestSharedIpedsAdmissions(federalFacts);
  if (adm) {
    cells.push(
      cell("admit_rate", {
        label: "Share of applicants admitted",
        value: pct(adm.rate),
        sourceLabel: adm.yearLabel,
        sourceHref: "#federal-baseline-heading",
        caption:
          adm.applied != null && adm.admitted != null
            ? `${adm.admitted.toLocaleString("en-US")} of ${adm.applied.toLocaleString("en-US")} applicants`
            : "Federal IPEDS admissions count",
      }),
    );
  }

  const gatedIpedsPrice = (key: string): StickerPrice | null => {
    const fact = (federalFacts ?? [])
      .filter((f) => f.field_key === key && f.value_numeric != null)
      .sort((a, b) => a.data_year - b.data_year)
      .at(-1);
    if (!fact) return null;
    const outcome = gateIpedsFact(fact);
    if (outcome.value == null) return null;
    return {
      value: outcome.value,
      yearStart: fact.data_year,
      academicYear: fact.collection_year,
      sourceYearLabel: `${fact.collection_year} IPEDS`,
      sourceHref: "#federal-baseline-heading",
      trend: null,
    };
  };
  const sticker = stickerCell(
    control,
    gatedIpedsPrice("total_price_in_state_on_campus"),
    gatedIpedsPrice("total_price_out_of_state_on_campus"),
  );
  if (sticker) cells.push(sticker);

  if (scorecard?.avg_net_price != null && scorecard.avg_net_price > 0) {
    cells.push(
      cell("net_price", {
        label: netPriceHeading(control),
        value: formatCurrency(scorecard.avg_net_price),
        sourceLabel: retainedReleaseId(scorecard) ? scorecardSourceLabel(scorecard) : "Scorecard",
        sourceHref: "#outcomes",
        caption: netPriceShort(control),
        detail: { control, outOfState },
      }),
    );
  }

  const fedGrad = enrollmentGradCells({ federalFacts, scorecard, administrativeUnit: false }).find(
    (c) => c.key === "grad_rate_6yr",
  );
  if (fedGrad) cells.push(fedGrad);

  return arrangeBandCells(cells).slice(0, 4);
}
