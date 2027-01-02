import { describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server";

// An invented filing: the year page and its downloads read a two-column C9
// table by its printed headings, and a three-column one as stored.

const extracts = vi.hoisted(() => {
  const extract = (stored: Record<string, string>, markdown: string) => {
    const values = Object.fromEntries(Object.entries(stored).map(([id, value]) => [id, { value }]));
    return {
      canonical: { id: "a", producer: "tier4_docling", notes: { values, markdown } },
      fallback: null,
      mergedValues: values,
    };
  };
  return {
    "2019-20": extract(
      { "C.905": "1110", "C.906": "1330" },
      "| | 25th Percentile | 75th Percentile |\n|---|---|---|\n| SAT Composite | 1110 | 1330 |\n",
    ),
    "2022-23": extract(
      { "C.905": "1110", "C.906": "1330" },
      "| | 25th Percentile | 50th Percentile | 75th Percentile |\n|---|---|---|---|\n| SAT Composite | 1110 | 1330 | |\n",
    ),
  } as Record<string, unknown>;
});

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => "example-college"),
  fetchDocumentsBySchoolAndYear: vi.fn(async (_: string, year: string) => [
    {
      document_id: year,
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: "100001",
      canonical_year: year,
      cds_year: year,
      extraction_status: "extracted",
      sub_institutional: null,
      source_storage_path: null,
      source_format: "pdf_flat",
    },
  ]),
  fetchSchoolDocuments: vi.fn(async () => []),
  fetchSchoolYearFacts: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyByDocumentId: vi.fn(async () => null),
  fetchExtract: vi.fn(async (id: string) => extracts[id]),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => false),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: unknown) => facts),
  checkDocument: vi.fn(async () => null),
  withheldCells: vi.fn(() => undefined),
}));

vi.mock("next/navigation", () => ({
  permanentRedirect: vi.fn(),
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(),
}));

import SchoolYearPage from "./schools/[school_id]/[year]/page";
import { fetchSpreadsheetInput } from "@/lib/spreadsheet-source";

async function satRow(year: string) {
  const page = await SchoolYearPage({ params: Promise.resolve({ school_id: "example-college", year }) });
  const stream = await renderToReadableStream(page);
  await stream.allReady;
  const html = await new Response(stream).text();
  const row = html.match(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*SAT composite[\s\S]*?<\/tr>/)![0];
  return [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((cell) => cell[1].replace(/<[^>]+>/g, "").trim());
}
const download = async (year: string) => {
  const { values } = (await fetchSpreadsheetInput("example-college", year))!.documents[0];
  return ["C.905", "C.906", "C.907"].map((id) => values[id]?.value ?? null);
};

describe("year page test-score percentiles", () => {
  it("puts a two-column 75th percentile under 75th, on the page and in downloads", async () => {
    expect((await satRow("2019-20")).slice(-3)).toEqual(["1110", "Not reported", "1330"]);
    expect(await download("2019-20")).toEqual(["1110", null, "1330"]);
  });

  it("keeps the median of a three-column form whose 75th is blank", async () => {
    expect((await satRow("2022-23")).slice(-3)).toEqual(["1110", "1330", "Not reported"]);
    expect(await download("2022-23")).toEqual(["1110", "1330", null]);
  });
});
