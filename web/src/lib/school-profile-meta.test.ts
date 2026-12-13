import { describe, expect, it, vi } from "vitest";
import {
  earlyDecisionSpotlightData,
  formatLocaleSetting,
  latestOriginalReportAction,
  researcherIdentifiers,
  schoolCharacteristics,
} from "./school-profile-meta";
import { series } from "./__fixtures__/trend-row-fixtures";

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");

describe("schoolCharacteristics & researcherIdentifiers", () => {
  it("foregrounds family-facing characteristics without IPEDS or Carnegie codes", () => {
    const items = schoolCharacteristics({
      location: "Brunswick, ME",
      control: "private",
      federalFacts: [
        { field_key: "control", value_label: "Private not-for-profit", value_numeric: null, data_year: 2024 },
        { field_key: "sector", value_label: "Private not-for-profit, 4-year or above", value_numeric: null, data_year: 2024 },
        { field_key: "undergraduate_enrollment", value_label: null, value_numeric: 1881, data_year: 2024 },
        { field_key: "locale", value_label: "Town: Fringe", value_numeric: null, data_year: 2024 },
      ],
    });
    expect(items).toEqual([
      "Brunswick, ME",
      "Private nonprofit · 4-year",
      "1,881 undergraduates",
      "Town",
    ]);
    expect(items.join(" ")).not.toMatch(/IPEDS|Carnegie/i);
  });

  it("omits undergraduate count for administrative units", () => {
    const items = schoolCharacteristics({
      location: "Lincoln, NE",
      control: "public",
      administrativeUnit: true,
      federalFacts: [
        { field_key: "undergraduate_enrollment", value_label: null, value_numeric: 5000, data_year: 2024 },
      ],
    });
    expect(items).not.toContain("5,000 undergraduates");
  });

  it("keeps IPEDS ID and Carnegie code structured for researcher placement", () => {
    expect(researcherIdentifiers({ ipedsId: "161004", carnegieCode: 21 })).toEqual([
      { label: "IPEDS ID", value: "161004" },
      { label: "Carnegie basic classification", value: "21" },
    ]);
  });

  it("translates IPEDS locale values cleanly", () => {
    expect(formatLocaleSetting("City: Small")).toBe("Small city");
    expect(formatLocaleSetting("Suburb: Large")).toBe("Suburban");
    expect(formatLocaleSetting(null)).toBeNull();
  });
});

describe("latestOriginalReportAction", () => {
  it("picks the latest valid CDS document with accurate year and file type", () => {
    const action = latestOriginalReportAction([
      {
        document_id: "d-old",
        school_id: "bowdoin",
        canonical_year: "2023-24",
        sub_institutional: null,
        data_quality_flag: null,
        extraction_status: "extracted",
        source_format: "pdf_flat",
        source_storage_path: "bowdoin/2023-24.pdf",
        source_url: null,
      },
      {
        document_id: "d-wrong",
        school_id: "bowdoin",
        canonical_year: "2025-26",
        sub_institutional: null,
        data_quality_flag: "wrong_file",
        extraction_status: "extracted",
        source_format: "pdf_fillable",
        source_storage_path: "bowdoin/wrong.pdf",
        source_url: null,
      },
      {
        document_id: "d-valid",
        school_id: "bowdoin",
        canonical_year: "2024-25",
        sub_institutional: null,
        data_quality_flag: null,
        extraction_status: "extracted",
        source_format: "xlsx",
        source_storage_path: "bowdoin/2024-25.xlsx",
        source_url: null,
      },
    ]);
    expect(action).toMatchObject({
      year: "2024-25",
      formatLabel: "XLSX",
      isDirectFile: true,
    });
    expect(action?.href).toContain("bowdoin/2024-25.xlsx");
  });

  it("returns null when there are no valid listed CDS documents", () => {
    expect(latestOriginalReportAction([])).toBeNull();
  });
});

describe("earlyDecisionSpotlightData", () => {
  it("returns verified binding ED rates and share of admits when consistent", () => {
    const rows = [
      ...series("applicants", { 2025: 14_045 }),
      ...series("admitted", { 2025: 957 }),
      ...series("ed_applicants", { 2025: 1_985 }),
      ...series("ed_admitted", { 2025: 296 }),
    ];
    const ed = earlyDecisionSpotlightData({
      rows,
      earlyDecisionHref: "/schools/bowdoin/early-decision",
    });
    expect(ed).toEqual({
      fall: 2025,
      academicYear: "2025–26",
      edRateText: "14.9%",
      edCountsText: "296 of 1,985 early decision applicants",
      edAdmitShareText: "31%",
      edAdmitShareDetail: "296 of 957 total offers",
      overallRateText: "6.8%",
      overallCountsText: "957 of 14,045 total applicants",
      planLabel: "Binding Early Decision",
      earlyDecisionHref: "/schools/bowdoin/early-decision",
      hasEdCaution: false,
    });
  });

  it("returns null when there is no served /early-decision route, ED exceeds 60% EA mixup threshold, or ED applicants exceed total applicants", () => {
    const rows = [
      ...series("applicants", { 2025: 1000 }),
      ...series("admitted", { 2025: 500 }),
      ...series("ed_applicants", { 2025: 400 }),
      ...series("ed_admitted", { 2025: 350 }),
    ];
    expect(earlyDecisionSpotlightData({ rows, earlyDecisionHref: null })).toBeNull();
    expect(earlyDecisionSpotlightData({ rows, earlyDecisionHref: "/schools/x/early-decision" })).toBeNull();

    const impossibleEdApplicants = [
      ...series("applicants", { 2025: 1000 }),
      ...series("admitted", { 2025: 500 }),
      ...series("ed_applicants", { 2025: 1100 }),
      ...series("ed_admitted", { 2025: 200 }),
    ];
    expect(
      earlyDecisionSpotlightData({
        rows: impossibleEdApplicants,
        earlyDecisionHref: "/schools/x/early-decision",
      }),
    ).toBeNull();
  });
});
