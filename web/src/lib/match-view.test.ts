import { describe, expect, it } from "vitest";
import { DEFAULT_MATCH_FILTERS, rankMatchSchoolsByBand, type MatchBuilderSchool } from "./list-builder";
import { formatMatchAdmitRate } from "./match-admit-rate";
import {
  DEFAULT_MATCH_VIEW,
  MATCH_PAGE_SIZE,
  admitRateGroup,
  clampPage,
  compactRangeNote,
  examFigures,
  figureProblem,
  formatPublishedRange,
  rangeUnavailable,
  shareShowable,
  groupMatchRows,
  noComparableReason,
  pageCount,
  pageForIndex,
  pageSections,
  parseMatchViewState,
  scoreFigureNote,
  scoreFigureStatus,
  scoreSkew,
  writeMatchViewState,
} from "./match-view";

const base: MatchBuilderSchool = {
  documentId: "doc",
  schoolId: "base",
  schoolName: "Base College",
  schoolUrl: "/schools/base",
  cdsYear: "2025-26",
  yearStart: 2025,
  archiveUrl: "https://example.com/base.pdf",
  ipedsId: null,
  acceptanceRate: 0.4,
  satSubmitRate: 0.6,
  actSubmitRate: 0.4,
  satCompositeP25: 1200,
  satCompositeP50: 1300,
  satCompositeP75: 1400,
  actCompositeP25: 26,
  actCompositeP50: 29,
  actCompositeP75: 32,
  avgHsGpa: 3.7,
  hsGpaSubmitRate: 0.9,
  dataQualityFlag: null,
  state: "IL",
  control: "private_nonprofit",
  region: "midwest",
  carnegieBasic: 21,
  carnegieBucket: "baccalaureate",
  testPolicySignal: "effective_optional",
};

function school(i: number, patch: Partial<MatchBuilderSchool> = {}): MatchBuilderSchool {
  return {
    ...base,
    documentId: `doc-${i}`,
    schoolId: `s-${i}`,
    schoolName: `College ${String(i).padStart(3, "0")}`,
    ipedsId: String(100000 + i),
    ...patch,
  };
}

// Synthetic extraction shapes: an ACT median above, and below, its own 25th–75th range.
const medianAbove = school(900, {
  schoolName: "Median Above College",
  actCompositeP25: 28,
  actCompositeP50: 34,
  actCompositeP75: 31,
  satCompositeP25: null,
  satCompositeP50: null,
  satCompositeP75: null,
  satSubmitRate: null,
});
const medianBelow = school(901, {
  schoolName: "Median Below College",
  actCompositeP25: 17,
  actCompositeP50: 11,
  actCompositeP75: 30,
  satCompositeP25: null,
  satCompositeP50: null,
  satCompositeP75: null,
  satSubmitRate: null,
});

describe("admit-rate groups", () => {
  it("distinguishes missing rates from restricted populations in the shared jump group", () => {
    const missing = school(1, { acceptanceRate: null });
    const scoped = school(2, { acceptanceRate: null, admissionsNote: "September admits only" });
    const last = (schools: MatchBuilderSchool[]) =>
      groupMatchRows(rankMatchSchoolsByBand({ sat: 1400 }, schools), "admit").at(-1)!;
    expect(last([missing]).shortLabel).toBe("Not reported");
    const mixed = last([missing, scoped]);
    expect(mixed.rows).toHaveLength(2);
    expect(mixed.shortLabel).toBe("Not reported or not comparable");
    expect(mixed.rows.every((row) => !row.bandEvaluation.sub15AdmitRate)).toBe(true);
  });

  it.each([
    [0, "under_10"],
    [0.0999, "under_10"],
    [0.1, "10_25"],
    [0.24999, "10_25"],
    [0.25, "25_50"],
    [0.49999, "25_50"],
    [0.5, "50_75"],
    [0.74999, "50_75"],
    [0.75, "75_plus"],
    [1, "75_plus"],
    [null, "unknown"],
    [Number.NaN, "unknown"],
  ] as const)("puts %s in %s using exclusive upper bounds", (rate, group) => {
    expect(admitRateGroup(rate)).toBe(group);
  });

  it.each([
    [0.0999, "Under 10%"],
    [0.0994, "9.9%"],
    [0.1, "10%"],
    [0.7496, "Under 75%"],
    [0.747, "74.7%"],
    [0.75, "75%"],
    [0.24999, "Under 25%"],
  ] as const)("never displays %s on the wrong side of its group bound (%s)", (rate, text) => {
    expect(formatMatchAdmitRate(rate)).toBe(text);
  });

  it("keeps ranked order inside each admit group and never moves a college between score groups", () => {
    const schools = [
      school(1, { acceptanceRate: 0.05, satCompositeP75: 1300 }),
      school(2, { acceptanceRate: 0.6, satCompositeP75: 1450 }),
      school(3, { acceptanceRate: 0.07, satCompositeP75: 1480 }),
      school(4, { acceptanceRate: null }),
      school(5, { acceptanceRate: 0.8, satCompositeP25: 1500, satCompositeP50: 1520, satCompositeP75: 1550 }),
    ];
    const ranked = rankMatchSchoolsByBand({ sat: 1490 }, schools);
    const groups = groupMatchRows(ranked, "admit");
    expect(groups.map((g) => g.key)).toEqual(["under_10", "10_25", "25_50", "50_75", "75_plus", "unknown"]);
    for (const group of groups) {
      const order = group.rows.map((r) => ranked.indexOf(r));
      expect(order).toEqual([...order].sort((a, b) => a - b));
    }
    expect(groups.flatMap((g) => g.rows)).toHaveLength(ranked.length);
    // Score evaluation is untouched by grouping.
    const bands = Object.fromEntries(ranked.map((r) => [r.schoolId, r.bandEvaluation.band]));
    for (const row of groups.flatMap((g) => g.rows)) expect(row.bandEvaluation.band).toBe(bands[row.schoolId]);
    expect(groups[5].rows.map((r) => r.schoolId)).toEqual(["s-4"]);
  });

  it("matches the existing score grouping when grouping by score", () => {
    const ranked = rankMatchSchoolsByBand({ sat: 1350 }, [school(1), school(2, { satCompositeP75: 1340 }), medianAbove]);
    const groups = groupMatchRows(ranked, "score");
    expect(groups.flatMap((g) => g.rows)).toEqual(ranked);
  });
});

describe("pagination", () => {
  const many = Array.from({ length: 62 }, (_, i) => school(i, { acceptanceRate: i < 30 ? 0.05 : 0.6 }));
  const ranked = rankMatchSchoolsByBand({ sat: 1500 }, many);

  it("pages ~25 rows at a time and clamps out-of-range pages", () => {
    expect(MATCH_PAGE_SIZE).toBe(25);
    expect(pageCount(ranked.length)).toBe(3);
    expect(pageCount(0)).toBe(1);
    expect(clampPage(9, ranked.length)).toBe(3);
    expect(clampPage(0, ranked.length)).toBe(1);
    expect(pageForIndex(0)).toBe(1);
    expect(pageForIndex(25)).toBe(2);
  });

  it("splits a page across groups and marks continued groups", () => {
    const groups = groupMatchRows(ranked, "admit");
    const p1 = pageSections(groups, 1);
    expect(p1.map((s) => [s.group.key, s.rows.length, s.continued])).toEqual([["under_10", 25, false]]);
    const p2 = pageSections(groups, 2);
    expect(p2.map((s) => [s.group.key, s.from, s.to, s.continued])).toEqual([
      ["under_10", 26, 30, true],
      ["50_75", 1, 20, false],
    ]);
    const all = [1, 2, 3].flatMap((p) => pageSections(groups, p).flatMap((s) => s.rows));
    expect(all).toEqual(groups.flatMap((g) => g.rows));
  });

  it("nudges toward admit-rate grouping only for long, one-sided lists", () => {
    expect(scoreSkew(ranked)).toEqual({ band: "above_middle_50", count: 62, total: 62 });
    expect(scoreSkew(ranked.slice(0, 40))).toBeNull();
    const mixed = rankMatchSchoolsByBand(
      { sat: 1300 },
      Array.from({ length: 60 }, (_, i) => school(i, i % 2 ? {} : { satCompositeP50: 1220, satCompositeP75: 1250 })),
    );
    expect(groupMatchRows(mixed, "score").map((g) => g.rows.length)).toEqual([30, 30, 0, 0]);
    expect(scoreSkew(mixed)).toBeNull();
  });
});

describe("URL view state", () => {
  it("round-trips and leaves share codes and shortlist scope alone", () => {
    const state = {
      filters: { ...DEFAULT_MATCH_FILTERS, control: "public" as const, region: "midwest" as const, currentOnly: true },
      sortBy: "name" as const,
      grouping: "admit" as const,
      page: 3,
    };
    const search = writeMatchViewState("?scope=shortlist&code=ABC&page=9", state);
    const params = new URLSearchParams(search);
    expect(params.get("scope")).toBe("shortlist");
    expect(params.get("code")).toBe("ABC");
    expect(params.get("page")).toBe("3");
    expect(parseMatchViewState(search)).toEqual(state);
  });

  it("writes nothing for defaults and ignores invalid values", () => {
    expect(writeMatchViewState("", DEFAULT_MATCH_VIEW)).toBe("");
    expect(parseMatchViewState("?type=evil&group=odds&page=-4&sort=x&admit=under_10")).toEqual(DEFAULT_MATCH_VIEW);
  });
});

describe("score figures in our copy", () => {
  it("hides a median outside its range: no numbers, no blame, a pointer to the original", () => {
    for (const s of [medianAbove, medianBelow]) {
      const [row] = rankMatchSchoolsByBand({ act: 36 }, [s]);
      const figures = examFigures(row, "act");
      expect(scoreFigureStatus(figures, "act").kind).toBe("median_outside");
      expect(figureProblem(figures, "act")).toBe("conflict");
      // Agrees with the existing scoring: no comparison against conflicting figures.
      expect(row.bandEvaluation.band).toBe("no_comparable_range");
      expect(formatPublishedRange(figures, "act")).toBe("Range unavailable");
      expect(compactRangeNote(figures, "act")).toEqual({ text: "Check original", flag: true });
      const note = scoreFigureNote(figures, "act")!;
      expect(note).toContain("our copy");
      expect(note).toContain("Check the original report");
      for (const n of [figures.p25, figures.p50, figures.p75]) expect(note).not.toContain(String(n));
      expect(note).not.toMatch(/school|college/i);
      expect(noComparableReason(row, { sat: false, act: true })).toBe("ACT range unavailable");
    }
  });

  it("hides a submission share above 100% but keeps a sound range", () => {
    const figures = { p25: 26, p50: 29, p75: 32, submitRate: 1.4 };
    expect(figureProblem(figures, "act")).toBe("share");
    expect(formatPublishedRange(figures, "act")).toBe("26–32");
    expect(compactRangeNote(figures, "act")).toEqual({ text: "Check original", flag: true });
    expect(shareShowable(figures, "act")).toBe(false);
    expect(scoreFigureNote(figures, "act")).not.toContain("140");
    expect(shareShowable({ ...figures, submitRate: 0.4 }, "act")).toBe(true);
    expect(compactRangeNote({ ...figures, submitRate: 0.4 }, "act")?.flag).toBe(false);
  });

  it("explains other missing comparisons from the tests the student entered", () => {
    const satOnly = school(10, { actCompositeP25: null, actCompositeP50: null, actCompositeP75: null, actSubmitRate: null });
    const [row] = rankMatchSchoolsByBand({ act: 30 }, [satOnly]);
    expect(row.bandEvaluation.band).toBe("no_comparable_range");
    expect(noComparableReason(row, { sat: false, act: true })).toBe("No ACT range published · SAT range published");

    const zero = school(11, { actSubmitRate: 0 });
    const [zrow] = rankMatchSchoolsByBand({ act: 30 }, [zero]);
    expect(noComparableReason(zrow, { sat: false, act: true })).toContain("0% submitted ACT");
  });

  it("shows neither an inverted range nor an off-scale one", () => {
    const [invertedRow] = rankMatchSchoolsByBand({ act: 30 }, [
      school(12, { actCompositeP25: 32, actCompositeP50: null, actCompositeP75: 26 }),
    ]);
    expect(invertedRow.bandEvaluation.band).toBe("no_comparable_range");
    const inverted = examFigures(invertedRow, "act");
    expect(scoreFigureStatus(inverted, "act").kind).toBe("inverted");
    expect(formatPublishedRange(inverted, "act")).toBe("Range unavailable");
    expect(rangeUnavailable(inverted, "act")).toBe(true);

    const offScale = { p25: 30, p50: 34, p75: 38, submitRate: 0.5 };
    expect(scoreFigureStatus(offScale, "act").kind).toBe("off_scale");
    expect(formatPublishedRange(offScale, "act")).toBe("Range unavailable");
    expect(compactRangeNote(offScale, "act")?.text).toBe("Check original");
    expect(scoreFigureNote(offScale, "act")).toContain("1–36 scale");
    expect(scoreFigureNote(offScale, "act")).not.toContain("38");
    const satOffScale = { p25: 1450, p50: 1550, p75: 1650, submitRate: 0.5 };
    expect(formatPublishedRange(satOffScale, "sat")).toBe("Range unavailable");

    expect(scoreFigureStatus({ p25: 26, p50: 29, p75: 32, submitRate: 0.4 }, "act").kind).toBe("ok");
    expect(scoreFigureNote({ p25: 26, p50: 29, p75: 32, submitRate: 0.4 }, "act")).toBeNull();
  });
});
