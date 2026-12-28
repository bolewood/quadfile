import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { series } from "@/lib/__fixtures__/trend-row-fixtures";

// PRD 041 Amendment A: the "Keep in mind" notes come from the same
// school_insights read as the paragraph. This renders the hub over the real
// insight loader and counts the requests.

const db = vi.hoisted(() => ({ tables: [] as string[] }));

vi.mock("@/lib/supabase", () => ({
  STORAGE_BASE_URL: "https://example.test/storage",
  supabase: {
    from: (table: string) => {
      db.tables.push(table);
      const query = {
        select: () => query,
        eq: () => query,
        limit: () => query,
        maybeSingle: async () => ({
          data: {
            school_id: "example-college",
            paragraph_text: "Example College had 3% SAT submission in fall 2025.",
            tagged_text: "Example College had 3%{sat_submit} SAT submission in fall 2025.",
            source_summary: "Based on CDS 2025–26",
            updated_with_cds_year: "2025-26",
            published_at: "2026-12-04T00:00:00Z",
            public_visible: true,
          },
          error: null,
          status: 200,
        }),
      };
      return query;
    },
  },
}));

vi.mock("@/lib/finance-preview", () => ({ financePreview: () => null }));
vi.mock("@/lib/finance-pilot", () => ({ financePilot: () => null }));
vi.mock("@/lib/queries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/queries")>();
  const none = async () => null;
  const empty = async () => [];
  return {
    ...actual,
    fetchCanonicalSchoolId: async () => "example-college",
    fetchSchoolDocuments: async () => [
      { document_id: "doc", school_id: "example-college", school_name: "Example College", canonical_year: "2025-26", extraction_status: "pending" },
    ],
    fetchScorecardByIpedsId: none,
    fetchInstitutionCoverage: none,
    fetchBrowserRowBySchoolId: none,
    fetchAvgGpaBySchoolId: none,
    fetchAdmissionStrategyBySchoolId: none,
    fetchMeritProfileBySchoolId: none,
    fetchChangeEventsBySchoolId: empty,
    fetchSchoolFederalFacts: empty,
    fetchFsaNonpaymentBySchoolId: none,
    fetchSchoolBrandColors: none,
    fetchSchoolYearFacts: empty,
    fetchExtract: none,
    fetchSchoolTrendYears: async () => series("enrolled", { 2025: 200 }),
  };
});

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: async () => false,
  fetchEarlyDecisionPageServed: async () => false,
  fetchGpaPageServed: async () => false,
  gatedYearFacts: async (facts: unknown) => facts,
}));
vi.mock("@/lib/scholarships-data", () => ({ fetchScholarshipsBySchoolId: async () => ({ programs: [], names: {} }) }));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolPage from "./schools/[school_id]/page";

describe("school hub insight reads", () => {
  it("renders the paragraph and its cautions from one school_insights request", async () => {
    const html = renderToStaticMarkup(await SchoolPage({ params: Promise.resolve({ school_id: "example-college" }) }));
    expect(html).toContain('data-testid="school-insight"');
    expect(html).toContain('data-caution="small_class"');
    expect(html).not.toContain("{sat_submit}");
    expect(db.tables.filter((table) => table === "school_insights")).toHaveLength(1);
  });
});
