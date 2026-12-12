import { describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";

// The year page reads the coverage row only to name the state in the net price
// panel, and prints no stored Scorecard year beside the figure.

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => "example-college"),
  fetchInstitutionCoverage: vi.fn(async () => {
    throw new Error("Failed to fetch institution coverage: canceling statement due to statement timeout");
  }),
  fetchDocumentsBySchoolAndYear: vi.fn(async () => [
    {
      document_id: "doc-2024",
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: "100001",
      canonical_year: "2024-25",
      cds_year: "2024-25",
      extraction_status: "pending",
      sub_institutional: null,
      source_storage_path: null,
      source_format: "pdf_native",
      discovered_at: "2026-10-01T00:00:00Z",
    },
  ]),
  fetchSchoolDocuments: vi.fn(async () => []),
  fetchSchoolYearFacts: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => [{ field_key: "control", value_label: "Public" }]),
  fetchScorecardByIpedsId: vi.fn(async () => ({ scorecard_data_year: "1999-00", avg_net_price: 21_500 })),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyByDocumentId: vi.fn(async () => null),
  fetchExtract: vi.fn(async () => ({ canonical: null, mergedValues: {} })),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => false),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: unknown) => facts),
}));

vi.mock("next/navigation", () => ({
  permanentRedirect: vi.fn(),
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import SchoolYearPage from "./schools/[school_id]/[year]/page";
import { netPriceLong } from "@/lib/net-price-copy";
import { fetchScorecardByIpedsId } from "@/lib/queries";

describe("year page net price when the coverage read fails", () => {
  it("renders, logs the school, says in-state students and prints no Scorecard year", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const page = await SchoolYearPage({
      params: Promise.resolve({ school_id: "example-college", year: "2024-25" }),
    });
    const stream = await renderToReadableStream(page);
    await stream.allReady;
    const html = (await new Response(stream).text()).replaceAll("&#x27;", "'");

    expect(warn).toHaveBeenCalledWith(expect.stringContaining("example-college"), expect.any(Error));
    const panel = html.match(/<details class="cd-npd">.*?<\/details>/)![0];
    expect(panel).toContain(netPriceLong("public"));
    expect(panel).toContain("in-state students");
    // The outcomes block: from its vintage note to the end of the disclosure and figure.
    const block = html.slice(html.indexOf("Federal data from"), html.indexOf("$21,500") + 200);
    expect(block).toContain("College Scorecard");
    expect(block).not.toContain("1999");
    warn.mockRestore();
  });
});

describe("year page, a school the current Scorecard release dropped (PRD 050)", () => {
  it("says so beside the federal outcomes", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(fetchScorecardByIpedsId).mockResolvedValueOnce({
      avg_net_price: 21_500,
      release_id: "2026-03-23",
      is_current_release: false,
      current_release_id: "2026-06-10",
    } as never);
    const page = await SchoolYearPage({ params: Promise.resolve({ school_id: "example-college", year: "2024-25" }) });
    const stream = await renderToReadableStream(page);
    await stream.allReady;
    const html = await new Response(stream).text();
    expect(html).toContain("From the March 2026 Scorecard release; the June 2026 release no longer includes this school.");
    vi.restoreAllMocks();
  });
});
