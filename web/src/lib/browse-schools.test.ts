import { describe, expect, it } from "vitest";
import {
  buildFallbackBrowserRow,
  classifyTestPolicyFromCdsFields,
  hasNoReportedTestScores,
  parseSchoolsParam,
  readSchoolsFromSearch,
  rowMatchesFilters,
  sortBrowserRows,
} from "./browse-schools";
import type { BrowserRow } from "./browser-search";

describe("parseSchoolsParam & readSchoolsFromSearch", () => {
  it("parses comma-separated slugs in order, deduplicates, and rejects invalid slugs", () => {
    expect(
      parseSchoolsParam(" Xavier-University, butler-university, xavier-university, ../bad, , emory "),
    ).toEqual(["xavier-university", "butler-university", "emory"]);
  });

  it("caps at 25 unique slugs", () => {
    const raw = Array.from({ length: 30 }, (_, i) => `school-${i + 1}`).join(",");
    expect(parseSchoolsParam(raw)).toHaveLength(25);
  });

  it("reads repeated or comma-separated ?schools= params via URLSearchParams", () => {
    expect(readSchoolsFromSearch("?schools=xavier-university,butler-university&foo=1")).toEqual([
      "xavier-university",
      "butler-university",
    ]);
    expect(readSchoolsFromSearch("?schools=lehigh&schools=bucknell,wake-forest")).toEqual([
      "lehigh",
      "bucknell",
      "wake-forest",
    ]);
  });
});

describe("buildFallbackBrowserRow", () => {
  it("hydrates a stale 2023-24 school from IPEDS facts + Scorecard + archived CDS manifest", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "xavier-university",
      directory: {
        ipeds_id: "206622",
        school_id: "xavier-university",
        school_name: "Xavier University",
        undergraduate_enrollment: 4207,
      },
      latestDoc: {
        document_id: "doc-1",
        school_id: "xavier-university",
        school_name: "Xavier University",
        ipeds_id: "206622",
        canonical_year: "2023-24",
        source_format: "pdf_flat",
        source_storage_path: "xavier-university/2023-24/cds.pdf",
        data_quality_flag: null,
        removed_at: null,
      },
      facts: [
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "pell_grant_rate", value_numeric: 1, data_year: 2020 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "applicants_total", value_numeric: 14631, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "admissions_total", value_numeric: 12642, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "enrolled_total", value_numeric: 927, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "act_composite_p25", value_numeric: 22, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "act_composite_p75", value_numeric: 29, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "act_submit_rate", value_numeric: 28, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "sat_ebrw_p25", value_numeric: 553, data_year: 2024 },
        { school_id: "xavier-university", ipeds_id: "206622", school_name: "Xavier University", field_key: "sat_ebrw_p75", value_numeric: 660, data_year: 2024 },
      ],
      scorecard: {
        ipeds_id: "206622",
        school_name: "Xavier University",
        scorecard_data_year: "2022-23",
        enrollment: 4207,
        avg_net_price: 32997,
        pell_grant_rate: 0.1627,
        retention_rate_ft: 0.7747,
      },
    });

    expect(row).not.toBeNull();
    expect(row?.school_name).toBe("Xavier University");
    expect(row?.canonical_year).toBe("IPEDS 2024");
    expect(row?.sub_institutional).toContain("Latest CDS 2023-24");
    expect(row?.federal_source_mode).toBe("ipeds_baseline_only");
    expect(row?.acceptance_rate).toBeCloseTo(12642 / 14631, 4);
    expect(row?.yield_rate).toBeCloseTo(927 / 12642, 4);
    expect(row?.avg_net_price).toBe(32997);
    expect(row?.scorecard_data_year).toBe("2022-23");
    expect(row?.act_composite_p25).toBe(22);
    expect(row?.act_composite_p75).toBe(29);
    expect(row?.act_submit_rate).toBeCloseTo(0.28, 4);
    // Does not fabricate composite SAT percentiles from EBRW + Math
    expect(row?.sat_composite_p25).toBeNull();
    expect(row?.sat_ebrw_p25).toBe(553);
  });

  const fact = (field_key: string, value_numeric: number, data_year: number | null) => ({
    school_id: "mixed-college",
    ipeds_id: "999999",
    school_name: "Mixed College",
    field_key,
    value_numeric,
    data_year,
  });

  it("ignores invalid percentages and uses only the intact yield pair", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [fact("admissions_total", 500, 2023), fact("enrolled_total", 100, 2023),
        fact("applicants_total", 900, 2024), fact("act_submit_rate", -1, 2021),
        fact("admit_rate_total", 101, null)],
    });
    expect(row?.canonical_year).toBe("IPEDS 2023");
    expect(row?.acceptance_rate).toBeNull();
    expect(row?.yield_rate).toBe(0.2);
    expect(row?.act_submit_rate).toBeNull();
  });

  it("never divides counts from different IPEDS years into a rate", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [
        fact("applicants_total", 10000, 2024),
        fact("admissions_total", 5000, 2023),
        fact("enrolled_total", 1000, 2024),
        fact("admit_rate_total", 48, 2023),
        fact("yield_rate_total", 21, 2023),
      ],
    });
    expect(row?.admitted).toBeNull();
    // 5000 / 10000 would mix 2023 admits with 2024 applicants.
    expect(row?.acceptance_rate).toBeCloseTo(0.48, 4);
    expect(row?.yield_rate).toBeCloseTo(0.21, 4);
    expect(row?.canonical_year).toBe("IPEDS 2023–2024");
  });

  it("derives rates from the latest year where both counts were filed", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [
        fact("applicants_total", 12000, 2024),
        fact("applicants_total", 10000, 2023),
        fact("admissions_total", 5000, 2023),
        fact("enrolled_total", 1000, 2023),
      ],
    });
    expect(row?.applied).toBe(10000);
    expect(row?.admitted).toBe(5000);
    expect(row?.enrolled_first_year).toBe(1000);
    expect(row?.acceptance_rate).toBeCloseTo(0.5, 4);
    expect(row?.yield_rate).toBeCloseTo(0.2, 4);
    expect(row?.canonical_year).toBe("IPEDS 2023");
  });

  it("keeps a published rate when same-year counts are missing", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [fact("admit_rate_total", 35, 2024), fact("applicants_total", 9000, 2024)],
    });
    expect(row?.acceptance_rate).toBeCloseTo(0.35, 4);
    expect(row?.yield_rate).toBeNull();
    expect(row?.canonical_year).toBe("IPEDS 2024");
  });

  it("reads one IPEDS percentage point as 1% even in a mixed-year row", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [fact("act_submit_rate", 1, 2024), fact("yield_rate_total", 1, null)],
    });
    expect(row?.act_submit_rate).toBe(0.01);
    expect(row?.yield_rate).toBe(0.01);
    expect(row?.canonical_year).toBe("IPEDS 2024 (some years not stated)");
  });

  it("does not pair undated counts and says the year is not stated", () => {
    const row = buildFallbackBrowserRow({
      schoolId: "mixed-college",
      facts: [
        fact("applicants_total", 10000, null),
        fact("admissions_total", 5000, null),
        fact("enrolled_total", 1000, null),
      ],
    });
    expect(row?.acceptance_rate).toBeNull();
    expect(row?.yield_rate).toBeNull();
    expect(row?.applied).toBe(10000);
    expect(row?.canonical_year).toBe("IPEDS (year not stated)");
  });

  it("returns null when no backing records exist", () => {
    expect(buildFallbackBrowserRow({ schoolId: "nonexistent-college" })).toBeNull();
  });
});

describe("sortBrowserRows & rowMatchesFilters", () => {
  const mkRow = (overrides: Partial<BrowserRow>): BrowserRow => ({
    document_id: overrides.school_id ?? "id",
    school_id: overrides.school_id ?? "a",
    school_name: overrides.school_name ?? "A",
    sub_institutional: null,
    canonical_year: "2025-26",
    applied: 1000,
    admitted: 500,
    enrolled_first_year: 150,
    acceptance_rate: 0.5,
    yield_rate: 0.3,
    undergrad_enrollment_scorecard: 4000,
    retention_rate: 0.85,
    avg_net_price: 25000,
    pell_rate: 0.2,
    sat_submit_rate: 0.4,
    act_submit_rate: 0.2,
    sat_composite_p25: 1200,
    sat_composite_p50: 1300,
    sat_composite_p75: 1400,
    sat_ebrw_p25: 600,
    sat_ebrw_p50: 650,
    sat_ebrw_p75: 700,
    sat_math_p25: 600,
    sat_math_p50: 650,
    sat_math_p75: 700,
    act_composite_p25: 25,
    act_composite_p50: 27,
    act_composite_p75: 29,
    source_format: "pdf_flat",
    data_quality_flag: null,
    archive_url: "https://example.edu/cds.pdf",
    federal_baseline_available: true,
    federal_source_mode: "cds_plus_ipeds_baseline",
    ...overrides,
  });

  it("preserves URL order when sort is null and sorts immutably when sort is provided", () => {
    const rows = [
      mkRow({ school_id: "b", school_name: "Beta", acceptance_rate: 0.2 }),
      mkRow({ school_id: "a", school_name: "Alpha", acceptance_rate: 0.6 }),
    ];
    const urlOrdered = sortBrowserRows(rows, null, ["a", "b"]);
    expect(urlOrdered.map((r) => r.school_id)).toEqual(["a", "b"]);
    // Original array untouched
    expect(rows.map((r) => r.school_id)).toEqual(["b", "a"]);

    const byAccept = sortBrowserRows(rows, { field: "acceptance_rate", direction: "asc" });
    expect(byAccept.map((r) => r.school_id)).toEqual(["b", "a"]);
  });

  it("evaluates numeric filters accurately", () => {
    const row = mkRow({ undergrad_enrollment_scorecard: 4000, acceptance_rate: 0.5 });
    expect(
      rowMatchesFilters(row, [
        { field: "undergrad_enrollment_scorecard", op: ">=", value: 3000 },
        { field: "acceptance_rate", op: "<=", value: 0.6 },
      ]),
    ).toBe(true);
    expect(
      rowMatchesFilters(row, [{ field: "acceptance_rate", op: "<=", value: 0.2 }]),
    ).toBe(false);
  });
});

describe("classifyTestPolicyFromCdsFields & hasNoReportedTestScores", () => {
  it("classifies C.704 Not Considered and C.802 Not Used / Not considered as test_blind", () => {
    expect(
      classifyTestPolicyFromCdsFields("doc-25", [
        {
          document_id: "doc-25",
          school_id: "ucla",
          canonical_year: "2025-26",
          year_start: 2025,
          field_id: "C.704",
          value_text: "Not Considered",
        },
      ]),
    ).toEqual({
      policy: "test_blind",
      source: { field: "C.704", year: "2025-26", value: "Not Considered" },
    });

    // Falls back to prior year only when current doc lacks policy fields
    expect(
      classifyTestPolicyFromCdsFields("doc-25", [
        {
          document_id: "doc-24",
          school_id: "uc-berkeley",
          canonical_year: "2024-25",
          year_start: 2024,
          field_id: "C.802",
          value_text: "Not considered for admission, even if submitted",
        },
      ]),
    ).toEqual({
      policy: "test_blind",
      source: {
        field: "C.802",
        year: "2024-25",
        value: "Not considered for admission, even if submitted",
      },
    });
  });

  it("does not misclassify test-optional schools as test_blind", () => {
    expect(
      classifyTestPolicyFromCdsFields("doc-25", [
        {
          document_id: "doc-25",
          school_id: "william-and-mary",
          canonical_year: "2025-26",
          year_start: 2025,
          field_id: "C.802",
          value_text: "Not required for admission, but considered if submitted",
        },
      ]),
    ).toBeNull();

    // Current doc says Considered -> do not fall back to older test_blind year
    expect(
      classifyTestPolicyFromCdsFields("doc-25", [
        {
          document_id: "doc-25",
          school_id: "caltech",
          canonical_year: "2025-26",
          year_start: 2025,
          field_id: "C.704",
          value_text: "Very Important",
        },
        {
          document_id: "doc-24",
          school_id: "caltech",
          canonical_year: "2024-25",
          year_start: 2024,
          field_id: "C.704",
          value_text: "Not Considered",
        },
      ]),
    ).toBeNull();
  });

  it("detects blank test rows accurately", () => {
    const blankRow = {
      sat_composite_p25: null,
      sat_composite_p75: null,
      sat_ebrw_p25: null,
      sat_math_p25: null,
      act_composite_p25: null,
      sat_submit_rate: null,
      act_submit_rate: null,
    } as BrowserRow;
    expect(hasNoReportedTestScores(blankRow)).toBe(true);
    expect(hasNoReportedTestScores({ ...blankRow, sat_ebrw_p25: 700 })).toBe(false);
  });
});
