// Deterministic fact sheets (PRD 041 step 1): per-metric series, per-source
// windows, changes in the right unit, monotonic flags, suppression flags,
// peer buckets and peer z-scores. Pure functions; no network.

import type { FieldValue } from "../../../web/src/lib/types.ts";
import { c1TemplateForArtifact, fieldNumber } from "../../../web/src/lib/c1-headline-totals.ts";
import type { GatedC1Year } from "./c1.ts";
import { count, dollars, fallLabel, pointsChange, relativeChange, share, yearLabel } from "./format.ts";

/** v1 window: fall 2022 onward. Never anchor on fall 2021 alone. */
export const WINDOW_START = 2022;
export const PRE2020_ANCHOR = 2019;

export type Unit = "percent" | "dollars" | "count";
export type Source = "cds" | "ipeds" | "scorecard";

export type Point = { yearStart: number; label: string; value: number; display: string };

export type Change = {
  from: Point;
  to: Point;
  /** points for percent facts; relative percent for counts and dollars. */
  unit: "points" | "percent";
  value: number;
  display: string;
  /** Absolute change for dollar facts ("$5,777"); null otherwise. */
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
  id: string;
  metric: string;
  /** Plain-English label the writers must use. */
  label: string;
  unit: Unit;
  source: Source;
  source_name: string;
  year_range: string;
  series: Point[];
  change: Change | null;
  monotonic: boolean;
  /** Trend allowed: at least three QA-passing years in the window. */
  sparkline: boolean;
  gaps: string[];
  level_only: boolean;
  peer_bucket: string | null;
  peer_z_score: number | null;
  peer: PeerStat;
  suppression_flags: string[];
  notes: string[];
};

// ---------------------------------------------------------------- readers

export type ShareReading = { value: number | null; flag: string | null };

/**
 * A CDS share cell (C.901, C.902, B22 percent). Schools type 35, 35.0 or
 * 0.35. Gate: 0 < v < 1 with a fractional part is a fraction; 1 is
 * ambiguous (1% or 100%) and rejected; 1..100 is a percent; anything else
 * is rejected.
 */
export function readShare(raw: number | null): ShareReading {
  if (raw == null || Number.isNaN(raw)) return { value: null, flag: null };
  if (raw < 0 || raw > 100) return { value: null, flag: "out_of_range" };
  if (raw === 0) return { value: 0, flag: null };
  if (raw === 1) return { value: null, flag: "ambiguous_one" };
  if (raw < 1) return { value: raw, flag: "fraction_form" };
  return { value: raw / 100, flag: null };
}

export type CdsYear = {
  year: string;
  yearStart: number;
  documentId: string;
  schemaVersion: string | null;
  producer: string | null;
  values: Record<string, FieldValue>;
};

export type GateLog = { metric: string; year: string; ok: boolean; reason: string; raw?: string };

/** Which CDS numbering the extract uses (same resolver the C1 reader uses). */
function template(y: CdsYear) {
  return c1TemplateForArtifact({ schemaVersion: y.schemaVersion, producer: y.producer, yearStart: y.yearStart }).template;
}

/** C9 submit shares, B22 retention and H.211 grant for one year, gated. */
/** Tolerance between a printed submit share and submitters ÷ enrolled first-years. */
export const SUBMIT_COUNT_TOLERANCE = 0.03;

/**
 * `enrolled` is the gated C1 first-year count for the same year, when shown;
 * it lets the C9 gate check each share against the printed number of
 * submitters (C.903 SAT, C.904 ACT).
 */
export function readCdsYear(y: CdsYear, log: GateLog[], enrolled: number | null = null) {
  const t = template(y);
  const out: { sat: number | null; act: number | null; sat25: number | null; sat75: number | null; act25: number | null; act75: number | null; b22: number | null; h211: number | null } =
    { sat: null, act: null, sat25: null, sat75: null, act25: null, act75: null, b22: null, h211: null };
  const note = (metric: string, ok: boolean, reason: string, raw?: string) => log.push({ metric, year: y.year, ok, reason, ...(raw != null ? { raw } : {}) });
  if (!t) {
    for (const m of ["c9", "b22", "h211"]) note(m, false, "unknown_template");
    return out;
  }
  const n = (id: string) => fieldNumber(y.values, id);

  // C9: submit shares; SAT and ACT never summed.
  for (const [key, id, countId] of [["sat", "C.901", "C.903"], ["act", "C.902", "C.904"]] as const) {
    let r = readShare(n(id));
    const cnt = n(countId);
    if (r.value != null && cnt != null) {
      // The submitter count must be a head count, and agree with the share.
      if (!Number.isInteger(cnt) || cnt < 0) r = { value: null, flag: "submitter_count_malformed" };
      else if (enrolled != null && enrolled > 0 && Math.abs(cnt / enrolled - r.value) > SUBMIT_COUNT_TOLERANCE) r = { value: null, flag: "disagrees_with_submitter_count" };
    }
    if (r.value != null) out[key] = r.value;
    if (r.flag || r.value != null) note(`c9_${key}_submit`, r.value != null, r.flag ?? "ok", `${id}=${n(id)} ${countId}=${cnt}${enrolled != null ? ` enrolled=${enrolled}` : ""}`);
  }
  const sat25 = n("C.905"), sat75 = n("C.907"), act25 = n("C.914"), act75 = n("C.916");
  if (sat25 != null && sat75 != null) {
    // Same bounds as web/src/lib/school-summary.ts: interpolated quartiles (1075, 1268) are valid.
    const ok = sat25 >= 400 && sat75 <= 1600 && sat25 <= sat75;
    note("c9_sat_range", ok, ok ? "ok" : "sat_range_out_of_bounds", `${sat25}-${sat75}`);
    if (ok) { out.sat25 = sat25; out.sat75 = sat75; }
  }
  if (act25 != null && act75 != null) {
    // Fractional quartiles (23.5) are valid interpolations.
    const ok = act25 >= 1 && act75 <= 36 && act25 <= act75;
    note("c9_act_range", ok, ok ? "ok" : "act_range_out_of_bounds", `${act25}-${act75}`);
    if (ok) { out.act25 = act25; out.act75 = act75; }
  }

  // B22: the 2025-26 template splits it into cohort (B.2201), returned
  // (B.2202) and percent (B.2203); earlier templates print only the percent
  // in B.2201. Reading B.2201 as a percent on a 2025-26 file reads a head count.
  let b22: ShareReading = { value: null, flag: null };
  if (t === "2025-26") {
    b22 = readShare(n("B.2203"));
    if (b22.value == null) {
      const cohort = n("B.2201"), back = n("B.2202");
      if (cohort != null && back != null && cohort > 0 && back <= cohort) b22 = { value: back / cohort, flag: "computed_from_counts" };
    }
  } else {
    b22 = readShare(n("B.2201"));
  }
  if (b22.value != null && (b22.value < 0.4 || b22.value > 1)) b22 = { value: null, flag: "implausible_retention" };
  // A 2025-26-numbered extract with only B.2201 filled (a count) reads as out_of_range above.
  const b22raw = t === "2025-26" ? `B.2201=${n("B.2201")} B.2202=${n("B.2202")} B.2203=${n("B.2203")}` : `B.2201=${n("B.2201")}`;
  if (b22.value != null || b22.flag) note("b22", b22.value != null, b22.flag ?? "ok", b22raw);
  out.b22 = b22.value;

  // H.211: average need-based grant, dollars.
  const h = n("H.211");
  if (h != null) {
    const ok = h >= 500 && h <= 100000;
    note("h211", ok, ok ? "ok" : "grant_out_of_range", `H.211=${h}`);
    if (ok) out.h211 = h;
  }
  return out;
}

// ---------------------------------------------------------------- series

export type RawSeries = { yearStart: number; value: number }[];

function gapsOf(points: { yearStart: number }[]): number[] {
  const gaps: number[] = [];
  for (let i = 1; i < points.length; i++) {
    for (let y = points[i - 1].yearStart + 1; y < points[i].yearStart; y++) gaps.push(y);
  }
  return gaps;
}

/** Strictly one direction over at least three consecutive, gap-free points. */
/** The number a display string shows: "$7,602" → 7602, "9.3%" → 9.3. */
export const displayNumber = (display: string) => Number(display.replace(/[^0-9.\-]/g, ""));

export function isMonotonic(values: number[], hasGaps: boolean): boolean {
  if (hasGaps || values.length < 3) return false;
  const diffs = values.slice(1).map((v, i) => v - values[i]);
  return diffs.every((d) => d > 0) || diffs.every((d) => d < 0);
}

type FactSpec = {
  id: string;
  metric: string;
  label: string;
  unit: Unit;
  source: Source;
  source_name: string;
  labelFor: (start: number) => string;
  /** Decimal places for dollar/count displays are fixed; shares use share(). */
};

const displayOf = (unit: Unit, v: number) => (unit === "percent" ? share(v) : unit === "dollars" ? dollars(v) : count(v));

export const LARGE_STEP_POINTS = 20;
export const LARGE_STEP_RELATIVE = 0.5;

export function buildFact(spec: FactSpec, raw: RawSeries, flags: string[] = [], notes: string[] = []): Fact | null {
  const inWindow = raw.filter((p) => p.yearStart >= WINDOW_START).sort((a, b) => a.yearStart - b.yearStart);
  if (inWindow.length === 0) return null;
  const series: Point[] = inWindow.map((p) => ({
    yearStart: p.yearStart,
    label: spec.labelFor(p.yearStart),
    value: p.value,
    display: displayOf(spec.unit, p.value),
  }));
  const gaps = gapsOf(series);
  let change: Change | null = null;
  if (series.length >= 2) {
    const from = series[0], to = series[series.length - 1];
    if (spec.unit === "percent") {
      const c = pointsChange(from.display, to.display);
      change = { from, to, unit: "points", value: c.value, display: c.display, absoluteDisplay: null,
        direction: c.value > 0 ? "up" : c.value < 0 ? "down" : "unchanged" };
    } else {
      const fromV = Math.round(from.value), toV = Math.round(to.value);
      const c = relativeChange(fromV, toV);
      change = { from, to, unit: "percent", value: c.value, display: c.display,
        absoluteDisplay: spec.unit === "dollars" ? dollars(Math.abs(toV - fromV)) : count(Math.abs(toV - fromV)),
        direction: c.display === "0%" ? "unchanged" : toV > fromV ? "up" : "down" };
    }
  }
  // Very large one-step moves need a second source or operator sign-off (PRD 041 risks).
  for (let i = 1; i < series.length; i++) {
    const a = series[i - 1], b = series[i];
    const big = spec.unit === "percent" ? Math.abs(b.value - a.value) >= LARGE_STEP_POINTS / 100 : a.value > 0 && Math.abs(b.value / a.value - 1) >= LARGE_STEP_RELATIVE;
    if (big) flags = [...flags, `large_change_review(${a.label} ${a.display} -> ${b.label} ${b.display})`];
  }
  const first = series[0].label, last = series[series.length - 1].label;
  return {
    id: spec.id,
    metric: spec.metric,
    label: spec.label,
    unit: spec.unit,
    source: spec.source,
    source_name: spec.source_name,
    year_range: series.length === 1 ? first : `${first} to ${last}`,
    series,
    change,
    // On the rounded displays: "71% → 71% → 69%" is not monotonic to a reader.
    monotonic: isMonotonic(series.map((p) => displayNumber(p.display)), gaps.length > 0),
    sparkline: series.length >= 3,
    gaps: gaps.map((g) => spec.labelFor(g)),
    level_only: false,
    peer_bucket: null,
    peer_z_score: null,
    peer: null,
    suppression_flags: [...flags],
    notes,
  };
}

export function levelFact(spec: Omit<FactSpec, "labelFor"> & { release: string; value: number; notes: string[] }): Fact {
  const point: Point = { yearStart: Number(spec.release.slice(0, 4)), label: spec.release, value: spec.value, display: displayOf(spec.unit, spec.value) };
  return {
    id: spec.id, metric: spec.metric, label: spec.label, unit: spec.unit, source: spec.source, source_name: spec.source_name,
    year_range: spec.release, series: [point], change: null, monotonic: false, sparkline: false, gaps: [], level_only: true,
    peer_bucket: null, peer_z_score: null, peer: null, suppression_flags: [], notes: spec.notes,
  };
}

// ---------------------------------------------------------------- school input

export type SchoolInput = {
  schoolId: string;
  name: string;
  ipedsId: string | null;
  control: "public" | "private";
  carnegie: number | null;
  c1: GatedC1Year[];
  cds: CdsYear[];
  ipeds: { retention: RawSeries; priceIn: RawSeries; priceOut: RawSeries };
  scorecard: { release: string; avgNetPrice: number | null; earnings10: number | null } | null;
  combinedFilingNote: string | null;
};

export const SPECS = {
  admit_rate: { id: "admit_rate", metric: "acceptance_rate", label: "share of applicants admitted", unit: "percent", source: "cds", source_name: "Common Data Set", labelFor: fallLabel },
  enrolled_share: { id: "enrolled_share", metric: "enrolled_share", label: "share of admitted students who enrolled", unit: "percent", source: "cds", source_name: "Common Data Set", labelFor: fallLabel },
  applicants: { id: "applicants", metric: "applicants", label: "applications", unit: "count", source: "cds", source_name: "Common Data Set", labelFor: fallLabel },
  sat_submit: { id: "sat_submit", metric: "sat_submit_share", label: "share of enrolled first-years who submitted SAT scores", unit: "percent", source: "cds", source_name: "Common Data Set", labelFor: fallLabel },
  act_submit: { id: "act_submit", metric: "act_submit_share", label: "share of enrolled first-years who submitted ACT scores", unit: "percent", source: "cds", source_name: "Common Data Set", labelFor: fallLabel },
  retention_cds: { id: "retention", metric: "retention_rate", label: "share of first-year students who returned for a second year", unit: "percent", source: "cds", source_name: "Common Data Set", labelFor: yearLabel },
  retention_ipeds: { id: "retention", metric: "retention_rate", label: "share of first-year students who returned for a second year", unit: "percent", source: "ipeds", source_name: "IPEDS", labelFor: fallLabel },
  need_grant: { id: "need_grant", metric: "avg_need_based_grant", label: "average need-based grant for students receiving need-based aid", unit: "dollars", source: "cds", source_name: "Common Data Set", labelFor: yearLabel },
  sticker_in: { id: "sticker_price_in_state", metric: "total_price_in_state_on_campus", label: "in-state sticker price", unit: "dollars", source: "ipeds", source_name: "IPEDS", labelFor: yearLabel },
  sticker_out: { id: "sticker_price_out_of_state", metric: "total_price_out_of_state_on_campus", label: "out-of-state sticker price", unit: "dollars", source: "ipeds", source_name: "IPEDS", labelFor: yearLabel },
  sticker_private: { id: "sticker_price", metric: "total_price_in_state_on_campus", label: "published sticker price", unit: "dollars", source: "ipeds", source_name: "IPEDS", labelFor: yearLabel },
} satisfies Record<string, FactSpec>;

export type FactSheet = {
  school_id: string;
  name: string;
  ipeds_id: string | null;
  control: "public" | "private";
  carnegie: number | null;
  selectivity_band: string | null;
  combined_filing_note: string | null;
  facts: Fact[];
  /** SAT/ACT 25th–75th for the latest year (band cells; no trend). */
  ranges: { sat: { year: string; display: string } | null; act: { year: string; display: string } | null };
  c1_years: GatedC1Year[];
  gate_log: GateLog[];
  pre2020_anchor: { available: boolean; reason: string };
};

export function buildFactSheet(input: SchoolInput): FactSheet {
  const log: GateLog[] = [];
  const facts: Fact[] = [];
  const add = (f: Fact | null) => { if (f) facts.push(f); };

  // C1 — only years the gate shows; suppressed years become flags and gaps.
  const shown = input.c1.filter((y) => y.status === "shown" && y.applied != null && y.admitted != null);
  const suppressed = input.c1.filter((y) => y.status !== "shown" && y.yearStart >= WINDOW_START)
    .map((y) => `${fallLabel(y.yearStart)} ${y.status}:${y.reason}`);
  const c1Flags = [...suppressed, ...(input.combinedFilingNote ? ["combined_campus_filing"] : [])];
  add(buildFact(SPECS.admit_rate, shown.map((y) => ({ yearStart: y.yearStart, value: (y.admitted as number) / (y.applied as number) })), c1Flags));
  add(buildFact(SPECS.applicants, shown.map((y) => ({ yearStart: y.yearStart, value: y.applied as number })), c1Flags));
  add(buildFact(SPECS.enrolled_share, shown.filter((y) => y.enrolled != null).map((y) => ({ yearStart: y.yearStart, value: (y.enrolled as number) / (y.admitted as number) })), c1Flags));

  // C9, B22, H.211.
  const enrolledBy = new Map(shown.filter((y) => y.enrolled != null).map((y) => [y.yearStart, y.enrolled as number]));
  const readings = input.cds.map((y) => ({ y, r: readCdsYear(y, log, enrolledBy.get(y.yearStart) ?? null) }));
  const pick = (k: "sat" | "act" | "b22" | "h211") =>
    readings.filter(({ r }) => r[k] != null).map(({ y, r }) => ({ yearStart: y.yearStart, value: r[k] as number }));
  const flagsFor = (metric: string) => log.filter((l) => l.metric === metric && !l.ok && Number(l.year.slice(0, 4)) >= WINDOW_START).map((l) => `${l.year} ${l.reason}`);
  add(buildFact(SPECS.sat_submit, pick("sat"), flagsFor("c9_sat_submit")));
  add(buildFact(SPECS.act_submit, pick("act"), flagsFor("c9_act_submit")));

  const b22 = pick("b22").filter((p) => p.yearStart >= WINDOW_START);
  const ipedsRet = input.ipeds.retention.map((p) => ({ yearStart: p.yearStart, value: p.value / 100 }));
  if (b22.length >= 2) {
    add(buildFact(SPECS.retention_cds, b22, flagsFor("b22"), ipedsRet.length ? ["IPEDS retention also available; not mixed into this series (a source switch breaks the line)"] : []));
  } else {
    add(buildFact(SPECS.retention_ipeds, ipedsRet, flagsFor("b22"), [`CDS B22 usable years in window: ${b22.length}; IPEDS used instead`]));
  }
  add(buildFact(SPECS.need_grant, pick("h211"), flagsFor("h211"), ["nominal dollars"]));

  if (input.control === "public") {
    add(buildFact(SPECS.sticker_in, input.ipeds.priceIn, [], ["nominal dollars"]));
    add(buildFact(SPECS.sticker_out, input.ipeds.priceOut, [], ["nominal dollars"]));
  } else {
    add(buildFact(SPECS.sticker_private, input.ipeds.priceIn, [], ["nominal dollars"]));
  }

  if (input.scorecard) {
    const caveat = "College Scorecard figures cover students who received federal aid";
    if (input.scorecard.avgNetPrice != null) {
      facts.push(levelFact({ id: "net_price", metric: "avg_net_price", label: "average net price", unit: "dollars", source: "scorecard", source_name: "College Scorecard",
        release: input.scorecard.release, value: input.scorecard.avgNetPrice, notes: [caveat, "level only; no trend"] }));
    }
    if (input.scorecard.earnings10 != null) {
      facts.push(levelFact({ id: "earnings_10yr", metric: "earnings_10yr_median", label: "median earnings 10 years after entry", unit: "dollars", source: "scorecard", source_name: "College Scorecard",
        release: input.scorecard.release, value: input.scorecard.earnings10, notes: [caveat, "level only; no trend"] }));
    }
  }

  // The three C1 facts come from the same row: a very large move in one holds all three.
  const C1_FACTS = ["admit_rate", "applicants", "enrolled_share"];
  const c1Held = facts.filter((f) => C1_FACTS.includes(f.id) && f.suppression_flags.some((x) => x.startsWith("large_change_review")));
  if (c1Held.length) {
    for (const f of facts) {
      if (C1_FACTS.includes(f.id) && !c1Held.includes(f)) f.suppression_flags.push(`large_change_review(same C1 rows as ${c1Held.map((h) => h.id).join(", ")})`);
    }
  }

  // Latest SAT/ACT 25th–75th (band cells).
  const latestWith = (k: "sat25" | "act25") => [...readings].sort((a, b) => b.y.yearStart - a.y.yearStart).find(({ r }) => r[k] != null);
  const s = latestWith("sat25"), a = latestWith("act25");
  const ranges = {
    sat: s ? { year: fallLabel(s.y.yearStart), display: `${s.r.sat25}–${s.r.sat75}` } : null,
    act: a ? { year: fallLabel(a.y.yearStart), display: `${a.r.act25}–${a.r.act75}` } : null,
  };

  const anchor = input.c1.find((y) => y.yearStart === PRE2020_ANCHOR);
  const pre2020_anchor = !anchor
    ? { available: false, reason: "no 2019-20 document" }
    : anchor.status === "shown"
      ? { available: true, reason: String(anchor.reason) }
      : { available: false, reason: `${anchor.status}:${anchor.reason}` };

  return {
    school_id: input.schoolId, name: input.name, ipeds_id: input.ipedsId, control: input.control, carnegie: input.carnegie,
    selectivity_band: null, combined_filing_note: input.combinedFilingNote, facts, ranges, c1_years: input.c1, gate_log: log, pre2020_anchor,
  };
}

// ---------------------------------------------------------------- peers

export const logit = (p: number) => {
  const q = Math.min(Math.max(p, 0.001), 0.999);
  return Math.log(q / (1 - q));
};

/** Change on the scale the PRD names: logit for rates, log for counts and dollars. */
export function scaledChange(unit: Unit, from: number, to: number): number | null {
  if (unit === "percent") return logit(to) - logit(from);
  if (from <= 0 || to <= 0) return null;
  return Math.log(to) - Math.log(from);
}

export function selectivityBand(rate: number | null, openAdmission: boolean): string | null {
  if (openAdmission) return "open admission";
  if (rate == null) return null;
  if (rate < 0.15) return "under 15%";
  if (rate < 0.5) return "15-49%";
  if (rate < 0.8) return "50-79%";
  return "80%+";
}

export type PeerSchool = {
  ipedsId: string;
  control: "public" | "private";
  carnegie: number | null;
  band: string | null;
  /** metric id → yearStart → value (same unit as the fact). */
  series: Record<string, Record<number, number>>;
  /** Level-only values (Scorecard). */
  levels: Record<string, number>;
};

export const MIN_PEERS = 20;

function meanSd(xs: number[]) {
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1));
  return { mean, sd };
}

/**
 * Peer z-score for one value against peers in the same bucket. Tries
 * control + Carnegie + selectivity band, then control + Carnegie; needs at
 * least MIN_PEERS peers (the school itself excluded) with a value.
 */
export function peerZ(
  self: { ipedsId: string | null; control: string; carnegie: number | null; band: string | null },
  value: number,
  peers: PeerSchool[],
  valueOf: (p: PeerSchool) => number | null,
  window: string,
): PeerStat {
  const levels = [
    { level: "control+carnegie+band" as const, match: (p: PeerSchool) => p.control === self.control && p.carnegie === self.carnegie && p.band === self.band && self.band != null },
    { level: "control+carnegie" as const, match: (p: PeerSchool) => p.control === self.control && p.carnegie === self.carnegie },
  ];
  if (self.carnegie == null) return null;
  for (const { level, match } of levels) {
    const xs = peers.filter((p) => p.ipedsId !== self.ipedsId && match(p)).map(valueOf).filter((x): x is number => x != null && Number.isFinite(x));
    if (xs.length < MIN_PEERS) continue;
    const { mean, sd } = meanSd(xs);
    if (!(sd > 0)) continue;
    const bucket = level === "control+carnegie+band" ? `${self.control} · carnegie ${self.carnegie} · admit ${self.band}` : `${self.control} · carnegie ${self.carnegie}`;
    return { bucket, level, n: xs.length, window, z: Number(((value - mean) / sd).toFixed(2)) };
  }
  return null;
}

/**
 * Attach peer z-scores. Changes are compared only over the same pair of
 * years (comparable windows): the corpus-wide CDS reading covers 2024-25 and
 * 2025-26, so CDS facts are compared on that step; IPEDS facts on their full
 * window. Level-only facts compare log levels.
 */
export function attachPeers(sheet: FactSheet, peers: PeerSchool[], peerWindows: Record<string, [number, number]>) {
  const self = { ipedsId: sheet.ipeds_id, control: sheet.control, carnegie: sheet.carnegie, band: sheet.selectivity_band };
  for (const f of sheet.facts) {
    if (f.level_only) {
      const v = f.series[0].value;
      const stat = peerZ(self, Math.log(v), peers, (p) => (p.levels[f.id] > 0 ? Math.log(p.levels[f.id]) : null), `level ${f.year_range}`);
      f.peer = stat;
    } else {
      const win = peerWindows[`${f.source}:${f.id}`];
      if (!win) { f.suppression_flags.push("no_corpus_peer_series"); continue; }
      const [a, b] = win;
      const fromP = f.series.find((p) => p.yearStart === a), toP = f.series.find((p) => p.yearStart === b);
      if (!fromP || !toP) { f.suppression_flags.push(`no_comparable_peer_window(${a}->${b})`); continue; }
      const mine = scaledChange(f.unit, fromP.value, toP.value);
      if (mine == null) continue;
      f.peer = peerZ(self, mine, peers, (p) => {
        const s = p.series[`${f.source}:${f.id}`];
        if (!s || s[a] == null || s[b] == null) return null;
        return scaledChange(f.unit, s[a], s[b]);
      }, `${fromP.label} to ${toP.label}`);
    }
    if (!f.peer) f.suppression_flags.push("peer_n_below_20");
    f.peer_bucket = f.peer?.bucket ?? null;
    f.peer_z_score = f.peer?.z ?? null;
  }
}

// ---------------------------------------------------------------- signals

export type Signal = { fact_id: string; kind: "change" | "steady" | "level"; score: number; why: string };

/** A peer z at or above this, over the narrated window, is news even for a small move. */
export const STEADY_MAX_PEER_Z = 0.75;
/** Logit-scale threshold: a 1-point move at 4% is not steady, at 50% it is. */
export const STEADY_MAX_LOGIT = 0.1;
/** Logit change that counts as 1.0 on the fixed scale (about 5 points near 50%). */
export const LOGIT_SCALE_UNIT = 0.2;

const narratedWindow = (f: Fact) => `${f.change!.from.label} to ${f.change!.to.label}`;
const rateLogitChange = (f: Fact) => scaledChange("percent", f.change!.from.value, f.change!.to.value) ?? 0;

/**
 * Steady: a rate within 1 point AND within 0.1 on the logit scale, or a
 * count/dollar within 2%, over the window, and no narrated-window peer z of
 * 0.75 or more. The logit test keeps a 4.0% → 3.2% admit rate from reading
 * as steady at a very selective school.
 */
export function isSteady(f: Fact): boolean {
  if (!f.change) return false;
  // A change that rounds to zero cannot be narrated as a move, whatever the logit says.
  if (f.change.direction === "unchanged") return true;
  if (f.peer && f.peer.window === narratedWindow(f) && Math.abs(f.peer.z) >= STEADY_MAX_PEER_Z) return false;
  if (f.change.unit === "points") return Math.abs(f.change.value) < 1 && Math.abs(rateLogitChange(f)) < STEADY_MAX_LOGIT;
  return Math.abs(f.change.value) < 0.02;
}

/**
 * Ranked signals. Score is |peer z| when the peer window is the narrated
 * window. Otherwise a change is scored on a fixed scale (a logit change of
 * 0.2 for rates, about 5 points near 50%, or 10% for counts and dollars =
 * 1.0) and halved, so peer-backed signals lead. Steady facts get a small score so a stable school
 * still says "held steady". Level-only facts rank on |level z|.
 */
export const isHeldForReview = (f: Fact) => f.suppression_flags.some((x) => x.startsWith("large_change_review"));

export function rankSignals(sheet: FactSheet): Signal[] {
  const out: Signal[] = [];
  for (const f of sheet.facts) {
    if (f.level_only) {
      if (f.peer) out.push({ fact_id: f.id, kind: "level", score: Number((Math.abs(f.peer.z) * 0.6).toFixed(2)), why: `level z ${f.peer.z} (${f.peer.bucket}, n=${f.peer.n})` });
      continue;
    }
    if (!f.change) continue;
    // A very large one-step move waits for a second source or operator sign-off.
    if (isHeldForReview(f)) continue;
    if (isSteady(f)) {
      out.push({ fact_id: f.id, kind: "steady", score: 0.3, why: `held within ${f.change.unit === "points" ? "1 point" : "2%"}` });
      continue;
    }
    const narrated = narratedWindow(f);
    // Rates on the logit scale, so a small move at a very low or very high rate still registers.
    const mag = f.change.unit === "points" ? Math.abs(rateLogitChange(f)) / LOGIT_SCALE_UNIT : Math.abs(f.change.value) / 0.1;
    if (f.peer && f.peer.window === narrated) {
      out.push({ fact_id: f.id, kind: "change", score: Math.abs(f.peer.z), why: `peer z ${f.peer.z} over ${f.peer.window} (${f.peer.bucket}, n=${f.peer.n})` });
    } else if (f.peer) {
      // The peer z covers a shorter window than the change the writers narrate: rank on the narrated change.
      out.push({ fact_id: f.id, kind: "change", score: Number((mag * 0.5).toFixed(2)), why: `fixed-scale magnitude of the narrated change; peer z ${f.peer.z} covers only ${f.peer.window} (n=${f.peer.n})` });
    } else {
      out.push({ fact_id: f.id, kind: "change", score: Number((mag * 0.5).toFixed(2)), why: "no peer z; fixed-scale magnitude" });
    }
  }
  return out.sort((a, b) => b.score - a.score || a.fact_id.localeCompare(b.fact_id));
}

// ---------------------------------------------------------------- band cells

export const BAND_CELLS = ["admit_rate", "enrolled_share", "sat_range", "act_range", "retention", "sticker_price", "need_grant", "net_price", "earnings_10yr"] as const;
export const MAX_BAND_CELLS = 8;

export function bandCells(sheet: FactSheet): string[] {
  const has = (id: string) => sheet.facts.some((f) => f.id === id);
  return BAND_CELLS.filter((c) => {
    if (c === "sat_range") return sheet.ranges.sat != null;
    if (c === "act_range") return sheet.ranges.act != null;
    if (c === "sticker_price") return has("sticker_price") || has("sticker_price_in_state");
    return has(c);
  });
}
