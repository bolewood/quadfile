import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { fullSchool } from "@/lib/__fixtures__/trend-row-fixtures";
import type { SchoolYearFacts } from "@/lib/school-summary";
import type { AdmissionStrategySchool } from "@/lib/admission-strategy";
import type { SchoolAcademicProfile } from "@/lib/positioning";
import type { ScorecardSummary, SchoolFactUnifiedRow } from "@/lib/types";
import { FederalBaselineTable } from "@/components/FederalBaselineTable";
import { OutcomesSection } from "@/components/OutcomesSection";
import { OutcomesBand } from "@/components/OutcomesBand";
import { AdmissionStrategyCard } from "@/components/AdmissionStrategyCard";
import { PositioningCard } from "@/components/PositioningCard";

// Issue #631: the school hub repeated the same figures in several sections.
// These tests pin the consolidation: federal tables behind a closed disclosure,
// outcome tiles the band already shows dropped (only when the band shows them),
// the admission card condensed when it has no ED lane or wait-list counts, and
// a submit rate beside a missing composite explained.

const mocks = vi.hoisted(() => ({
  trendRows: [] as unknown[],
  scorecard: null as unknown,
  federalFacts: [] as unknown[],
  directoryOnly: false,
  scholarshipsUnavailable: false,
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
  fetchSchoolDocuments: vi.fn(async () => mocks.directoryOnly ? [] : [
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
  fetchScorecardByIpedsId: vi.fn(async () => mocks.scorecard),
  fetchInstitutionCoverage: vi.fn(async () =>
    mocks.directoryOnly
      ? {
          school_id: "example-college",
          school_name: "Example College",
          ipeds_id: "100001",
          city: null,
          state: null,
          website_url: null,
          undergraduate_enrollment: null,
          coverage_status: "not_checked",
          coverage_label: "Not checked yet",
          coverage_summary: "No Common Data Set archived yet.",
          last_checked_at: null,
          can_submit_source: false,
        }
      : null,
  ),
  fetchBrowserRowBySchoolId: vi.fn(async () => null),
  fetchAvgGpaBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyBySchoolId: vi.fn(async () => null),
  fetchMeritProfileBySchoolId: vi.fn(async () => null),
  fetchChangeEventsBySchoolId: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => mocks.federalFacts),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchSchoolYearFacts: vi.fn(async () => [latestFacts]),
  fetchExtract: vi.fn(async () => null),
  fetchSchoolTrendYears: vi.fn(async () => mocks.trendRows),
  fetchSchoolInsight: vi.fn(async () => null),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => false),
  fetchEarlyDecisionPageServed: vi.fn(async () => false),
  fetchGpaPageServed: vi.fn(async () => false),
  gatedYearFacts: vi.fn(async (facts: SchoolYearFacts | null) => facts),
}));

vi.mock("@/lib/scholarships-data", () => ({
  fetchScholarshipsBySchoolId: vi.fn(async () => ({
    programs: [],
    names: {},
    ...(mocks.scholarshipsUnavailable ? { unavailable: true } : {}),
  })),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolPage from "./schools/[school_id]/page";

function federalFact(field_key: string, numeric: number): SchoolFactUnifiedRow {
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
    display_value: String(numeric),
    value_numeric: numeric,
    value_text: null,
    value_label: null,
    unit: "usd",
    cohort: null,
    population: null,
    source_layer: "ipeds",
    source_table: "IC2024",
    source_variable: field_key.toUpperCase(),
    source_title: "IPEDS",
    release_type: "final",
    imputation_flag: null,
    imputation_label: null,
    quality_flag: "reported",
    definition_alignment: "near",
    definition_note: null,
    display_group: "Costs",
    created_at: "2026-06-01T00:00:00Z",
  } as SchoolFactUnifiedRow;
}

const FACTS = [
  federalFact("total_price_in_state_on_campus", 30_005),
  federalFact("total_price_out_of_state_on_campus", 60_505),
];

const SCORECARD = {
  ipeds_id: "100001",
  school_name: "Example College",
  scorecard_data_year: "2022-23",
  refreshed_at: "2026-11-01T00:00:00Z",
  avg_net_price: 21_500,
  earnings_10yr_median: 81_000,
  earnings_10yr_p25: 52_000,
  earnings_10yr_p75: 120_000,
  graduation_rate_6yr: 0.91,
  median_debt_completers: 15_000,
  retention_rate_ft: 0.97,
  graduation_rate_4yr: 0.85,
} as unknown as ScorecardSummary;

async function renderHub(): Promise<string> {
  let element = await SchoolPage({ params: Promise.resolve({ school_id: "example-college" }) });
  // The directory-only branch returns an async server component; resolve it
  // one level so the static renderer can take it.
  if (typeof element.type === "function" && element.type.constructor.name === "AsyncFunction") {
    element = await (element.type as (props: unknown) => Promise<typeof element>)(element.props);
  }
  return renderToStaticMarkup(element);
}

/** The federal-outcomes headline band (OutcomesBand) only. */
function outcomesBand(html: string): string {
  const start = html.indexOf('class="rule-2 outcomes-band"');
  return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start));
}

function completionStrip(html: string): string {
  const start = html.indexOf("§B · Completion");
  return start < 0 ? "" : html.slice(start, html.indexOf("</section>", start));
}

describe("FederalBaselineTable collapsible", () => {
  it("wraps the tables in a closed disclosure that names the fact count and release", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={FACTS} collapsible />);
    expect(html).toContain('<details data-testid="federal-baseline-details">');
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html).toContain("Show federal baseline (2 IPEDS facts · Final 2024-25 release, data year 2024)");
    // Header stays outside the disclosure; tables stay in the server HTML.
    expect(html.indexOf("Source-labeled federal facts")).toBeLessThan(html.indexOf("<details"));
    expect(html.indexOf("<table")).toBeGreaterThan(html.indexOf("<summary"));
  });

  it("stays open by default (directory-only pages)", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={FACTS} compact />);
    expect(html).not.toContain("<details");
    expect(html).toContain("<table");
  });
});

describe("OutcomesSection omitBandKeys", () => {
  it("keeps every tile without omitBandKeys", () => {
    const html = renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={SCORECARD} />);
    const band = outcomesBand(html);
    for (const label of ["Median earnings", "Graduation rate", "Average net price", "Median debt at grad."]) {
      expect(band).toContain(label);
    }
    expect(completionStrip(html)).toContain("Retention");
  });

  it("drops only the tiles whose band keys are listed", () => {
    const html = renderToStaticMarkup(
      <OutcomesSection control="unknown" scorecard={SCORECARD} omitBandKeys={["earnings", "net_price", "retention"]} />,
    );
    const band = outcomesBand(html);
    expect(band).not.toContain("Median earnings");
    expect(band).not.toContain("Average net price");
    expect(band).toContain("Graduation rate");
    expect(band).toContain("Median debt at grad.");
    const strip = completionStrip(html);
    expect(strip).not.toContain("Retention");
    expect(strip).toContain("4-yr grad");
    expect(strip).toContain("6-yr grad");
    // The breakdown widgets stay.
    expect(html).toContain("Earnings distribution");
  });

  it("labels the strip Completion when retention is omitted", () => {
    const html = renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={SCORECARD} omitBandKeys={["retention"]} />);
    expect(html).toContain("§B · Completion<");
    expect(html).not.toContain("Completion and retention");
  });

  it("renders no band markup when every present card is omitted", () => {
    const onlyBandFields = { earnings_10yr_median: 81_000, avg_net_price: 21_500 } as unknown as ScorecardSummary;
    expect(
      renderToStaticMarkup(<OutcomesBand control="unknown" scorecard={onlyBandFields} omitBandKeys={["earnings", "net_price"]} />),
    ).toBe("");
  });

  it("renders nothing when the band carries every populated Scorecard field", () => {
    const onlyBandFields = {
      scorecard_data_year: "2022-23",
      earnings_10yr_median: 81_000,
      avg_net_price: 21_500,
      retention_rate_ft: 0.97,
    } as unknown as ScorecardSummary;
    const omit = ["earnings", "net_price", "retention"] as const;
    expect(renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={onlyBandFields} omitBandKeys={omit} />)).toBe("");
    // Without omitBandKeys the same row still renders its tiles.
    expect(renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={onlyBandFields} />)).toContain("Median earnings");
  });

  it("renders no empty net-price section when every income bracket is null", () => {
    const html = renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={SCORECARD} />);
    expect(html).not.toMatch(/<section style="margin-top:48px"><\/section>/);
  });

  it("keeps median earnings when the band shows net price but not earnings", () => {
    const band = outcomesBand(renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={SCORECARD} omitBandKeys={["net_price"]} />));
    expect(band).toContain("Median earnings");
    expect(band).not.toContain("Average net price");
  });
});

function strategySchool(overrides: Partial<AdmissionStrategySchool> = {}): AdmissionStrategySchool {
  return {
    schoolId: "harvard",
    schoolName: "Harvard University",
    cdsYear: "2024-25",
    archiveUrl: null,
    dataQualityFlag: null,
    applied: 54_000,
    admitted: 1_970,
    enrolledFirstYear: 1_650,
    acceptanceRate: 0.036,
    yieldRate: 0.84,
    edOffered: false,
    edApplicants: null,
    edAdmitted: null,
    edHasSecondDeadline: null,
    eaOffered: true,
    eaRestrictive: true,
    waitListPolicy: true,
    waitListOffered: null,
    waitListAccepted: null,
    waitListAdmitted: null,
    firstGenFactor: null,
    legacyFactor: null,
    geographyFactor: null,
    stateResidencyFactor: null,
    demonstratedInterestFactor: null,
    appFeeAmount: null,
    appFeeWaiverOffered: null,
    quality: null,
    ...overrides,
  };
}

describe("AdmissionStrategyCard condensed", () => {
  it("collapses to a one-line strip with no ED lane, no wait-list counts and no detail panels", () => {
    const html = renderToStaticMarkup(<AdmissionStrategyCard school={strategySchool()} sourceHref={null} />);
    expect(html).toContain('data-testid="admission-strategy-compact"');
    expect(html).toContain("Restrictive Early Action offered");
    expect(html).toContain("No Early Decision lane reported; wait list used, but counts not reported in this CDS year.");
    expect(html).toContain("Overall yield: 84%.");
    expect(html).not.toContain("Adjusted admission flow");
    expect(html).not.toContain("Exact admission data");
    expect(html).not.toContain("Wait list attrition");
    expect(html).not.toContain("n/a");
  });

  it("keeps factor and fee panels under a one-line summary when they have data", () => {
    const html = renderToStaticMarkup(
      <AdmissionStrategyCard
        school={strategySchool({ legacyFactor: "Considered", firstGenFactor: "Important", appFeeAmount: 85 })}
        sourceHref={null}
      />,
    );
    expect(html).not.toContain("admission-strategy-compact");
    expect(html).toContain('data-testid="admission-strategy-condensed-note"');
    expect(html).toContain("Factors this school weighs");
    expect(html).toContain("Application fee: $85.");
    expect(html).not.toContain("Adjusted admission flow");
    expect(html).not.toContain("Wait list attrition");
  });

  it("keeps the full flow and wait list when wait-list counts are reported", () => {
    const html = renderToStaticMarkup(
      <AdmissionStrategyCard
        school={strategySchool({ waitListOffered: 1_000, waitListAccepted: 700, waitListAdmitted: 20 })}
        sourceHref={null}
      />,
    );
    expect(html).not.toContain("admission-strategy-condensed-note");
    expect(html).toContain("Adjusted admission flow");
    expect(html).toContain("Wait list attrition");
  });

  it("says ED counts are missing, not that ED is absent, when ED is offered without counts", () => {
    const html = renderToStaticMarkup(
      <AdmissionStrategyCard school={strategySchool({ edOffered: true, eaOffered: false })} sourceHref={null} />,
    );
    expect(html).toContain("Early Decision offered");
    expect(html).toContain("Early Decision counts not reported; wait list used, but counts not reported in this CDS year.");
    expect(html).not.toContain("No Early Decision lane reported");
  });

  it("says Early Decision not reported rather than No Early Decision when edOffered is null", () => {
    const condensedHtml = renderToStaticMarkup(
      <AdmissionStrategyCard school={strategySchool({ edOffered: null, eaOffered: false })} sourceHref={null} />,
    );
    expect(condensedHtml).toContain("Early Decision not reported; wait list used, but counts not reported in this CDS year.");
    expect(condensedHtml).not.toContain("No Early Decision");

    const fullHtml = renderToStaticMarkup(
      <AdmissionStrategyCard
        school={strategySchool({ edOffered: null, eaOffered: false, waitListOffered: 500, waitListAccepted: 300, waitListAdmitted: 20 })}
        sourceHref={null}
      />,
    );
    expect(fullHtml).toContain("Early Decision was not reported in this CDS year");
    expect(fullHtml).not.toContain("does not report an Early Decision lane");
  });

  it("keeps the full card when ED counts were suppressed as inconsistent", () => {
    const html = renderToStaticMarkup(
      <AdmissionStrategyCard
        school={strategySchool({ edOffered: true, edApplicants: 5_000, edAdmitted: 800, quality: "ed_math_inconsistent" })}
        sourceHref={null}
      />,
    );
    expect(html).toContain("ED counts for this school could not be reconciled");
    expect(html).not.toContain("admission-strategy-condensed-note");
    expect(html).not.toContain("admission-strategy-compact");
    expect(html).toContain("Adjusted admission flow");
  });

  it("keeps the ED flow untouched when the school reports Early Decision", () => {
    const html = renderToStaticMarkup(
      <AdmissionStrategyCard
        school={strategySchool({ edOffered: true, edApplicants: 5_000, edAdmitted: 800, eaOffered: false, waitListPolicy: null })}
        sourceHref={null}
      />,
    );
    expect(html).not.toContain("admission-strategy-condensed-note");
    expect(html).toContain("Adjusted admission flow");
    expect(html).toContain("Early Decision");
    expect(html).toContain("ED admit-rate multiple");
  });
});

function profile(overrides: Partial<SchoolAcademicProfile> = {}): SchoolAcademicProfile {
  return {
    schoolId: "harvard",
    schoolName: "Harvard University",
    cdsYear: "2024-25",
    acceptanceRate: 0.036,
    satSubmitRate: 0.79,
    actSubmitRate: 0.21,
    satCompositeP25: null,
    satCompositeP50: null,
    satCompositeP75: null,
    actCompositeP25: 34,
    actCompositeP50: 35,
    actCompositeP75: 36,
    avgHsGpa: null,
    hsGpaSubmitRate: null,
    dataQualityFlag: null,
    ...overrides,
  };
}

describe("PositioningCard missing composite", () => {
  it("explains a submit rate beside a missing composite", () => {
    const html = renderToStaticMarkup(<PositioningCard school={profile()} sourceHref={null} />);
    expect(html).toContain("Composite not reported");
    expect(html).toContain("§ 79% SUBMITTED SAT SCORES · COMBINED COMPOSITE NOT REPORTED IN THIS CDS YEAR");
    expect(html).not.toContain("§ SAT composite NOT REPORTED IN THIS CDS YEAR");
  });

  it("keeps the plain caption when no submit rate is reported", () => {
    const html = renderToStaticMarkup(<PositioningCard school={profile({ satSubmitRate: null })} sourceHref={null} />);
    expect(html).toContain("§ SAT composite NOT REPORTED IN THIS CDS YEAR");
    expect(html).not.toContain("Composite not reported");
  });
});

describe("school hub consolidation", () => {
  beforeEach(() => {
    mocks.trendRows = [];
    mocks.scorecard = SCORECARD;
    mocks.federalFacts = FACTS;
    mocks.directoryOnly = false;
  });

  it("keeps the federal baseline open and every outcome tile on a directory-only page", async () => {
    mocks.directoryOnly = true;
    const html = await renderHub();
    expect(html).not.toContain('data-testid="metric-band"');
    expect(html).not.toContain('data-testid="federal-baseline-details"');
    expect(html).toContain("Source-labeled federal facts");
    expect(html).toContain("<table");
    const outcomes = outcomesBand(html);
    for (const label of ["Median earnings", "Graduation rate", "Average net price", "Median debt at grad."]) {
      expect(outcomes).toContain(label);
    }
    expect(completionStrip(html)).toContain("Retention");
    expect(html).toContain("Completion and retention");
  });

  it("collapses the federal baseline on a CDS hub", async () => {
    const html = await renderHub();
    expect(html).toContain('data-testid="federal-baseline-details"');
    expect(html).toContain("Show federal baseline (2 IPEDS facts");
  });

  it("drops outcome tiles the fallback band already shows", async () => {
    const html = await renderHub();
    const bandStart = html.indexOf('data-testid="metric-band"');
    const band = html.slice(bandStart, html.indexOf("</section>", bandStart));
    // #622: the six-year graduation rate now leads the band, so a full band
    // drops earnings (ninth by priority) and keeps net price.
    expect(band).toContain('data-band-key="grad_rate_6yr"');
    expect(band).toContain('data-band-key="net_price"');
    expect(band).not.toContain('data-band-key="earnings"');
    const outcomes = outcomesBand(html);
    expect(outcomes).not.toContain("Graduation rate");
    expect(outcomes).toContain("Median earnings");
    expect(outcomes).not.toContain("Average net price");
    // The completion strip keeps its 6-yr figure beside the 4-yr one.
    expect(completionStrip(html)).toContain("6-yr grad");
    expect(completionStrip(html)).toContain("4-yr grad");
  });

  it("puts IPEDS enrollment and graduation rate in the band and the lead, as percentages not hundreds (#622)", async () => {
    const pct = (key: string, v: number) => ({ ...federalFact(key, v), unit: "percent", source_table: "DRVGR2024" });
    const count = (key: string, v: number) => ({ ...federalFact(key, v), unit: null, source_table: "DRVEF2024" });
    mocks.federalFacts = [
      ...FACTS,
      count("undergraduate_enrollment", 16_264),
      count("total_enrollment", 19_401),
      pct("bachelor_6yr_grad_rate", 69),
    ];
    const html = await renderHub();
    const bandStart = html.indexOf('data-testid="metric-band"');
    const band = html.slice(bandStart, html.indexOf("</section>", bandStart));
    expect(band).toMatch(/data-band-key="enrollment".*?16,264.*?19,401 total/);
    expect(band).toMatch(/Fall 2024 IPEDS/);
    expect(band).toMatch(/data-band-key="grad_rate_6yr".*?2024-25 IPEDS.*?>69%</);
    expect(html).not.toContain("6900%");
    expect(html).toContain(
      "Example College enrolled 16,264 undergraduates in fall 2024 (19,401 total), and 69% graduate within six years (IPEDS).",
    );
    // The lead sentence sits before the documents ledger.
    expect(html.indexOf("enrolled 16,264")).toBeLessThan(html.indexOf("school-documents-ledger"));
  });

  it("links the Admissions over time chart to the acceptance-rate page only when it is served (#622)", async () => {
    mocks.trendRows = fullSchool();
    const html = await renderHub();
    expect(html).toContain('data-testid="trend-admissions"');
    expect(html).not.toContain("trend-admissions-deep-link");
    const data = await import("@/lib/acceptance-history-data");
    vi.mocked(data.fetchAcceptancePageServed).mockResolvedValueOnce(true);
    const served = await renderHub();
    const link = served.match(/<a[^>]*data-testid="trend-admissions-deep-link"[^>]*>/);
    expect(link?.[0]).toContain('href="/schools/example-college/acceptance-rate"');
  });

  it("links the admit-rate cell to the acceptance-rate page only when it is served (#622)", async () => {
    const html = await renderHub();
    expect(html).not.toContain('data-testid="band-deep-link-admit_rate"');
    const data = await import("@/lib/acceptance-history-data");
    vi.mocked(data.fetchAcceptancePageServed).mockResolvedValueOnce(true);
    const served = await renderHub();
    const cellStart = served.indexOf('data-testid="band-cell-admit_rate"');
    const link = served.slice(cellStart).match(/<a[^>]*data-testid="band-deep-link-admit_rate"[^>]*>(.*?)<\/a>/);
    expect(link?.[0]).toContain('href="/schools/example-college/acceptance-rate"');
    expect(link?.[1]).toBe('Full history<span class="sr-only"> of the acceptance rate</span> →');
    // Only the admit-rate cell carries it; the source label still reads the CDS year.
    expect(served.match(/band-deep-link-/g)).toHaveLength(1);
    expect(served).toMatch(/data-testid="band-cell-admit_rate".*?2025-26 CDS/);
  });

  it("keeps median earnings in outcomes when a full band drops it (PRD 041 D2)", async () => {
    mocks.trendRows = fullSchool();
    const html = await renderHub();
    const bandStart = html.indexOf('data-testid="metric-band"');
    const band = html.slice(bandStart, html.indexOf("</section>", bandStart));
    expect(band.match(/data-band-key=/g)).toHaveLength(8);
    expect(band).not.toContain('data-band-key="earnings"');
    expect(outcomesBand(html)).toContain("Median earnings");
  });
});

describe("school hub, a school the current Scorecard release dropped (PRD 050)", () => {
  const NOTE = "From the March 2026 Scorecard release; the June 2026 release no longer includes this school.";
  const retained = {
    ...SCORECARD,
    enrollment: 900,
    release_id: "2026-03-23",
    is_current_release: false,
    current_release_id: "2026-06-10",
  };

  beforeEach(() => {
    mocks.trendRows = [];
    mocks.federalFacts = [];
    mocks.directoryOnly = false;
  });

  it("says so above the figures, in the lead and in federal outcomes", async () => {
    mocks.scorecard = retained;
    const html = await renderHub();
    expect(html.indexOf(NOTE)).toBeGreaterThan(-1);
    expect(html.indexOf(NOTE)).toBeLessThan(html.indexOf('data-testid="band-cell-'));
    expect(html.split(NOTE).length - 1).toBe(2);
    expect(html).toContain("College Scorecard, March 2026 release");
  });

  it("does not show stored Scorecard trend rows as the current release", async () => {
    mocks.trendRows = fullSchool();
    mocks.scorecard = SCORECARD;
    const current = await renderHub();
    expect(current).toContain("Scorecard 2022-23");
    mocks.scorecard = retained;
    expect(await renderHub()).not.toContain("Scorecard 2022-23");
  });

  it("says so once on the directory-only page", async () => {
    mocks.directoryOnly = true;
    mocks.scorecard = retained;
    expect((await renderHub()).split(NOTE).length - 1).toBe(1);
  });

  it("says nothing before the first load", async () => {
    mocks.scorecard = { ...SCORECARD, release_id: null, is_current_release: false };
    expect(await renderHub()).not.toContain("From the March");
  });
});

describe("school hub, scholarship read", () => {
  beforeEach(() => {
    mocks.trendRows = [];
    mocks.scorecard = SCORECARD;
    mocks.federalFacts = [];
    mocks.directoryOnly = false;
    mocks.scholarshipsUnavailable = false;
  });

  it.each([["archived", false], ["directory-only", true]])("says a failed read failed on the %s page", async (_label, directoryOnly) => {
    mocks.directoryOnly = directoryOnly;
    mocks.scholarshipsUnavailable = true;
    const html = await renderHub();
    expect(html.match(/id="scholarships"/g)).toHaveLength(1);
    expect(html).toMatch(/couldn’t load scholarship|scholarship information was unavailable/i);
    expect(html).not.toContain('class="sch-offers"');
  });

  it.each([["archived", false], ["directory-only", true]])("shows nothing on the %s page when no programs are on file", async (_label, directoryOnly) => {
    mocks.directoryOnly = directoryOnly;
    const html = await renderHub();
    expect(html).not.toContain('id="scholarships"');
  });
});
