import { describe, expect, it } from "vitest";
import {
  academicFitSubtitle,
  classifyAcademicFit,
  classifyAdmissionsOutlook,
  classifyTier,
  interpolatePercentile,
  ordinal,
  bestScorePosition,
  formatScorePosition,
  scorePositionAccessibleLabel,
  scorePositionMark,
  scorePosition,
  type AcademicFit,
  type SchoolAcademicProfile,
} from "./positioning";

const baseSchool: SchoolAcademicProfile = {
  schoolId: "fixture",
  schoolName: "Fixture College",
  cdsYear: "2024-25",
  acceptanceRate: 0.3,
  satSubmitRate: 0.6,
  actSubmitRate: 0.4,
  satCompositeP25: 1200,
  satCompositeP50: 1300,
  satCompositeP75: 1400,
  actCompositeP25: 26,
  actCompositeP50: 29,
  actCompositeP75: 32,
  avgHsGpa: 3.8,
  hsGpaSubmitRate: 0.8,
  dataQualityFlag: null,
};

describe("ordinal", () => {
  it("uses st, nd, rd and th, with 11 to 13 as th", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 91, 101, 111].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "91st", "101st", "111th",
    ]);
  });
});

describe("scorePositionMark and formatScorePosition", () => {
  const label = (score: number, style: "display" | "ascii" = "display") =>
    formatScorePosition(scorePositionMark(score, 1200, 1300, 1400), style);

  it("uses the raw score, so one point outside an anchor never rounds onto it", () => {
    // 1199 interpolates to 24.75, which rounds to 25; it is still below the band.
    expect(label(1199)).toBe("Below 25th");
    expect(label(1401)).toBe("Above 75th");
  });

  it("shows a plain ordinal only on a published anchor", () => {
    expect(label(1200)).toBe("25th");
    expect(label(1300)).toBe("50th");
    expect(label(1400)).toBe("75th");
  });

  it("marks every value between anchors as an estimate", () => {
    expect(label(1250)).toBe("≈38th");
    expect(label(1201)).toBe("≈25th");
    expect(label(1350)).toBe("≈63rd");
    expect(label(1350, "ascii")).toBe("approx. 63rd");
  });

  it("never shows the extrapolated number outside the published band", () => {
    // Spelman-shaped case: 1350 SAT against 1100/1220/1300 extrapolates to 91.
    expect(Math.round(interpolatePercentile(1350, 1100, 1220, 1300))).toBe(91);
    expect(formatScorePosition(scorePositionMark(1350, 1100, 1220, 1300))).toBe("Above 75th");
  });

  it("reads a collapsed top band as the 75th, not the 50th", () => {
    expect(formatScorePosition(scorePositionMark(36, 35, 36, 36))).toBe("75th");
    expect(formatScorePosition(scorePositionMark(35, 35, 35, 36))).toBe("50th");
  });

  it("prefers the better test, and an exact anchor over a same-number estimate", () => {
    const below = scorePositionMark(1199, 1200, 1300, 1400);
    const anchor25 = scorePositionMark(25, 25, 28, 31);
    expect(bestScorePosition(below, anchor25)).toEqual({ kind: "anchor", percentile: 25 });
    expect(bestScorePosition({ kind: "estimate", percentile: 75 }, { kind: "anchor", percentile: 75 })).toEqual({
      kind: "anchor",
      percentile: 75,
    });
    expect(bestScorePosition({ kind: "anchor", percentile: 75 }, { kind: "above" })).toEqual({ kind: "above" });
    expect(bestScorePosition(null, below)).toEqual({ kind: "below" });
  });

  it("gives screen readers words, not a bare ≈", () => {
    expect(scorePositionAccessibleLabel({ kind: "estimate", percentile: 63 })).toBe(
      "about the 63rd percentile, estimated",
    );
    expect(scorePositionAccessibleLabel({ kind: "below" })).toBe("below the 25th percentile");
  });

  it("returns null without a score or a usable band", () => {
    expect(scorePositionMark(null, 1200, 1300, 1400)).toBeNull();
    expect(scorePositionMark(1300, 1400, 1300, 1200)).toBeNull();
    expect(formatScorePosition(null)).toBeNull();
  });

  it("feeds the positional sentence from the raw score", () => {
    const result = scorePosition({ sat: 1199 }, baseSchool);
    expect(result.satPercentile).toBe(25);
    expect(result.satPosition).toEqual({ kind: "below" });
    expect(result.positionalSentence).toContain("Your SAT is below the 25th percentile");
  });
});

describe("interpolatePercentile", () => {
  it("anchors scores at 25/50/75", () => {
    expect(interpolatePercentile(1200, 1200, 1300, 1400)).toBe(25);
    expect(interpolatePercentile(1300, 1200, 1300, 1400)).toBe(50);
    expect(interpolatePercentile(1400, 1200, 1300, 1400)).toBe(75);
  });

  it("interpolates between anchors and clamps tails", () => {
    expect(interpolatePercentile(1250, 1200, 1300, 1400)).toBe(37.5);
    expect(interpolatePercentile(1350, 1200, 1300, 1400)).toBe(62.5);
    expect(interpolatePercentile(400, 1200, 1300, 1400)).toBe(5);
    expect(interpolatePercentile(1600, 1200, 1300, 1400)).toBe(95);
  });

  it("returns NaN for non-monotonic anchors", () => {
    expect(Number.isNaN(interpolatePercentile(1300, 1400, 1300, 1200))).toBe(true);
  });
});

describe("classifyTier", () => {
  it("uses admit-rate boundaries with mid-band scores", () => {
    expect(classifyTier(60, null, 0.55)).toBe("likely");
    expect(classifyTier(60, null, 0.3)).toBe("strong_fit");
    expect(classifyTier(60, null, 0.15)).toBe("possible");
  });

  it("marks very selective schools and low-score cases conservatively", () => {
    expect(classifyTier(80, null, 0.08)).toBe("long_shot");
    expect(classifyTier(20, null, 0.2)).toBe("long_shot");
    expect(classifyTier(20, null, 0.4)).toBe("unlikely");
  });

  it("returns unknown when scores or admit rate are missing", () => {
    expect(classifyTier(null, null, 0.3)).toBe("unknown");
    expect(classifyTier(60, null, null)).toBe("unknown");
  });
});

describe("academic fit and admissions outlook", () => {
  it("separates test-band strength from admit-rate selectivity", () => {
    const school = {
      ...baseSchool,
      acceptanceRate: 0.045,
      actCompositeP25: 34,
      actCompositeP50: 35,
      actCompositeP75: 35,
    };

    expect(classifyAcademicFit(null, 36, school)).toBe("strong_academic_fit");
    expect(classifyAdmissionsOutlook(school.acceptanceRate)).toBe("high_reach");

    const result = scorePosition({ act: 36 }, school);
    expect(result.academicFit).toBe("strong_academic_fit");
    expect(result.admissionsOutlook).toBe("high_reach");
    expect(result.tier).toBe("long_shot");
  });

  it("flags scores two ACT points above the 75th percentile as above range", () => {
    expect(classifyAcademicFit(null, 34, baseSchool)).toBe("above_range");
  });

  it("keeps academic fit even when admit rate is missing", () => {
    const result = scorePosition(
      { act: 32 },
      { ...baseSchool, acceptanceRate: null },
    );

    expect(result.academicFit).toBe("strong_academic_fit");
    expect(result.admissionsOutlook).toBe("unknown");
    expect(result.caveats).toContain("no_admit_rate");
  });
});

describe("scorePosition", () => {
  it("scores SAT and emits a positional sentence", () => {
    const result = scorePosition({ sat: 1350, gpa: 3.7 }, baseSchool);
    expect(result.satPercentile).toBe(63);
    expect(result.tier).toBe("strong_fit");
    expect(result.academicFit).toBe("in_range");
    expect(result.admissionsOutlook).toBe("possible");
    expect(result.positionalSentence).toContain("within the middle 50%");
    expect(result.positionalSentence).toContain("admits 30%");
  });

  it("suppresses tier when admit rate is under 15% and score is mid-band", () => {
    const result = scorePosition(
      { sat: 1300 },
      { ...baseSchool, acceptanceRate: 0.12 },
    );
    expect(result.tier).toBe("unknown");
    expect(result.caveats).toContain("sub_15_admit_rate_suppression");
  });

  it("still returns long shot for admit rate under 10% even above band", () => {
    const result = scorePosition(
      { sat: 1500 },
      { ...baseSchool, acceptanceRate: 0.08 },
    );
    expect(result.tier).toBe("long_shot");
  });

  it("guards non-monotonic SAT data", () => {
    const result = scorePosition(
      { sat: 1300 },
      { ...baseSchool, satCompositeP25: 1400, satCompositeP50: 1300 },
    );
    expect(result.satPercentile).toBeNull();
    expect(result.caveats).toContain("data_incomplete");
  });

  it("adds test-optional caveats when submit rates are low or no score is entered", () => {
    const result = scorePosition(
      { gpa: 3.9 },
      { ...baseSchool, satSubmitRate: 0.31 },
    );
    expect(result.caveats).toContain("low_sat_submit_rate");
    expect(result.caveats).toContain("student_not_submitting");
  });

  it("adds stale CDS caveat for old source years", () => {
    const result = scorePosition(
      { sat: 1350 },
      { ...baseSchool, cdsYear: "2020-21" },
    );
    expect(result.caveats).toContain("stale_cds");
  });

  it("describes CDS C9 test-score bands as enrolled first-years, never admits", () => {
    const fits: AcademicFit[] = [
      "strong_academic_fit",
      "above_range",
      "in_range",
      "below_range",
      "unknown",
    ];
    for (const fit of fits) {
      const subtitle = academicFitSubtitle(fit);
      if (subtitle != null) {
        expect(subtitle).not.toMatch(/admits|admitted/i);
      }
    }
    expect(academicFitSubtitle("strong_academic_fit")).toContain("enrolled first-years");
    expect(academicFitSubtitle("in_range")).toContain("enrolled first-years");
    expect(academicFitSubtitle("below_range")).toContain("enrolled first-years");

    const result = scorePosition({ sat: 1350, act: 30 }, baseSchool);
    expect(result.positionalSentence).toMatch(
      /Your SAT is .* of enrolled first-years who submitted scores/,
    );
    expect(result.positionalSentence).toMatch(
      /Your ACT is .* of enrolled first-years who submitted scores/,
    );
    expect(result.positionalSentence).not.toMatch(/admitted students|recent admits/i);
  });
});
