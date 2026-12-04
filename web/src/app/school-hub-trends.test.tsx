import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { fullSchool } from "@/lib/__fixtures__/trend-row-fixtures";
import type { SchoolYearFacts } from "@/lib/school-summary";

// PRD 041: the hub renders the metric band from school_trend_years when the
// table has rows, falls back to its existing inputs when it does not (the
// table not applied yet: fetchSchoolTrendYears returns []), and keeps
// SchoolDocumentsLedger directly under the band.

const mocks = vi.hoisted(() => ({ trendRows: [] as unknown[] }));

const latestFacts: SchoolYearFacts = {
  document_id: "doc-2025",
  school_id: "example-college",
  ipeds_id: "100001",
  canonical_year: "2025-26",
  sub_institutional: null,
  yearStart: 2025,
  dataQualityFlag: null,
  applied: 52_000,
  admitted: 12_480,
  enrolledFirstYear: 3_744,
  acceptanceRate: null,
  satCompositeP25: 1350,
  satCompositeP75: 1520,
  actCompositeP25: 31,
  actCompositeP75: 34,
  edApplicants: null,
  edAdmitted: null,
  waitListOffered: null,
  waitListAccepted: null,
  waitListAdmitted: null,
};

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => "example-college"),
  fetchSchoolDocuments: vi.fn(async () => [
    {
      document_id: "doc-2025",
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: "100001",
      canonical_year: "2025-26",
      extraction_status: "extracted",
      extracted_at: "2026-11-15T10:00:00Z",
      discovered_at: "2026-10-01T00:00:00Z",
      source_modification_date: null,
      sub_institutional: null,
      source_storage_path: null,
    },
  ]),
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchBrowserRowBySchoolId: vi.fn(async () => null),
  fetchAvgGpaBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyBySchoolId: vi.fn(async () => null),
  fetchMeritProfileBySchoolId: vi.fn(async () => null),
  fetchChangeEventsBySchoolId: vi.fn(async () => []),
  // No IPEDS control label: the band still says "Published sticker price", never "in-state".
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchSchoolYearFacts: vi.fn(async () => [latestFacts]),
  fetchExtract: vi.fn(async () => null),
  fetchSchoolTrendYears: vi.fn(async () => mocks.trendRows),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => false),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: SchoolYearFacts | null) => facts),
}));

vi.mock("@/lib/scholarships-data", () => ({
  fetchScholarshipsBySchoolId: vi.fn(async () => ({ programs: [], names: {} })),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolPage from "./schools/[school_id]/page";

async function renderHub(): Promise<string> {
  const element = await SchoolPage({ params: Promise.resolve({ school_id: "example-college" }) });
  return renderToStaticMarkup(element);
}

function jsonLd(html: string): Record<string, unknown>[] {
  const match = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/);
  return JSON.parse(match![1]);
}

function bandHtml(html: string): string {
  const start = html.indexOf('data-testid="metric-band"');
  return html.slice(start, html.indexOf("</section>", start));
}

describe("school hub with PRD 041 band and charts", () => {
  beforeEach(() => {
    mocks.trendRows = [];
  });

  it("falls back to the existing hub inputs when the trend table has no rows", async () => {
    const html = await renderHub();
    const band = bandHtml(html);
    expect(band).toContain("Share of applicants admitted");
    expect(band).toContain("24.0%");
    expect(band).toContain("1350–1520");
    expect(band).not.toContain("band-spark-");
    expect(band).not.toMatch(/\byield\b|draw rate|carnegie/i);
    expect(html).not.toContain('data-testid="trend-charts"');
    // The year page's ribbon is gone from the hub.
    expect(html).not.toContain("ribbon-cell-hub-");
  });

  it("reads the band and charts from trend rows when the table has them", async () => {
    mocks.trendRows = fullSchool();
    const html = await renderHub();
    const band = bandHtml(html);
    expect(band.match(/data-band-key=/g)).toHaveLength(8);
    expect(band).toContain("−7 pts since fall 2022");
    expect(band).toContain("Published sticker price");
    expect(band).toContain("for students receiving need-based aid");
    expect(html).toContain('data-testid="trend-charts"');
    expect(html).not.toMatch(/endowment/i);
  });

  it("keeps the documents ledger between the band and the charts", async () => {
    mocks.trendRows = fullSchool();
    const html = await renderHub();
    const band = html.indexOf('data-testid="metric-band"');
    const bandEnd = html.indexOf("</section>", band);
    const ledger = html.indexOf('class="school-documents-ledger');
    const charts = html.indexOf('data-testid="trend-charts"');
    expect(band).toBeGreaterThan(-1);
    expect(ledger).toBeGreaterThan(bandEnd);
    // Nothing else sits between the band and the ledger.
    expect(html.slice(bandEnd, ledger)).not.toMatch(/<section|<h2/);
    expect(charts).toBeGreaterThan(ledger);
    expect(charts).toBeGreaterThan(html.indexOf("All years:"));
  });

  it("adds dateModified to the DataCatalog node and not to CollegeOrUniversity", async () => {
    const nodes = jsonLd(await renderHub());
    const byType = (type: string) => nodes.find((node) => node["@type"] === type)!;
    expect(byType("DataCatalog").dateModified).toBe("2026-11-15");
    expect(byType("CollegeOrUniversity")).not.toHaveProperty("dateModified");
    expect(nodes.filter((node) => node["@type"] === "Dataset")).toHaveLength(0);
  });
});
