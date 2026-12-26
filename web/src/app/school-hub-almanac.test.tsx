import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { fullSchool } from "@/lib/__fixtures__/trend-row-fixtures";
import { gain, loss, school as financeOf } from "@/lib/__fixtures__/finance-fixture";
import type { Finance } from "@/components/finance-model";
import raw from "@/data/cds-history.json";

// Phase-two hub states with the checked-in approved history. No network.
type Filing = { year: string; pdf: string };
const filings = raw as unknown as Record<string, Record<string, Filing>>;
const mocks = vi.hoisted(() => ({ school: "", docs: [] as unknown[], facts: [] as unknown[], trendRows: [] as unknown[], finance: null as Finance | null }));

vi.mock("@/lib/finance-preview", () => ({ financePreview: vi.fn(() => mocks.finance) }));
vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => mocks.school),
  fetchSchoolDocuments: vi.fn(async () => mocks.docs),
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchBrowserRowBySchoolId: vi.fn(async () => null),
  fetchAvgGpaBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyBySchoolId: vi.fn(async () => null),
  fetchMeritProfileBySchoolId: vi.fn(async () => null),
  fetchChangeEventsBySchoolId: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchSchoolYearFacts: vi.fn(async () => mocks.facts),
  fetchExtract: vi.fn(async () => null),
  fetchSchoolTrendYears: vi.fn(async () => mocks.trendRows),
  fetchSchoolInsight: vi.fn(async () => null),
}));
vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => false),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: unknown) => facts),
}));
vi.mock("@/lib/scholarships-data", () => ({
  fetchScholarshipsBySchoolId: vi.fn(async () => ({ programs: [], names: {} })),
}));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolPage, { generateMetadata } from "./schools/[school_id]/page";

const doc = (school: string, id: string, year: string, pdf: string) => ({
  document_id: id,
  school_id: school,
  school_name: "Example University",
  ipeds_id: "100001",
  canonical_year: year,
  extraction_status: "extracted",
  participation_status: "published",
  data_quality_flag: null,
  removed_at: null,
  sub_institutional: null,
  source_storage_path: `${school}/${year}/${pdf}.pdf`,
  source_url: "https://example.invalid/cds.pdf",
});
async function hub(school: string, applied: number, admitted: number, digest?: string) {
  const current = doc(school, "current", "2025-26", "f".repeat(64));
  mocks.school = school;
  mocks.docs = [
    current,
    ...Object.entries(filings[school] ?? {})
      .filter(([, f]) => f.year !== "2025-26")
      .map(([id, f]) => doc(school, id, f.year, digest ?? f.pdf))
      .sort((a, b) => b.canonical_year.localeCompare(a.canonical_year)),
  ];
  mocks.facts = [
    {
      document_id: "current", school_id: school, ipeds_id: "100001", canonical_year: "2025-26",
      sub_institutional: null, yearStart: 2025, dataQualityFlag: null, applied, admitted,
      enrolledFirstYear: null, acceptanceRate: null, satCompositeP25: null, satCompositeP75: null,
      actCompositeP25: null, actCompositeP75: null, satSubmitRate: null, actSubmitRate: null,
      edApplicants: null, edAdmitted: null, waitListOffered: null, waitListAccepted: null, waitListAdmitted: null,
    },
  ];
  const html = renderToStaticMarkup(await SchoolPage({ params: Promise.resolve({ school_id: school }) }));
  return html.replace(/<!-- -->/g, "");
}
const between = (html: string, start: string, end: string) => html.split(start)[1].split(end)[0];

beforeEach(() => {
  mocks.trendRows = [];
  mocks.finance = null;
});

describe("phase-two Almanac hubs", () => {
  it("leads with Northeastern's 2025-26 rate and keeps the reviewed falls dated 2024", async () => {
    const html = await hub("northeastern", 105_256, 5_920);
    const glance = between(html, 'class="al-glance"', 'id="library"');
    expect(glance).toContain("5.6%");
    expect(glance).toContain("2025-26 CDS");
    expect(glance).not.toContain("5.2%");
    // The older reviewed class-size fall keeps its own date beside the newer rate.
    expect(glance).toContain("Fall 2024 · §I3");
    const opening = between(html, 'id="library"', "</section>");
    expect(opening).toContain("First-year admissions · Fall 2024");
    expect(opening).toContain("The 2025–26 admissions counts haven’t been reviewed yet.");
    expect(opening).toContain('href="/schools/northeastern/2025-26"');
    expect(opening).not.toMatch(/fall 2025/i);
    // The current counts stay on the page.
    expect(html).toContain("105,256");
    expect(html).toContain("5,920");
    for (const id of ["admissions-trends", "early-decision", "class-size", "al-cost", "original-reports"]) {
      expect(html).toContain(`href="#${id}"`);
      expect(html.split(`id="${id}"`)).toHaveLength(2);
    }
  });

  it("keeps the ordinary admissions chart, glance and reports without approved history", async () => {
    mocks.trendRows = fullSchool().map((row) => ({ ...row, school_id: "caltech" }));
    const html = await hub("caltech", 13_000, 400);
    expect(html).toContain("al-school");
    expect(html).toContain('class="al-glance"');
    expect(html).not.toContain('class="al-open"');
    expect(html).not.toContain("history.xlsx");
    for (const id of ["admissions-trends", "al-cost", "original-reports"]) {
      expect(html).toContain(`href="#${id}"`);
      expect(html.split(`id="${id}"`)).toHaveLength(2);
    }
    for (const id of ["class-size", "wait-list"]) expect(html).not.toContain(`href="#${id}"`);
  });

  it("shows no reviewed chapters when the archived originals do not match the approved ones", async () => {
    const matched = await hub("mit", 29_281, 1_334);
    expect(matched).toContain('class="al-open"');
    const html = await hub("mit", 29_281, 1_334, "0".repeat(64));
    expect(html).toContain('class="al-glance"');
    expect(html).toContain("4.6%");
    expect(html).not.toContain('class="al-open"');
    for (const id of ["class-size", "wait-list"]) expect(html).not.toContain(`#${id}"`);
  });

  it("keeps Columbia's unpaired wait-list responses reachable without a figure", async () => {
    const html = await hub("columbia", 59_611, 2_946);
    const chapter = between(html, 'id="wait-list"', "</section>");
    expect(chapter).toContain("There’s no comparable pair of counts here.");
    expect(chapter).toMatch(/href="\/schools\/columbia\/2024-25#q-\d+-\d+-[a-f0-9]{64}"/);
  });

  it("points to the finance page only for this school's own federal record", async () => {
    const links = (html: string) => [html.includes('href="/schools/mit/finances"'), html.includes('href="#finances"'), html.includes('id="finances"')];
    const params = Promise.resolve({ school_id: "mit" });
    expect(links(await hub("mit", 29_281, 1_334))).toEqual([false, false, false]);
    const before = await generateMetadata({ params });

    mocks.finance = { ...financeOf(loss, gain), unitid: "100001" };
    const html = await hub("mit", 29_281, 1_334);
    expect(links(html)).toEqual([true, true, true]);
    expect(html).toContain("In fiscal 2023, Example College reported $80 million in revenue, including 25.0% from investment returns.");
    expect(html).not.toContain('class="fin-'); // the exhibits stay on their own page
    expect(await generateMetadata({ params })).toEqual(before);

    mocks.finance = financeOf(loss, gain); // another UNITID
    expect(links(await hub("mit", 29_281, 1_334))).toEqual([false, false, false]);
    mocks.finance = { ...financeOf(), unitid: "100001" }; // nothing to say
    expect(links(await hub("mit", 29_281, 1_334))).toEqual([false, false, false]);
  });
});
