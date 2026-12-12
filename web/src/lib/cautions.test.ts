import { describe, expect, it } from "vitest";
import { series, trendRow } from "./__fixtures__/trend-row-fixtures";
import {
  earlyDecisionGap,
  latestCitedScoreFall,
  newestCdsYear,
  oldReportNote,
  schoolCautions,
  selectCautions,
  smallClass,
  type CautionCandidate,
} from "./cautions";

/** One fall of C1 and C21 counts. */
function fall(year: number, apps: number, adm: number, edApps?: number, edAdm?: number) {
  return [
    trendRow("applicants", year, apps),
    trendRow("admitted", year, adm),
    ...(edApps == null ? [] : [trendRow("ed_applicants", year, edApps)]),
    ...(edAdm == null ? [] : [trendRow("ed_admitted", year, edAdm)]),
  ];
}
const gap = (apps: number, adm: number, edApps: number, edAdm: number) =>
  earlyDecisionGap("Example College", fall(2025, apps, adm, edApps, edAdm));

describe("early_decision_gap", () => {
  it("fills the approved text from counts (the library's Bowdoin example)", () => {
    // 957 of 14,045 overall; 296 of 1,985 early decision.
    expect(earlyDecisionGap("Bowdoin", fall(2025, 14_045, 957, 1_985, 296))).toEqual({
      id: "early_decision_gap",
      severity: "high",
      paragraphs: [
        "For fall 2025, Bowdoin admitted 14.9% of early decision applicants and 6.8% of applicants overall. Early decision accounted for 31% of all offers of admission.",
        "Students who apply early can differ from other applicants, so these figures can't tell us whether applying early improved an individual student's chances.",
      ],
    });
  });

  it("fires at exactly 1.5 times the overall rate and not just under it", () => {
    // 30/200 = 15% against 100/1,000 = 10% (0.15 / 0.10 is below 1.5 in floating point).
    expect(gap(1_000, 100, 200, 30)).not.toBeNull();
    expect(gap(1_000, 100, 201, 30)).toBeNull();
  });

  it("needs early decision to be at least 20% of admits", () => {
    expect(gap(10_000, 1_000, 1_000, 200)?.severity).toBe("medium");
    expect(gap(10_000, 1_000, 1_000, 199)).toBeNull();
  });

  it("is high from 30% of admits, medium below", () => {
    expect(gap(10_000, 1_000, 1_500, 300)?.severity).toBe("high");
    expect(gap(10_000, 1_000, 1_500, 299)?.severity).toBe("medium");
  });

  it("shows nothing when the counts look wrong", () => {
    // Over 60% of admits: likely early action.
    expect(gap(10_000, 1_000, 2_000, 600)).not.toBeNull();
    expect(gap(10_000, 1_000, 2_000, 601)).toBeNull();
    // Every early decision applicant admitted.
    expect(gap(10_000, 1_000, 301, 300)).not.toBeNull();
    expect(gap(10_000, 1_000, 300, 300)).toBeNull();
  });

  it("never borrows an earlier fall's early decision counts (Duke)", () => {
    const rows = [...fall(2024, 10_000, 1_000, 1_500, 350), ...fall(2025, 11_000, 1_000)];
    expect(earlyDecisionGap("Duke", rows)).toBeNull();
    expect(earlyDecisionGap("Duke", fall(2024, 10_000, 1_000, 1_500, 350))).not.toBeNull();
  });

  it("shows nothing for impossible or unreadable counts", () => {
    // More admitted early than applied early.
    expect(gap(10_000, 1_000, 300, 301)).toBeNull();
    // More admitted than applied (the 1.5 times rule rejects these too).
    expect(gap(900, 1_000, 500, 300)).toBeNull();
    for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(gap(bad, 1_000, 1_500, 300)).toBeNull();
      expect(gap(10_000, bad, 1_500, 300)).toBeNull();
      expect(gap(10_000, 1_000, bad, 300)).toBeNull();
      expect(gap(10_000, 1_000, 1_500, bad)).toBeNull();
    }
  });

  it("does not fall back when a newer fall is only partly reported", () => {
    const older = fall(2024, 10_000, 1_000, 1_500, 350);
    for (const metric of ["applicants", "admitted", "admit_rate"] as const) {
      expect(earlyDecisionGap("Example", [...older, trendRow(metric, 2025, 100)])).toBeNull();
    }
  });

  it("reads only passed CDS rows", () => {
    const suppressed = [...fall(2025, 10_000, 1_000, 1_500), trendRow("ed_admitted", 2025, 350, "cds", { gate_status: "suppressed" })];
    expect(earlyDecisionGap("Example", suppressed)).toBeNull();
  });
});

const TAGGED = "SAT submission was 10%{sat_submit} of enrolled first-years in fall 2025.";
const enrolled = (n: number) => series("enrolled", { 2025: n });

describe("small_class", () => {
  it("fills the approved text", () => {
    expect(smallClass(enrolled(187), TAGGED)).toEqual({
      id: "small_class",
      severity: "low",
      paragraphs: [
        "There were 187 students in the incoming class in fall 2025. With a class that small, just two students represent about one percentage point.",
      ],
    });
  });

  const note = (n: number) => smallClass(enrolled(n), TAGGED)?.paragraphs[0].split("With a class that small, ")[1] ?? null;
  const students = (k: string) => `just ${k} students represent about one percentage point.`;
  const oneStudent = "just one student represents about one percentage point.";

  it("gives each student's share under 100 students, to one decimal place", () => {
    expect(note(70)).toBe("each student represents about 1.4 percentage points.");
    expect(note(99)).toBe("each student represents about 1.0 percentage points.");
    expect(note(100)).toBe(oneStudent);
  });

  it("says one student from 100 to 149 and two from 150", () => {
    expect(note(149)).toBe(oneStudent);
    expect(note(150)).toBe(students("two"));
  });

  it("turns from two to three students at 250", () => {
    expect(note(249)).toBe(students("two"));
    expect(note(250)).toBe(students("three"));
  });

  it("stops at 300 students", () => {
    expect(note(299)).toBe(students("three"));
    expect(note(300)).toBeNull();
    expect(note(0)).toBeNull();
  });

  it("fires only when the summary cites a score-submission share", () => {
    expect(smallClass(enrolled(200), "The acceptance rate was 50%{admit_rate} in fall 2025.")).toBeNull();
    expect(smallClass(enrolled(200), "ACT submission was 9%{act_submit} in fall 2025.")).not.toBeNull();
  });

  it("uses the later of two cited falls (Evergreen State)", () => {
    const rows = series("enrolled", { 2022: 279, 2025: 358 });
    const text = "SAT submission fell from 13%{sat_submit} in fall 2022 to 6%{sat_submit} in fall 2025.";
    expect(smallClass(rows, text)).toBeNull();
    expect(smallClass(rows, "SAT submission was 13%{sat_submit} in fall 2022.")).not.toBeNull();
  });

  it("returns null for an unreadable class size", () => {
    expect(smallClass(enrolled(Number.NaN), TAGGED)).toBeNull();
  });

  it("reads a bare second endpoint year", () => {
    expect(latestCitedScoreFall("SAT went from 40%{sat_submit} in fall 2022 to 35%{sat_submit} in 2025.")).toBe(2025);
    expect(latestCitedScoreFall("Between fall 2022 and fall 2025, SAT submission fell from 13%{sat_submit} to 6%{sat_submit}.")).toBe(2025);
    expect(latestCitedScoreFall("SAT submission was 13%{sat_submit} for 2022–23.")).toBeNull();
  });

  it("does not borrow another metric's later year from the same sentence", () => {
    for (const join of [", while the", " and the", ", with an", ", compared with an"]) {
      const text = `SAT submission was 13%{sat_submit} in fall 2022${join} acceptance rate was 70%{admit_rate} in fall 2025.`;
      expect(latestCitedScoreFall(text)).toBe(2022);
    }
    expect(latestCitedScoreFall("The acceptance rate was 70%{admit_rate} in fall 2025 and SAT submission was 6%{sat_submit} in fall 2023.")).toBe(2023);
    // Two figures in one clause: each year stays with the figure before it.
    expect(latestCitedScoreFall("SAT submission was 13%{sat_submit} in fall 2022, its acceptance rate 70%{admit_rate} in fall 2025.")).toBe(2022);
    // The other subject's year comes before its figure.
    expect(latestCitedScoreFall("SAT submission was 6%{sat_submit} in fall 2022, while in fall 2025 the acceptance rate was 70%{admit_rate}.")).toBe(2022);
    expect(latestCitedScoreFall("In fall 2025, 6%{sat_submit} sent SAT scores.")).toBe(2025);
  });

  it("splits sentences around abbreviations, digits and curly quotes", () => {
    const sat = "SAT submission was 13%{sat_submit} in fall 2022";
    // The next sentence is separate: its year is not the share's.
    for (const next of ["2025 brought more.", "“Fall 2025” was busier.", "Applications rose in fall 2025."]) {
      expect(latestCitedScoreFall(`${sat}. ${next}`)).toBe(2022);
    }
    for (const place of ["the U.S.", "Washington, D.C."]) {
      expect(latestCitedScoreFall(`${sat} in ${place} The fall 2025 class was larger.`)).toBe(2022);
      expect(latestCitedScoreFall(`${sat} in ${place} 2025 brought more.`)).toBe(2022);
    }
    // Mid-sentence, the abbreviation does not cut the share off from its year.
    expect(latestCitedScoreFall("SAT submission of 13%{sat_submit} at the U.S. Naval Academy held in fall 2024.")).toBe(2024);
    expect(latestCitedScoreFall("SAT submission of 13%{sat_submit} at the Washington, D.C. Campus held in fall 2024.")).toBe(2024);
  });

  it("takes the fall only from sentences that carry the tag", () => {
    const text =
      "SAT submission was 13.5%{sat_submit} at St. Mary's in fall 2022. The acceptance rate was 70%{admit_rate} in fall 2025.";
    expect(latestCitedScoreFall(text)).toBe(2022);
    // A period in a school's name does not end the sentence.
    expect(latestCitedScoreFall("SAT submission of 13%{sat_submit} at Mount St. Mary's held in fall 2024.")).toBe(2024);
  });
});

describe("selection", () => {
  const candidate = (name: string, severity: "high" | "medium" | "low", cited: boolean, order: number): CautionCandidate<string> => ({
    caution: name,
    severity,
    cited,
    order,
  });

  it("orders by severity, then a cited figure, then library order, and keeps two", () => {
    expect(selectCautions([candidate("low", "low", true, 0), candidate("medium", "medium", false, 1), candidate("high", "high", false, 2)])).toEqual(["high", "medium"]);
    expect(selectCautions([candidate("uncited", "low", false, 0), candidate("cited", "low", true, 1)])).toEqual(["cited", "uncited"]);
    expect(selectCautions([candidate("second", "low", true, 1), candidate("first", "low", true, 0)])).toEqual(["first", "second"]);
  });

  it("keeps the early decision note when there is no tagged text", () => {
    const rows = [...fall(2025, 1_000, 500, 110, 100), ...enrolled(200)];
    for (const taggedText of [null, undefined]) {
      expect(schoolCautions({ schoolName: "Example", rows, taggedText }).map((c) => c.id)).toEqual(["early_decision_gap"]);
    }
  });

  it("puts a medium early decision note above a low small class note", () => {
    const rows = [...fall(2025, 1_000, 500, 110, 100), ...enrolled(200)];
    expect(schoolCautions({ schoolName: "Example", rows, taggedText: TAGGED }).map((c) => c.id)).toEqual([
      "early_decision_gap",
      "small_class",
    ]);
  });
});

describe("old_report", () => {
  it("takes the newest real year in any order", () => {
    expect(newestCdsYear(["2019-20", "unknown", "2023-24", null, "2021-22"])).toBe("2023-24");
    expect(newestCdsYear(["unknown", undefined])).toBeNull();
  });

  // The floor is 2025-26 on this date.
  const today = new Date("2026-12-12T12:00:00Z");

  it("fires from three years behind the freshness floor", () => {
    expect(oldReportNote("Example College", "2022-23", today)).toBe(
      "The newest Common Data Set we could find for Example College is for 2022–23. We'd check with the college before relying on these figures.",
    );
    expect(oldReportNote("Example College", "2023-24", today)).toBeNull();
    // The floor moves on September 1.
    expect(oldReportNote("Example College", "2023-24", new Date("2027-09-01T00:00:00Z"))).not.toBeNull();
  });

  it("says nothing without a dated report", () => {
    expect(oldReportNote("Example College", undefined, today)).toBeNull();
    expect(oldReportNote("Example College", "unknown", today)).toBeNull();
  });
});
