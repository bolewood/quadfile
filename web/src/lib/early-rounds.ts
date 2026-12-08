// PRD 042: the curated early-round store. data/early-rounds/schools.json is
// the source of truth (validated by tools/early_rounds/validate.py), and
// web/src/data/early-rounds.json is its byte-identical copy, because Next
// builds from web/ and cannot import files above it. Server-only: client
// components receive the few fields they render as props.

import store from "../data/early-rounds.json";
import { saneEnrolledFirstYear } from "./admission-strategy";

export type EarlyRouteKind = "early-decision" | "early-action";
export type EarlyPlanCode = "ED" | "ED_I_II" | "ED_EA" | "EA" | "REA" | "SCEA";
export type PlanType = "ED I only" | "ED I+II" | "ED+EA" | "ED I+II+EA";
export type QbInC21 = "included" | "excluded" | "undisclosed";
export type C21CohortStatus = "confirmed" | "label_typo_verified" | "unverified";
export type C21EdEnrolled = { year: string; count: number; source_url: string };
export type EdShareOfClass = { share: number; count: number; basis: "exact" | "estimated" };
export type SourceType = "Newsroom" | "Admissions office" | "Student paper";

export type Dec2025Status =
  | "Full figures"
  | "Partial figures"
  | "Rate only"
  | "Combined rounds only"
  | "Not published"
  | "Withheld"
  | "New plan"
  | "Not tracked";

export type Dec2026Status = "Released" | "Partial" | "Pending" | "Not announced";

export type Dec2025Round = {
  status: Dec2025Status;
  released_display: string | null;
  released_date: string | null;
  plan_round: string | null;
  applications: number | null;
  admitted: number | null;
  calculated_rate: number | null;
  published_rate: number | null;
  rate_label: string | null;
  footnote: string | null;
  yoy_change: string | null;
  source_name: string | null;
  source_type: SourceType | null;
  source_url: string | null;
};

export type Dec2026Round = {
  status: Dec2026Status;
  scheduled_or_released: string | null;
  released_date: string | null;
  plan_round: string | null;
  applications: number | null;
  admitted: number | null;
  calculated_rate: number | null;
  published_rate: number | null;
  footnote: string | null;
  source_name: string | null;
  source_type: SourceType | null;
  source_url: string | null;
  last_checked: string;
};

export type EarlyRoundSchool = {
  school_id: string;
  display_name: string;
  official_name: string;
  institution_type: "National university" | "Liberal arts college";
  usn_rank: number | null;
  in_december_tracker: boolean;
  route_kind: EarlyRouteKind;
  early_plan_code: EarlyPlanCode;
  early_plan_label: string;
  plan_type: PlanType | null;
  qb_in_c21: QbInC21 | null;
  plan_change_2026_27: string | null;
  /** Fall entry of the first binding-ED class, when no CDS year can report the round yet. */
  ed_first_entry_fall: number | null;
  dec_2025: Dec2025Round;
  dec_2026: Dec2026Round;
  watcher: { newsroom_url: string | null; student_paper_url: string | null };
  index_audit: {
    ea_in_non_ed_pool: boolean;
    c21_cohort_status: C21CohortStatus | null;
    c21_ed_enrolled: C21EdEnrolled | null;
    audit_note: string | null;
    holdout_reason: string | null;
    verified_date: string | null;
    /** The CDS year (YYYY-YY) the verified_date audit read; it vouches for that year only. */
    verified_cds_year: string | null;
  };
};

type EarlyRoundStore = {
  last_verified: string;
  cycle: string;
  cycle_note?: string;
  schools: EarlyRoundSchool[];
};

const DATA = store as unknown as EarlyRoundStore;
const BY_ID = new Map(DATA.schools.map((school) => [school.school_id, school]));

/** The store's own "Last verified" date, YYYY-MM-DD. */
export const EARLY_ROUNDS_LAST_VERIFIED: string = DATA.last_verified;
export const EARLY_ROUNDS_CYCLE: string = DATA.cycle;

const EA_ONLY = new Set<EarlyPlanCode>(["EA", "REA", "SCEA"]);

export function allEarlyRoundSchools(): readonly EarlyRoundSchool[] {
  return DATA.schools;
}

export function getEarlyRoundSchool(schoolId: string): EarlyRoundSchool | null {
  return BY_ID.get(schoolId) ?? null;
}

export function isEarlyRoundSchool(schoolId: string): boolean {
  return BY_ID.has(schoolId);
}

export function allBindingEdSchools(): EarlyRoundSchool[] {
  return DATA.schools.filter((school) => school.route_kind === "early-decision");
}

export function allEarlyActionOnlySchools(): EarlyRoundSchool[] {
  return DATA.schools.filter((school) => school.route_kind === "early-action");
}

export function isEarlyActionOnly(schoolId: string): boolean {
  const school = BY_ID.get(schoolId);
  return school ? EA_ONLY.has(school.early_plan_code) : false;
}

export function earlyRouteKind(schoolId: string): EarlyRouteKind {
  return isEarlyActionOnly(schoolId) ? "early-action" : "early-decision";
}

/** /schools/{id}/early-action for EA, REA and SCEA-only schools; /early-decision otherwise. */
export function earlyRoundPath(schoolId: string): string {
  return `/schools/${schoolId}/${earlyRouteKind(schoolId)}`;
}

/** Title-case plan name for titles and H1s: never "Early Decision" on an EA-only school. */
export function earlyRoundPlanLabel(school: Pick<EarlyRoundSchool, "early_plan_code">): string {
  switch (school.early_plan_code) {
    case "REA":
      return "Restrictive Early Action (REA)";
    case "SCEA":
      return "Single-Choice Early Action (SCEA)";
    case "EA":
      return "Early Action";
    default:
      return "Early Decision";
  }
}

/** Sentence-case plan name for kickers, breadcrumbs and link text. */
export function earlyRoundPlanNoun(school: Pick<EarlyRoundSchool, "early_plan_code">): string {
  switch (school.early_plan_code) {
    case "REA":
      return "Restrictive early action";
    case "SCEA":
      return "Single-choice early action";
    case "EA":
      return "Early action";
    default:
      return "Early decision";
  }
}

/** Compact plan badge text. */
export function earlyRoundPlanBadge(school: Pick<EarlyRoundSchool, "early_plan_code">): string {
  switch (school.early_plan_code) {
    case "ED_I_II":
      return "ED I/II";
    case "ED_EA":
      return "ED + EA";
    default:
      return school.early_plan_code;
  }
}

export type EarlyIndexInput = {
  applied: number | null | undefined;
  admitted: number | null | undefined;
  edApplicants: number | null | undefined;
  edAdmitted: number | null | undefined;
};

export type EarlyIndexMetrics = {
  earlyIndex: number | null;
  ppGap: number | null;
  oddsRatio: number | null;
  edRate: number | null;
  nonEdRate: number | null;
  edShare: number | null;
};

const EMPTY_METRICS: EarlyIndexMetrics = {
  earlyIndex: null,
  ppGap: null,
  oddsRatio: null,
  edRate: null,
  nonEdRate: null,
  edShare: null,
};

function positive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * PRD 042 Early Index: ED rate ÷ non-ED rate, where non-ED is
 * (admitted − ED admitted) ÷ (applied − ED applicants). Every metric is null
 * unless the four counts are positive and consistent; nothing is guessed.
 */
export function computeEarlyIndexMetrics({
  applied,
  admitted,
  edApplicants,
  edAdmitted,
}: EarlyIndexInput): EarlyIndexMetrics {
  if (!positive(applied) || !positive(admitted) || !positive(edApplicants) || !positive(edAdmitted)) {
    return EMPTY_METRICS;
  }
  if (admitted > applied || edAdmitted > edApplicants || edAdmitted > admitted || edApplicants > applied) {
    return EMPTY_METRICS;
  }
  const nonEdApplied = applied - edApplicants;
  const nonEdAdmitted = admitted - edAdmitted;
  if (nonEdApplied <= 0 || nonEdAdmitted < 0 || nonEdAdmitted > nonEdApplied) return EMPTY_METRICS;
  const edRate = edAdmitted / edApplicants;
  const nonEdRate = nonEdAdmitted / nonEdApplied;
  const ppGap = (edRate - nonEdRate) * 100;
  const oddsRatio =
    edRate < 1 && nonEdRate > 0 && nonEdRate < 1
      ? (edRate / (1 - edRate)) / (nonEdRate / (1 - nonEdRate))
      : null;
  return {
    edRate,
    nonEdRate,
    edShare: edAdmitted / admitted,
    earlyIndex: nonEdRate > 0 ? edRate / nonEdRate : null,
    ppGap,
    oddsRatio,
  };
}

/**
 * ED share of the enrolled first-year class: uses exact C21 ED-enrolled count
 * when reported for `cdsYear` (e.g. Rice 629 / 1,263 = 49.8%), otherwise
 * estimates as ED admits * 0.95 yield over sane first-year enrollment.
 */
export function computeEdShareOfClass({
  cdsYear,
  applied,
  admitted,
  enrolledFirstYear,
  edAdmitted,
  exactEdEnrolled,
}: {
  cdsYear: string | null | undefined;
  applied: number | null | undefined;
  admitted: number | null | undefined;
  enrolledFirstYear: number | null | undefined;
  edAdmitted: number | null | undefined;
  exactEdEnrolled: C21EdEnrolled | null | undefined;
}): EdShareOfClass | null {
  const saneEnrolled = saneEnrolledFirstYear(enrolledFirstYear ?? null, admitted ?? null, applied ?? null);
  if (saneEnrolled == null) return null;
  if (
    exactEdEnrolled &&
    cdsYear &&
    exactEdEnrolled.year === cdsYear &&
    exactEdEnrolled.count > 0 &&
    exactEdEnrolled.count <= saneEnrolled
  ) {
    return {
      share: exactEdEnrolled.count / saneEnrolled,
      count: exactEdEnrolled.count,
      basis: "exact",
    };
  }
  if (!positive(edAdmitted) || edAdmitted > saneEnrolled * 1.15) return null;
  const estimatedCount = edAdmitted * 0.95;
  return {
    share: Math.min(1, estimatedCount / saneEnrolled),
    count: Math.round(estimatedCount),
    basis: "estimated",
  };
}

/** "5.7×": one decimal, multiplication sign. */
export function formatEarlyIndex(value: number | null): string {
  return value == null ? "—" : `${value.toFixed(1)}×`;
}

/** The December 2026 (Class of 2031) status in plain words. */
export function dec2026StatusLabel(round: Dec2026Round): string {
  switch (round.status) {
    case "Released":
      return "Released";
    case "Partial":
      return "Partly released";
    case "Not announced":
      return "Not announced";
    default:
      return round.scheduled_or_released ? "Expected" : "Not yet announced";
  }
}

/** The December 2025 (Class of 2030) status in plain words. */
export function dec2025StatusLabel(round: Dec2025Round): string {
  switch (round.status) {
    case "Full figures":
      return "Published figures";
    case "Partial figures":
      return "Partial figures";
    case "Rate only":
      return "Rate only";
    case "Combined rounds only":
      return "Combined rounds only";
    case "Withheld":
      return "Withheld";
    case "New plan":
      return "New plan this year";
    case "Not tracked":
      return "Not tracked";
    default:
      return "Did not publish";
  }
}

/**
 * The applicant pool a round's figures cover, when it is narrower than every
 * applicant: the residency or in-state qualifier in plan_round's parentheses.
 * "Early Action 1 (Georgia residents)" → { pool: "Georgia residents", round: "Early Action 1" }.
 */
export function roundScope(round: { plan_round: string | null }): { pool: string; round: string } | null {
  const match = /^(.*?)\s*\(([^)]*\b(?:residents?|in-state)\b[^)]*)\)\s*$/i.exec(round.plan_round ?? "");
  return match ? { pool: match[2].trim(), round: match[1].trim() } : null;
}

/** True when the school's own counts are rounded or "more than", so the rate is approximate. */
export function roundIsApproximate(round: { footnote: string | null; rate_label?: string | null }): boolean {
  return /approximate/i.test(round.rate_label ?? "") || /approximate/i.test(round.footnote ?? "");
}

/**
 * What a Released or Partial Class of 2031 round has made public: a rate, an
 * admit count, an applicant count, or any mix. Some schools post only admits
 * (Johns Hopkins), only applications (Penn) or only a rounded rate (Michigan,
 * USC). Null when nothing is public yet.
 */
export type Dec2026Figures = { rate: number | null; admitted: number | null; applications: number | null };

export function dec2026Figures(round: Dec2026Round): Dec2026Figures | null {
  if (round.status !== "Released" && round.status !== "Partial") return null;
  const rate = roundRate(round);
  const admitted = round.admitted || null;
  const applications = round.applications || null;
  return rate == null && admitted == null && applications == null ? null : { rate, admitted, applications };
}

/** The one short figure for a list: "29.6%", "~45.2%", "551 admitted", else the status label. */
export function dec2026ShortFigure(round: Dec2026Round): string {
  const figures = dec2026Figures(round);
  const approx = roundIsApproximate(round) ? "~" : "";
  if (figures?.rate != null) return `${approx}${(figures.rate * 100).toFixed(1)}%`;
  if (figures?.admitted != null) return `${approx}${figures.admitted.toLocaleString("en-US")} admitted`;
  if (figures?.applications != null) return `${approx}${figures.applications.toLocaleString("en-US")} applied`;
  return dec2026StatusLabel(round);
}

/** The best single rate for a round: the counts-based rate, else the school's own. */
export function roundRate(round: { calculated_rate: number | null; published_rate: number | null }): number | null {
  return round.calculated_rate ?? round.published_rate;
}

/** Link text for a school's early-round page, e.g. "early decision rate", "restrictive early action rate". Null when the school has none. */
export function earlyRoundLinkText(schoolId: string): string | null {
  const school = BY_ID.get(schoolId);
  return school ? `${earlyRoundPlanNoun(school).toLowerCase()} rate` : null;
}

export const EARLY_INDEX_PATH = "/early-index";

/** Sentence-case nav label for a school's early-round page ("Early decision", "Restrictive early action"). */
export function earlyRoundNavLabel(schoolId: string): string {
  const school = BY_ID.get(schoolId);
  return school ? earlyRoundPlanNoun(school) : "Early decision";
}
