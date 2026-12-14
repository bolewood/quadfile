// PRD 041 Rollout step 4: deterministic fact sheets and signal ranking.
//
// Reads only gated rows of public.school_trend_years (gate_status 'passed'),
// as tools/trends/build_school_trend_years.ts wrote them with the site's own
// gates (c1-hub-gate.ts, trend-gates.ts). Nothing here re-reads a CDS cell or
// recomputes a C1, B22, C9 or H2 gate: a suppressed year is simply absent.
//
// Ported from the spike (tools/insights/spike/factsheet.ts, kept unchanged as
// the historical record): same Fact / FactSheet shape, so the spike's 20
// cohort sheets and drafts double as a regression set for checks.ts.
//
// Pure module: no network. run_insights.ts does the reads.

import { createHash } from "node:crypto";
import { share } from "../../web/src/lib/school-summary.ts";
import {
  LEVEL_ONLY_METRICS,
  TREND_DEFAULT_MIN_YEAR_START,
  trendSeries,
  type SchoolTrendYearRow,
  type TrendMetricKey,
  type TrendSource,
} from "../../web/src/lib/trend-years.ts";

/**
 * Bump when the fact sheet, signal ranking, prompt or checks change in a way
 * that should regenerate every paragraph. Part of the input hash.
 */
export const INSIGHT_PIPELINE_VERSION = "2026-12-04.2";

/** D4: A. Trends start at fall 2022 (2022–23); never anchor on fall 2021. */
export const WINDOW_START = TREND_DEFAULT_MIN_YEAR_START;

// ---------------------------------------------------------------- display

export const count = (n: number) => Math.round(n).toLocaleString("en-US");
export const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;
/** 2024 → "2024–25" (en dash, as on the site). */
export const yearLabel = (start: number) => `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
export const fallLabel = (start: number) => `fall ${start}`;
export { share };

/**
 * Drop a machine trailing ".0" from a rate or point display: "5.0%" → "5%",
 * "1.0" → "1", "16.0" → "16"; non-zero tenths stay ("3.2%", "0.5", "7.5%").
 * The paragraph reads these strings, so "up 1 point" rather than "up 1.0 points".
 */
export const trimZeroTenths = (display: string) => display.replace(/\.0+(?=%?$)/, "");

const decimals = (display: string) => /\.(\d+)/.exec(display)?.[1].length ?? 0;
/** The number a display string shows: "$7,602" → 7602, "9.3%" → 9.3. */
export const displayNumber = (display: string) => Number(display.replace(/[^0-9.\-]/g, ""));

/** Point change between two displayed shares, from the rounded displays ("31% to 24%" is 7 points). */
export function pointsChange(fromDisplay: string, toDisplay: string): { value: number; display: string } {
  const d = Math.max(decimals(fromDisplay), decimals(toDisplay));
  const value = Number((displayNumber(toDisplay) - displayNumber(fromDisplay)).toFixed(d));
  return { value, display: trimZeroTenths(Math.abs(value).toFixed(d)) };
}

/** Relative change of a count or dollar amount, whole percent. */
export function relativeChange(from: number, to: number): { value: number; display: string } {
  const value = (to - from) / from;
  return { value, display: `${Math.round(Math.abs(value) * 100)}%` };
}

// ---------------------------------------------------------------- types

export type Unit = "percent" | "dollars" | "count";
export type Source = TrendSource;

export type Point = { yearStart: number; label: string; value: number; display: string };

export type Change = {
  from: Point;
  to: Point;
  /** points for percent facts; relative percent for counts and dollars. */
  unit: "points" | "percent";
  value: number;
  display: string;
  /** Absolute change for dollar and count facts ("$5,777"); null for rates. */
  absoluteDisplay: string | null;
  direction: "up" | "down" | "unchanged";
};

export type PeerStat = {
  bucket: string;
  level: "control+carnegie+band" | "control+carnegie";
  n: number;
  window: string;
  z: number;
} | null;

export type Fact = {
  /** Writer-facing id, also the tag in drafts ("24%{admit_rate}"). */
  id: string;
  /** school_trend_years.metric_key the fact was read from. */
  metric: TrendMetricKey;
  label: string;
  unit: Unit;
  source: Source;
  source_name: string;
  year_range: string;
  series: Point[];
  change: Change | null;
  monotonic: boolean;
  sparkline: boolean;
  gaps: string[];
  level_only: boolean;
  peer_bucket: string | null;
  peer_z_score: number | null;
  peer: PeerStat;
  suppression_flags: string[];
  notes: string[];
};

export type FactSheet = {
  school_id: string;
  name: string;
  ipeds_id: string | null;
  control: "public" | "private";
  carnegie: number | null;
  selectivity_band: string | null;
  combined_filing_note: string | null;
  facts: Fact[];
  /** SAT/ACT 25th–75th for the latest year (band cells; never narrated). */
  ranges: { sat: { year: string; display: string } | null; act: { year: string; display: string } | null };
  /** Every school_trend_years source_document_id the sheet read (ADR 0008 takedown trigger). */
  source_document_ids: string[];
  /** "Based on CDS 2022–23 to 2025–26, IPEDS 2022–23 to 2024–25, and College Scorecard (dollar figures in nominal dollars)". */
  source_summary: string;
  /** Newest CDS year on the sheet ("2025–26"), or null when the sheet has no CDS fact. */
  updated_with_cds_year: string | null;
};

export type OpenAdmissionYear = { yearStart: number; open: boolean };

export type FactSheetInput = {
  schoolId: string;
  name: string;
  ipedsId: string | null;
  control: "public" | "private";
  carnegie: number | null;
  /** campus-filings.ts combinedFilingNote(schoolId). */
  combinedFilingNote: string | null;
  /** The school's school_trend_years rows. Suppressed rows are ignored. */
  rows: readonly SchoolTrendYearRow[];
  /** IPEDS open_admissions_policy by year (ipeds_facts), newest decides. */
  openAdmissions: readonly OpenAdmissionYear[];
};

// ---------------------------------------------------------------- facts

type FactSpec = {
  id: string;
  metric: TrendMetricKey;
  label: string;
  unit: Unit;
  source: Source;
  source_name: string;
  labelFor: (start: number) => string;
};

const SOURCE_NAME: Record<Source, string> = { cds: "Common Data Set", ipeds: "IPEDS", scorecard: "College Scorecard" };
const spec = (id: string, metric: TrendMetricKey, label: string, unit: Unit, source: Source, labelFor: (s: number) => string): FactSpec =>
  ({ id, metric, label, unit, source, source_name: SOURCE_NAME[source], labelFor });

export const SPECS = {
  admit_rate: spec("admit_rate", "admit_rate", "share of applicants admitted", "percent", "cds", fallLabel),
  enrolled_share: spec("enrolled_share", "enrolled_share", "share of admitted students who enrolled", "percent", "cds", fallLabel),
  applicants: spec("applicants", "applicants", "applications", "count", "cds", fallLabel),
  sat_submit: spec("sat_submit", "sat_submit_rate", "share of enrolled first-years who submitted SAT scores", "percent", "cds", fallLabel),
  act_submit: spec("act_submit", "act_submit_rate", "share of enrolled first-years who submitted ACT scores", "percent", "cds", fallLabel),
  retention_cds: spec("retention", "retention_rate", "share of first-year students who returned for a second year", "percent", "cds", yearLabel),
  retention_ipeds: spec("retention", "retention_rate", "share of first-year students who returned for a second year", "percent", "ipeds", fallLabel),
  need_grant: spec("need_grant", "avg_need_grant", "average need-based grant for students receiving need-based aid", "dollars", "cds", yearLabel),
  // D3: B. Public colleges: in-state and out-of-state, both. Private: one published sticker price.
  sticker_in: spec("sticker_price_in_state", "sticker_price_in_state", "in-state sticker price", "dollars", "ipeds", yearLabel),
  sticker_out: spec("sticker_price_out_of_state", "sticker_price_out_of_state", "out-of-state sticker price", "dollars", "ipeds", yearLabel),
  sticker_private: spec("sticker_price", "sticker_price_in_state", "published sticker price", "dollars", "ipeds", yearLabel),
} as const;

const displayOf = (unit: Unit, v: number) => (unit === "percent" ? trimZeroTenths(share(v)) : unit === "dollars" ? dollars(v) : count(v));

/**
 * The same trim on a fact built before it existed (the spike's stored sheets,
 * read by compare_arms.ts): rate levels, endpoints and point changes.
 */
export function trimFactDisplays(f: Fact): Fact {
  if (f.unit !== "percent") return f;
  const pt = (p: Point): Point => ({ ...p, display: trimZeroTenths(p.display) });
  return {
    ...f,
    series: f.series.map(pt),
    change: f.change ? { ...f.change, from: pt(f.change.from), to: pt(f.change.to), display: f.change.unit === "points" ? trimZeroTenths(f.change.display) : f.change.display } : null,
  };
}

export const LARGE_STEP_POINTS = 20;
export const LARGE_STEP_RELATIVE = 0.5;

export function isMonotonic(values: number[], hasGaps: boolean): boolean {
  if (hasGaps || values.length < 3) return false;
  const diffs = values.slice(1).map((v, i) => v - values[i]);
  return diffs.every((d) => d > 0) || diffs.every((d) => d < 0);
}

export type RawPoint = { yearStart: number; value: number };

export function buildFact(s: FactSpec, raw: readonly RawPoint[], flags: string[] = [], notes: string[] = []): Fact | null {
  const inWindow = raw.filter((p) => p.yearStart >= WINDOW_START).sort((a, b) => a.yearStart - b.yearStart);
  if (inWindow.length === 0) return null;
  const series: Point[] = inWindow.map((p) => ({ yearStart: p.yearStart, label: s.labelFor(p.yearStart), value: p.value, display: displayOf(s.unit, p.value) }));
  const gaps: number[] = [];
  for (let i = 1; i < series.length; i++) for (let y = series[i - 1].yearStart + 1; y < series[i].yearStart; y++) gaps.push(y);
  let change: Change | null = null;
  if (series.length >= 2) {
    const from = series[0], to = series[series.length - 1];
    if (s.unit === "percent") {
      const c = pointsChange(from.display, to.display);
      change = { from, to, unit: "points", value: c.value, display: c.display, absoluteDisplay: null, direction: c.value > 0 ? "up" : c.value < 0 ? "down" : "unchanged" };
    } else {
      const fromV = Math.round(from.value), toV = Math.round(to.value);
      const c = relativeChange(fromV, toV);
      change = {
        from, to, unit: "percent", value: c.value, display: c.display,
        absoluteDisplay: s.unit === "dollars" ? dollars(Math.abs(toV - fromV)) : count(Math.abs(toV - fromV)),
        direction: c.display === "0%" ? "unchanged" : toV > fromV ? "up" : "down",
      };
    }
  }
  // Very large one-step moves need a second source or operator sign-off (PRD 041 risks).
  const allFlags = [...flags];
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    const big = s.unit === "percent" ? Math.abs(b.value - a.value) >= LARGE_STEP_POINTS / 100 : a.value > 0 && Math.abs(b.value / a.value - 1) >= LARGE_STEP_RELATIVE;
    if (big) allFlags.push(`large_change_review(${a.label} ${a.display} -> ${b.label} ${b.display})`);
  }
  const first = series[0].label, last = series[series.length - 1].label;
  return {
    id: s.id, metric: s.metric, label: s.label, unit: s.unit, source: s.source, source_name: s.source_name,
    year_range: series.length === 1 ? first : `${first} to ${last}`,
    series, change,
    // On the rounded displays: "71% → 71% → 69%" is not monotonic to a reader.
    monotonic: isMonotonic(series.map((p) => displayNumber(p.display)), gaps.length > 0),
    sparkline: series.length >= 3,
    gaps: gaps.map((g) => s.labelFor(g)),
    level_only: false, peer_bucket: null, peer_z_score: null, peer: null,
    suppression_flags: allFlags, notes,
  };
}

function levelFact(id: string, metric: TrendMetricKey, label: string, row: SchoolTrendYearRow): Fact {
  const release = row.academic_year.replace("-", "–");
  const value = row.value_numeric as number;
  return {
    id, metric, label, unit: "dollars", source: "scorecard", source_name: SOURCE_NAME.scorecard, year_range: release,
    series: [{ yearStart: row.year_start, label: release, value, display: dollars(value) }],
    change: null, monotonic: false, sparkline: false, gaps: [], level_only: true,
    peer_bucket: null, peer_z_score: null, peer: null, suppression_flags: [],
    notes: ["College Scorecard figures cover students who received federal aid", "level only; no trend"],
  };
}

/** Passing rows of one metric from one source, oldest first, through the hub's own series helper. */
export function passedPoints(rows: readonly SchoolTrendYearRow[], metric: TrendMetricKey, source: Source, minYearStart = WINDOW_START): RawPoint[] {
  const own = rows.filter((r) => r.source === source);
  return trendSeries(own, metric, { minYearStart, preferSources: [source] })
    .segments.flatMap((seg) => seg.points.map((p) => ({ yearStart: p.yearStart, value: p.value })));
}

/** D4: A plus the PRD 041 rule that a combined-campus filing is said out loud. */
function c1Flags(input: FactSheetInput): string[] {
  return input.combinedFilingNote ? ["combined_campus_filing"] : [];
}

/**
 * Selectivity band for peer bucketing. pr626-r2 hardening: the newest IPEDS
 * open_admissions_policy year is checked first, so a school that just became
 * open-admission (Lake Superior State, fall 2024) leaves its old admit-rate
 * band at once instead of keeping it until a stale admit rate ages out.
 */
export function selectivityBand(input: Pick<FactSheetInput, "rows" | "openAdmissions">): string | null {
  const latestPolicy = [...input.openAdmissions].sort((a, b) => b.yearStart - a.yearStart)[0];
  if (latestPolicy?.open) return "open admission";
  const admit = passedPoints(input.rows, "admit_rate", "cds", 0).at(-1);
  if (!admit) return null;
  const rate = admit.value;
  if (rate < 0.15) return "under 15%";
  if (rate < 0.5) return "15-49%";
  if (rate < 0.8) return "50-79%";
  return "80%+";
}

function span(labels: string[]): string {
  const sorted = [...new Set(labels)].sort();
  return sorted.length === 1 ? sorted[0] : `${sorted[0]} to ${sorted[sorted.length - 1]}`;
}

/** "Based on CDS 2022–23 to 2025–26, IPEDS 2022–23 to 2024–25, and College Scorecard (dollar figures in nominal dollars)". */
export function sourceSummary(facts: readonly Fact[]): string {
  const parts: string[] = [];
  for (const [source, name] of [["cds", "CDS"], ["ipeds", "IPEDS"], ["scorecard", "College Scorecard"]] as const) {
    const years = facts.filter((f) => f.source === source).flatMap((f) => f.series.map((p) => yearLabel(p.yearStart)));
    // PRD 050 step 3. The snapshot label is not a measurement period. Keep
    // the facts and their hashes intact until per-field periods land in step 4.
    if (years.length) parts.push(source === "scorecard" ? name : `${name} ${span(years)}`);
  }
  if (parts.length === 0) return "Based on no published facts";
  const list = parts.length <= 2 ? parts.join(" and ") : `${parts.slice(0, -1).join(", ")}, and ${parts[parts.length - 1]}`;
  // #634: the paragraph no longer says "in nominal dollars" mid-sentence; the source line says it once.
  const nominal = facts.some((f) => f.unit === "dollars" && !f.level_only) ? " (dollar figures in nominal dollars)" : "";
  return `Based on ${list}${nominal}`;
}

export function buildFactSheet(input: FactSheetInput): FactSheet {
  const rows = input.rows.filter((r) => r.gate_status === "passed" && r.value_numeric != null);
  const facts: Fact[] = [];
  const add = (f: Fact | null) => { if (f) facts.push(f); };
  const pts = (metric: TrendMetricKey, source: Source) => passedPoints(rows, metric, source);

  const c1 = c1Flags(input);
  add(buildFact(SPECS.admit_rate, pts("admit_rate", "cds"), c1));
  add(buildFact(SPECS.applicants, pts("applicants", "cds"), c1));
  add(buildFact(SPECS.enrolled_share, pts("enrolled_share", "cds"), c1));
  add(buildFact(SPECS.sat_submit, pts("sat_submit_rate", "cds")));
  add(buildFact(SPECS.act_submit, pts("act_submit_rate", "cds")));

  // Retention: CDS B22 when it has two years in the window, else IPEDS. Never mixed (a source switch breaks the line).
  const b22 = pts("retention_rate", "cds");
  const ipedsRet = pts("retention_rate", "ipeds");
  if (b22.length >= 2) add(buildFact(SPECS.retention_cds, b22, [], ipedsRet.length ? ["IPEDS retention also available; not mixed into this series"] : []));
  else add(buildFact(SPECS.retention_ipeds, ipedsRet, [], [`CDS B22 passing years in window: ${b22.length}; IPEDS used instead`]));

  add(buildFact(SPECS.need_grant, pts("avg_need_grant", "cds"), [], ["nominal dollars"]));
  if (input.control === "public") {
    add(buildFact(SPECS.sticker_in, pts("sticker_price_in_state", "ipeds"), [], ["nominal dollars"]));
    add(buildFact(SPECS.sticker_out, pts("sticker_price_out_of_state", "ipeds"), [], ["nominal dollars"]));
  } else {
    add(buildFact(SPECS.sticker_private, pts("sticker_price_in_state", "ipeds"), [], ["nominal dollars"]));
  }

  // Scorecard: one snapshot, a level, never a trend; no 2022 floor (is_level_only rows).
  for (const [id, metric, label] of [["net_price", "avg_net_price", "average net price"], ["earnings_10yr", "earnings_10yr_median", "median earnings 10 years after entry"]] as const) {
    const latest = rows.filter((r) => r.metric_key === metric && r.source === "scorecard" && LEVEL_ONLY_METRICS.has(metric))
      .sort((a, b) => b.year_start - a.year_start)[0];
    if (latest) facts.push(levelFact(id, metric, label, latest));
  }

  // The three C1 facts come from the same row: a very large move in one holds all three.
  const C1_FACTS = ["admit_rate", "applicants", "enrolled_share"];
  const held = facts.filter((f) => C1_FACTS.includes(f.id) && f.suppression_flags.some((x) => x.startsWith("large_change_review")));
  if (held.length) {
    for (const f of facts) {
      if (C1_FACTS.includes(f.id) && !held.includes(f)) f.suppression_flags.push(`large_change_review(same C1 rows as ${held.map((h) => h.id).join(", ")})`);
    }
  }

  // Latest SAT/ACT 25th–75th with both ends passing (band cells only).
  const range = (lo: TrendMetricKey, hi: TrendMetricKey) => {
    const los = new Map(pts(lo, "cds").map((p) => [p.yearStart, p.value]));
    const both = pts(hi, "cds").filter((p) => los.has(p.yearStart)).at(-1);
    return both ? { year: fallLabel(both.yearStart), display: `${los.get(both.yearStart)}–${both.value}` } : null;
  };

  // Every document the sheet read from, so a takedown of any of them hides the paragraph.
  const source_document_ids = [...new Set(rows.flatMap((r) => (r.source_document_id ? [r.source_document_id] : [])))].sort();
  const cdsYears = facts.filter((f) => f.source === "cds").flatMap((f) => f.series.map((p) => p.yearStart));

  return {
    school_id: input.schoolId,
    name: input.name,
    ipeds_id: input.ipedsId,
    control: input.control,
    carnegie: input.carnegie,
    selectivity_band: selectivityBand(input),
    combined_filing_note: input.combinedFilingNote,
    facts,
    ranges: { sat: range("sat_25", "sat_75"), act: range("act_25", "act_75") },
    source_document_ids,
    source_summary: sourceSummary(facts),
    updated_with_cds_year: cdsYears.length ? yearLabel(Math.max(...cdsYears)) : null,
  };
}

// ---------------------------------------------------------------- peers

export const logit = (p: number) => {
  const q = Math.min(Math.max(p, 0.001), 0.999);
  return Math.log(q / (1 - q));
};

/** Change on the PRD's scale: logit for rates, log for counts and dollars. */
export function scaledChange(unit: Unit, from: number, to: number): number | null {
  if (unit === "percent") return logit(to) - logit(from);
  if (from <= 0 || to <= 0) return null;
  return Math.log(to) - Math.log(from);
}

export type PeerSchool = {
  schoolId: string;
  control: "public" | "private";
  carnegie: number | null;
  band: string | null;
  /** `${source}:${metric_key}` → yearStart → value. */
  series: Record<string, Record<number, number>>;
  /** metric_key → Scorecard level. */
  levels: Record<string, number>;
};

export const MIN_PEERS = 20;

/**
 * Peer rows for one school. Combined-campus filings are left out of every
 * bucket (school_trend_years.combined_filing): one filing for several
 * campuses is not one school's number.
 */
export function peerSchool(input: FactSheetInput): PeerSchool {
  const series: PeerSchool["series"] = {};
  const levels: PeerSchool["levels"] = {};
  const levelYear: Record<string, number> = {};
  for (const r of input.rows) {
    if (r.gate_status !== "passed" || r.value_numeric == null || r.combined_filing) continue;
    // Level-only (Scorecard) rows: the latest release, as buildFactSheet shows it, whatever order the rows came in.
    if (r.is_level_only) {
      if (!(r.metric_key in levelYear) || r.year_start > levelYear[r.metric_key]) { levels[r.metric_key] = r.value_numeric; levelYear[r.metric_key] = r.year_start; }
      continue;
    }
    (series[`${r.source}:${r.metric_key}`] ??= {})[r.year_start] = r.value_numeric;
  }
  return { schoolId: input.schoolId, control: input.control, carnegie: input.carnegie, band: selectivityBand(input), series, levels };
}

function meanSd(xs: number[]) {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
  return { mean, sd };
}

/** Peer z: control + Carnegie + band, then control + Carnegie; at least MIN_PEERS others with a value. */
export function peerZ(
  self: { schoolId: string; control: string; carnegie: number | null; band: string | null },
  value: number,
  peers: readonly PeerSchool[],
  valueOf: (p: PeerSchool) => number | null,
  window: string,
): PeerStat {
  if (self.carnegie == null) return null;
  const levels = [
    { level: "control+carnegie+band" as const, match: (p: PeerSchool) => self.band != null && p.control === self.control && p.carnegie === self.carnegie && p.band === self.band },
    { level: "control+carnegie" as const, match: (p: PeerSchool) => p.control === self.control && p.carnegie === self.carnegie },
  ];
  for (const { level, match } of levels) {
    const xs = peers.filter((p) => p.schoolId !== self.schoolId && match(p)).map(valueOf).filter((x): x is number => x != null && Number.isFinite(x));
    if (xs.length < MIN_PEERS) continue;
    const { mean, sd } = meanSd(xs);
    if (!(sd > 0)) continue;
    const bucket = level === "control+carnegie+band" ? `${self.control} · carnegie ${self.carnegie} · admit ${self.band}` : `${self.control} · carnegie ${self.carnegie}`;
    return { bucket, level, n: xs.length, window, z: Number(((value - mean) / sd).toFixed(2)) };
  }
  return null;
}

/**
 * Attach peer z-scores. A change is compared only with peers' changes over the
 * same pair of years (comparable windows); level-only facts compare log levels.
 */
export function attachPeers(sheet: FactSheet, peers: readonly PeerSchool[]) {
  const self = { schoolId: sheet.school_id, control: sheet.control, carnegie: sheet.carnegie, band: sheet.selectivity_band };
  for (const f of sheet.facts) {
    if (f.level_only) {
      f.peer = peerZ(self, Math.log(f.series[0].value), peers, (p) => (p.levels[f.metric] > 0 ? Math.log(p.levels[f.metric]) : null), `level ${f.year_range}`);
    } else if (f.change) {
      const { from, to } = f.change;
      const mine = scaledChange(f.unit, from.value, to.value);
      if (mine != null) {
        f.peer = peerZ(self, mine, peers, (p) => {
          const s = p.series[`${f.source}:${f.metric}`];
          return s && s[from.yearStart] != null && s[to.yearStart] != null ? scaledChange(f.unit, s[from.yearStart], s[to.yearStart]) : null;
        }, `${from.label} to ${to.label}`);
      }
    }
    if (!f.peer && (f.level_only || f.change)) f.suppression_flags.push("peer_n_below_20");
    f.peer_bucket = f.peer?.bucket ?? null;
    f.peer_z_score = f.peer?.z ?? null;
  }
}

// ---------------------------------------------------------------- signals

export type Signal = { fact_id: string; kind: "change" | "steady" | "level"; score: number; why: string };

export const STEADY_MAX_PEER_Z = 0.75;
export const STEADY_MAX_LOGIT = 0.1;
export const LOGIT_SCALE_UNIT = 0.2;

const narratedWindow = (f: Fact) => `${f.change!.from.label} to ${f.change!.to.label}`;
const rateLogitChange = (f: Fact) => scaledChange("percent", f.change!.from.value, f.change!.to.value) ?? 0;

export const isHeldForReview = (f: Fact) => f.suppression_flags.some((x) => x.startsWith("large_change_review"));

/** Steady: a rate within 1 point and 0.1 logit, or a count/dollar within 2%, and no narrated-window peer z of 0.75+. */
export function isSteady(f: Fact): boolean {
  if (!f.change) return false;
  if (f.change.direction === "unchanged") return true;
  if (f.peer && f.peer.window === narratedWindow(f) && Math.abs(f.peer.z) >= STEADY_MAX_PEER_Z) return false;
  if (f.change.unit === "points") return Math.abs(f.change.value) < 1 && Math.abs(rateLogitChange(f)) < STEADY_MAX_LOGIT;
  return Math.abs(f.change.value) < 0.02;
}

/**
 * Ranked signals: |peer z| over the narrated window, else a fixed-scale
 * magnitude halved (peer-backed signals lead); steady facts a small score;
 * level-only facts |level z| × 0.6. Held facts (very large one-step moves)
 * are left out until an operator signs off.
 */
export function rankSignals(sheet: FactSheet): Signal[] {
  const out: Signal[] = [];
  for (const f of sheet.facts) {
    if (f.level_only) {
      if (f.peer) out.push({ fact_id: f.id, kind: "level", score: Number((Math.abs(f.peer.z) * 0.6).toFixed(2)), why: `level z ${f.peer.z} (${f.peer.bucket}, n=${f.peer.n})` });
      continue;
    }
    if (!f.change || isHeldForReview(f)) continue;
    if (isSteady(f)) {
      out.push({ fact_id: f.id, kind: "steady", score: 0.3, why: `held within ${f.change.unit === "points" ? "1 point" : "2%"}` });
      continue;
    }
    const mag = f.change.unit === "points" ? Math.abs(rateLogitChange(f)) / LOGIT_SCALE_UNIT : Math.abs(f.change.value) / 0.1;
    if (f.peer && f.peer.window === narratedWindow(f)) {
      out.push({ fact_id: f.id, kind: "change", score: Math.abs(f.peer.z), why: `peer z ${f.peer.z} over ${f.peer.window} (${f.peer.bucket}, n=${f.peer.n})` });
    } else {
      out.push({ fact_id: f.id, kind: "change", score: Number((mag * 0.5).toFixed(2)), why: "no peer z; fixed-scale magnitude" });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.fact_id.localeCompare(b.fact_id));
}

/** A sheet has something to narrate: at least one non-held trend fact with a change. */
export function hasNarratableTrend(sheet: FactSheet): boolean {
  return sheet.facts.some((f) => !f.level_only && f.change != null && !isHeldForReview(f));
}

// ---------------------------------------------------------------- input hash

/** JSON with object keys sorted at every depth, so equal inputs hash equally. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

/**
 * SHA-256 of the underlying inputs, independent of editorial presentation: pipeline version, school identity, facts
 * without peer statistics, ranges and the signal order. Peer z-scores move
 * whenever any other school refreshes; hashing them would regenerate the
 * whole catalogue on every run. Signal order still captures a peer shift
 * that changes what the paragraph leads with.
 */
export function inputHash(sheet: FactSheet, signals: readonly Signal[]): string {
  const facts = sheet.facts.map(({ peer: _p, peer_bucket: _b, peer_z_score: _z, suppression_flags, ...rest }) => ({
    ...rest,
    suppression_flags: suppression_flags.filter((x) => x !== "peer_n_below_20"),
  }));
  const payload = {
    v: INSIGHT_PIPELINE_VERSION,
    school_id: sheet.school_id,
    name: sheet.name,
    control: sheet.control,
    combined_filing_note: sheet.combined_filing_note,
    facts,
    ranges: sheet.ranges,
    signals: signals.map((s) => [s.fact_id, s.kind]),
  };
  return createHash("sha256").update(canonicalJson(payload)).digest("hex");
}
