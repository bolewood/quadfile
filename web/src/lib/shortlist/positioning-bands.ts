// PRD 046 §6: zero-PII positioning bands. Quadfile sends published score
// bands and the deterministic /match rules out; it never takes a student's
// SAT, ACT or GPA in. The route and the MCP tool accept school ids only.
//
// Every value comes through the compare pipeline (loadShortlistFacts), so it
// carries the same quality gates, alias resolution, did_you_mean and batch
// warnings as compare_schools. The one extra read is CDS C12 GPA, batched by
// the CDS document the bands came from.

import { comparativeAdmission } from "../admissions-scope";
import { fetchC12AvgGpaRows } from "@/lib/compare/batch";
import { dataLicenseFields } from "@/lib/data-license";
import {
  ABOVE_RANGE_DELTA,
  LOW_SUBMIT_RATE,
  OUTLOOK_ADMIT_RATE,
  SCORE_BOUNDS,
  STALE_CDS_YEAR_AGE,
  SUB_15_ADMIT_RATE,
  bandDataCaveat,
  isStaleCdsYear,
  type Caveat,
} from "@/lib/positioning";
import { loadShortlistFacts } from "@/lib/public-data";
import type { PublicFact } from "@/lib/compare/types";
import { SITE_ORIGIN } from "@/lib/site";
import { MAX_SCHOOLS } from "@/lib/compare/request";
import { EARLY_ROUNDS_CYCLE } from "@/lib/early-rounds";
import { POSITIONING_BANDS_PARAMS, STUDENT_SCORE_PARAM } from "@/lib/student-score-keys";

/** The compare fields the bands are built from. */
export const POSITIONING_FIELD_KEYS = [
  "sat_composite_p25",
  "sat_composite_p50",
  "sat_composite_p75",
  "sat_submit_rate",
  "act_composite_p25",
  "act_composite_p50",
  "act_composite_p75",
  "act_submit_rate",
  "acceptance_rate",
  "test_policy_signal",
  "early_plan_code",
  "early_index",
] as const;

/**
 * Copy an agent may quote verbatim. Note: legacy compatibility fields
 * (`academic_fit`, `admissions_outlook`, `tier`) in `POSITIONING_RULES` and CSV
 * exports must never be presented as personalized admission predictions; agents
 * receive that guidance directly in `MCP_INSTRUCTIONS` and
 * `POSITIONING_BANDS_DESCRIPTION` without inflating the 11.5 KiB API budget.
 */
export const POSITIONING_WORDING = {
  c9_scores:
    "CDS Section C9 reports scores of enrolled first-year students who submitted scores, not admitted applicants.",
  not_a_probability: "Academic bands are not an admission probability or chance estimate.",
  gpa: "CDS Section C12 reports the average high-school GPA of enrolled first-years. Show a student's GPA beside it; never turn it into a percentile.",
} as const;

/**
 * The /match rules, built from the constants positioning.ts itself uses.
 * A student's score stays with the caller: apply these on the client side.
 */
export const POSITIONING_RULES = {
  // Each list is checked in order and the first matching line wins.
  usable_band: "p25 <= p50 <= p75 and p25 < p75; scores outside score_bounds are ignored",
  academic_fit: {
    first_match_wins: [
      "above_range: score >= p75 + delta",
      "strong_academic_fit: score >= p75",
      "in_range: score >= p25",
      "below_range: score < p25",
    ],
    delta: { sat: ABOVE_RANGE_DELTA.sat, act: ABOVE_RANGE_DELTA.act },
    // With both tests, the result earlier in this list is kept.
    both_tests_prefer: ["strong_academic_fit", "above_range", "in_range", "below_range"],
  },
  admissions_outlook: {
    first_match_wins: [
      `high_reach: acceptance_rate < ${OUTLOOK_ADMIT_RATE.highReachBelow}`,
      `reach: acceptance_rate < ${OUTLOOK_ADMIT_RATE.reachBelow}`,
      `possible: acceptance_rate < ${OUTLOOK_ADMIT_RATE.possibleBelow}`,
      "likely: else",
    ],
  },
  percentile:
    "tier only, never display: p25=25, p50=50, p75=75, linear between; below p25 extends the p25-p50 slope, above p75 the p50-p75 slope (spans >= 1); clamp 5-95, round; the higher of SAT and ACT counts",
  percentile_display: [
    "use raw score, not rounded percentile",
    "< p25: 'Below 25th'; > p75: 'Above 75th'",
    "= p75, p50, p25 (that order): '75th', '50th', '25th'",
    "else estimate: '≈63rd' (only p25/p50/p75 published)",
    "two tests: higher one; exact anchor wins ties",
  ],

  tier: {
    first_match_wins: [
      `long_shot: acceptance_rate < ${OUTLOOK_ADMIT_RATE.highReachBelow}`,
      `long_shot: percentile < 25 and acceptance_rate < ${OUTLOOK_ADMIT_RATE.reachBelow}`,
      "unlikely: percentile < 25",
      `likely: acceptance_rate >= ${OUTLOOK_ADMIT_RATE.possibleBelow}`,
      `strong_fit: acceptance_rate >= ${OUTLOOK_ADMIT_RATE.reachBelow}`,
      `possible: acceptance_rate >= ${OUTLOOK_ADMIT_RATE.highReachBelow}`,
    ],
    unknown: "no usable band or no acceptance_rate",
  },
  sub_15_admit_rate_suppression: {
    acceptance_rate_below: SUB_15_ADMIT_RATE,
    effect: "after tier: 25 <= percentile <= 75 makes tier unknown; fit and outlook unchanged",
  },
  low_submit_rate_below: LOW_SUBMIT_RATE,
  stale_cds_after_years: STALE_CDS_YEAR_AGE,
  score_bounds: { sat: [...SCORE_BOUNDS.sat], act: [...SCORE_BOUNDS.act] },
  gpa: "shown beside avg_hs_gpa, never scored",
} as const;

/**
 * C12 values outside this range are extraction errors, not GPAs (weighted
 * scales reach about 5). A stored 0 is a blank form cell: no value, no flag.
 * Recorded examples: Williams 2024-25 and Illinois 2024-25 store 0.
 */
export const GPA_PLAUSIBLE_RANGE = [1, 5] as const;

type GpaReading = { avg: number | null; submitRate: number | null; flag: WithheldFlag | null };

export function readGpa(c12: { avgHsGpa: number | null; hsGpaSubmitRate: number | null } | undefined): GpaReading {
  if (!c12) return { avg: null, submitRate: null, flag: null };
  const avg = c12.avgHsGpa;
  // A share of 0 is a blank cell too: never "0% submitted" beside a real average.
  const submit = c12.hsGpaSubmitRate != null && c12.hsGpaSubmitRate > 0 && c12.hsGpaSubmitRate <= 1 ? c12.hsGpaSubmitRate : null;
  // A blank average says nothing about the share, which can still be filed.
  if (avg == null || avg === 0) return { avg: null, submitRate: submit, flag: null };
  if (avg < GPA_PLAUSIBLE_RANGE[0] || avg > GPA_PLAUSIBLE_RANGE[1]) {
    return { avg: null, submitRate: null, flag: "low_confidence_extract" };
  }
  return { avg: round(avg, 2), submitRate: submit, flag: null };
}

/** Band facts that cite the school's filing, in order of preference. */
const CITED_FACT_KEYS = [
  "sat_composite_p50",
  "acceptance_rate",
  "sat_submit_rate",
  "act_composite_p50",
  "act_submit_rate",
  "test_policy_signal",
] as const;

/** Quadfile's mirror page for one school's filing; {school_id} and {vintage} come from the source_ref key. */
const CDS_ARCHIVE_TEMPLATE = `${SITE_ORIGIN}/schools/{school_id}/{vintage}`;

export const GPA_BATCH_WARNING =
  "The CDS GPA (Section C12) read failed or timed out, so avg_hs_gpa here may be missing rather than unpublished. Retry shortly.";

/** Flags that mean a value exists or was withheld for a reason, unlike a plain null (not_available). */
type WithheldFlag = "not_tracked" | "suppressed" | "low_confidence_extract";

export type ScoreBand = { p25: number | null; p50: number | null; p75: number | null; submit_rate: number | null };

export type PositioningSchool = {
  school_id: string;
  requested_id?: string;
  found: boolean;
  error?: "invalid_school_id";
  did_you_mean?: Array<{ school_id: string; name: string; state: string | null }>;
  school_name?: string | null;
  cds_year?: string | null;
  sat?: ScoreBand;
  act?: ScoreBand;
  avg_hs_gpa?: number | null;
  hs_gpa_submit_rate?: number | null;
  acceptance_rate?: number | null;
  acceptance_rate_note?: string;
  test_policy_signal?: string | null;
  early_plan_code?: string | null;
  early_index?: number | null;
  /** The CDS year early_index was derived from, when it is not cds_year. */
  early_index_year?: string;
  /** Present only for values withheld for a reason; a bare null means no public value. */
  flags?: Record<string, WithheldFlag>;
  caveats?: Caveat[];
};

const USABLE = new Set(["reported", "derived"]);
const WITHHELD = new Set<WithheldFlag>(["not_tracked", "suppressed", "low_confidence_extract"]);

function round(value: number, places = 4): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function numberFact(fact: PublicFact | undefined): number | null {
  if (!fact || !USABLE.has(fact.quality.flag)) return null;
  return typeof fact.value === "number" && Number.isFinite(fact.value) ? fact.value : null;
}

function stringFact(fact: PublicFact | undefined): string | null {
  if (!fact || !USABLE.has(fact.quality.flag)) return null;
  return typeof fact.value === "string" ? fact.value : null;
}

function rate(value: number | null): number | null {
  return value == null ? null : round(value);
}

function withheld(fact: PublicFact | undefined): WithheldFlag | null {
  const flag = fact?.quality.flag as WithheldFlag | undefined;
  return flag && WITHHELD.has(flag) ? flag : null;
}

/** Unrounded: caveats are decided on these, and only the output is rounded. */
function band(facts: Map<string, PublicFact>, test: "sat" | "act"): ScoreBand {
  const submit_rate = numberFact(facts.get(`${test}_submit_rate`));
  // A share of 0 means nobody's scores are behind the band, so there is none.
  const score = (p: "p25" | "p50" | "p75") => (submit_rate === 0 ? null : numberFact(facts.get(`${test}_composite_${p}`)));
  return { p25: score("p25"), p50: score("p50"), p75: score("p75"), submit_rate };
}

function roundedBand(value: ScoreBand): ScoreBand {
  return { ...value, submit_rate: rate(value.submit_rate) };
}

/** The same caveat codes positioning.ts uses, for what is known without a student's score. */
export function bandCaveats(input: {
  cdsYear: string | null;
  sat: ScoreBand;
  act: ScoreBand;
  acceptanceRate: number | null;
  now?: Date;
}): Caveat[] {
  const caveats = new Set<Caveat>();
  if (input.cdsYear && isStaleCdsYear(input.cdsYear, input.now)) caveats.add("stale_cds");
  const satGap = bandDataCaveat(input.sat.p25, input.sat.p50, input.sat.p75, "no_sat_data");
  const actGap = bandDataCaveat(input.act.p25, input.act.p50, input.act.p75, "no_act_data");
  if (satGap) caveats.add(satGap);
  if (actGap) caveats.add(actGap);
  if (satGap && actGap) caveats.add("no_test_data");
  if (input.sat.submit_rate != null && input.sat.submit_rate < LOW_SUBMIT_RATE) caveats.add("low_sat_submit_rate");
  if (input.act.submit_rate != null && input.act.submit_rate < LOW_SUBMIT_RATE) caveats.add("low_act_submit_rate");
  if (input.acceptanceRate == null) caveats.add("no_admit_rate");
  else if (input.acceptanceRate < SUB_15_ADMIT_RATE) caveats.add("sub_15_admit_rate_suppression");
  return Array.from(caveats);
}

/** Positioning bands for up to 25 schools. Takes school ids only: no student data. */
export async function getPositioningBands(schoolIds: string[]) {
  const { schools, warnings } = await loadShortlistFacts(schoolIds, POSITIONING_FIELD_KEYS);
  const gpa = await fetchC12AvgGpaRows(schools.flatMap((school) => (school.documentId ? [school.documentId] : [])));
  const allWarnings = gpa.failed ? [...warnings, GPA_BATCH_WARNING] : warnings;
  const sourceRefs: Record<string, { url: string | null; archive_url?: string | null }> = {};

  const out: PositioningSchool[] = schools.map(({ entry, documentId, cdsYear, facts }) => {
    const base: PositioningSchool = {
      school_id: entry.school_id,
      ...(entry.requested_id ? { requested_id: entry.requested_id } : {}),
      found: entry.found,
      ...(entry.error ? { error: entry.error } : {}),
      ...(entry.did_you_mean ? { did_you_mean: entry.did_you_mean } : {}),
    };
    if (!facts) return base;

    const sat = band(facts, "sat");
    const act = band(facts, "act");
    // cdsYear comes from the projected rate row. Its citation can fall back
    // to another document when that row has no matching archive entry.
    const { acceptanceRate, admissionsNote } = comparativeAdmission(
      entry.school_id, cdsYear, numberFact(facts.get("acceptance_rate")),
    );
    const c12 = readGpa(documentId ? gpa.rows.get(documentId) : undefined);

    const flags: Record<string, WithheldFlag> = {};
    if (c12.flag) flags.avg_hs_gpa = c12.flag;
    for (const [name, keys] of [
      ["sat", ["sat_composite_p25", "sat_composite_p50", "sat_composite_p75", "sat_submit_rate"]],
      ["act", ["act_composite_p25", "act_composite_p50", "act_composite_p75", "act_submit_rate"]],
      ["acceptance_rate", ["acceptance_rate"]],
      ["test_policy_signal", ["test_policy_signal"]],
      ["early_plan_code", ["early_plan_code"]],
      ["early_index", ["early_index"]],
    ] as const) {
      const flag = keys.map((key) => withheld(facts.get(key))).find((value) => value != null);
      if (flag) flags[name] = flag;
    }

    // source_refs is keyed <school_id>:cds:<cds_year>, so each row already names its key.
    if (cdsYear) {
      const sourceRef = `${entry.school_id}:cds:${cdsYear}`;
      // Any band fact from this filing carries its URL; test-blind schools have no SAT facts.
      const cited = CITED_FACT_KEYS.map((key) => facts.get(key)).find(
        (fact) => fact?.source && fact.source.canonical_year === cdsYear,
      );
      // The layer's archive template covers the usual mirror link; only a different one is spelled out.
      const archiveUrl = cited?.source?.archive_url ?? null;
      const templated = CDS_ARCHIVE_TEMPLATE.replace("{school_id}", entry.school_id).replace("{vintage}", cdsYear);
      sourceRefs[sourceRef] = {
        url: cited?.source?.url ?? null,
        ...(archiveUrl === templated ? {} : { archive_url: archiveUrl }),
      };
    }

    // early_index is derived from the school's CDS, possibly another year's filing than the bands.
    const earlyIndex = numberFact(facts.get("early_index"));
    const earlyIndexYear = earlyIndex == null ? null : (facts.get("early_index")?.source?.canonical_year ?? null);

    return {
      ...base,
      school_name: entry.school_name,
      cds_year: cdsYear,
      sat: roundedBand(sat),
      act: roundedBand(act),
      avg_hs_gpa: c12.avg,
      hs_gpa_submit_rate: rate(c12.submitRate),
      acceptance_rate: rate(acceptanceRate),
      ...(admissionsNote ? { acceptance_rate_note: admissionsNote } : {}),
      test_policy_signal: stringFact(facts.get("test_policy_signal")),
      early_plan_code: stringFact(facts.get("early_plan_code")),
      early_index: earlyIndex,
      ...(earlyIndexYear && earlyIndexYear !== cdsYear ? { early_index_year: earlyIndexYear } : {}),
      ...(Object.keys(flags).length ? { flags } : {}),
      caveats: bandCaveats({ cdsYear, sat, act, acceptanceRate }),
    };
  });

  return {
    generated_at: new Date().toISOString(),
    ...dataLicenseFields(),
    format: "positioning_bands" as const,
    wording: POSITIONING_WORDING,
    rules: POSITIONING_RULES,
    ...(allWarnings.length ? { warnings: allWarnings } : {}),
    schools: out,
    unknown_school_ids: out.filter((school) => !school.found).map((school) => school.school_id),
    source_layers: {
      cds: {
        name: "Common Data Set {vintage}, as filed by the school",
        archive_url: CDS_ARCHIVE_TEMPLATE,
      },
      // Not CDS: the plan badge comes from Quadfile's own early-round tracker.
      early: { name: "Quadfile early-round tracker", vintage: EARLY_ROUNDS_CYCLE, fields: ["early_plan_code"] },
    },
    source_refs: sourceRefs,
  };
}

export type PositioningBandsPayload = Awaited<ReturnType<typeof getPositioningBands>>;

/**
 * Query parameters the route accepts: schools plus the exact attribution
 * markers in POSITIONING_BANDS_PARAMS. Anything score-shaped is refused first
 * (so cd_sat=1420 gets student_data_not_accepted), and nothing else is
 * accepted, so a student's SAT, ACT or GPA can never reach this server.
 */
export { STUDENT_SCORE_PARAM };

export type BandsParamCheck =
  | { ok: true; schools: string[] }
  | {
      ok: false;
      error: "student_data_not_accepted" | "unknown_parameter" | "missing_schools" | "too_many_schools";
      message: string;
    };

export function parsePositioningBandsParams(params: URLSearchParams): BandsParamCheck {
  for (const name of params.keys()) {
    if (STUDENT_SCORE_PARAM.test(name)) {
      return {
        ok: false,
        error: "student_data_not_accepted",
        message:
          "This endpoint never takes a student's scores or GPA. Pass school ids only and apply the returned rules on your side.",
      };
    }
    if (!POSITIONING_BANDS_PARAMS.has(name)) {
      return { ok: false, error: "unknown_parameter", message: "Only the schools parameter is accepted." };
    }
  }
  // Repeated ?schools= values are merged, then de-duplicated as compare does.
  const seen = new Set<string>();
  const schools: string[] = [];
  for (const value of params.getAll("schools")) {
    for (const raw of value.split(",")) {
      const school = raw.trim();
      if (!school || seen.has(school.toLowerCase())) continue;
      seen.add(school.toLowerCase());
      schools.push(school);
    }
  }
  if (schools.length === 0) {
    return { ok: false, error: "missing_schools", message: "Pass one or more canonical school IDs with ?schools=." };
  }
  if (schools.length > MAX_SCHOOLS) {
    return { ok: false, error: "too_many_schools", message: `Pass at most ${MAX_SCHOOLS} schools per request.` };
  }
  return { ok: true, schools };
}
