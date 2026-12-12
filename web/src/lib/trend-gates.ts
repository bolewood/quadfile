// PRD 041: per-metric gates and the pure row builder for public.school_trend_years.
//
// C1 is not re-gated here: every admissions number goes through the hub's own
// gate (c1-hub-gate.ts gateC1Counts), fed exactly as gatedYearFacts feeds it
// (acceptance-history-data.ts), with the printed counts read by
// acceptance-history.ts. B22, C9 and H2 have no gate elsewhere on the site,
// so their gates are defined here, each with a reason code for the audit trail.
//
// Pure: no I/O. tools/trends/build_school_trend_years.ts fetches the inputs
// and imports this file; the web tests run it offline.

import { retainedReleaseId } from "./scorecard-release";
import { gateC1Counts, ipedsAdmissions, type C1Counts, type IpedsAdmissions } from "./c1-hub-gate";
import {
  academicYearStart,
  buildAcceptanceHistory,
  isHistoryCandidate,
  printedC1Counts,
  type BrowserCounts,
  type HistoryDocument,
  type HistoryExtract,
} from "./acceptance-history";
import { isAcceptancePilotSchool } from "./acceptance-pilot";
import { compareCdsYearDesc } from "./format";
import { checkedValue, resolveSourceChecks } from "./source-checks";
import { c1TemplateForArtifact } from "./c1-headline-totals";
import { campusFiling } from "./campus-filings";
import { isPublicParticipation, isPubliclyListedDocument } from "./public-documents";
import type { FieldValue, SchoolFactUnifiedRow } from "./types";
import {
  LEVEL_ONLY_METRICS,
  TREND_METRIC_UNITS,
  type SchoolTrendYearRow,
  type TrendMetricKey,
  type TrendSource,
} from "./trend-years";

// ── Reason codes ────────────────────────────────────────────────────────────
// C1 rows carry c1-hub-gate's GateReason verbatim. Everything else uses these.

export const TREND_GATE_REASONS = {
  /** CDS rows for an IPEDS administrative unit (system office): it reports no students of its own. */
  administrativeUnit: "administrative_unit",
  /** campus-filings.ts `not_included`: the filing belongs to another campus. */
  notIncludedCampus: "not_included_campus",

  c9Reported: "c9_reported",
  /** Score outside the scale (SAT 400–1600, ACT 1–36) or not a whole number. */
  c9Bounds: "c9_bounds",
  /** 25th percentile above the 75th. */
  c9Order: "c9_order",
  /** Only one end of the 25th–75th range was read. */
  c9Incomplete: "c9_incomplete",
  /** Submit share negative, above 100%, or unreadable. */
  c9SubmitBounds: "c9_submit_bounds",
  /**
   * Year before the 2022-23 template, or an extract with no verified
   * template (c1TemplateForArtifact returns none, e.g. a pre-2024 XLSX read
   * with the 2025-26 cell map). The 2022-23 template added the 50th-percentile
   * columns; older extracts read with 2025-26 ids put shifted cells at
   * C.905–C.916 (Harvard 2019-20: the ACT 75th sits in C.915), so a value at
   * those ids may be a different score that still fits the scale.
   */
  c9TemplateUnverified: "c9_template_unverified",

  /** Matches IPEDS full-time retention for the same or an adjacent fall within the tolerance. */
  b22IpedsCorroborated: "b22_ipeds_corroborated",
  /** No IPEDS retention for the same or an adjacent fall: passes on its own bounds. */
  b22NoIpeds: "b22_no_ipeds",
  b22IpedsMismatch: "b22_ipeds_mismatch",
  b22Bounds: "b22_bounds",
  /** The extract's template is unknown, so which B22 cell holds the rate is unknown. */
  b22NoTemplate: "b22_no_template",

  h2Reported: "h2_reported",
  /** The extract has no verified template (e.g. a pre-2024 XLSX read with the 2025-26 cell map). */
  h2TemplateUnverified: "h2_template_unverified",
  /** Zero, negative or unreadable average grant. */
  h2Bounds: "h2_bounds",
  /** H.205 (line e, the students the H.211 average is taken over) reported as zero. */
  h2NoRecipients: "h2_no_recipients",
  /** Average larger than the sticker-price ceiling: usually total aid dollars read as an average. */
  h2TotalVsAverageSanity: "h2_total_vs_average_sanity",

  ipedsReported: "ipeds_reported",
  ipedsBounds: "ipeds_bounds",
  /** IPEDS marked the value suppressed, missing or unusable. */
  ipedsQualityFlag: "ipeds_quality_flag",

  /**
   * C21 early decision applicants and admits, read by acceptance-history.ts
   * (readC21Counts + saneEdCounts) from the same document whose C1 counts
   * passed the hub gate, and no larger than those C1 counts.
   */
  c21WithC1: "c21_with_c1",

  /**
   * A person found the stored figure wrong (tools/trends/verified_values.jsonl)
   * and there is no printed total to show in its place, or the check no longer
   * matches the file, extraction version or value.
   */
  heldSourceCheck: "held_source_check",
  /** The stored figure was wrong: this is the total the school's file prints. */
  correctedFromSource: "corrected_from_source",
  /** A person read the source file and it prints the stored figure: shown even where IPEDS differs. */
  verifiedAgainstSource: "verified_against_source",
  /** More than 10% from IPEDS for the same fall and not yet checked against the file. */
  ipedsMismatchUnverified: "ipeds_mismatch_unverified",

  /** Scorecard level: passes, and is_level_only is set. */
  levelOnly: "level_only",
  scorecardBounds: "scorecard_bounds",
} as const;
const R = TREND_GATE_REASONS;

/** First fall whose C9 cells (C.901–C.916) are verified against the template: 2022-23 added the 50th percentiles. */
export const C9_VERIFIED_MIN_YEAR_START = 2022;
export const C9_SAT_BOUNDS = { min: 400, max: 1600 } as const;
export const C9_ACT_BOUNDS = { min: 1, max: 36 } as const;
/** Largest gap, in percentage points, between CDS B22 and IPEDS retention for the same or an adjacent fall. */
export const B22_IPEDS_TOLERANCE_POINTS = 15;
/** H.211 may not exceed this multiple of the IPEDS sticker price for the same or the prior year. */
export const H2_STICKER_MULTIPLE = 1.25;
/** H.211 ceiling when no sticker price is known. */
export const H2_HARD_CEILING_USD = 120_000;
export const STICKER_PRICE_BOUNDS_USD = { min: 2_000, max: 150_000 } as const;
export const SCORECARD_BOUNDS_USD: Readonly<Record<"avg_net_price" | "earnings_10yr_median", number>> = {
  avg_net_price: 150_000,
  earnings_10yr_median: 500_000,
};
/** IPEDS quality flags whose values must not be shown. */
const IPEDS_HIDDEN_QUALITY = new Set(["suppressed", "missing", "unusable", "not_applicable"]);

export const IPEDS_TREND_FIELDS = {
  retention_rate_full_time: "retention_rate",
  total_price_in_state_on_campus: "sticker_price_in_state",
  total_price_out_of_state_on_campus: "sticker_price_out_of_state",
} as const satisfies Record<string, TrendMetricKey>;
export type IpedsTrendField = keyof typeof IPEDS_TREND_FIELDS;

// ── Inputs ──────────────────────────────────────────────────────────────────

/** A cds_manifest row with the columns the builder reads. */
export type TrendManifestDocument = HistoryDocument & {
  school_id: string | null;
  ipeds_id: string | null;
  participation_status: string | null;
  removed_at: string | null;
};

/** One ipeds_facts row (history, every release). */
export type IpedsHistoryFact = {
  field_key: string;
  data_year: number;
  collection_year: string;
  value_numeric: number | null;
  release_type: string;
  quality_flag: string | null;
  created_at: string;
};

/** IPEDS admissions counts, compared with the CDS C1 counts of the same fall. */
export const IPEDS_ADMISSION_FIELDS = ["applicants_total", "admissions_total", "enrolled_total"] as const;

/** The counts a person checks against a source file; the rates follow them. */
export const VERIFIABLE_METRICS = ["applicants", "admitted", "enrolled"] as const;
export type VerifiableMetric = (typeof VERIFIABLE_METRICS)[number];
export const VERDICTS = ["file_matches_stored", "stored_wrong", "wrong_document"] as const;

/**
 * One source check of one count. It applies only while the source file, the
 * extraction and the value are the ones that were checked.
 */
export type Verification = {
  school_id: string;
  document_id: string;
  source_sha256: string;
  /** "<producer>-<producer_version>" of the canonical artifact behind the value. */
  extraction_version: string;
  metric: VerifiableMetric;
  year_start: number;
  stored_value: number;
  /** As printed in the file. */
  file_value: number | null;
  /** stored_wrong only. A sum of detail rows is not shown in place of the stored figure. */
  file_value_basis?: "printed_total" | "detail_sum";
  verdict: (typeof VERDICTS)[number];
  date: string;
  issue: number;
};

export type StaleVerification = Verification & { why: string };

export type ScorecardLevels = {
  scorecard_data_year: string | null;
  release_id?: string | null;
  is_current_release?: boolean | null;
  avg_net_price: number | null;
  earnings_10yr_median: number | null;
};

export type SchoolTrendInput = {
  /** Canonical school id (the hub slug). */
  schoolId: string;
  /** Manifest rows for the school and its live aliases, already alias-merged, newest first. */
  documents: readonly TrendManifestDocument[];
  /** Merged extract values per document id (extract-merge.ts). Missing = no artifact. */
  extracts: ReadonlyMap<string, (HistoryExtract & { producerVersion?: string | null }) | null>;
  /** Projected browser counts per document id (school_browser_rows). */
  browserByDocument: ReadonlyMap<string, BrowserCounts>;
  /** Current federal facts (school_facts_unified), as the hub passes them to ipedsAdmissions. */
  federalFacts: Pick<SchoolFactUnifiedRow, "field_key" | "value_numeric" | "value_label" | "data_year">[];
  ipedsHistory: readonly IpedsHistoryFact[];
  scorecard: ScorecardLevels | null;
  /** Source checks for this school (under any of its slugs). */
  verifications?: readonly Verification[];
  /** cds_documents.source_sha256 by document id, for the documents with a check. */
  sourceSha256?: ReadonlyMap<string, string | null>;
};

export type SchoolTrendBuild = {
  rows: SchoolTrendYearRow[];
  /** Per CDS year: the document used and the C1 gate decision, for the dry-run report. */
  /** Source checks that no longer describe what was built. */
  staleVerifications?: StaleVerification[];
  years: {
    year: string;
    documentId: string;
    c1Reason: string;
    /** /acceptance-rate (buildAcceptanceHistory) lists this year. */
    inAcceptanceHistory: boolean;
    /** Both list the year: do the counts match? Null when either withholds it. */
    historyAgrees: boolean | null;
  }[];
};

// ── Value readers ───────────────────────────────────────────────────────────

function rawText(values: Record<string, FieldValue>, id: string): string | null {
  const field = values[id];
  if (!field) return null;
  const raw = (field.value_decoded ?? field.value ?? "").trim();
  return raw === "" ? null : raw;
}

/** A plain number from an extract cell, ignoring $ , % and spaces. Null when absent or unreadable. */
export function readNumber(values: Record<string, FieldValue>, id: string): number | null {
  const raw = rawText(values, id);
  if (raw == null) return null;
  const cleaned = raw.replace(/[,%$\s]/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return Number.NaN;
  return Number(cleaned);
}

/**
 * Producers whose percentage cells can hold a fraction of one: a percent-formatted
 * spreadsheet or form cell stores 54% as 0.54, and 100% as 1.
 */
const FRACTION_PRODUCERS: ReadonlySet<string> = new Set(["tier1_xlsx", "tier2_acroform"]);

/**
 * A percentage cell as a percent on [0, 100]. "68%" and "68" read as 68.
 * A value below one written with a decimal point ("0.68") is a fraction from
 * any producer. A bare "1" is 1% unless the producer stores fractions
 * (FRACTION_PRODUCERS), where it is 100%: the PDF and HTML cleaners strip the
 * "%" sign, so a test-optional school's 1% submit share arrives as "1".
 * (parsePercentField in SchoolFactRibbon.tsx reads every bare value in (0, 1]
 * as a fraction; this is the stricter rule.)
 * Null when absent; NaN when present but invalid (negative, over 100, text).
 */
export function readPercent(
  values: Record<string, FieldValue>,
  id: string,
  producer: string | null = null,
): number | null {
  const raw = rawText(values, id);
  if (raw == null) return null;
  const n = readNumber(values, id) as number;
  if (!Number.isFinite(n) || n < 0) return Number.NaN;
  if (raw.includes("%")) return n <= 100 ? n : Number.NaN;
  const fractionProducer = producer != null && FRACTION_PRODUCERS.has(producer);
  if (n > 0 && n < 1 && raw.includes(".")) return n * 100;
  if (n > 0 && n <= 1 && fractionProducer) return n * 100;
  return n <= 100 ? n : Number.NaN;
}

// ── Gates ───────────────────────────────────────────────────────────────────

export type GateOutcome = { value: number | null; reason: string; passed: boolean };
const pass = (value: number, reason: string): GateOutcome => ({ value, reason, passed: true });
const suppress = (reason: string): GateOutcome => ({ value: null, reason, passed: false });

/** SAT or ACT 25th–75th: both ends whole numbers on the scale, 25th ≤ 75th. Null when neither end was reported. */
export function gateScoreRange(
  p25: number | null,
  p75: number | null,
  bounds: { min: number; max: number },
): { p25: GateOutcome; p75: GateOutcome } | null {
  if (p25 == null && p75 == null) return null;
  if (p25 == null || p75 == null) {
    const s = suppress(R.c9Incomplete);
    return { p25: s, p75: s };
  }
  const inScale = (n: number) => Number.isInteger(n) && n >= bounds.min && n <= bounds.max;
  if (!inScale(p25) || !inScale(p75)) {
    const s = suppress(R.c9Bounds);
    return { p25: s, p75: s };
  }
  if (p25 > p75) {
    const s = suppress(R.c9Order);
    return { p25: s, p75: s };
  }
  return { p25: pass(p25, R.c9Reported), p75: pass(p75, R.c9Reported) };
}

/** Submit share, as a fraction. Input is readPercent's output. SAT and ACT shares are gated separately and never summed. */
export function gateSubmitRate(percent: number | null): GateOutcome | null {
  if (percent == null) return null;
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return suppress(R.c9SubmitBounds);
  return pass(percent / 100, R.c9Reported);
}

/** B22 rate for one extract, as a percent, choosing the cell by template. */
export function readB22Percent(
  extract: HistoryExtract,
  yearStart: number,
): { percent: number | null } | { noTemplate: true } {
  const { template } = c1TemplateForArtifact({
    schemaVersion: extract.schemaVersion,
    producer: extract.producer,
    yearStart,
  });
  if (template == null) {
    const anyB22 = ["B.2201", "B.2202", "B.2203"].some((id) => extract.values[id] != null);
    return anyB22 ? { noTemplate: true } : { percent: null };
  }
  if (template === "2025-26") {
    // 2025-26 on: B.2201 cohort count, B.2202 still enrolled, B.2203 the rate.
    const rate = readPercent(extract.values, "B.2203", extract.producer);
    if (rate != null) return { percent: rate };
    const cohort = readNumber(extract.values, "B.2201");
    const retained = readNumber(extract.values, "B.2202");
    if (cohort == null || retained == null) return { percent: null };
    if (!Number.isFinite(cohort) || !Number.isFinite(retained) || cohort <= 0 || retained < 0 || retained > cohort) {
      return { percent: Number.NaN };
    }
    return { percent: (retained / cohort) * 100 };
  }
  // 2023-24 and 2024-25 (and the C1 template years before them): B.2201 is the rate.
  return { percent: readPercent(extract.values, "B.2201", extract.producer) };
}

/**
 * CDS B22 retention: (0, 100] and, when IPEDS full-time retention exists for
 * the same fall (or the one before or after), within ±15 points of it. A CDS
 * year starting in fall Y reports the cohort that returned in fall Y, which
 * IPEDS files under data_year Y.
 */
export function gateB22(percent: number | null, yearStart: number, ipedsRetention: ReadonlyMap<number, number>): GateOutcome | null {
  if (percent == null) return null;
  if (!Number.isFinite(percent) || percent <= 0 || percent > 100) return suppress(R.b22Bounds);
  const federal = ipedsRetention.get(yearStart) ?? ipedsRetention.get(yearStart - 1) ?? ipedsRetention.get(yearStart + 1);
  if (federal == null) return pass(percent / 100, R.b22NoIpeds);
  if (Math.abs(percent - federal * 100) > B22_IPEDS_TOLERANCE_POINTS) return suppress(R.b22IpedsMismatch);
  return pass(percent / 100, R.b22IpedsCorroborated);
}

/**
 * H.211, the average need-based grant for first-time, full-time first-year
 * students awarded need-based aid (line e, H.205). Positive; H.205 not zero
 * when reported; at most 1.25× the higher IPEDS sticker price for the same
 * or the prior year, or $120,000 when no sticker price is known.
 */
export function gateAvgNeedGrant(
  grant: number | null,
  recipients: number | null,
  stickerCeilingBase: number | null,
): GateOutcome | null {
  if (grant == null) return null;
  if (!Number.isFinite(grant) || grant <= 0) return suppress(R.h2Bounds);
  if (recipients != null && (!Number.isFinite(recipients) || recipients <= 0)) return suppress(R.h2NoRecipients);
  const ceiling = stickerCeilingBase != null ? H2_STICKER_MULTIPLE * stickerCeilingBase : H2_HARD_CEILING_USD;
  if (grant > ceiling) return suppress(R.h2TotalVsAverageSanity);
  return pass(Math.round(grant), R.h2Reported);
}

function releaseRank(type: string): number {
  return type === "final" ? 3 : type === "provisional" ? 2 : type === "preliminary" ? 1 : 0;
}

/**
 * One IPEDS fact per field and data year: the latest release (final, then
 * provisional, then preliminary, then newest load), the same order as
 * ipeds_current_facts_cache.
 */
export function latestIpedsFacts(
  facts: readonly IpedsHistoryFact[],
  wanted: (field: string) => boolean = (field: string) => Object.hasOwn(IPEDS_TREND_FIELDS, field),
): IpedsHistoryFact[] {
  const best = new Map<string, IpedsHistoryFact>();
  for (const fact of facts) {
    if (!wanted(fact.field_key)) continue;
    const key = `${fact.field_key}|${fact.data_year}`;
    const held = best.get(key);
    if (
      !held ||
      releaseRank(fact.release_type) > releaseRank(held.release_type) ||
      (releaseRank(fact.release_type) === releaseRank(held.release_type) && Date.parse(fact.created_at) > Date.parse(held.created_at))
    ) {
      best.set(key, fact);
    }
  }
  return Array.from(best.values()).sort((a, b) => a.field_key.localeCompare(b.field_key) || a.data_year - b.data_year);
}

/**
 * IPEDS admissions by fall (data_year), for falls with both applicants and
 * admissions. The other IPEDS fields (open admission, administrative unit)
 * come from the current facts.
 */
export function admissionsByFall(
  facts: readonly IpedsHistoryFact[],
  current: IpedsAdmissions,
): Map<number, IpedsAdmissions> {
  const counts = new Map<string, number>();
  const falls = new Set<number>();
  for (const fact of latestIpedsFacts(facts, (f) => (IPEDS_ADMISSION_FIELDS as readonly string[]).includes(f))) {
    if (fact.value_numeric == null || IPEDS_HIDDEN_QUALITY.has(fact.quality_flag ?? "")) continue;
    counts.set(`${fact.field_key}|${fact.data_year}`, fact.value_numeric);
    falls.add(fact.data_year);
  }
  const out = new Map<number, IpedsAdmissions>();
  for (const year of falls) {
    const applied = counts.get(`applicants_total|${year}`);
    const admitted = counts.get(`admissions_total|${year}`);
    if (applied == null || applied <= 0 || admitted == null) continue;
    out.set(year, { ...current, year, applied, admitted, enrolled: counts.get(`enrolled_total|${year}`) ?? null });
  }
  return out;
}

export function gateIpedsFact(fact: IpedsHistoryFact): GateOutcome {
  if (IPEDS_HIDDEN_QUALITY.has(fact.quality_flag ?? "")) return suppress(R.ipedsQualityFlag);
  const v = fact.value_numeric;
  if (v == null || !Number.isFinite(v)) return suppress(R.ipedsBounds);
  if (fact.field_key === "retention_rate_full_time") {
    return v > 0 && v <= 100 ? pass(v / 100, R.ipedsReported) : suppress(R.ipedsBounds);
  }
  return v >= STICKER_PRICE_BOUNDS_USD.min && v <= STICKER_PRICE_BOUNDS_USD.max
    ? pass(v, R.ipedsReported)
    : suppress(R.ipedsBounds);
}

export function gateScorecardLevel(metric: "avg_net_price" | "earnings_10yr_median", value: number | null): GateOutcome | null {
  if (value == null) return null;
  if (!Number.isFinite(value) || value <= 0 || value > SCORECARD_BOUNDS_USD[metric]) return suppress(R.scorecardBounds);
  return pass(value, R.levelOnly);
}

// ── Row builder ─────────────────────────────────────────────────────────────

function sourceYearLabel(source: TrendSource, academicYear: string): string {
  if (source === "cds") return `${academicYear} CDS`;
  if (source === "ipeds") return `${academicYear} IPEDS`;
  return `Scorecard ${academicYear}`;
}

type RowContext = {
  schoolId: string;
  ipedsId: string | null;
  combined: boolean;
};

function makeRow(
  ctx: RowContext,
  metric: TrendMetricKey,
  source: TrendSource,
  academicYear: string,
  yearStart: number,
  outcome: GateOutcome,
  documentId: string | null,
): SchoolTrendYearRow {
  return {
    school_id: ctx.schoolId,
    ipeds_id: ctx.ipedsId,
    metric_key: metric,
    academic_year: academicYear,
    year_start: yearStart,
    value_numeric: outcome.passed ? outcome.value : null,
    unit: TREND_METRIC_UNITS[metric],
    source,
    source_year_label: sourceYearLabel(source, academicYear),
    gate_status: outcome.passed ? "passed" : "suppressed",
    gate_reason: outcome.reason,
    is_level_only: LEVEL_ONLY_METRICS.has(metric),
    combined_filing: source === "cds" && ctx.combined,
    source_document_id: source === "cds" ? documentId : null,
  };
}

/** The C1 decision for one CDS year, composed exactly as gatedYearFacts composes it. */
export function gateYearC1({
  schoolId,
  documentId,
  canonicalYear,
  yearStart,
  extract,
  browser,
  ipeds,
}: {
  schoolId: string;
  documentId: string;
  canonicalYear: string;
  yearStart: number;
  extract: HistoryExtract | null;
  browser: BrowserCounts | null;
  ipeds: IpedsAdmissions;
}): {
  counts: C1Counts | null;
  reason: string;
  enrolledMismatch?: true;
  /** What the two CDS readers said, for matching source checks against a held year. */
  readings: (C1Counts | null)[];
} {
  const projection: C1Counts | null = browser
    ? { applied: browser.applied, admitted: browser.admitted, enrolled: browser.enrolled }
    : null;
  const resolver = printedC1Counts(
    documentId,
    canonicalYear,
    extract,
    browser ? { applied: browser.applied, admitted: browser.admitted, enrolled: browser.enrolled } : null,
  );
  const decision = gateC1Counts({
    pilot: isAcceptancePilotSchool(schoolId),
    yearStart,
    projection,
    resolver,
    ipeds,
    checkSameFall: true,
  });
  return { ...decision, readings: [resolver, projection] };
}

const C1_METRICS: TrendMetricKey[] = ["applicants", "admitted", "enrolled", "admit_rate", "enrolled_share"];
const CDS_METRICS: TrendMetricKey[] = [
  ...C1_METRICS,
  "sat_25",
  "sat_75",
  "sat_submit_rate",
  "act_25",
  "act_75",
  "act_submit_rate",
  "retention_rate",
  "avg_need_grant",
];

/**
 * Every trend row for one school. A school with no public document (every
 * filing withdrawn under ADR 0008, verified absent, removed or hidden) gets
 * no rows at all, federal ones included: v1 covers CDS schools only, and the
 * refresh then deletes whatever the table held for it.
 */
export function buildSchoolTrendRows(input: SchoolTrendInput): SchoolTrendBuild {
  const publicDocs = input.documents.filter((doc) => isPublicParticipation(doc) && isPubliclyListedDocument(doc));
  if (publicDocs.length === 0) {
    const gone = (input.verifications ?? []).map((check) => ({ ...check, why: "school has no public document" }));
    return { rows: [], years: [], staleVerifications: gone };
  }

  const ipedsId = publicDocs.find((doc) => doc.ipeds_id)?.ipeds_id ?? null;
  const filing = campusFiling(input.schoolId);
  const ctx: RowContext = { schoolId: input.schoolId, ipedsId, combined: filing?.kind === "combined" };
  const ipeds = ipedsAdmissions(input.federalFacts, ipedsId);
  const rows: SchoolTrendYearRow[] = [];

  // Federal history first: B22 and H2 gates read it.
  const ipedsRetention = new Map<number, number>();
  const stickerMax = new Map<number, number>();
  for (const fact of latestIpedsFacts(input.ipedsHistory)) {
    const metric = IPEDS_TREND_FIELDS[fact.field_key as IpedsTrendField];
    const outcome = gateIpedsFact(fact);
    rows.push(makeRow(ctx, metric, "ipeds", fact.collection_year, fact.data_year, outcome, null));
    if (!outcome.passed || outcome.value == null) continue;
    if (metric === "retention_rate") ipedsRetention.set(fact.data_year, outcome.value);
    else stickerMax.set(fact.data_year, Math.max(stickerMax.get(fact.data_year) ?? 0, outcome.value));
  }

  const sameFall = admissionsByFall(input.ipedsHistory, ipeds);

  // One document per CDS year: the year acceptance history uses, else the first candidate.
  const candidates = publicDocs.filter(isHistoryCandidate);
  const history = buildAcceptanceHistory(
    candidates.map((doc) => ({ doc, extract: input.extracts.get(doc.document_id as string) ?? null })),
    input.browserByDocument,
  );
  const historyByYear = new Map(history.years.map((row) => [row.year, row]));
  const yearDocs = new Map<string, TrendManifestDocument>();
  for (const doc of candidates) {
    const year = doc.canonical_year as string;
    const chosen = historyByYear.get(year)?.documentId;
    if (chosen ? doc.document_id === chosen : !yearDocs.has(year)) yearDocs.set(year, doc);
  }

  const years: SchoolTrendBuild["years"] = [];
  const stale: StaleVerification[] = [];
  const seen = new Set<Verification>();
  const applied = new Set<string>();
  for (const [year, doc] of yearDocs) {
    const yearStart = academicYearStart(year) as number;
    const documentId = doc.document_id as string;
    const extract = input.extracts.get(documentId) ?? null;
    const cds = (metric: TrendMetricKey, outcome: GateOutcome) =>
      rows.push(makeRow(ctx, metric, "cds", year, yearStart, outcome, documentId));

    const wholeYearSuppression = filing?.kind === "not_included"
      ? R.notIncludedCampus
      : ipeds.administrativeUnit
        ? R.administrativeUnit
        : null;
    if (wholeYearSuppression) {
      for (const metric of CDS_METRICS) cds(metric, suppress(wholeYearSuppression));
      years.push({
        year,
        documentId,
        c1Reason: wholeYearSuppression,
        inAcceptanceHistory: historyByYear.has(year),
        historyAgrees: null,
      });
      continue;
    }

    // C1, through the hub gate.
    const gate = gateYearC1({
      schoolId: input.schoolId,
      documentId,
      canonicalYear: year,
      yearStart,
      extract,
      browser: input.browserByDocument.get(documentId) ?? null,
      // The same fall when IPEDS has it; else the current IPEDS year, as before.
      ipeds: sameFall.get(yearStart) ?? ipeds,
    });
    // The gate's sanity check allows enrolled <= 0; acceptance-history.ts and
    // the year page treat that as "not reported", and the table's CHECKs reject it.
    const positive = (metric: VerifiableMetric, value: number | null | undefined) =>
      value != null && (metric !== "enrolled" || value > 0) ? value : null;
    const c1: Partial<Record<VerifiableMetric, GateOutcome>> = {};
    const gated = { applicants: "applied", admitted: "admitted", enrolled: "enrolled" } as const;
    for (const metric of VERIFIABLE_METRICS) {
      const value = positive(metric, gate.counts?.[gated[metric]]);
      if (value != null) c1[metric] = pass(value, gate.reason);
      else if (!gate.counts) c1[metric] = suppress(gate.reason);
      else if (metric === "enrolled" && gate.enrolledMismatch) c1[metric] = suppress(R.ipedsMismatchUnverified);
    }

    // Source checks override the gate, in both directions. A negative check
    // that no longer matches holds the count: it is never corrected on stale
    // evidence, nor released by the gate.
    const version = extract ? `${extract.producer}-${extract.producerVersion}` : null;
    const ownChecks = (input.verifications ?? []).filter(
      (check) => check.year_start === yearStart && check.document_id === documentId,
    );
    const matched = new Set<(typeof ownChecks)[number]>();
    for (const check of ownChecks) {
      seen.add(check);
      const shown = c1[check.metric];
      const negative = check.verdict !== "file_matches_stored";
      const current = [
        ...(shown?.passed ? [shown.value] : []),
        ...(negative || !shown?.passed
          ? gate.readings.map((reading) => positive(check.metric, reading?.[gated[check.metric]]))
          : []),
      ];
      const why =
        input.sourceSha256?.get(documentId) !== check.source_sha256
          ? "source file changed"
          : version !== check.extraction_version
            ? `extraction version changed to ${version}`
            : !current.includes(check.stored_value)
              ? `value changed to ${current.find((v) => v != null) ?? "none"}`
              : null;
      if (why) {
        stale.push({ ...check, why });
        continue;
      }
      matched.add(check);
      // A metric with a matching check is not listed as stale.
      applied.add(`${documentId}|${check.metric}`);
    }
    const decided = resolveSourceChecks<VerifiableMetric, (typeof ownChecks)[number]>(ownChecks, (c) => matched.has(c));
    for (const [metric, check] of decided) {
      const value = check ? checkedValue(check) : null;
      const reason = check?.verdict === "file_matches_stored" ? R.verifiedAgainstSource : R.correctedFromSource;
      c1[metric] = value == null ? suppress(R.heldSourceCheck) : pass(value, reason);
    }

    // Rates follow their counts: shown only when both counts are.
    const ratio = (top: GateOutcome | undefined, bottom: GateOutcome | undefined): GateOutcome | null => {
      if (!top || !bottom) return null;
      const out = [top, bottom].filter((count) => !count.passed);
      if (out.length) return out.find((count) => count.reason === R.heldSourceCheck) ?? out[0];
      const [n, d] = [top.value as number, bottom.value as number];
      const checkedReason = [R.correctedFromSource, R.verifiedAgainstSource].find((r) => top.reason === r || bottom.reason === r);
      const reason = checkedReason ?? top.reason;
      return n <= d && d > 0 ? pass(n / d, reason) : null;
    };
    for (const metric of VERIFIABLE_METRICS) if (c1[metric]) cds(metric, c1[metric]);
    const admitRate = ratio(c1.admitted, c1.applicants);
    if (admitRate) cds("admit_rate", admitRate);
    const enrolledShare = ratio(c1.enrolled, c1.admitted);
    if (enrolledShare) cds("enrolled_share", enrolledShare);

    const counts =
      c1.applicants?.passed && c1.admitted?.passed
        ? { applied: c1.applicants.value as number, admitted: c1.admitted.value as number }
        : null;
    const enrolled = c1.enrolled?.passed ? c1.enrolled.value : null;
    const historyRow = historyByYear.get(year);
    // C21, only beside the C1 counts it belongs to: the acceptance history
    // read this document, agrees with the gate, and the early pool fits inside
    // C1. A year with no usable C21 gets no row (not reported, not suppressed).
    const ed = historyRow?.ed;
    if (
      ed &&
      counts &&
      historyRow.documentId === documentId &&
      historyRow.applied === counts.applied &&
      historyRow.admitted === counts.admitted &&
      ed.applied <= counts.applied &&
      ed.admitted <= counts.admitted
    ) {
      cds("ed_applicants", pass(ed.applied, R.c21WithC1));
      cds("ed_admitted", pass(ed.admitted, R.c21WithC1));
    }
    years.push({
      year,
      documentId,
      c1Reason: gate.reason,
      inAcceptanceHistory: historyRow != null,
      historyAgrees:
        historyRow && counts
          ? historyRow.applied === counts.applied &&
            historyRow.admitted === counts.admitted &&
            historyRow.enrolled === enrolled
          : null,
    });

    if (!extract) continue;
    const values = extract.values;
    // Which question numbering the extract uses, decided once per year the
    // same way C1 and B22 decide it. Null for layouts with no verified map
    // (older XLSX files read with the 2025-26 cell map, unknown producers).
    const { template } = c1TemplateForArtifact({
      schemaVersion: extract.schemaVersion,
      producer: extract.producer,
      yearStart,
    });

    // C9. Before the 2022-23 template, or with no verified template, the ids
    // are not trusted: record what was there as suppressed rather than risk a
    // shifted cell.
    if (yearStart < C9_VERIFIED_MIN_YEAR_START || template == null) {
      const unverified = suppress(R.c9TemplateUnverified);
      const present = (ids: string[]) => ids.some((id) => values[id] != null);
      if (present(["C.905", "C.907"])) {
        cds("sat_25", unverified);
        cds("sat_75", unverified);
      }
      if (present(["C.914", "C.916"])) {
        cds("act_25", unverified);
        cds("act_75", unverified);
      }
      if (present(["C.901"])) cds("sat_submit_rate", unverified);
      if (present(["C.902"])) cds("act_submit_rate", unverified);
    } else {
      const sat = gateScoreRange(readNumber(values, "C.905"), readNumber(values, "C.907"), C9_SAT_BOUNDS);
      if (sat) {
        cds("sat_25", sat.p25);
        cds("sat_75", sat.p75);
      }
      const act = gateScoreRange(readNumber(values, "C.914"), readNumber(values, "C.916"), C9_ACT_BOUNDS);
      if (act) {
        cds("act_25", act.p25);
        cds("act_75", act.p75);
      }
      const satSubmit = gateSubmitRate(readPercent(values, "C.901", extract.producer));
      if (satSubmit) cds("sat_submit_rate", satSubmit);
      const actSubmit = gateSubmitRate(readPercent(values, "C.902", extract.producer));
      if (actSubmit) cds("act_submit_rate", actSubmit);
    }

    // B22.
    const b22 = readB22Percent(extract, yearStart);
    if ("noTemplate" in b22) cds("retention_rate", suppress(R.b22NoTemplate));
    else {
      const outcome = gateB22(b22.percent, yearStart, ipedsRetention);
      if (outcome) cds("retention_rate", outcome);
    }

    // H2 (H.211 over line e, H.205). H2's lines have not changed since
    // 2019-20; legacy Tier 4 extracts carry them at the same ids (checked on
    // 2020-21 to 2022-23 files: A >= B >= ... >= E, J package >= K grant).
    // Only extracts with no verified template are refused.
    if (template == null) {
      if (values["H.211"] != null) cds("avg_need_grant", suppress(R.h2TemplateUnverified));
    } else {
      const sticker = stickerMax.get(yearStart) ?? stickerMax.get(yearStart - 1) ?? null;
      const grant = gateAvgNeedGrant(readNumber(values, "H.211"), readNumber(values, "H.205"), sticker);
      if (grant) cds("avg_need_grant", grant);
    }
  }

  // Scorecard levels. A retained row (PRD 050) is an older release's value and
  // is not plotted as this release's.
  const scorecard = retainedReleaseId(input.scorecard) ? null : input.scorecard;
  const release = scorecard?.scorecard_data_year ?? null;
  const releaseStart = academicYearStart(release);
  if (scorecard && release && releaseStart != null) {
    for (const metric of ["avg_net_price", "earnings_10yr_median"] as const) {
      const outcome = gateScorecardLevel(metric, scorecard[metric]);
      if (outcome) rows.push(makeRow(ctx, metric, "scorecard", release, releaseStart, outcome, null));
    }
  }

  for (const check of input.verifications ?? []) {
    if (!seen.has(check)) stale.push({ ...check, why: "document not used for its year" });
  }
  // An older check superseded by one that applies is not stale.
  const staleVerifications = stale.filter((check) => !applied.has(`${check.document_id}|${check.metric}`));
  return { rows, years: years.sort((a, b) => compareCdsYearDesc(a.year, b.year)), staleVerifications };
}
