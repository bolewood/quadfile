import { formatSubmitShare } from "./submit-share";

export type StudentProfile = {
  sat?: number;
  act?: number;
  gpa?: number;
  gpaScale?: "unweighted_4" | "weighted" | "unknown";
};

export type SchoolAcademicProfile = {
  schoolId: string;
  schoolName: string;
  cdsYear: string;
  acceptanceRate: number | null;
  admissionsNote?: string;
  satSubmitRate: number | null;
  actSubmitRate: number | null;
  satCompositeP25: number | null;
  satCompositeP50: number | null;
  satCompositeP75: number | null;
  actCompositeP25: number | null;
  actCompositeP50: number | null;
  actCompositeP75: number | null;
  avgHsGpa: number | null;
  hsGpaSubmitRate: number | null;
  dataQualityFlag: string | null;
};

export type Tier =
  | "likely"
  | "strong_fit"
  | "possible"
  | "unlikely"
  | "long_shot"
  | "unknown";

export type AcademicFit =
  | "strong_academic_fit"
  | "above_range"
  | "in_range"
  | "below_range"
  | "unknown";

export type AdmissionsOutlook =
  | "likely"
  | "possible"
  | "reach"
  | "high_reach"
  | "unknown";

export type Caveat =
  | "no_sat_data"
  | "no_act_data"
  | "low_sat_submit_rate"
  | "no_test_data"
  | "stale_cds"
  | "student_not_submitting"
  | "data_incomplete"
  | "no_admit_rate"
  | "sub_15_admit_rate_suppression"
  // Emitted only by the public positioning-bands API, never by scorePosition.
  | "low_act_submit_rate";

export type PositionResult = {
  satPercentile: number | null;
  actPercentile: number | null;
  /** Display position from the raw score; see scorePositionMark. */
  satPosition: ScorePositionMark | null;
  actPosition: ScorePositionMark | null;
  tier: Tier;
  academicFit: AcademicFit;
  admissionsOutlook: AdmissionsOutlook;
  caveats: Caveat[];
  cdsYear: string;
  positionalSentence: string;
};

/**
 * Every threshold the positioning rules use, in one place. The public
 * positioning-bands API publishes these values as its `rules`, so the
 * numbers an agent applies are the numbers /match applies.
 */
/** Below this share of enrolled first-years submitting a test, its band is thin. */
export const LOW_SUBMIT_RATE = 0.5;
/** A CDS year that started more than this many years before today is stale. */
export const STALE_CDS_YEAR_AGE = 3;
/** Points past the 75th percentile that count as "above range". */
export const ABOVE_RANGE_DELTA = { sat: 100, act: 2 } as const;
/** Admit-rate cutoffs for the admissions outlook (and the tier). */
export const OUTLOOK_ADMIT_RATE = { highReachBelow: 0.1, reachBelow: 0.25, possibleBelow: 0.5 } as const;
/** Below this admit rate a mid-band (25th–75th) score yields no tier. */
export const SUB_15_ADMIT_RATE = 0.15;
/** Score bounds accepted as a real SAT or ACT composite. */
export const SCORE_BOUNDS = { sat: [400, 1600], act: [1, 36] } as const;

/** True when the CDS year (e.g. "2021-22") began more than STALE_CDS_YEAR_AGE years before `now`. */
export function isStaleCdsYear(cdsYear: string | null | undefined, now: Date = new Date()): boolean {
  const start = Number.parseInt((cdsYear ?? "").split("-")[0] ?? "", 10);
  return Number.isFinite(start) && now.getFullYear() - start > STALE_CDS_YEAR_AGE;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Why a band is unusable: no anchors at all is "no data"; any anchor present
 * but the band not monotonic (a missing p50, p25 > p75) is "data_incomplete".
 * Null when the band is usable.
 */
export function bandDataCaveat<C extends string>(
  p25: number | null,
  p50: number | null,
  p75: number | null,
  noData: C,
): C | "data_incomplete" | null {
  if (hasMonotonicAnchors(p25, p50, p75)) return null;
  return p25 == null && p50 == null && p75 == null ? noData : "data_incomplete";
}

export function hasMonotonicAnchors(
  p25: number | null,
  p50: number | null,
  p75: number | null,
): p25 is number {
  return (
    isFiniteNumber(p25) &&
    isFiniteNumber(p50) &&
    isFiniteNumber(p75) &&
    p25 <= p50 &&
    p50 <= p75 &&
    p25 < p75
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cleanScore(value: number | undefined, min: number, max: number): number | null {
  if (!isFiniteNumber(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

export function interpolatePercentile(
  score: number,
  p25: number,
  p50: number,
  p75: number,
): number {
  if (!isFiniteNumber(score) || p25 > p50 || p50 > p75 || p25 === p75) {
    return Number.NaN;
  }

  if (score <= p25) {
    const span = Math.max(1, p50 - p25);
    return clamp(25 - ((p25 - score) / span) * 25, 5, 25);
  }
  if (score <= p50) {
    const span = Math.max(1, p50 - p25);
    return clamp(25 + ((score - p25) / span) * 25, 25, 50);
  }
  if (score <= p75) {
    const span = Math.max(1, p75 - p50);
    return clamp(50 + ((score - p50) / span) * 25, 50, 75);
  }

  const span = Math.max(1, p75 - p50);
  return clamp(75 + ((score - p75) / span) * 25, 75, 95);
}

export function classifyTier(
  satPct: number | null,
  actPct: number | null,
  acceptanceRate: number | null,
): Tier {
  const bestPct = Math.max(satPct ?? -1, actPct ?? -1);
  if (bestPct < 0 || acceptanceRate == null) return "unknown";

  const { highReachBelow, reachBelow, possibleBelow } = OUTLOOK_ADMIT_RATE;
  if (acceptanceRate < highReachBelow) return "long_shot";
  if (bestPct < 25 && acceptanceRate < reachBelow) return "long_shot";
  if (bestPct < 25) return "unlikely";
  if (acceptanceRate >= possibleBelow) return "likely";
  if (acceptanceRate >= reachBelow) return "strong_fit";
  if (acceptanceRate >= highReachBelow) return "possible";
  return "unknown";
}

export function tierLabel(tier: Tier): string {
  switch (tier) {
    case "likely":
      return "Likely";
    case "strong_fit":
      return "Strong fit";
    case "possible":
      return "Possible";
    case "unlikely":
      return "Unlikely";
    case "long_shot":
      return "Long shot";
    case "unknown":
      return "Unknown";
  }
}

export function academicFitLabel(fit: AcademicFit): string {
  switch (fit) {
    case "strong_academic_fit":
      return "Strong academic fit";
    case "above_range":
      return "Above typical range";
    case "in_range":
      return "In range";
    case "below_range":
      return "Below range";
    case "unknown":
      return "Unknown";
  }
}

export function academicFitSubtitle(fit: AcademicFit): string | null {
  switch (fit) {
    case "strong_academic_fit":
      return "Your score is at or above the 75th percentile of enrolled first-years.";
    case "above_range":
      return "Your score is well above the 75th percentile (more than 100 SAT or 2 ACT points past it).";
    case "in_range":
      return "Your score lands in the middle 50% of enrolled first-years (25th–75th percentile).";
    case "below_range":
      return "Your score is below the 25th percentile of enrolled first-years.";
    case "unknown":
      return null;
  }
}

export function admissionsOutlookLabel(outlook: AdmissionsOutlook): string {
  switch (outlook) {
    case "likely":
      return "Likely";
    case "possible":
      return "Possible";
    case "reach":
      return "Reach";
    case "high_reach":
      return "High reach";
    case "unknown":
      return "Unknown";
  }
}

/** 1 → "1st", 12 → "12th", 22 → "22nd", 91 → "91st". */
export function ordinal(value: number): string {
  const mod100 = value % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${value}th`;
  switch (value % 10) {
    case 1:
      return `${value}st`;
    case 2:
      return `${value}nd`;
    case 3:
      return `${value}rd`;
    default:
      return `${value}th`;
  }
}

/**
 * Where a student's score sits against the published C9 anchors.
 * Schools publish only the 25th, 50th and 75th percentiles. Between them,
 * `interpolatePercentile` draws a straight line, so the number is an
 * estimate ("estimate"); outside them it extends that line to 5 or 95,
 * which no school published, so only the side is kept ("below"/"above").
 * The kind comes from the raw score, never the rounded percentile, so a
 * score one point under the 25th never reads as "25th".
 */
export type ScorePositionMark =
  | { kind: "below" | "above" }
  | { kind: "anchor" | "estimate"; percentile: number };

export function scorePositionMark(
  score: number | null | undefined,
  p25: number | null | undefined,
  p50: number | null | undefined,
  p75: number | null | undefined,
): ScorePositionMark | null {
  if (!isFiniteNumber(score) || !hasMonotonicAnchors(p25 ?? null, p50 ?? null, p75 ?? null)) return null;
  const a25 = p25 as number;
  const a50 = p50 as number;
  const a75 = p75 as number;
  if (score < a25) return { kind: "below" };
  if (score > a75) return { kind: "above" };
  // Top anchor first: with a collapsed band (35/36/36) a 36 is the 75th.
  if (score === a75) return { kind: "anchor", percentile: 75 };
  if (score === a50) return { kind: "anchor", percentile: 50 };
  if (score === a25) return { kind: "anchor", percentile: 25 };
  return { kind: "estimate", percentile: Math.round(interpolatePercentile(score, a25, a50, a75)) };
}

/** Visible legend wherever an estimated ("≈") percentile can appear. */
export const ESTIMATED_PERCENTILE_NOTE =
  "≈ marks an estimate. Schools publish only the 25th, 50th and 75th percentiles; values between them are drawn on a straight line.";

/**
 * Orders marks for "which test places the student higher": below the band,
 * then by percentile (an exact anchor beats an estimate that rounds to the
 * same number), then above the band.
 */
export function scorePositionRank(mark: ScorePositionMark | null): number {
  if (mark == null) return -Infinity;
  if (!("percentile" in mark)) return mark.kind === "below" ? -1 : 1000;
  return mark.percentile * 2 + (mark.kind === "anchor" ? 1 : 0);
}

/** The better of two marks; the first wins a full tie. */
export function bestScorePosition(
  a: ScorePositionMark | null,
  b: ScorePositionMark | null,
): ScorePositionMark | null {
  return scorePositionRank(b) > scorePositionRank(a) ? b : a;
}

/** Screen-reader text: "about the 63rd percentile, estimated". */
export function scorePositionAccessibleLabel(mark: ScorePositionMark | null): string | null {
  if (mark == null) return null;
  switch (mark.kind) {
    case "below":
      return "below the 25th percentile";
    case "above":
      return "above the 75th percentile";
    case "anchor":
      return `the ${ordinal(mark.percentile)} percentile`;
    case "estimate":
      return `about the ${ordinal(mark.percentile)} percentile, estimated`;
  }
}

/**
 * "Below 25th", "≈63rd", "50th", "Above 75th". `ascii` swaps "≈" for
 * "approx." where the text may be opened without a UTF-8 hint (the CSV).
 */
export function formatScorePosition(
  mark: ScorePositionMark | null,
  style: "display" | "ascii" = "display",
): string | null {
  if (mark == null) return null;
  switch (mark.kind) {
    case "below":
      return "Below 25th";
    case "above":
      return "Above 75th";
    case "anchor":
      return ordinal(mark.percentile);
    case "estimate":
      return `${style === "ascii" ? "approx. " : "≈"}${ordinal(mark.percentile)}`;
  }
}

function positionBand(mark: ScorePositionMark | null): string {
  if (mark == null) return "not computable";
  if (mark.kind === "below") return "below the 25th percentile";
  if (mark.kind === "above") return "above the 75th percentile";
  return "within the middle 50%";
}

function classifyAcademicFitForScore(
  score: number | null,
  p25: number | null,
  p75: number | null,
  aboveDelta: number,
): AcademicFit | null {
  if (score == null || !isFiniteNumber(p25) || !isFiniteNumber(p75) || p25 >= p75) {
    return null;
  }
  if (score >= p75 + aboveDelta) return "above_range";
  if (score >= p75) return "strong_academic_fit";
  if (score >= p25) return "in_range";
  return "below_range";
}

export function classifyAcademicFit(
  sat: number | null,
  act: number | null,
  school: SchoolAcademicProfile,
): AcademicFit {
  const order: Record<AcademicFit, number> = {
    strong_academic_fit: 0,
    above_range: 1,
    in_range: 2,
    below_range: 3,
    unknown: 4,
  };
  const fits = [
    hasMonotonicAnchors(school.satCompositeP25, school.satCompositeP50, school.satCompositeP75)
      ? classifyAcademicFitForScore(sat, school.satCompositeP25, school.satCompositeP75, ABOVE_RANGE_DELTA.sat)
      : null,
    hasMonotonicAnchors(school.actCompositeP25, school.actCompositeP50, school.actCompositeP75)
      ? classifyAcademicFitForScore(act, school.actCompositeP25, school.actCompositeP75, ABOVE_RANGE_DELTA.act)
      : null,
  ].filter((fit): fit is AcademicFit => fit != null);

  if (fits.length === 0) return "unknown";
  return fits.sort((a, b) => order[a] - order[b])[0];
}

export function classifyAdmissionsOutlook(acceptanceRate: number | null): AdmissionsOutlook {
  if (acceptanceRate == null) return "unknown";
  if (acceptanceRate < OUTLOOK_ADMIT_RATE.highReachBelow) return "high_reach";
  if (acceptanceRate < OUTLOOK_ADMIT_RATE.reachBelow) return "reach";
  if (acceptanceRate < OUTLOOK_ADMIT_RATE.possibleBelow) return "possible";
  return "likely";
}

export function scorePosition(
  profile: StudentProfile,
  school: SchoolAcademicProfile,
): PositionResult {
  const caveats = new Set<Caveat>();
  if (isStaleCdsYear(school.cdsYear)) caveats.add("stale_cds");

  const sat = cleanScore(profile.sat, ...SCORE_BOUNDS.sat);
  const act = cleanScore(profile.act, ...SCORE_BOUNDS.act);
  const hasSatAnchors = hasMonotonicAnchors(
    school.satCompositeP25,
    school.satCompositeP50,
    school.satCompositeP75,
  );
  const hasActAnchors = hasMonotonicAnchors(
    school.actCompositeP25,
    school.actCompositeP50,
    school.actCompositeP75,
  );

  const satGap = bandDataCaveat(school.satCompositeP25, school.satCompositeP50, school.satCompositeP75, "no_sat_data");
  const actGap = bandDataCaveat(school.actCompositeP25, school.actCompositeP50, school.actCompositeP75, "no_act_data");
  if (satGap) caveats.add(satGap);
  if (actGap) caveats.add(actGap);
  if (!hasSatAnchors && !hasActAnchors) caveats.add("no_test_data");
  if ((school.satSubmitRate ?? 1) < LOW_SUBMIT_RATE) caveats.add("low_sat_submit_rate");
  if (!sat && !act) caveats.add("student_not_submitting");
  if (school.acceptanceRate == null) caveats.add("no_admit_rate");

  const satPercentile =
    sat != null && hasSatAnchors
      ? Math.round(
          interpolatePercentile(
            sat,
            school.satCompositeP25!,
            school.satCompositeP50!,
            school.satCompositeP75!,
          ),
        )
      : null;
  const actPercentile =
    act != null && hasActAnchors
      ? Math.round(
          interpolatePercentile(
            act,
            school.actCompositeP25!,
            school.actCompositeP50!,
            school.actCompositeP75!,
          ),
        )
      : null;

  const satPosition = hasSatAnchors
    ? scorePositionMark(sat, school.satCompositeP25, school.satCompositeP50, school.satCompositeP75)
    : null;
  const actPosition = hasActAnchors
    ? scorePositionMark(act, school.actCompositeP25, school.actCompositeP50, school.actCompositeP75)
    : null;

  const academicFit = classifyAcademicFit(sat, act, school);
  const admissionsOutlook = classifyAdmissionsOutlook(school.acceptanceRate);
  let tier = classifyTier(satPercentile, actPercentile, school.acceptanceRate);
  const bestPct = Math.max(satPercentile ?? -1, actPercentile ?? -1);
  if (
    school.acceptanceRate != null &&
    school.acceptanceRate < SUB_15_ADMIT_RATE &&
    bestPct >= 25 &&
    bestPct <= 75
  ) {
    tier = "unknown";
    caveats.add("sub_15_admit_rate_suppression");
  }

  const testClauses: string[] = [];
  if (sat != null) {
    testClauses.push(`Your SAT is ${positionBand(satPosition)} of enrolled first-years who submitted scores`);
  }
  if (act != null) {
    testClauses.push(`Your ACT is ${positionBand(actPosition)} of enrolled first-years who submitted scores`);
  }

  const gpaClause =
    profile.gpa != null && school.avgHsGpa != null
      ? `Your GPA is shown beside the school's reported average, not scored as a percentile`
      : null;
  const admitClause =
    school.acceptanceRate != null
      ? `This school admits ${Math.round(school.acceptanceRate * 100)}% of applicants`
      : "The CDS-derived admit rate is not available";

  const positionalSentence =
    [...testClauses, gpaClause, admitClause]
      .filter((clause): clause is string => Boolean(clause))
      .join(". ") + ".";

  return {
    satPercentile,
    actPercentile,
    satPosition,
    actPosition,
    tier,
    academicFit,
    admissionsOutlook,
    caveats: Array.from(caveats),
    cdsYear: school.cdsYear,
    positionalSentence,
  };
}

/**
 * Graduated separated-signal score-band evaluation (PRD 051 M5B-Q1 B).
 *
 * Groups colleges strictly against published 25th–75th enrolled submitter test
 * score ranges using inclusive middle-50% boundaries (p25 <= score <= p75),
 * completely separated from historical overall institutional admit rates and
 * with zero individualized Likely / Possible / Reach / Strong fit judgments.
 */
export type ScoreBand =
  | "above_middle_50"
  | "within_middle_50"
  | "below_middle_50"
  | "no_comparable_range";

export type DeterminingExam = "sat" | "act" | "both" | null;

export type BandPositionDisplay = {
  /** Short visible badge text without duplicate explanations (e.g. "Above 75th", "75th (tied 50th)", "≈63rd"). */
  shortLabel: string;
  /** Complete screen-reader accessible phrase. */
  accessibleLabel: string;
  isEstimate: boolean;
};

export type ScoreBandEvaluation = {
  band: ScoreBand;
  satBand: ScoreBand;
  actBand: ScoreBand;
  determiningExam: DeterminingExam;
  examsDisagree: boolean;
  satPosition: ScorePositionMark | null;
  actPosition: ScorePositionMark | null;
  bestPosition: ScorePositionMark | null;
  satPositionDisplay: BandPositionDisplay | null;
  actPositionDisplay: BandPositionDisplay | null;
  bestPositionDisplay: BandPositionDisplay | null;
  lowSatSubmit: boolean;
  lowActSubmit: boolean;
  sub15AdmitRate: boolean;
  staleCds: boolean;
};

export const SCORE_BAND_ORDER: Record<ScoreBand, number> = {
  above_middle_50: 0,
  within_middle_50: 1,
  below_middle_50: 2,
  no_comparable_range: 3,
};

export const SCORE_BAND_SEQUENCE: readonly ScoreBand[] = [
  "above_middle_50",
  "within_middle_50",
  "below_middle_50",
  "no_comparable_range",
];

function hasNonInvertedBounds(
  p25: number | null,
  p50: number | null,
  p75: number | null,
): p25 is number {
  if (!isFiniteNumber(p25) || !isFiniteNumber(p75) || p25 > p75) return false;
  if (p50 != null) {
    if (!isFiniteNumber(p50) || p25 > p50 || p50 > p75) return false;
  }
  return true;
}

export function classifyScoreBandForScore(
  score: number | null | undefined,
  p25: number | null,
  p50: number | null,
  p75: number | null,
  submitRate: number | null = null,
): ScoreBand {
  if (submitRate != null && submitRate <= 0) return "no_comparable_range";
  if (!isFiniteNumber(score) || !hasNonInvertedBounds(p25, p50, p75)) {
    return "no_comparable_range";
  }
  const a25 = p25 as number;
  const a75 = p75 as number;
  if (score > a75) return "above_middle_50";
  if (score >= a25) return "within_middle_50";
  return "below_middle_50";
}

function buildBandPositionDisplay(
  score: number | null,
  p25: number | null,
  p50: number | null,
  p75: number | null,
  submitRate: number | null,
): { display: BandPositionDisplay | null; mark: ScorePositionMark | null } {
  if (score == null || (submitRate != null && submitRate <= 0)) {
    return { display: null, mark: null };
  }
  if (!hasNonInvertedBounds(p25, p50, p75)) {
    return { display: null, mark: null };
  }
  const a25 = p25 as number;
  const a75 = p75 as number;

  if (score > a75) {
    return {
      display: { shortLabel: "Above 75th", accessibleLabel: "above the 75th percentile", isEstimate: false },
      mark: { kind: "above" },
    };
  }
  if (score < a25) {
    return {
      display: { shortLabel: "Below 25th", accessibleLabel: "below the 25th percentile", isEstimate: false },
      mark: { kind: "below" },
    };
  }
  // Tied collapsed anchors (e.g., 36/36/36 or 34/36/36 or 34/34/36)
  if (a25 === a75) {
    return {
      display: {
        shortLabel: "At 25th–75th",
        accessibleLabel: "at the 25th to 75th percentile (tied anchors)",
        isEstimate: false,
      },
      mark: { kind: "anchor", percentile: 75 },
    };
  }
  if (p50 != null && p50 === a75 && score === a75) {
    return {
      display: {
        shortLabel: "75th (tied 50th)",
        accessibleLabel: "at the 50th and 75th percentiles (tied)",
        isEstimate: false,
      },
      mark: { kind: "anchor", percentile: 75 },
    };
  }
  if (p50 != null && a25 === p50 && score === a25) {
    return {
      display: {
        shortLabel: "25th (tied 50th)",
        accessibleLabel: "at the 25th and 50th percentiles (tied)",
        isEstimate: false,
      },
      mark: { kind: "anchor", percentile: 25 },
    };
  }
  if (score === a75) {
    return {
      display: { shortLabel: "75th", accessibleLabel: "at the 75th percentile", isEstimate: false },
      mark: { kind: "anchor", percentile: 75 },
    };
  }
  if (score === a25) {
    return {
      display: { shortLabel: "25th", accessibleLabel: "at the 25th percentile", isEstimate: false },
      mark: { kind: "anchor", percentile: 25 },
    };
  }
  if (p50 != null && score === p50) {
    return {
      display: { shortLabel: "50th", accessibleLabel: "at the 50th percentile", isEstimate: false },
      mark: { kind: "anchor", percentile: 50 },
    };
  }
  if (p50 != null) {
    const pct = Math.round(interpolatePercentile(score, a25, p50, a75));
    if (Number.isFinite(pct)) {
      return {
        display: {
          shortLabel: `≈${ordinal(pct)}`,
          accessibleLabel: `about the ${ordinal(pct)} percentile, estimated`,
          isEstimate: true,
        },
        mark: { kind: "estimate", percentile: pct },
      };
    }
  }
  return {
    display: { shortLabel: "Middle 50%", accessibleLabel: "within the middle 50% (25th to 75th)", isEstimate: false },
    mark: { kind: "estimate", percentile: 50 },
  };
}

export function evaluateScoreBands(
  profile: StudentProfile,
  school: SchoolAcademicProfile,
  now: Date = new Date(),
): ScoreBandEvaluation {
  const sat = cleanScore(profile.sat, ...SCORE_BOUNDS.sat);
  const act = cleanScore(profile.act, ...SCORE_BOUNDS.act);

  const satBand = classifyScoreBandForScore(
    sat,
    school.satCompositeP25,
    school.satCompositeP50,
    school.satCompositeP75,
    school.satSubmitRate,
  );
  const actBand = classifyScoreBandForScore(
    act,
    school.actCompositeP25,
    school.actCompositeP50,
    school.actCompositeP75,
    school.actSubmitRate,
  );

  const satInfo = buildBandPositionDisplay(
    sat,
    school.satCompositeP25,
    school.satCompositeP50,
    school.satCompositeP75,
    school.satSubmitRate,
  );
  const actInfo = buildBandPositionDisplay(
    act,
    school.actCompositeP25,
    school.actCompositeP50,
    school.actCompositeP75,
    school.actSubmitRate,
  );

  let band: ScoreBand;
  let determiningExam: DeterminingExam;
  let examsDisagree = false;
  let bestPosition: ScorePositionMark | null = null;
  let bestPositionDisplay: BandPositionDisplay | null = null;

  const hasSat = satBand !== "no_comparable_range";
  const hasAct = actBand !== "no_comparable_range";

  if (hasSat && hasAct) {
    const satOrder = SCORE_BAND_ORDER[satBand];
    const actOrder = SCORE_BAND_ORDER[actBand];
    if (satOrder < actOrder) {
      band = satBand;
      determiningExam = "sat";
      examsDisagree = true;
      bestPosition = satInfo.mark;
      bestPositionDisplay = satInfo.display;
    } else if (actOrder < satOrder) {
      band = actBand;
      determiningExam = "act";
      examsDisagree = true;
      bestPosition = actInfo.mark;
      bestPositionDisplay = actInfo.display;
    } else {
      band = satBand;
      determiningExam = "both";
      examsDisagree = false;
      const pickAct = scorePositionRank(actInfo.mark) > scorePositionRank(satInfo.mark);
      bestPosition = pickAct ? actInfo.mark : satInfo.mark;
      bestPositionDisplay = pickAct ? actInfo.display : satInfo.display;
    }
  } else if (hasSat) {
    band = satBand;
    determiningExam = "sat";
    bestPosition = satInfo.mark;
    bestPositionDisplay = satInfo.display;
  } else if (hasAct) {
    band = actBand;
    determiningExam = "act";
    bestPosition = actInfo.mark;
    bestPositionDisplay = actInfo.display;
  } else {
    band = "no_comparable_range";
    determiningExam = null;
  }

  return {
    band,
    satBand,
    actBand,
    determiningExam,
    examsDisagree,
    satPosition: satInfo.mark,
    actPosition: actInfo.mark,
    bestPosition,
    satPositionDisplay: satInfo.display,
    actPositionDisplay: actInfo.display,
    bestPositionDisplay,
    lowSatSubmit:
      sat != null &&
      hasSat &&
      school.satSubmitRate != null &&
      school.satSubmitRate > 0 &&
      school.satSubmitRate < LOW_SUBMIT_RATE,
    lowActSubmit:
      act != null &&
      hasAct &&
      school.actSubmitRate != null &&
      school.actSubmitRate > 0 &&
      school.actSubmitRate < LOW_SUBMIT_RATE,
    sub15AdmitRate: school.acceptanceRate != null && school.acceptanceRate < SUB_15_ADMIT_RATE,
    staleCds: isStaleCdsYear(school.cdsYear, now),
  };
}

export function formatLowSubmitCaution({
  lowSat,
  satSubmitRate,
  lowAct,
  actSubmitRate,
  groupLabel = "enrolled first-years",
}: {
  lowSat: boolean;
  satSubmitRate: number | null | undefined;
  lowAct: boolean;
  actSubmitRate: number | null | undefined;
  groupLabel?: string;
}): string | null {
  if (lowSat && lowAct) {
    return `Only ${formatSubmitShare(satSubmitRate ?? 0)} of ${groupLabel} submitted SAT scores and ${formatSubmitShare(actSubmitRate ?? 0)} submitted ACT scores — published score ranges reflect submitters only.`;
  }
  if (lowSat) {
    return `Only ${formatSubmitShare(satSubmitRate ?? 0)} of ${groupLabel} submitted SAT scores — published SAT range reflects submitters only.`;
  }
  if (lowAct) {
    return `Only ${formatSubmitShare(actSubmitRate ?? 0)} of ${groupLabel} submitted ACT scores — published ACT range reflects submitters only.`;
  }
  return null;
}

export function scoreBandLabel(band: ScoreBand): string {
  switch (band) {
    case "above_middle_50":
      return "Above the middle 50%";
    case "within_middle_50":
      return "Within the middle 50%";
    case "below_middle_50":
      return "Below the middle 50%";
    case "no_comparable_range":
      return "No comparable score range";
  }
}

export function scoreBandSubtitle(band: ScoreBand): string {
  switch (band) {
    case "above_middle_50":
      return "Strictly above the published 75th percentile of enrolled score submitters.";
    case "within_middle_50":
      return "Inside the inclusive 25th to 75th percentile range of enrolled score submitters.";
    case "below_middle_50":
      return "Below the published 25th percentile of enrolled score submitters.";
    case "no_comparable_range":
      return "Published 25th–75th range for your entered test is unavailable or zero percent submitted.";
  }
}
