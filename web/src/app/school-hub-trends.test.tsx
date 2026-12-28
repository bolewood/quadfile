import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { fullSchool, series, trendRow } from "@/lib/__fixtures__/trend-row-fixtures";
import type { SchoolYearFacts } from "@/lib/school-summary";

// PRD 041: the hub renders the metric band from school_trend_years when the
// table has rows, falls back to its existing inputs when it does not (the
// table not applied yet: fetchSchoolTrendYears returns []), and keeps
// SchoolDocumentsLedger directly under the band.

const mocks = vi.hoisted(() => ({
  trendRows: [] as unknown[],
  ipedsId: "100001",
  scorecard: null as unknown,
  federalFacts: [] as unknown[],
  insight: null as unknown,
  taggedText: null as string | null,
  year: "2025-26",
  otherYears: [] as string[],
  acceptanceServed: false,
  extractionStatus: "extracted" as string,
}));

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
  satSubmitRate: null,
  actSubmitRate: null,
  edApplicants: null,
  edAdmitted: null,
  waitListOffered: null,
  waitListAccepted: null,
  waitListAdmitted: null,
};

vi.mock("@/lib/finance-preview", () => ({ financePreview: () => null }));
vi.mock("@/lib/finance-pilot", () => ({ financePilot: () => null }));
vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => "example-college"),
  fetchSchoolDocuments: vi.fn(async () => [
    ...mocks.otherYears.map((year) => ({
      document_id: `doc-${year}`,
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: mocks.ipedsId,
      canonical_year: year,
      extraction_status: "extracted",
      sub_institutional: null,
      source_storage_path: null,
    })),
    {
      document_id: "doc-2025",
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: mocks.ipedsId,
      canonical_year: mocks.year,
      extraction_status: mocks.extractionStatus,
      extracted_at: "2026-11-15T10:00:00Z",
      discovered_at: "2026-10-01T00:00:00Z",
      source_modification_date: null,
      sub_institutional: null,
      source_storage_path: null,
    },
  ]),
  fetchScorecardByIpedsId: vi.fn(async () => mocks.scorecard),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchBrowserRowBySchoolId: vi.fn(async () => null),
  fetchAvgGpaBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyBySchoolId: vi.fn(async () => null),
  fetchMeritProfileBySchoolId: vi.fn(async () => null),
  fetchChangeEventsBySchoolId: vi.fn(async () => []),
  // No IPEDS control label by default: the band says "Published sticker price", never "in-state".
  fetchSchoolFederalFacts: vi.fn(async () => mocks.federalFacts),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchSchoolYearFacts: vi.fn(async () => [latestFacts]),
  fetchExtract: vi.fn(async () => null),
  fetchSchoolTrendYears: vi.fn(async () => mocks.trendRows),
  fetchSchoolInsight: vi.fn(async () => (mocks.insight ? { insight: mocks.insight, taggedText: mocks.taggedText } : null)),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => mocks.acceptanceServed),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: SchoolYearFacts | null) => facts),
}));

vi.mock("@/lib/scholarships-data", () => ({
  fetchScholarshipsBySchoolId: vi.fn(async () => ({ programs: [], names: {} })),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolPage from "./schools/[school_id]/page";

/** A school_facts_unified row as the federal baseline table reads it. */
function federalFact(field_key: string, value: { label?: string; numeric?: number; unit?: string }) {
  return {
    ipeds_id: "100001",
    school_id: "example-college",
    school_name: "Example College",
    city: null,
    state: null,
    in_scope: true,
    collection_year: "2024-25",
    data_year: 2024,
    field_key,
    field_label: field_key,
    display_value: value.label ?? String(value.numeric ?? ""),
    value_numeric: value.numeric ?? null,
    value_text: null,
    value_label: value.label ?? null,
    unit: value.unit ?? null,
    cohort: null,
    population: null,
    source_layer: "ipeds",
    source_table: "HD2024",
    source_variable: field_key.toUpperCase(),
    source_title: "IPEDS",
    release_type: "final",
    imputation_flag: null,
    imputation_label: null,
    quality_flag: "reported",
    definition_alignment: "near",
    definition_note: null,
    display_group: field_key === "control" ? "Identity" : "Costs",
    created_at: "2026-06-01T00:00:00Z",
  };
}

const PUBLIC_FACTS = [
  federalFact("control", { label: "Public" }),
  federalFact("total_price_in_state_on_campus", { numeric: 30_005, unit: "usd" }),
  federalFact("total_price_out_of_state_on_campus", { numeric: 60_505, unit: "usd" }),
];

/** A Scorecard row with only the fields the band reads filled in. */
const SCORECARD = {
  ipeds_id: "100733",
  school_name: "Example College",
  scorecard_data_year: "2022-23",
  refreshed_at: "2026-11-01T00:00:00Z",
  avg_net_price: 21_500,
  earnings_10yr_median: 81_000,
  retention_rate_ft: null,
};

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
    mocks.ipedsId = "100001";
    mocks.scorecard = null;
    mocks.federalFacts = [];
    mocks.insight = null;
    mocks.taggedText = null;
    mocks.year = "2025-26";
    mocks.otherYears = [];
    mocks.extractionStatus = "extracted";
    mocks.acceptanceServed = false;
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

  it("falls back when every trend row is from before fall 2022", async () => {
    mocks.trendRows = [
      ...series("admit_rate", { 2019: 0.3, 2020: 0.29, 2021: 0.28 }),
      ...series("applicants", { 2021: 50_000 }),
    ];
    const band = bandHtml(await renderHub());
    // The band still shows the hub's own latest values instead of vanishing.
    expect(band).toContain("Share of applicants admitted");
    expect(band).toContain("24.0%");
    expect(band).not.toContain("band-spark-");
  });

  it("promotes the structured year and puts navigation ahead of the lead", async () => {
    mocks.trendRows = fullSchool();
    const html = await renderHub();
    const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
    expect(header).toContain('href="/schools/example-college/2025-26"');
    expect(header).toContain("Explore the 2025–26 report");
    expect(header).not.toContain("sparkwrap");
    const jumps = html.indexOf('data-testid="on-this-page-nav"');
    expect(jumps).toBeGreaterThan(html.indexOf("</header>"));
    expect(jumps).toBeLessThan(html.indexOf('class="cd-archive-lead"'));
    mocks.extractionStatus = "pending";
    expect(await renderHub()).not.toContain("Explore the 2025–26 report");
  });

  it("shows an approved summary paragraph inside the lead, and nothing without one", async () => {
    expect(await renderHub()).not.toContain('data-testid="school-insight"');
    mocks.insight = {
      school_id: "example-college",
      paragraph_text: "Example College admitted 24% of applicants in 2025-26.",
      source_summary: "Common Data Set, 2022-23 to 2025-26.",
      updated_with_cds_year: "2025-26",
      published_at: "2026-12-04T00:00:00Z",
      public_visible: true,
    };
    const html = await renderHub();
    expect(html.match(/class="cd-archive-lead"/g)).toHaveLength(1);
    const lead = html.indexOf('class="cd-archive-lead"');
    const paragraph = html.indexOf('data-testid="school-insight"');
    const sources = html.indexOf('data-testid="school-insight-sources"');
    expect(paragraph).toBeGreaterThan(lead);
    expect(sources).toBeGreaterThan(paragraph);
    const details = html.indexOf('<details class="qf-profile-sources">');
    expect(details).toBeGreaterThan(sources);
    expect(html.slice(paragraph, details)).toContain("Generated from these figures and checked against them.");
    expect(html.slice(details, html.indexOf("</details>", details))).toContain("Common Data Set, 2022-23 to 2025-26.");
    expect(html.indexOf("Common Data Set archive", lead)).toBeGreaterThan(sources);
    expect(html.indexOf("New reports by RSS")).toBeGreaterThan(html.indexOf('id="original-reports"'));
    expect(html.slice(lead, paragraph)).not.toContain("</div>");
    expect(paragraph).toBeLessThan(html.indexOf('data-testid="metric-band"'));
  });

  it("#634: links the paragraph's acceptance rate when the page is served, and adds the disclosure to the source line", async () => {
    mocks.insight = {
      school_id: "example-college",
      paragraph_text: "Applications to Example College rose 34% while its acceptance rate fell 7 points to 24% for fall 2025.",
      source_summary: "Based on CDS 2022–23 to 2025–26",
      updated_with_cds_year: "2025–26",
      published_at: "2026-12-04T00:00:00Z",
      public_visible: true,
    };
    const paragraphOf = (html: string) => {
      const at = html.indexOf('data-testid="school-insight"');
      return html.slice(at, html.indexOf("</p>", at));
    };
    const plain = await renderHub();
    expect(paragraphOf(plain)).not.toContain("<a ");
    expect(plain).toContain("Based on CDS 2022–23 to 2025–26</p>");
    mocks.acceptanceServed = true;
    const linked = paragraphOf(await renderHub());
    expect(linked).toContain('while its <a href="/schools/example-college/acceptance-rate">acceptance rate</a> fell 7 points');
  });

  it("never shows the summary paragraph for an administrative unit", async () => {
    mocks.ipedsId = "100733";
    mocks.scorecard = SCORECARD;
    mocks.insight = {
      school_id: "example-college",
      paragraph_text: "Example College admitted 24% of applicants in 2025-26.",
      source_summary: "Common Data Set.",
      updated_with_cds_year: "2025-26",
      published_at: "2026-12-04T00:00:00Z",
      public_visible: true,
    };
    expect(await renderHub()).not.toContain("school-insight");
  });

  it("falls back to federal cells for an administrative unit whose trend rows are all CDS", async () => {
    mocks.ipedsId = "100733";
    mocks.scorecard = SCORECARD;
    mocks.trendRows = [
      ...series("admit_rate", { 2022: 0.31, 2023: 0.3, 2024: 0.28 }),
      trendRow("avg_net_price", 2022, 99_999, "cds"),
    ];
    const html = await renderHub();
    const band = bandHtml(html);
    expect(band).not.toContain("Share of applicants admitted");
    expect(band).toContain("Average net price");
    expect(band).toContain("$21,500");
    expect(html).not.toContain('data-testid="trend-charts"');
  });

  it("shows no enrollment or graduation-rate cell or lead sentence for an administrative unit (#622)", async () => {
    const enrollmentGradFacts = [
      federalFact("undergraduate_enrollment", { numeric: 16_264 }),
      federalFact("total_enrollment", { numeric: 19_401 }),
      federalFact("bachelor_6yr_grad_rate", { numeric: 69, unit: "percent" }),
    ];
    mocks.federalFacts = enrollmentGradFacts;
    mocks.scorecard = { ...SCORECARD, enrollment: 15_900, graduation_rate_6yr: 0.6946 };
    // Control: a campus shows both.
    const campus = await renderHub();
    expect(bandHtml(campus)).toContain('data-band-key="enrollment"');
    expect(bandHtml(campus)).toContain('data-band-key="grad_rate_6yr"');
    expect(campus).toContain("enrolled 16,264 undergraduates");

    mocks.ipedsId = "100733";
    const html = await renderHub();
    const band = bandHtml(html);
    expect(band).not.toContain('data-band-key="enrollment"');
    expect(band).not.toContain('data-band-key="grad_rate_6yr"');
    expect(html).not.toContain("undergraduates");
    expect(html).not.toContain("graduate within six years");
  });

  it("puts no CC BY structured-extract Dataset in the hub JSON-LD for an unextracted file (ADR 0009)", async () => {
    mocks.extractionStatus = "extracted";
    const extracted = jsonLd(await renderHub()).find((n) => n["@type"] === "DataCatalog")!;
    expect((extracted.dataset as { license: string }[]).map((d) => d.license)).toEqual([
      "https://creativecommons.org/licenses/by/4.0/",
    ]);
    mocks.extractionStatus = "pending";
    const nodes = jsonLd(await renderHub());
    const catalog = nodes.find((n) => n["@type"] === "DataCatalog")!;
    expect(catalog).not.toHaveProperty("dataset");
    expect(JSON.stringify(nodes)).not.toContain("structured extract");
    expect(JSON.stringify(nodes)).not.toContain("creativecommons");
  });

  it("shows a public college's in-state and out-of-state prices with equal weight, before and after the table", async () => {
    mocks.federalFacts = PUBLIC_FACTS;
    const fallback = bandHtml(await renderHub());
    expect(fallback).toContain("Sticker price");
    expect(fallback.match(/data-testid="band-line-sticker"/g)).toHaveLength(2);
    expect(fallback).toContain("$30,005");
    expect(fallback).toContain("$60,505");

    mocks.trendRows = [
      ...fullSchool().filter((row) => !row.metric_key.startsWith("sticker_price")),
      ...series("sticker_price_in_state", { 2022: 27_000, 2023: 28_500, 2024: 30_005 }, "ipeds"),
      ...series("sticker_price_out_of_state", { 2022: 55_000, 2023: 57_500, 2024: 60_505 }, "ipeds"),
    ];
    const html = await renderHub();
    const band = bandHtml(html);
    expect(band.match(/data-band-key=/g)).toHaveLength(8);
    expect(band.match(/data-testid="band-line-sticker"/g)).toHaveLength(2);
    expect(band.match(/data-testid="band-spark-sticker"/g)).toHaveLength(2);
    expect(band).toContain("+$3,005 since 2022–23");
    expect(band).toContain("+$5,505 since 2022–23");
    expect(band).not.toContain("Published sticker price");
  });

  it("shows Keep in mind under the summary only when a caution fires (PRD 041 Amendment A)", async () => {
    mocks.insight = {
      school_id: "example-college",
      paragraph_text: "Example College had 3% SAT submission in fall 2025.",
      source_summary: "Based on CDS 2025–26",
      updated_with_cds_year: "2025–26",
      published_at: "2026-12-04T00:00:00Z",
      public_visible: true,
    };
    mocks.taggedText = "Example College had 3%{sat_submit} SAT submission in fall 2025.";
    mocks.trendRows = series("enrolled", { 2025: 320 });
    expect(await renderHub()).not.toContain("Keep in mind");
    mocks.trendRows = series("enrolled", { 2025: 200 });
    const html = await renderHub();
    const notes = html.indexOf('data-testid="school-cautions"');
    expect(notes).toBeGreaterThan(html.indexOf('data-testid="school-insight-sources"'));
    expect(notes).toBeLessThan(html.indexOf('data-testid="metric-band"'));
    expect(html).toContain("Keep in mind");
    expect(html).toContain("There were 200 students in the incoming class in fall 2025.");
    expect(html).not.toContain("{sat_submit}");
    // No published paragraph, no notes.
    mocks.insight = null;
    expect(await renderHub()).not.toContain("Keep in mind");
  });

  it("puts the old-report note under the school name, from the newest listed year", async () => {
    // Pinned: the note depends on today's freshness floor (2025-26 here).
    vi.setSystemTime(new Date("2026-12-12T12:00:00Z"));
    try {
      // Unsorted, with an "unknown" document: the newest real year decides.
      mocks.year = "unknown";
      mocks.otherYears = ["2019-20", "2023-24", "2021-22"];
      expect(await renderHub()).not.toContain('data-testid="old-report"');
      mocks.otherYears = ["2019-20", "2022-23", "2021-22"];
      const html = await renderHub();
      const note = html.indexOf('data-testid="old-report"');
      expect(note).toBeGreaterThan(html.indexOf("</h1>"));
      expect(note).toBeLessThan(html.indexOf('data-testid="metric-band"'));
      expect(html).toContain("is for 2022–23.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists one item per caution, and shows the early decision note without tagged text", async () => {
    mocks.insight = {
      school_id: "example-college",
      paragraph_text: "Example College had 3% SAT submission in fall 2025.",
      source_summary: "Based on CDS 2025–26",
      updated_with_cds_year: "2025–26",
      published_at: "2026-12-04T00:00:00Z",
      public_visible: true,
    };
    mocks.trendRows = [
      ...series("applicants", { 2025: 1_000 }),
      ...series("admitted", { 2025: 500 }),
      ...series("ed_applicants", { 2025: 110 }),
      ...series("ed_admitted", { 2025: 100 }),
      ...series("enrolled", { 2025: 200 }),
    ];
    mocks.taggedText = "Example College had 3%{sat_submit} SAT submission in fall 2025.";
    const html = await renderHub();
    const notes = html.slice(html.indexOf('data-testid="school-cautions"'), html.indexOf("</ul>"));
    expect(notes).toContain("<ul>");
    expect(notes.match(/<li /g)).toHaveLength(2);
    // The early decision note keeps its two paragraphs in its one item.
    expect(notes.split("<li ")[1].match(/<p>/g)).toHaveLength(2);
    mocks.taggedText = null;
    const untagged = await renderHub();
    expect(untagged).toContain('data-caution="early_decision_gap"');
    expect(untagged).not.toContain('data-caution="small_class"');
  });
});
