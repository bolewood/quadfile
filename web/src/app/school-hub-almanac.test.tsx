import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { fullSchool } from "@/lib/__fixtures__/trend-row-fixtures";
import { gain, loss, school as financeOf, year as filed } from "@/lib/__fixtures__/finance-fixture";
import { FINANCE_PILOT_SLUGS } from "@/lib/finance-pilot-enabled";
import { listed, provisional, runs, type Finance } from "@/components/finance-model";
import raw from "@/data/cds-history.json";

// Phase-two hub states with the checked-in approved history. No network.
type Filing = { year: string; pdf: string };
const filings = raw as unknown as Record<string, Record<string, Filing>>;
const pilotFiling = (slug: string): Finance =>
  JSON.parse(readFileSync(new URL(`../data/finance/${slug}.json`, import.meta.url), "utf8"));
const mocks = vi.hoisted(() => ({ school: "", unitid: "100001" as string | null, docs: [] as unknown[], facts: [] as unknown[], trendRows: [] as unknown[], finance: null as Finance | null }));

// The pilot reader and its gates are the real ones.
vi.mock("server-only", () => ({}));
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
  ipeds_id: mocks.unitid,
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
      document_id: "current", school_id: school, ipeds_id: mocks.unitid, canonical_year: "2025-26",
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
  mocks.unitid = "100001";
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

  const financeNav = (html: string) => Array.from(html.matchAll(/<nav class="rf-teaser".*?<\/nav>/g), ([nav]) => nav);

  it("links the local preview's dated finance page only for this school's own federal record", async () => {
    const params = Promise.resolve({ school_id: "mit" });
    expect(await hub("mit", 29_281, 1_334)).not.toMatch(/finances/i);
    const before = await generateMetadata({ params });

    const early = { ...gain, source: { ...gain.source, status: "Provisional release" } };
    const own = (...years: Finance["years"]) => ({ ...financeOf(...years), unitid: "100001" });
    mocks.finance = own(early, loss);
    const html = await hub("mit", 29_281, 1_334);
    expect(financeNav(html)).toHaveLength(1);
    const [nav] = financeNav(html);
    expect(nav).toContain('href="/schools/mit/finances"');
    expect(nav).toContain("Example College finances");
    expect(nav).toMatch(/Preview.*IPEDS.*2022 and 2023.*2023 provisional/);
    // The focused link announces its Preview label, source and years.
    expect(nav).toContain('aria-describedby="finances-preview finances-source"');
    expect(nav).toMatch(/id="finances-preview">Preview</);
    expect(nav).toMatch(/id="finances-source">Federal IPEDS/);
    for (const id of ["finances-preview", "finances-source"]) expect(html.split(`id="${id}"`)).toHaveLength(2);
    // Cached for days: no amounts, shares or exhibits, and no second route to the same page.
    expect(nav).not.toMatch(/[$%]|million|billion/);
    expect(html).not.toContain('class="fin-');
    expect(html).not.toContain('href="#finances"');
    expect(html.match(/href="[^"]*finances"/g)).toHaveLength(1);
    // In the opening, after the Common Data Set figures and before the chapters.
    expect(html.indexOf('class="al-glance"')).toBeLessThan(html.indexOf(nav));
    expect(html.indexOf(nav)).toBeLessThan(html.indexOf('class="al-open"'));
    expect(await generateMetadata({ params })).toEqual(before);

    const blank = filed(2024, 0, [], { items: {} });
    mocks.finance = own(loss, blank); // a year without figures isn't promised
    expect(financeNav(await hub("mit", 29_281, 1_334))[0]).not.toContain("2024");
    // Net assets alone: a true zero counts, but not from a withheld balance sheet.
    const netAssets = (position: boolean) => filed(2024, 0, [], { position, items: { F2A06: { ...gain.items.F2A06, value: 0 } } });
    mocks.finance = own(netAssets(true));
    expect(financeNav(await hub("mit", 29_281, 1_334))[0]).toContain("Fiscal 2024");
    for (const withheld of [own(), own(blank), own(netAssets(false)), financeOf(loss, gain)]) {
      mocks.finance = withheld; // no years, no figures, a withheld balance sheet, another UNITID
      expect(await hub("mit", 29_281, 1_334)).not.toMatch(/finances/i);
    }
  });

  it.each([...FINANCE_PILOT_SLUGS])("links %s to its own finance page in production and changes nothing else", async (slug) => {
    const { name, unitid, years } = pilotFiling(slug);
    mocks.unitid = unitid;
    const params = Promise.resolve({ school_id: slug });
    vi.stubEnv("NODE_ENV", "test");
    const without = await hub(slug, 10_000, 1_000);
    const before = await generateMetadata({ params });
    expect(without, slug).not.toMatch(/finances/i);
    vi.stubEnv("NODE_ENV", "production").stubEnv("VERCEL", "1").stubEnv("VERCEL_ENV", "production");
    const html = await hub(slug, 10_000, 1_000);
    expect(financeNav(html), slug).toHaveLength(1);
    const [nav] = financeNav(html);
    expect(nav).toContain(`href="/schools/${slug}/finances"`);
    expect(nav).toContain(`${name.replaceAll("&", "&amp;")} finances`);
    // The files set the newest year and which are provisional, so a reviewed refresh needs no edit here.
    const early = listed(runs(years.filter(provisional).map(({ fy }) => fy))).replaceAll(" through ", "–");
    expect(nav).toMatch(new RegExp(`Preview.*IPEDS.*${years[0].fy}–${years.at(-1)!.fy}${early && `.*${early} provisional`}`));
    expect(html.replace(nav, "")).toBe(without);
    expect(await generateMetadata({ params })).toEqual(before);
  });

  it("withholds the link outside the pilot's audience, roster and identity", async () => {
    const production = { NODE_ENV: "production", VERCEL: "1", VERCEL_ENV: "production", FINANCE_PILOT_OFF: undefined };
    const bates = pilotFiling("bates").unitid;
    const cases: [string, string | null, Record<string, string | undefined>][] = [
      ["bates", bates, { ...production, FINANCE_PILOT_OFF: "1" }],
      ["bates", bates, { ...production, VERCEL_ENV: "preview" }],
      ["bates", bates, { ...production, NODE_ENV: "development" }],
      ["bates", pilotFiling("brown").unitid, production],
      ["mit", bates, production],
      ["bates", null, production],
      ["bates-college", bates, production], // not the exact slug
      ["cornell", "190415", production],
      ["emory", "139658", production],
    ];
    for (const [slug, unitid, env] of cases) {
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      mocks.unitid = unitid;
      expect(await hub(slug, 10_000, 1_000), `${slug} ${unitid} ${JSON.stringify(env)}`).not.toMatch(/finances/i);
    }
  });

  it("doesn't prefetch the finance page", () => {
    const source = readFileSync(new URL("../components/FinanceTeaser.tsx", import.meta.url), "utf8");
    expect(source.match(/<Link /g)).toHaveLength(1);
    expect(source).toContain("prefetch={false}");
  });
});
