import { formatShare } from "./format";
export type AdmissionStrategyQuality =
  | "ok"
  | "ed_math_inconsistent"
  | "wait_list_math_inconsistent"
  | "insufficient_data";

export type AdmissionFactorImportance =
  | "Very Important"
  | "Important"
  | "Considered"
  | "Not Considered"
  | string;

export type AdmissionStrategySchool = {
  schoolId: string;
  schoolName: string;
  cdsYear: string;
  archiveUrl: string | null;
  dataQualityFlag: string | null;
  applied: number | null;
  admitted: number | null;
  enrolledFirstYear: number | null;
  acceptanceRate: number | null;
  yieldRate: number | null;
  edOffered: boolean | null;
  edApplicants: number | null;
  edAdmitted: number | null;
  edHasSecondDeadline: boolean | null;
  eaOffered: boolean | null;
  eaRestrictive: boolean | null;
  waitListPolicy: boolean | null;
  waitListOffered: number | null;
  waitListAccepted: number | null;
  waitListAdmitted: number | null;
  firstGenFactor: AdmissionFactorImportance | null;
  legacyFactor: AdmissionFactorImportance | null;
  geographyFactor: AdmissionFactorImportance | null;
  stateResidencyFactor: AdmissionFactorImportance | null;
  demonstratedInterestFactor: AdmissionFactorImportance | null;
  appFeeAmount: number | null;
  appFeeWaiverOffered: boolean | null;
  quality: AdmissionStrategyQuality | null;
};

export type AdmissionStrategyDerived = {
  hasEdFlow: boolean;
  hasSingleApplicantFlow: boolean;
  edAdmitRate: number | null;
  nonEarlyResidualAdmitRate: number | null;
  edShareOfAdmitted: number | null;
  edShareOfClass: number | null;
  edAdmitRateMultiple: number | null;
  estimatedEdEnrolled: number | null;
  estimatedNonEarlyEnrolled: number | null;
  nonEarlyApplicants: number | null;
  nonEarlyAdmitted: number | null;
  nonEarlyYield: number | null;
  waitListOfferRate: number | null;
  waitListOptInRate: number | null;
  waitListConditionalAdmitRate: number | null;
  waitListHasCounts: boolean;
  waitListHasAnyCount: boolean;
  waitListCountsAnomalous: boolean;
  waitListCountsMissing: boolean;
  hasHighEdShare: boolean;
  hasRenderableContent: boolean;
  /** The C21 counts cannot be right, alone or against C1 (see edCountsInconsistent). */
  edCountsInconsistent: boolean;
};

const HIDDEN_DOCUMENT_FLAGS = new Set(["wrong_file", "blank_template", "low_coverage"]);
// Phase 0 corpus p75 of ED admit share for 2024-25+ rows.
export const HIGH_ED_SHARE_THRESHOLD = 0.1951;

function safeRate(numerator: number | null, denominator: number | null): number | null {
  if (numerator == null || denominator == null || denominator <= 0) return null;
  if (numerator < 0) return null;
  return numerator / denominator;
}

function safeNonNegative(value: number | null): number | null {
  return value == null || value < 0 ? null : value;
}

function important(value: string | null): boolean {
  return value === "Important" || value === "Very Important";
}

/**
 * True only when `enrolled` fits within reported admits and applicants (#651).
 * Rejects gross CDS typos like 7,020 enrolled beside 1,048 admitted.
 */
export function saneEnrolledFirstYear(
  enrolled: number | null | undefined,
  admitted: number | null | undefined,
  applied: number | null | undefined,
): number | null {
  if (enrolled == null || !Number.isFinite(enrolled) || enrolled <= 0) return null;
  if (admitted != null && Number.isFinite(admitted) && admitted > 0 && enrolled > admitted) return null;
  if (applied != null && Number.isFinite(applied) && applied > 0 && enrolled > applied) return null;
  return enrolled;
}

export function interestIsRelevant(value: string | null): boolean {
  return value === "Considered" || important(value);
}

/**
 * True when the C21 counts cannot be right, alone or against C1. Mirrors
 * early_decision_counts_inconsistent() in
 * tools/browser_backend/project_browser_data.py: each bound needs only the
 * values it compares, so a count is checked even when its partner is missing
 * (#651: Cornell 2025-26 served 10,057 ED admits against 6,077 total admits).
 * A C1 total of 0 is a missing aggregate, so it bounds nothing.
 */
export function edCountsInconsistent(
  school: Pick<AdmissionStrategySchool, "edApplicants" | "edAdmitted" | "applied" | "admitted">,
): boolean {
  const { edApplicants, edAdmitted, applied, admitted } = school;
  if (edApplicants != null && edApplicants < 0) return true;
  if (edAdmitted != null && edAdmitted < 0) return true;
  if (edApplicants != null && edAdmitted != null && edAdmitted > edApplicants) return true;
  if (edApplicants != null && applied != null && applied > 0 && edApplicants > applied) return true;
  if (edAdmitted != null && admitted != null && admitted > 0 && edAdmitted > admitted) return true;
  return false;
}

/**
 * True when the C2 wait-list counts cannot be right: the projection flagged
 * them, more accepted a place than were offered one, or more were admitted
 * than accepted.
 */
export function waitListCountsAreAnomalous(
  school: Pick<AdmissionStrategySchool, "quality" | "waitListOffered" | "waitListAccepted" | "waitListAdmitted">,
): boolean {
  return (
    school.quality === "wait_list_math_inconsistent" ||
    (school.waitListOffered != null &&
      school.waitListAccepted != null &&
      school.waitListAccepted > school.waitListOffered) ||
    (school.waitListAccepted != null &&
      school.waitListAdmitted != null &&
      school.waitListAdmitted > school.waitListAccepted)
  );
}

export function computeAdmissionStrategy(
  school: AdmissionStrategySchool,
): AdmissionStrategyDerived {
  const edInconsistent = edCountsInconsistent(school);
  // Both counts present and positive, and no bound broken. The edOffered
  // check the old form carried was implied by the same conditions.
  const edCountsValid =
    school.quality !== "ed_math_inconsistent" &&
    !edInconsistent &&
    school.edApplicants != null &&
    school.edApplicants > 0 &&
    school.edAdmitted != null;

  const edAdmitRate = edCountsValid
    ? safeRate(school.edAdmitted, school.edApplicants)
    : null;

  const nonEarlyResidualAdmitRate =
    edCountsValid &&
    school.applied != null &&
    school.admitted != null &&
    school.applied > school.edApplicants!
      ? safeRate(
          school.admitted - school.edAdmitted!,
          school.applied - school.edApplicants!,
        )
      : null;

  const edShareOfAdmitted =
    edCountsValid && school.admitted != null
      ? safeRate(school.edAdmitted, school.admitted)
      : null;
  const nonEarlyApplicants =
    edCountsValid && school.applied != null
      ? safeNonNegative(school.applied - school.edApplicants!)
      : null;
  const nonEarlyAdmitted =
    edCountsValid && school.admitted != null
      ? safeNonNegative(school.admitted - school.edAdmitted!)
      : null;
  const saneEnrolled = saneEnrolledFirstYear(school.enrolledFirstYear, school.admitted, school.applied);
  const estimatedEdEnrolled =
    edCountsValid && saneEnrolled != null
      ? Math.min(school.edAdmitted!, saneEnrolled)
      : null;
  const estimatedNonEarlyEnrolled =
    estimatedEdEnrolled != null && saneEnrolled != null
      ? Math.max(saneEnrolled - estimatedEdEnrolled, 0)
      : null;
  const edShareOfClass =
    estimatedEdEnrolled != null && saneEnrolled != null
      ? safeRate(estimatedEdEnrolled, saneEnrolled)
      : null;
  const nonEarlyYield =
    estimatedNonEarlyEnrolled != null && nonEarlyAdmitted != null
      ? safeRate(estimatedNonEarlyEnrolled, nonEarlyAdmitted)
      : null;
  const edAdmitRateMultiple =
    edAdmitRate != null &&
    nonEarlyResidualAdmitRate != null &&
    nonEarlyResidualAdmitRate > 0
      ? edAdmitRate / nonEarlyResidualAdmitRate
      : null;

  const waitListHasAnyCount =
    school.waitListOffered != null ||
    school.waitListAccepted != null ||
    school.waitListAdmitted != null;
  const waitListHasCounts =
    school.waitListOffered != null &&
    school.waitListAccepted != null &&
    school.waitListAdmitted != null;
  const waitListCountsAnomalous = waitListCountsAreAnomalous(school);
  const waitListCountsMissing =
    school.waitListPolicy === true && !waitListHasCounts;
  const waitListCanCompute =
    (school.waitListPolicy === true || waitListHasCounts) &&
    !waitListCountsAnomalous;
  const waitListOfferRate = waitListCanCompute
    ? safeRate(school.waitListOffered, school.applied)
    : null;
  const waitListOptInRate = waitListCanCompute
    ? safeRate(school.waitListAccepted, school.waitListOffered)
    : null;
  const waitListConditionalAdmitRate = waitListCanCompute
    ? safeRate(school.waitListAdmitted, school.waitListAccepted)
    : null;

  const hasFactorSignal = [
    school.firstGenFactor,
    school.legacyFactor,
    school.geographyFactor,
    school.stateResidencyFactor,
    school.demonstratedInterestFactor,
  ].some(important);

  const hasRenderableContent =
    !HIDDEN_DOCUMENT_FLAGS.has(school.dataQualityFlag ?? "") &&
      school.quality !== "insufficient_data" &&
    (edAdmitRate != null ||
      school.yieldRate != null ||
      waitListOfferRate != null ||
      waitListConditionalAdmitRate != null ||
      waitListHasAnyCount ||
      waitListCountsMissing ||
      hasFactorSignal ||
      school.eaOffered === true);

  return {
    hasEdFlow:
      edCountsValid &&
      school.applied != null &&
      school.admitted != null &&
      saneEnrolled != null &&
      nonEarlyApplicants != null &&
      nonEarlyAdmitted != null,
    hasSingleApplicantFlow:
      !edCountsValid &&
      school.applied != null &&
      school.admitted != null &&
      saneEnrolled != null,
    edAdmitRate,
    nonEarlyResidualAdmitRate,
    edShareOfAdmitted,
    edShareOfClass,
    edAdmitRateMultiple,
    estimatedEdEnrolled,
    estimatedNonEarlyEnrolled,
    nonEarlyApplicants,
    nonEarlyAdmitted,
    nonEarlyYield,
    waitListOfferRate,
    waitListOptInRate,
    waitListConditionalAdmitRate,
    waitListHasCounts,
    waitListHasAnyCount,
    waitListCountsAnomalous,
    waitListCountsMissing,
    hasHighEdShare:
      edShareOfAdmitted != null && edShareOfAdmitted >= HIGH_ED_SHARE_THRESHOLD,
    hasRenderableContent,
    edCountsInconsistent: edInconsistent,
  };
}

export function formatRate(value: number | null, digits = 0): string {
  if (value == null || !Number.isFinite(value)) return "n/a";
  return formatShare(value, digits);
}
