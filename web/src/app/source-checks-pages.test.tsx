import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// #708: the year page and /acceptance-rate apply the school-file checks of
// tools/trends/verified_values.jsonl to the C1 counts they show.

const mocks = vi.hoisted(() => ({
  fetchSchoolDocuments: vi.fn(),
  fetchDocumentsBySchoolAndYear: vi.fn(),
  fetchExtract: vi.fn(),
  fetchSourceSha256: vi.fn(),
  fetchSchoolYearFacts: vi.fn(),
  fetchSchoolFederalFacts: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async (id: string) => id),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchDocumentsBySchoolAndYear: mocks.fetchDocumentsBySchoolAndYear,
  fetchSchoolDocuments: mocks.fetchSchoolDocuments,
  fetchSchoolYearFacts: mocks.fetchSchoolYearFacts,
  fetchSchoolYearFactsUnchecked: mocks.fetchSchoolYearFacts,
  fetchSchoolFederalFacts: mocks.fetchSchoolFederalFacts,
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyByDocumentId: vi.fn(async () => null),
  fetchExtract: mocks.fetchExtract,
  fetchSourceSha256: mocks.fetchSourceSha256,
}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(public element: unknown) {}
  },
}));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import checks from "@/data/source-checks.json";
import { fetchAcceptanceHistory, gatedYearFacts } from "@/lib/acceptance-history-data";
import { decideSourceChecks } from "@/lib/source-checks";
import { buildSchoolTrendRows, type Verification } from "@/lib/trend-gates";
import AcceptanceRatePage from "./schools/[school_id]/acceptance-rate/page";
import SocialImage from "./schools/[school_id]/[year]/opengraph-image";
import SchoolYearPage from "./schools/[school_id]/[year]/page";

type Counts = [applied: number, admitted: number, enrolled: number];

/** One school's reports; the first year's document carries the check. */
function serve(schoolId: string, documentId: string, checkedYear: string, stored: Counts) {
  const check = checks.find((c) => c.document_id === documentId && c.verdict !== "file_matches_stored")!;
  const docs = [checkedYear, "2023-24", "2024-25"].map((year, i) => ({
    document_id: i === 0 ? documentId : `${schoolId}-${year}`,
    school_id: schoolId,
    school_name: schoolId,
    canonical_year: year,
    cds_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: `${schoolId}/${year}/file.pdf`,
    source_format: "pdf_flat",
    discovered_at: "2026-10-01T00:00:00Z",
  }));
  mocks.fetchSchoolDocuments.mockResolvedValue(docs);
  mocks.fetchDocumentsBySchoolAndYear.mockImplementation(async (_id: string, year: string) =>
    docs.filter((doc) => doc.canonical_year === year),
  );
  mocks.fetchSourceSha256.mockResolvedValue(check.source_sha256);
  mocks.fetchExtract.mockImplementation(async (id: string) => {
    const [applied, admitted, enrolled] = id === documentId ? stored : [9000, 3000, 900];
    return {
      canonical: {
        producer: "tier4_docling",
        producer_version: check.extraction_version.replace("tier4_docling-", ""),
        notes: { schema_version: "2023-24", markdown: "| x |" },
      },
      fallback: null,
      mergedValues: {
        // The social image numbers its fields by CDS year, not by schema.
        "C.101": { value: String(applied) },
        "C.104": { value: String(admitted) },
        "C.117": { value: String(applied) },
        "C.118": { value: String(admitted) },
        "C.119": { value: String(enrolled) },
      },
    };
  });
  return docs;
}

const GT = "801630fb-20ff-4446-9b66-278079850c63";
const IU_2019 = "899b937d-1476-4e16-b5bf-09b37396f55a";
const WEBER = "c47b5c2d-6c1f-4898-adf4-d2a4f96b8aea";
const SMC = "0206234c-27da-4494-a369-54131de594e1";
const georgiaTech = () => serve("georgia-tech", GT, "2022-23", [50610, 8672, 2122]);
const indiana = () => serve("indiana-bloomington", IU_2019, "2019-20", [15050, 12150, 4295]);

function find(node: ReactNode, name: string): ReactElement | null {
  if (Array.isArray(node)) return node.map((child) => find(child, name)).find(Boolean) ?? null;
  if (!isValidElement(node)) return null;
  if (typeof node.type === "function" && node.type.name === name) return node;
  return find((node.props as { children?: ReactNode }).children, name);
}

/** The counts and notes of the year page's document section. */
async function yearPage(schoolId: string, year: string) {
  const page = await SchoolYearPage({ params: Promise.resolve({ school_id: schoolId, year }) });
  const variant = find(page, "DocumentVariant")!;
  const section = await (variant.type as (props: unknown) => Promise<ReactNode>)(variant.props);
  const stats = find(section, "KeyStats")!;
  return {
    c1: (stats.props as { c1: unknown }).c1,
    priorFacts: (stats.props as { priorFacts: unknown }).priorFacts,
    headline: renderToStaticMarkup(stats),
    lead: renderToStaticMarkup(find(page, "SchoolAnswerLead") ?? <></>),
  };
}

async function acceptancePage(schoolId: string): Promise<string> {
  return renderToStaticMarkup(await AcceptanceRatePage({ params: Promise.resolve({ school_id: schoolId }) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchSchoolYearFacts.mockResolvedValue([]);
  mocks.fetchSchoolFederalFacts.mockResolvedValue([]);
});

describe("source checks on the year and acceptance-rate pages", () => {
  it("carries the checks of verified_values.jsonl and no others", () => {
    const recorded = readFileSync(resolve(__dirname, "../../../tools/trends/verified_values.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(checks).toEqual(recorded);
  });

  it("withholds Georgia Tech 2022's enrolled count, never 2,122, and serves no printed value", async () => {
    const docs = georgiaTech();
    const year = await yearPage("georgia-tech", "2022-23");
    expect(year.c1).toEqual({ applied: 50610, admitted: 8672, enrolled: null });

    const hub = await gatedYearFacts(
      { document_id: GT, canonical_year: "2022-23" } as never,
      docs as never,
      { schoolId: "georgia-tech", ipedsId: null, federalFacts: [] },
    );
    expect(hub?.enrolledFirstYear).toBeNull();

    const html = (await acceptancePage("georgia-tech")) + year.headline;
    expect(html).toContain("50,610");
    expect(html).not.toContain("2,122");
    expect(html).not.toContain("3,647");
  });

  it("withholds a count whose file prints no total, on both pages", async () => {
    indiana();
    const year = await yearPage("indiana-bloomington", "2019-20");
    expect(year.c1).toEqual({ applied: null, admitted: null, enrolled: null });

    const { history } = await fetchAcceptanceHistory("indiana-bloomington");
    expect(history.years.map((row) => row.year)).toEqual(["2024-25", "2023-24"]);
    expect(history.excluded.map((row) => row.year)).toContain("2019-20");
    const card = renderToStaticMarkup(
      ((await SocialImage({ params: Promise.resolve({ school_id: "indiana-bloomington", year: "2019-20" }) })) as unknown as { element: ReactElement }).element,
    );
    expect(card).toContain("indiana-bloomington");
    expect(card).not.toContain("15,050");
    expect(card).not.toContain("Acceptance Rate");
  });

  it("holds on the current extract, whatever an old projection still says", async () => {
    // The extract has moved on; the browser row still has the figures that were checked.
    serve("weber-state-university", WEBER, "2022-23", [9400, 9400, 3560]);
    const old = { document_id: WEBER, canonical_year: "2025-26", yearStart: 2025, applied: 9371, admitted: 9371, enrolledFirstYear: 3554 };
    const docs = [{ document_id: WEBER, extraction_status: "extracted" }];
    mocks.fetchSourceSha256.mockResolvedValue(checks.find((c) => c.document_id === WEBER)!.source_sha256);
    const hub = await gatedYearFacts(old as never, docs as never, { schoolId: "weber-state-university", ipedsId: null, federalFacts: [] });
    expect([hub?.applied, hub?.admitted, hub?.enrolledFirstYear]).toEqual([null, null, null]);
  });

  it("releases and holds the same counts in the trend table and on the pages", async () => {
    // Saint Mary's 2024: applicants found wrong, admitted and enrolled match the file,
    // and IPEDS disagrees with all of them.
    const docs = serve("saint-marys-college-of-california", SMC, "2024-25", [4309, 3816, 424]).slice(0, 1);
    mocks.fetchSchoolDocuments.mockResolvedValue(docs);
    mocks.fetchDocumentsBySchoolAndYear.mockResolvedValue(docs);
    const federal = [
      ["applicants_total", 5175],
      ["admissions_total", 4500],
      ["enrolled_total", 424],
    ].map(([field_key, value_numeric]) => ({ ipeds_id: "1", field_key, value_numeric, value_label: null, data_year: 2024 }));
    mocks.fetchSchoolFederalFacts.mockResolvedValue(federal);

    const hub = await gatedYearFacts(
      { document_id: SMC, canonical_year: "2024-25", yearStart: 2024, ipeds_id: "1", applied: 4309, admitted: 3816, enrolledFirstYear: 424 } as never,
      docs as never,
      { schoolId: "saint-marys-college-of-california", ipedsId: "1", federalFacts: federal as never },
    );
    expect([hub?.applied, hub?.admitted, hub?.enrolledFirstYear]).toEqual([null, 3816, 424]);

    const year = await yearPage("saint-marys-college-of-california", "2024-25");
    expect(year.c1).toEqual({ applied: null, admitted: 3816, enrolled: 424 });
    expect(year.headline).not.toMatch(/88\.[56]%/);

    const extract = await mocks.fetchExtract(SMC);
    const build = buildSchoolTrendRows({
      schoolId: "saint-marys-college-of-california",
      documents: docs as never,
      extracts: new Map([[SMC, {
        values: extract.mergedValues,
        schemaVersion: "2023-24",
        producer: extract.canonical.producer,
        producerVersion: extract.canonical.producer_version,
        markdown: "| x |",
      }]]),
      browserByDocument: new Map(),
      federalFacts: [],
      ipedsHistory: federal.map((fact) => ({ ...fact, release_type: "final", quality_flag: null, collection_year: "2024-25", created_at: "2026-01-01" })) as never,
      scorecard: null,
      verifications: checks.filter((c) => c.document_id === SMC) as Verification[],
      sourceSha256: new Map([[SMC, checks.find((c) => c.document_id === SMC)!.source_sha256]]),
    });
    const cds = Object.fromEntries(
      build.rows.filter((row) => row.source === "cds").map((row) => [row.metric_key, row.gate_status === "passed" ? Number(row.value_numeric) : null]),
    );
    expect(cds).toMatchObject({ applicants: null, admitted: 3816, enrolled: 424, admit_rate: null });
  });

  it("leaves the gate's decision alone when a matching check is stale", async () => {
    const positive = checks.filter((c) => c.document_id === SMC && c.verdict === "file_matches_stored");
    const { decided } = decideSourceChecks(positive, { documentId: SMC, canonicalYear: "2024-25", extract: null, sha256: "changed" });
    expect(decided.size).toBe(0);
  });

  it("gates the prior year before the headline deltas and the year-over-year sentence", async () => {
    const docs = georgiaTech();
    const row = (year: string, applied: number, admitted: number) => ({
      document_id: docs.find((d) => d.canonical_year === year)!.document_id,
      canonical_year: year,
      yearStart: Number(year.slice(0, 4)),
      applied,
      admitted,
      enrolledFirstYear: 2122,
    });
    mocks.fetchSchoolYearFacts.mockResolvedValue([row("2023-24", 9000, 3000), row("2022-23", 50610, 8672)]);
    const year = await yearPage("georgia-tech", "2023-24");
    expect(year.priorFacts).toMatchObject({ applied: 50610, enrolledFirstYear: null });
  });
});
