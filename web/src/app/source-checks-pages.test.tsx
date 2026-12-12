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
}));

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async (id: string) => id),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchDocumentsBySchoolAndYear: mocks.fetchDocumentsBySchoolAndYear,
  fetchSchoolDocuments: mocks.fetchSchoolDocuments,
  fetchSchoolYearFacts: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => []),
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
import { applySourceChecks, SOURCE_CORRECTED_NOTE, SOURCE_HELD_NOTE } from "@/lib/source-checks";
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
  const notes: string[] = [];
  const collect = (node: ReactNode): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (!isValidElement(node)) return;
    const props = node.props as { note?: string; children?: ReactNode };
    if (props.note) notes.push(props.note);
    collect(props.children);
  };
  collect(section);
  return { c1: (find(section, "KeyStats")!.props as { c1: unknown }).c1, notes };
}

async function acceptancePage(schoolId: string): Promise<string> {
  return renderToStaticMarkup(await AcceptanceRatePage({ params: Promise.resolve({ school_id: schoolId }) }));
}

beforeEach(() => vi.clearAllMocks());

describe("source checks on the year and acceptance-rate pages", () => {
  it("carries the checks of verified_values.jsonl and no others", () => {
    const recorded = readFileSync(resolve(__dirname, "../../../tools/trends/verified_values.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    expect(checks).toEqual(recorded);
  });

  it("shows Georgia Tech 2022's printed enrolled total in the headline counts, never 2,122", async () => {
    const docs = georgiaTech();
    const year = await yearPage("georgia-tech", "2022-23");
    expect(year.c1).toEqual({ applied: 50610, admitted: 8672, enrolled: 3647 });
    expect(year.notes).toContain(SOURCE_CORRECTED_NOTE);

    const hub = await gatedYearFacts(
      { document_id: GT, canonical_year: "2022-23" } as never,
      docs as never,
      { schoolId: "georgia-tech", ipedsId: null, federalFacts: [] },
    );
    expect(hub?.enrolledFirstYear).toBe(3647);

    const html = await acceptancePage("georgia-tech");
    expect(html).toContain("3,647");
    expect(html).not.toContain("2,122");
    expect(html).toContain("Checked against the school");
  });

  it("withholds a count whose file prints no total, on both pages", async () => {
    indiana();
    const year = await yearPage("indiana-bloomington", "2019-20");
    expect(year.c1).toEqual({ applied: null, admitted: null, enrolled: null });
    expect(year.notes).toContain(SOURCE_HELD_NOTE);

    const { history } = await fetchAcceptanceHistory("indiana-bloomington");
    expect(history.years.map((row) => row.year)).toEqual(["2024-25", "2023-24"]);
    expect(history.excluded).toContainEqual({ year: "2019-20", documentId: IU_2019, reason: SOURCE_HELD_NOTE });

    const card = renderToStaticMarkup(
      ((await SocialImage({ params: Promise.resolve({ school_id: "indiana-bloomington", year: "2019-20" }) })) as unknown as { element: ReactElement }).element,
    );
    expect(card).toContain("indiana-bloomington");
    expect(card).not.toContain("15,050");
    expect(card).not.toContain("Acceptance Rate");
  });

  it.each([
    ["file_matches_stored", 2122, { enrolled: 2122, note: null }],
    ["stored_wrong", 3647, { enrolled: 3647, note: SOURCE_CORRECTED_NOTE }],
  ])("lets a newer matching %s record replace a stale one, in either order", (verdict, fileValue, expected) => {
    const stale = checks.find((c) => c.document_id === GT && c.verdict === "stored_wrong")!;
    const newer = { ...stale, extraction_version: "tier4_docling-9", verdict, file_value: fileValue };
    for (const records of [[stale, newer], [newer, stale]]) {
      const out = applySourceChecks({ applied: null, admitted: null, enrolled: 2122 }, records, {
        stored: { applied: 50610, admitted: 8672, enrolled: 2122 },
        sha256: stale.source_sha256,
        version: "tier4_docling-9",
      });
      expect(out).toEqual({ applied: null, admitted: null, ...expected });
    }
  });

  it("withholds when the file has changed since the check", async () => {
    georgiaTech();
    mocks.fetchSourceSha256.mockResolvedValue("another-file");
    const year = await yearPage("georgia-tech", "2022-23");
    expect(year.c1).toEqual({ applied: 50610, admitted: 8672, enrolled: null });
    expect(year.notes).toContain(SOURCE_HELD_NOTE);
  });
});
