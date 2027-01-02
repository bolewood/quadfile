import { percent } from "./almanac";
import { formatTrendValue } from "./rate-trend";
import { describe, expect, it } from "vitest";
import {
  formatRate,
  computeAdmissionStrategy,
  edCountsInconsistent,
  type AdmissionStrategySchool,
} from "./admission-strategy";

const base: AdmissionStrategySchool = {
  schoolId: "example",
  schoolName: "Example College",
  cdsYear: "2025-26",
  archiveUrl: null,
  dataQualityFlag: null,
  applied: 1000,
  admitted: 100,
  enrolledFirstYear: 50,
  acceptanceRate: 0.1,
  yieldRate: 0.5,
  edOffered: true,
  edApplicants: 200,
  edAdmitted: 40,
  edHasSecondDeadline: false,
  eaOffered: null,
  eaRestrictive: null,
  waitListPolicy: true,
  waitListOffered: 300,
  waitListAccepted: 150,
  waitListAdmitted: 30,
  firstGenFactor: "Important",
  legacyFactor: "Considered",
  geographyFactor: "Not Considered",
  stateResidencyFactor: "Not Considered",
  demonstratedInterestFactor: "Very Important",
  appFeeAmount: 85,
  appFeeWaiverOffered: true,
  quality: "ok",
};

describe("computeAdmissionStrategy", () => {
  it("computes ED, residual, class-share, and wait-list rates", () => {
    const result = computeAdmissionStrategy(base);

    expect(result.edAdmitRate).toBe(0.2);
    expect(result.nonEarlyResidualAdmitRate).toBe(0.075);
    expect(result.edShareOfAdmitted).toBe(0.4);
    expect(result.edShareOfClass).toBe(0.8);
    expect(result.estimatedEdEnrolled).toBe(40);
    expect(result.estimatedNonEarlyEnrolled).toBe(10);
    expect(result.nonEarlyApplicants).toBe(800);
    expect(result.nonEarlyAdmitted).toBe(60);
    expect(result.nonEarlyYield).toBeCloseTo(0.1667, 4);
    expect(result.edAdmitRateMultiple).toBeCloseTo(2.6667, 4);
    expect(result.hasEdFlow).toBe(true);
    expect(result.hasSingleApplicantFlow).toBe(false);
    expect(result.hasHighEdShare).toBe(true);
    expect(result.waitListOfferRate).toBe(0.3);
    expect(result.waitListOptInRate).toBe(0.5);
    expect(result.waitListConditionalAdmitRate).toBe(0.2);
    expect(result.waitListHasCounts).toBe(true);
    expect(result.waitListCountsAnomalous).toBe(false);
    expect(result.hasRenderableContent).toBe(true);
  });

  it("suppresses ED math when quality rejects the ED counts", () => {
    const result = computeAdmissionStrategy({
      ...base,
      quality: "ed_math_inconsistent",
      edApplicants: 40,
      edAdmitted: 41,
    });

    expect(result.edAdmitRate).toBeNull();
    expect(result.nonEarlyResidualAdmitRate).toBeNull();
    expect(result.edShareOfAdmitted).toBeNull();
    expect(result.hasEdFlow).toBe(false);
    expect(result.hasRenderableContent).toBe(true);
  });

  it("suppresses impossible ED counts even when the quality flag is missing", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: true,
      edApplicants: 40,
      edAdmitted: 41,
      quality: "ok",
    });

    expect(result.edAdmitRate).toBeNull();
    expect(result.hasEdFlow).toBe(false);
    expect(result.hasSingleApplicantFlow).toBe(true);
  });

  it("rejects ED admits above total admits even when ED applicants are missing (#651 Cornell shape)", () => {
    const result = computeAdmissionStrategy({
      ...base,
      applied: 65_000,
      admitted: 6_077,
      edApplicants: null,
      edAdmitted: 10_057,
      quality: "ok",
    });

    expect(result.edCountsInconsistent).toBe(true);
    expect(result.edAdmitRate).toBeNull();
    expect(result.edShareOfAdmitted).toBeNull();
    expect(result.hasEdFlow).toBe(false);
  });

  it("rejects ED applicants above total applicants even when ED admits are missing", () => {
    const result = computeAdmissionStrategy({ ...base, edApplicants: 1_200, edAdmitted: null, quality: "ok" });

    expect(result.edCountsInconsistent).toBe(true);
    expect(result.edAdmitRate).toBeNull();
  });

  it.each([
    ["negative ED applicants alone", { edApplicants: -1, edAdmitted: null }, true],
    ["negative ED admits alone", { edApplicants: null, edAdmitted: -5 }, true],
    ["ED admits above ED applicants", { edApplicants: 40, edAdmitted: 41 }, true],
    ["ED applicants above C1 applied", { edApplicants: 1_001, edAdmitted: 10 }, true],
    ["ED admits above C1 admitted", { edApplicants: 500, edAdmitted: 101 }, true],
    ["one ED count present and in bounds", { edApplicants: 200, edAdmitted: null }, false],
    ["both ED counts missing", { edApplicants: null, edAdmitted: null }, false],
    ["a C1 total of 0 bounds nothing", { applied: 0, admitted: 0, edApplicants: 200, edAdmitted: 40 }, false],
    ["valid counts", { edApplicants: 200, edAdmitted: 40 }, false],
  ] as const)("edCountsInconsistent: %s", (_label, overrides, expected) => {
    expect(edCountsInconsistent({ ...base, ...overrides })).toBe(expected);
  });

  it("treats valid ED counts as an offered ED round", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: null,
      edApplicants: 120,
      edAdmitted: 24,
    });

    expect(result.edAdmitRate).toBe(0.2);
    expect(result.hasRenderableContent).toBe(true);
  });

  it("treats valid wait-list counts as a wait-list policy", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: false,
      edApplicants: null,
      edAdmitted: null,
      waitListPolicy: null,
      waitListOffered: 200,
      waitListAccepted: 100,
      waitListAdmitted: 10,
      yieldRate: null,
      firstGenFactor: null,
      demonstratedInterestFactor: null,
      appFeeAmount: null,
      appFeeWaiverOffered: null,
    });

    expect(result.waitListOfferRate).toBe(0.2);
    expect(result.waitListOptInRate).toBe(0.5);
    expect(result.waitListConditionalAdmitRate).toBe(0.1);
    expect(result.hasRenderableContent).toBe(true);
  });

  it("renders no-ED schools as a single applicant flow when totals exist", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: false,
      edApplicants: null,
      edAdmitted: null,
    });

    expect(result.hasEdFlow).toBe(false);
    expect(result.hasSingleApplicantFlow).toBe(true);
    expect(result.edAdmitRate).toBeNull();
  });

  it("keeps anomalous wait-list counts visible but does not compute invalid rates", () => {
    const result = computeAdmissionStrategy({
      ...base,
      quality: "wait_list_math_inconsistent",
      waitListOffered: 100,
      waitListAccepted: 120,
      waitListAdmitted: 10,
      edOffered: false,
      edApplicants: null,
      edAdmitted: null,
      yieldRate: null,
      firstGenFactor: null,
      demonstratedInterestFactor: null,
      appFeeAmount: null,
      appFeeWaiverOffered: null,
    });

    expect(result.waitListHasCounts).toBe(true);
    expect(result.waitListCountsAnomalous).toBe(true);
    expect(result.waitListOfferRate).toBeNull();
    expect(result.waitListOptInRate).toBeNull();
    expect(result.waitListConditionalAdmitRate).toBeNull();
    expect(result.hasRenderableContent).toBe(true);
  });

  it("renders EA-only schools without inventing an EA admit rate", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: false,
      edApplicants: null,
      edAdmitted: null,
      eaOffered: true,
      eaRestrictive: true,
      yieldRate: null,
      waitListPolicy: false,
      firstGenFactor: null,
      demonstratedInterestFactor: null,
      appFeeAmount: null,
      appFeeWaiverOffered: null,
    });

    expect(result.edAdmitRate).toBeNull();
    expect(result.nonEarlyResidualAdmitRate).toBeNull();
    expect(result.hasRenderableContent).toBe(true);
  });

  it("hides insufficient cards", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: null,
      edApplicants: null,
      edAdmitted: null,
      eaOffered: null,
      eaRestrictive: null,
      yieldRate: null,
      waitListPolicy: null,
      waitListOffered: null,
      waitListAccepted: null,
      waitListAdmitted: null,
      firstGenFactor: null,
      legacyFactor: null,
      geographyFactor: null,
      stateResidencyFactor: null,
      demonstratedInterestFactor: null,
      appFeeAmount: null,
      appFeeWaiverOffered: null,
      quality: "insufficient_data",
    });

    expect(result.hasRenderableContent).toBe(false);
  });

  it("does not render app-fee-only cards", () => {
    const result = computeAdmissionStrategy({
      ...base,
      edOffered: null,
      edApplicants: null,
      edAdmitted: null,
      eaOffered: null,
      eaRestrictive: null,
      yieldRate: null,
      waitListPolicy: null,
      waitListOffered: null,
      waitListAccepted: null,
      waitListAdmitted: null,
      firstGenFactor: null,
      legacyFactor: null,
      geographyFactor: null,
      stateResidencyFactor: null,
      demonstratedInterestFactor: null,
      appFeeAmount: 85,
      appFeeWaiverOffered: true,
      quality: "ok",
    });

    expect(result.hasRenderableContent).toBe(false);
  });

  it("drops impossible enrolledFirstYear counts exceeding admitted (e.g. Barnard 7,020 typo)", () => {
    const result = computeAdmissionStrategy({
      ...base,
      applied: 10_426,
      admitted: 1_048,
      enrolledFirstYear: 7_020,
      edApplicants: 1_437,
      edAdmitted: 476,
    });
    expect(result.edAdmitRate).toBeCloseTo(476 / 1437, 6);
    expect(result.edShareOfClass).toBeNull();
    expect(result.estimatedEdEnrolled).toBeNull();
    expect(result.hasEdFlow).toBe(false);
    expect(result.hasSingleApplicantFlow).toBe(false);
  });
});

describe("small positive shares", () => {
  it("distinguishes one admission from none in both views", () => {
    for (const value of [1 / 6479, 0.000499, 0.0005, 0.001, 0.0049]) {
      expect(formatRate(value)).toBe(formatTrendValue(value, "pct"));
      expect(percent(value)).toBe(formatTrendValue(value, "pct"));
    }
    expect(formatRate(1 / 6479)).toBe("<0.1%");
    expect(formatRate(6479 / 9102)).toBe("71%");
    expect(formatRate(0.005)).toBe("1%");
    expect(formatRate(0)).toBe("0%");
    expect(percent(0)).toBe("0.0%");
    expect(formatRate(null)).toBe("n/a");
    expect(percent(null)).toBe("—");
  });
});
