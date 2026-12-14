import { describe, expect, it } from "vitest";
import {
  classifyScoreBandForScore,
  evaluateScoreBands,
  formatLowSubmitCaution,
  scoreBandLabel,
  type SchoolAcademicProfile,
} from "./positioning";

const makeSchool = (overrides: Partial<SchoolAcademicProfile> = {}): SchoolAcademicProfile => ({
  schoolId: "example-u",
  schoolName: "Example University",
  cdsYear: "2025-26",
  acceptanceRate: 0.28,
  satSubmitRate: 0.68,
  actSubmitRate: 0.22,
  satCompositeP25: 1320,
  satCompositeP50: 1400,
  satCompositeP75: 1500,
  actCompositeP25: 30,
  actCompositeP50: 32,
  actCompositeP75: 34,
  avgHsGpa: 3.9,
  hsGpaSubmitRate: 0.85,
  dataQualityFlag: null,
  ...overrides,
});

describe("separated score bands (inclusive middle 50%)", () => {
  it("treats 25th and 75th boundaries as inclusive within the middle 50%", () => {
    const s = makeSchool();
    expect(evaluateScoreBands({ sat: 1319 }, s).band).toBe("below_middle_50");
    expect(evaluateScoreBands({ sat: 1320 }, s).band).toBe("within_middle_50");
    expect(evaluateScoreBands({ sat: 1400 }, s).band).toBe("within_middle_50");
    expect(evaluateScoreBands({ sat: 1500 }, s).band).toBe("within_middle_50");
    expect(evaluateScoreBands({ sat: 1501 }, s).band).toBe("above_middle_50");

    expect(evaluateScoreBands({ sat: 1320 }, s).bestPositionDisplay?.shortLabel).toBe("25th");
    expect(evaluateScoreBands({ sat: 1500 }, s).bestPositionDisplay?.shortLabel).toBe("75th");
    expect(evaluateScoreBands({ sat: 1501 }, s).bestPositionDisplay?.shortLabel).toBe("Above 75th");
    expect(scoreBandLabel("within_middle_50")).toBe("Within the middle 50%");
    expect(scoreBandLabel("above_middle_50")).toBe("Above the middle 50%");
  });

  it("handles tied anchors cleanly (34/36/36, 36/36/36, 34/34/36)", () => {
    const topTied = makeSchool({
      actCompositeP25: 34,
      actCompositeP50: 36,
      actCompositeP75: 36,
      actSubmitRate: 0.4,
    });
    const ev36 = evaluateScoreBands({ act: 36 }, topTied);
    expect(ev36.band).toBe("within_middle_50");
    expect(ev36.bestPositionDisplay?.shortLabel).toBe("75th (tied 50th)");
    expect(evaluateScoreBands({ act: 34 }, topTied).band).toBe("within_middle_50");
    expect(evaluateScoreBands({ act: 33 }, topTied).band).toBe("below_middle_50");

    const allTied = makeSchool({
      actCompositeP25: 36,
      actCompositeP50: 36,
      actCompositeP75: 36,
      actSubmitRate: 0.55,
    });
    const evAll = evaluateScoreBands({ act: 36 }, allTied);
    expect(evAll.band).toBe("within_middle_50");
    expect(evAll.bestPositionDisplay?.shortLabel).toBe("At 25th–75th");

    const bottomTied = makeSchool({
      actCompositeP25: 34,
      actCompositeP50: 34,
      actCompositeP75: 36,
    });
    const ev34 = evaluateScoreBands({ act: 34 }, bottomTied);
    expect(ev34.band).toBe("within_middle_50");
    expect(ev34.bestPositionDisplay?.shortLabel).toBe("25th (tied 50th)");
  });

  it("handles very high scores (1600 / 36) without extrapolation errors", () => {
    const selective = makeSchool({
      satCompositeP25: 1500,
      satCompositeP50: 1540,
      satCompositeP75: 1580,
      actCompositeP25: 33,
      actCompositeP50: 34,
      actCompositeP75: 35,
      acceptanceRate: 0.05,
    });
    const ev = evaluateScoreBands({ sat: 1600, act: 36 }, selective);
    expect(ev.band).toBe("above_middle_50");
    expect(ev.determiningExam).toBe("both");
    expect(ev.bestPositionDisplay?.shortLabel).toBe("Above 75th");
    expect(ev.sub15AdmitRate).toBe(true);

    // Ceiling equals 1600 -> stays inclusive within middle 50%.
    const ceiling = makeSchool({ satCompositeP25: 1520, satCompositeP50: 1560, satCompositeP75: 1600 });
    expect(evaluateScoreBands({ sat: 1600 }, ceiling).band).toBe("within_middle_50");
  });

  it("handles SAT/ACT disagreement and identifies the determining exam", () => {
    const s = makeSchool();
    // SAT 1520 -> above_middle_50, ACT 32 -> within_middle_50 => SAT governs
    const evSat = evaluateScoreBands({ sat: 1520, act: 32 }, s);
    expect(evSat.band).toBe("above_middle_50");
    expect(evSat.satBand).toBe("above_middle_50");
    expect(evSat.actBand).toBe("within_middle_50");
    expect(evSat.determiningExam).toBe("sat");
    expect(evSat.examsDisagree).toBe(true);

    // SAT 1300 -> below_middle_50, ACT 35 -> above_middle_50 => ACT governs
    const evAct = evaluateScoreBands({ sat: 1300, act: 35 }, s);
    expect(evAct.band).toBe("above_middle_50");
    expect(evAct.determiningExam).toBe("act");
    expect(evAct.examsDisagree).toBe(true);
    expect(evAct.lowActSubmit).toBe(true);
    expect(evAct.lowSatSubmit).toBe(false);
  });

  it("handles missing, non-monotonic, and zero-submission ranges safely", () => {
    expect(classifyScoreBandForScore(1400, 1430, 1470, 1430, 0.9)).toBe("no_comparable_range");
    expect(classifyScoreBandForScore(1400, 1500, 1400, 1450, 0.9)).toBe("no_comparable_range");
    expect(classifyScoreBandForScore(1400, 1300, 1400, 1500, 0)).toBe("no_comparable_range");
    expect(classifyScoreBandForScore(1400, null, 1400, 1500, 0.8)).toBe("no_comparable_range");

    // Partial missing p50 with monotonic p25 <= p75 still groups accurately without fake median interpolation.
    const noMedian = makeSchool({ satCompositeP50: null });
    const evNoMed = evaluateScoreBands({ sat: 1400 }, noMedian);
    expect(evNoMed.band).toBe("within_middle_50");
    expect(evNoMed.bestPositionDisplay?.shortLabel).toBe("Middle 50%");

    // Zero submit share suppresses comparable range and low-submit warning.
    const zeroAct = makeSchool({ actSubmitRate: 0 });
    const evZeroAct = evaluateScoreBands({ act: 35 }, zeroAct);
    expect(evZeroAct.band).toBe("no_comparable_range");
    expect(evZeroAct.lowActSubmit).toBe(false);
  });

  it("combines SAT and ACT low-submission cautions cleanly and handles single-exam fallbacks", () => {
    expect(
      formatLowSubmitCaution({
        lowSat: true,
        satSubmitRate: 0.35,
        lowAct: true,
        actSubmitRate: 0.19,
        groupLabel: "enrolled first-years",
      }),
    ).toBe(
      "Only 35% of enrolled first-years submitted SAT scores and 19% submitted ACT scores — published score ranges reflect submitters only.",
    );
    expect(
      formatLowSubmitCaution({
        lowSat: true,
        satSubmitRate: 0.28,
        lowAct: false,
        actSubmitRate: 0.72,
      }),
    ).toBe("Only 28% of enrolled first-years submitted SAT scores — published SAT range reflects submitters only.");
    expect(
      formatLowSubmitCaution({
        lowSat: false,
        satSubmitRate: 0.65,
        lowAct: true,
        actSubmitRate: 0.004,
        groupLabel: "enrolled students",
      }),
    ).toBe("Only under 1% of enrolled students submitted ACT scores — published ACT range reflects submitters only.");
    expect(
      formatLowSubmitCaution({
        lowSat: false,
        satSubmitRate: 0.65,
        lowAct: false,
        actSubmitRate: 0.55,
      }),
    ).toBeNull();
  });
});
