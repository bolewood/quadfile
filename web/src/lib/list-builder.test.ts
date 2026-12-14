import { describe, expect, it } from "vitest";
import {
  applyMatchFilters,
  carnegieBucket,
  controlFromScorecard,
  csvValue,
  rankMatchSchools,
  rankedSchoolsCsv,
  regionFromState,
  testPolicySignal,
  type MatchBuilderSchool,
} from "./list-builder";

const baseSchool: MatchBuilderSchool = {
  documentId: "doc",
  schoolId: "base",
  schoolName: "Base College",
  schoolUrl: "/schools/base",
  cdsYear: "2025-26",
  yearStart: 2025,
  archiveUrl: "https://example.com/base.pdf",
  ipedsId: "100001",
  acceptanceRate: 0.4,
  satSubmitRate: 0.6,
  actSubmitRate: 0.4,
  satCompositeP25: 1200,
  satCompositeP50: 1300,
  satCompositeP75: 1400,
  actCompositeP25: 26,
  actCompositeP50: 29,
  actCompositeP75: 32,
  avgHsGpa: null,
  hsGpaSubmitRate: null,
  dataQualityFlag: null,
  state: "IL",
  control: "private_nonprofit",
  region: "midwest",
  carnegieBasic: 21,
  carnegieBucket: "baccalaureate",
  testPolicySignal: "effective_optional",
};

describe("match list helpers", () => {
  it("maps public filter dimensions", () => {
    expect(controlFromScorecard(1)).toBe("public");
    expect(controlFromScorecard(2)).toBe("private_nonprofit");
    expect(regionFromState("CA")).toBe("west");
    expect(carnegieBucket(16)).toBe("doctoral");
    expect(carnegieBucket(21)).toBe("baccalaureate");
    expect(testPolicySignal(0.9, 0.82)).toBe("high_submit");
    expect(testPolicySignal(0.48, 0.2)).toBe("effective_optional");
    expect(testPolicySignal(0.08, null)).toBe("mostly_non_submitters");
  });

  it("filters by control, region, admit band, test signal, current year, and Carnegie", () => {
    const rows = [
      baseSchool,
      {
        ...baseSchool,
        schoolId: "older",
        schoolName: "Older University",
        yearStart: 2024,
        control: "public",
        region: "south",
        acceptanceRate: 0.7,
        carnegieBucket: "doctoral",
        testPolicySignal: "high_submit",
      },
    ] satisfies MatchBuilderSchool[];

    expect(
      applyMatchFilters(rows, {
        control: "private_nonprofit",
        region: "midwest",
        admitRate: "25_50",
        testPolicy: "effective_optional",
        currentOnly: true,
        carnegie: "baccalaureate",
        sort: "fit",
      }).map((school) => school.schoolId),
    ).toEqual(["base"]);
  });

  it("dedupes stale alias rows when the match profile is identical", () => {
    const rows = rankMatchSchools({ act: 33 }, [
      {
        ...baseSchool,
        documentId: "alias-doc",
        schoolId: "georgia-institute-of-technology-main-campus",
        schoolName: "Georgia Institute of Technology",
        schoolUrl: "/schools/georgia-institute-of-technology-main-campus",
        ipedsId: null,
        acceptanceRate: 0.133386,
        satCompositeP25: 1370,
        satCompositeP50: 1460,
        satCompositeP75: 1530,
        actCompositeP25: 31,
        actCompositeP50: 33,
        actCompositeP75: 35,
      },
      {
        ...baseSchool,
        documentId: "canonical-doc",
        schoolId: "georgia-tech",
        schoolName: "Georgia Institute of Technology",
        schoolUrl: "/schools/georgia-tech",
        ipedsId: "139755",
        acceptanceRate: 0.133386,
        satCompositeP25: 1370,
        satCompositeP50: 1460,
        satCompositeP75: 1530,
        actCompositeP25: 31,
        actCompositeP50: 33,
        actCompositeP75: 35,
      },
    ]);

    expect(rows).toHaveLength(1);
    expect(rows[0].schoolId).toBe("georgia-tech");
    expect(rows[0].documentId).toBe("canonical-doc");
  });

  it("keeps same-name schools separate when their IPEDS IDs differ", () => {
    const rows = rankMatchSchools({ sat: 1350 }, [
      { ...baseSchool, schoolId: "same-name-a", schoolName: "Example College", ipedsId: "100001" },
      { ...baseSchool, schoolId: "same-name-b", schoolName: "Example College", ipedsId: "200002" },
    ]);

    expect(rows.map((row) => row.schoolId).sort()).toEqual(["same-name-a", "same-name-b"]);
  });

  it("keeps very selective schools visible when the academic fit is strong", () => {
    const rows = rankMatchSchools({ act: 36 }, [
      {
        ...baseSchool,
        schoolId: "mit",
        schoolName: "Massachusetts Institute of Technology",
        acceptanceRate: 0.04,
        actCompositeP25: 35,
        actCompositeP50: 35,
        actCompositeP75: 36,
      },
      {
        ...baseSchool,
        schoolId: "likely",
        schoolName: "Likely College",
        acceptanceRate: 0.65,
        actCompositeP25: 24,
        actCompositeP50: 27,
        actCompositeP75: 30,
      },
    ]);

    expect(rows.map((row) => row.schoolId)).toEqual(["mit", "likely"]);
    expect(rows[0].result.academicFit).toBe("strong_academic_fit");
    expect(rows[0].result.admissionsOutlook).toBe("high_reach");
    expect(rows[0].result.tier).toBe("unknown");
  });

  it("sorts equal academic fits by selectivity by default", () => {
    const rows = rankMatchSchools({ sat: 1350 }, [
      { ...baseSchool, schoolId: "likely", schoolName: "Likely College", acceptanceRate: 0.65 },
      { ...baseSchool, schoolId: "possible", schoolName: "Possible College", acceptanceRate: 0.2 },
      { ...baseSchool, schoolId: "long", schoolName: "Long Shot College", acceptanceRate: 0.08 },
    ]);

    expect(rows.map((row) => row.schoolId)).toEqual(["long", "possible", "likely"]);
    expect(rows.map((row) => row.result.academicFit)).toEqual(["in_range", "in_range", "in_range"]);
  });

  it("keeps schools with score bands even when admit rate is missing", () => {
    const rows = rankMatchSchools({ act: 36 }, [
      {
        ...baseSchool,
        schoolId: "missing-rate",
        schoolName: "Missing Rate Institute",
        acceptanceRate: null,
        actCompositeP25: 34,
        actCompositeP50: 35,
        actCompositeP75: 36,
      },
    ]);

    expect(rows.map((row) => row.schoolId)).toEqual(["missing-rate"]);
    expect(rows[0].result.tier).toBe("unknown");
    expect(rows[0].result.academicFit).toBe("strong_academic_fit");
    expect(rows[0].result.admissionsOutlook).toBe("unknown");
    expect(rows[0].result.caveats).toContain("no_admit_rate");
  });

  it("puts possible-outlook schools before likely schools within the same academic fit", () => {
    const rows = rankMatchSchools({ sat: 1350 }, [
      { ...baseSchool, schoolId: "likely", schoolName: "Likely College", acceptanceRate: 0.65 },
      { ...baseSchool, schoolId: "strong", schoolName: "Strong Fit College", acceptanceRate: 0.35 },
    ]);

    expect(rows.map((row) => row.schoolId)).toEqual(["strong", "likely"]);
    expect(rows.map((row) => row.result.tier)).toEqual(["strong_fit", "likely"]);
  });

  it("sorts within a tier by admit rate or name", () => {
    const admitSorted = rankMatchSchools(
      { sat: 1350 },
      [
        { ...baseSchool, schoolId: "a", schoolName: "Alpha College", acceptanceRate: 0.3 },
        { ...baseSchool, schoolId: "b", schoolName: "Beta College", acceptanceRate: 0.45 },
      ],
      { ...DEFAULT_FILTERS_FOR_TEST, sort: "admit_rate" },
    );
    const nameSorted = rankMatchSchools(
      { sat: 1350 },
      [
        { ...baseSchool, schoolId: "z", schoolName: "Zeta College", acceptanceRate: 0.35 },
        { ...baseSchool, schoolId: "a", schoolName: "Alpha College", acceptanceRate: 0.35 },
      ],
      { ...DEFAULT_FILTERS_FOR_TEST, sort: "name" },
    );

    expect(admitSorted.map((row) => row.schoolId)).toEqual(["b", "a"]);
    expect(nameSorted.map((row) => row.schoolId)).toEqual(["a", "z"]);
  });

  it("exports counselor-friendly CSV rows", () => {
    const csv = rankedSchoolsCsv(rankMatchSchools({ sat: 1350 }, [baseSchool]));
    expect(csv.split("\n")[0]).toBe(
      "school_name,school_url,academic_fit,admissions_outlook,tier,score_vs_enrolled,admit_rate,cds_year,source_pdf_url",
    );
    expect(csv).toContain(",approx. 63rd,");
    expect(csv).toContain("Base College");
    expect(csv).toContain("in_range");
    expect(csv).toContain("possible");
    expect(csv).toContain("strong_fit");
  });

  it("shows the better test's position when rounded percentiles tie", () => {
    const school = { ...baseSchool, actCompositeP25: 25, actCompositeP50: 28, actCompositeP75: 31 };
    // SAT 1199 rounds to the 25th but sits below the band; ACT 25 is exactly the 25th.
    const [row] = rankMatchSchools({ sat: 1199, act: 25 }, [school]);
    expect(row.result.satPercentile).toBe(25);
    expect(row.result.actPercentile).toBe(25);
    expect(row.bestPosition).toEqual({ kind: "anchor", percentile: 25 });
    expect(rankedSchoolsCsv([row])).toContain(",25th,");
  });

  it("exports Below 25th and an empty cell without a usable band", () => {
    const below = rankedSchoolsCsv(rankMatchSchools({ sat: 1000 }, [baseSchool]));
    expect(below).toContain(",Below 25th,");
    const noBand = rankedSchoolsCsv(
      rankMatchSchools({ sat: 1300 }, [
        { ...baseSchool, satCompositeP25: null, satCompositeP50: null, satCompositeP75: null },
      ]),
    );
    expect(noBand.split("\n")[1].split(",")[5]).toBe("");
  });

  it("exports an anchor label, not an extrapolated percentile, above the 75th", () => {
    const csv = rankedSchoolsCsv(rankMatchSchools({ sat: 1500 }, [baseSchool]));
    expect(csv).toContain(",Above 75th,");
    expect(csv).not.toContain(",95,");
  });

  it("guards CSV string cells against spreadsheet formula injection without altering numbers", () => {
    expect(csvValue("=CMD|'/C calc'!A0")).toBe("'=CMD|'/C calc'!A0");
    expect(csvValue("+1+1")).toBe("'+1+1");
    expect(csvValue("-2+3")).toBe("'-2+3");
    expect(csvValue("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(csvValue("  =1+1")).toBe("'  =1+1");
    expect(csvValue("\t=1+1")).toBe("'\t=1+1");
    expect(csvValue('=HYPERLINK("https://evil.test","click")')).toBe(
      '"\'=HYPERLINK(""https://evil.test"",""click"")"',
    );

    expect(csvValue(-5)).toBe("-5");
    expect(csvValue(-12.5)).toBe("-12.5");
    expect(csvValue(0)).toBe("0");
    expect(csvValue(42)).toBe("42");

    expect(csvValue("Base College")).toBe("Base College");
    expect(csvValue('College, "Main"')).toBe('"College, ""Main"""');
    expect(csvValue(null)).toBe("");
    expect(csvValue(undefined)).toBe("");
  });

  it("neutralizes formula-prefixed school fields when exporting ranked CSV", () => {
    const injectedRows = rankMatchSchools({ sat: 1350 }, [
      { ...baseSchool, schoolId: "inj-eq", schoolName: "=1+1" },
      { ...baseSchool, schoolId: "inj-plus", schoolName: "+SUM(A1:A2)" },
      { ...baseSchool, schoolId: "inj-minus", schoolName: "-2+3" },
      { ...baseSchool, schoolId: "inj-at", schoolName: "@HYPERLINK(\"x\")" },
    ]);
    const csv = rankedSchoolsCsv(injectedRows);
    const lines = csv.split("\n").slice(1);
    expect(lines.some((line) => line.startsWith("'=1+1,"))).toBe(true);
    expect(lines.some((line) => line.startsWith("'+SUM(A1:A2),"))).toBe(true);
    expect(lines.some((line) => line.startsWith("'-2+3,"))).toBe(true);
    expect(lines.some((line) => line.startsWith('"\'@HYPERLINK(""x"")"'))).toBe(true);
  });
});

describe("rankMatchSchoolsByBand & groupByScoreBand (separated signals)", () => {
  const highSatSchool: MatchBuilderSchool = {
    ...baseSchool,
    schoolId: "just-above",
    schoolName: "Just Above College",
    acceptanceRate: 0.45,
    satCompositeP25: 1200,
    satCompositeP50: 1260,
    satCompositeP75: 1320,
    avgHsGpa: 3.95,
  };
  const wellAboveSchool: MatchBuilderSchool = {
    ...baseSchool,
    schoolId: "way-above",
    schoolName: "Way Above College",
    acceptanceRate: 0.35,
    satCompositeP25: 1100,
    satCompositeP50: 1150,
    satCompositeP75: 1200,
    avgHsGpa: 3.4,
  };
  const midSchool: MatchBuilderSchool = {
    ...baseSchool,
    schoolId: "mid-college",
    schoolName: "Middle Range College",
    acceptanceRate: 0.12,
    satCompositeP25: 1360,
    satCompositeP50: 1410,
    satCompositeP75: 1460,
    avgHsGpa: 3.85,
  };

  it("removes legacy strong_academic_fit vs above_range inversion and uses inclusive 25th–75th bounds", async () => {
    const { rankMatchSchoolsByBand, groupByScoreBand } = await import("./list-builder");
    // Student SAT = 1360 -> strictly > p75 for both just-above (1320) & way-above (1200),
    // and exactly p25 for mid-college (inclusive within_middle_50).
    const rows = rankMatchSchoolsByBand(
      { sat: 1360 },
      [highSatSchool, wellAboveSchool, midSchool],
      undefined,
      "admit_rate_desc",
    );
    const groups = groupByScoreBand(rows);
    expect(groups.above_middle_50.map((s) => s.schoolId)).toEqual(["just-above", "way-above"]);
    expect(groups.within_middle_50.map((s) => s.schoolId)).toEqual(["mid-college"]);
    // CSV contract stays valid when passed ScoreBandMatchSchool[].
    expect(rankedSchoolsCsv(rows)).toContain("school_name,school_url,academic_fit,admissions_outlook,tier");
  });

  it("never alters ordering based on entered GPA or incompatible GPA scales", async () => {
    const { rankMatchSchoolsByBand } = await import("./list-builder");
    const noGpa = rankMatchSchoolsByBand({ sat: 1360 }, [midSchool, wellAboveSchool, highSatSchool]).map(
      (s) => s.schoolId,
    );
    const weightedGpa = rankMatchSchoolsByBand(
      { sat: 1360, gpa: 4.85, gpaScale: "weighted" },
      [midSchool, wellAboveSchool, highSatSchool],
    ).map((s) => s.schoolId);
    const lowUnweighted = rankMatchSchoolsByBand(
      { sat: 1360, gpa: 2.9, gpaScale: "unweighted_4" },
      [midSchool, wellAboveSchool, highSatSchool],
    ).map((s) => s.schoolId);
    expect(weightedGpa).toEqual(noGpa);
    expect(lowUnweighted).toEqual(noGpa);
  });
});

const DEFAULT_FILTERS_FOR_TEST = {
  control: "all",
  region: "all",
  admitRate: "all",
  testPolicy: "all",
  currentOnly: false,
  carnegie: "all",
  sort: "fit",
} as const;
