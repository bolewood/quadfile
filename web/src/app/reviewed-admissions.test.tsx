import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prerender } from "react-dom/static";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { series, trendRow } from "@/lib/__fixtures__/trend-row-fixtures";
import type { SchoolTrendYearRow } from "@/lib/trend-years";

// A reviewed C1 answer reaches stored trend rows and the year's share image
// without a trend rebuild. Every school, filing and figure here is fictional.

const mocks = vi.hoisted(() => ({
  history: {} as Record<string, Record<string, unknown>>,
  checks: [] as unknown[],
  docs: [] as Record<string, unknown>[],
  trendRows: [] as unknown[],
  federal: [] as unknown[],
  facts: [] as unknown[],
  extract: {} as Record<string, unknown>,
}));
vi.mock("@/data/cds-history.json", () => ({ default: mocks.history }));
vi.mock("@/data/source-checks.json", () => ({ default: mocks.checks }));
vi.mock("@/lib/almanac-pilot", () => ({ showAlmanac: () => true }));
vi.mock("@/lib/finance-preview", () => ({ financePreview: () => null }));
vi.mock("@/lib/finance-pilot", () => ({ financePilot: () => null }));
vi.mock("@/lib/scholarships-data", () => ({ fetchScholarshipsBySchoolId: vi.fn(async () => ({ programs: [], names: {} })) }));
vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async (id: string) => id),
  fetchSchoolDocuments: vi.fn(async () => mocks.docs),
  fetchDocumentsBySchoolAndYear: vi.fn(async (_: string, year: string) => mocks.docs.filter((d) => d.canonical_year === year)),
  fetchSchoolTrendYears: vi.fn(async () => mocks.trendRows),
  fetchSchoolFederalFacts: vi.fn(async () => mocks.federal),
  fetchSchoolYearFacts: vi.fn(async () => mocks.facts),
  fetchSchoolYearFactsUnchecked: vi.fn(async () => mocks.facts),
  fetchExtract: vi.fn(async () => mocks.extract),
  fetchSourceSha256: vi.fn(async () => "a".repeat(64)),
  fetchChangeEventsBySchoolId: vi.fn(async () => []),
  ...Object.fromEntries(
    ["fetchScorecardByIpedsId", "fetchInstitutionCoverage", "fetchBrowserRowBySchoolId", "fetchAvgGpaBySchoolId",
      "fetchAdmissionStrategyBySchoolId", "fetchAdmissionStrategyByDocumentId", "fetchMeritProfileBySchoolId",
      "fetchFsaNonpaymentBySchoolId", "fetchSchoolBrandColors", "fetchSchoolInsight"].map((name) => [name, vi.fn(async () => null)]),
  ),
}));
vi.mock("next/og", () => ({
  ImageResponse: class {
    constructor(public element: unknown) {}
  },
}));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import { approvedTrends, cdsHistory, type HistoryManifest } from "@/lib/cds-history";
import { fetchDocumentsBySchoolAndYear } from "@/lib/queries";
import SchoolPage from "./schools/[school_id]/page";
import ShareImage from "./schools/[school_id]/[year]/opengraph-image";
import SchoolYearPage from "./schools/[school_id]/[year]/page";

const SCHOOL = "example";
const digest = (fall: number) => String(fall).padStart(64, "a");
const edition = (fall: number) => `${fall}-${(fall + 1) % 100}`;
type Counts = { applied?: number | null; admitted?: number | null; enrolled?: number | null };

/** Records a reviewed C1 answer for one fall's filing. Null is a blank in the review. */
function review(fall: number, counts: Counts, extra: Record<string, unknown> = {}) {
  const field = (value: number | null = null) => ({ value, status: "Reported" });
  const { applied, admitted, enrolled } = counts;
  (mocks.history[SCHOOL] ??= {})[`${SCHOOL}-${edition(fall)}`] = {
    year: edition(fall), pdf: digest(fall), edition: "b".repeat(64), annualCells: {},
    topics: [{
      topic: "C1", period: `Fall ${fall}`, pages: [1], path: null, reason: null,
      share: applied && admitted ? admitted / applied : null,
      fields: { applied: field(applied), admitted: field(admitted), enrolled: field(enrolled) },
      ...extra,
    }],
  };
}

/** Stored before the review: fall 2022's 2,700 admitted should read 1,800. */
const stored = () => [
  ...series("applicants", { 2022: 10_000, 2023: 10_000, 2024: 10_000, 2025: 10_000 }),
  ...series("admitted", { 2022: 2_700, 2023: 1_900, 2024: 1_800, 2025: 1_700 }),
  ...series("enrolled", { 2022: 900, 2023: 950, 2024: 900, 2025: 850 }),
  ...series("admit_rate", { 2022: 0.27, 2023: 0.19, 2024: 0.18, 2025: 0.17 }),
  ...series("enrolled_share", { 2022: 900 / 2_700, 2023: 0.5, 2024: 0.5, 2025: 0.5 }),
  ...series("ed_applicants", { 2022: 1_234 }),
  ...series("ed_admitted", { 2022: 321 }),
  ...series("sat_submit_rate", { 2022: 0.41, 2023: 0.42, 2024: 0.43 }),
  ...series("avg_need_grant", { 2022: 48_000, 2023: 50_000, 2024: 52_500 }),
  ...series("sticker_price_in_state", { 2022: 71_200, 2023: 74_000 }, "ipeds"),
];

beforeEach(() => {
  delete mocks.history[SCHOOL];
  mocks.checks.length = 0;
  mocks.federal = [];
  mocks.facts = [];
  mocks.trendRows = stored();
  mocks.docs = [2025, 2024, 2023, 2022].map((fall) => ({
    document_id: `${SCHOOL}-${edition(fall)}`, school_id: SCHOOL, school_name: "Example College", ipeds_id: "100001",
    canonical_year: edition(fall), cds_year: edition(fall), extraction_status: "extracted", participation_status: "published",
    data_quality_flag: null, removed_at: null, sub_institutional: null, source_format: "pdf_flat",
    source_storage_path: `example/${digest(fall)}.pdf`, source_url: "https://example.invalid/cds.pdf",
  }));
  // Admitted was misread as 2,700. Read with the layout of the
  // report's own year, the men's rows look like totals (900 of 6,000, 15.0%).
  mocks.extract = {
    canonical: { producer: "tier4_docling", producer_version: "1", notes: { schema_version: "2025-26" } },
    mergedValues: {
      "C.101": { value: "6000" }, "C.102": { value: "4000" }, "C.104": { value: "900" }, "C.105": { value: "1800" },
      "C.107": { value: "450" }, "C.108": { value: "450" },
      "C.116": { value: "10000" }, "C.117": { value: "2700" }, "C.118": { value: "900" },
    },
  };
});

// The pages hold async components, which renderToStaticMarkup cannot wait for.
const render = async (page: ReactElement) =>
  (await new Response((await prerender(page)).prelude).text()).replace(/<!-- -->/g, "");
const hub = async () => render(await SchoolPage({ params: Promise.resolve({ school_id: SCHOOL }) }));
const ADMINISTRATIVE = [{
  field_key: "sector", value_label: "Administrative unit", release_type: "final", collection_year: "2024-25",
  quality_flag: "reported", display_group: "Identity", field_label: "Sector", display_value: "Administrative unit",
}];
const band = (html: string, key: string) => html.split(`data-band-key="${key}"`)[1].split("data-band-key=")[0];
const block = (html: string, testid: string) => html.split(`data-testid="${testid}"`)[1]?.split("</table>")[0];
const chart = (html: string) => block(html, "trend-admissions");
const chartRow = (html: string, fall: number) =>
  chart(html)!.split("<tbody>")[1].split("<tr>").find((row) => row.includes(`>${fall}<`) || row.includes(`Fall ${fall}`))!
    .replace(/<[^>]+>/g, " ").trim().split(/\s+/).slice(-3);
const anchors = (html: string) => html.split('id="admissions-trends"').length - 1;

describe("the school hub after a review", () => {
  it("corrects the trend deltas of the reviewed filing and nothing beside them", async () => {
    const before = await hub();
    expect(band(before, "admit_rate")).toContain("−10 pts since fall 2022");
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const after = await hub();
    expect(band(after, "admit_rate")).toContain("−1 pts since fall 2022");
    expect(band(after, "need_grant")).toBe(band(before, "need_grant"));
    expect(block(after, "trend-cost-aid")).toBe(block(before, "trend-cost-aid"));
    // Backing the review out restores the page.
    delete mocks.history[SCHOOL];
    expect(await hub()).toBe(before);
  });

  it.each([[1, [2022]], [2, [2022, 2023]]])("keeps the multi-year chart beside %i reviewed fall(s)", async (_, falls) => {
    for (const fall of falls) review(fall, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const html = await hub();
    expect(chartRow(html, 2022)).toEqual(["10,000", "1,800", "900"]);
    expect(chartRow(html, 2025)).toEqual(["10,000", "1,700", "850"]);
    expect(anchors(html)).toBe(1);
    // The reviewed chapter keeps the anchor that fall links point to.
    expect(html).toContain('<section class="al-chapter" id="admissions-trends">');
  });

  it("gives way to a reviewed series long enough to draw its own chart", async () => {
    for (const fall of [2022, 2023, 2024]) review(fall, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const html = await hub();
    expect(chart(html)).toBeUndefined();
    expect(anchors(html)).toBe(1);
    expect(html).toContain('data-testid="trend-cost-aid"');
  });

  it("keeps the anchor on the trend chart without a review", async () => {
    const html = await hub();
    expect(anchors(html)).toBe(1);
    expect(html).toContain('<div id="admissions-trends"');
  });

  it("ignores a review of another file", async () => {
    const before = await hub();
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    mocks.history[SCHOOL][`${SCHOOL}-2022-23`] = { ...(mocks.history[SCHOOL][`${SCHOOL}-2022-23`] as object), pdf: "c".repeat(64) };
    expect(await hub()).toBe(before);
  });

  it("leaves a gap for a withheld count and its rate", async () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 }, { withhold: ["enrolled"] });
    const html = await hub();
    expect(chartRow(html, 2022)).toEqual(["10,000", "1,800", "—"]);
    expect(band(html, "enrolled_share")).toContain("since fall 2023");
  });

  it("charts only what an incomplete or incomparable review supports", async () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: null });
    expect(chartRow(await hub(), 2022)).toEqual(["10,000", "1,800", "—"]);
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 }, { share: null, reason: "Two classes share this table." });
    const html = await hub();
    expect(chart(html)).toBeDefined();
    expect(chart(html)).not.toContain("2022");
  });

  it("never restores a count the trend gate left out", async () => {
    mocks.trendRows = stored().filter((row) => !(row.year_start === 2022 && ["applicants", "admitted"].includes(row.metric_key)));
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    expect(chartRow(await hub(), 2022)).toEqual(["—", "—", "900"]);
  });

  it("shows an administrative unit no campus admissions", async () => {
    mocks.federal = ADMINISTRATIVE;
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const html = await hub();
    expect(chart(html)).toBeUndefined();
    expect(anchors(html)).toBe(0);
    expect(html).not.toMatch(/data-band-key="(admit_rate|enrolled_share)"/);
  });
});

describe("approvedTrends on stored C1 rows", () => {
  const apply = (rows: SchoolTrendYearRow[] = stored()) => approvedTrends(rows, cdsHistory(SCHOOL, mocks.docs as unknown as HistoryManifest[]));
  const at = (rows: SchoolTrendYearRow[], metric: string, fall = 2022) =>
    rows.find((r) => r.metric_key === metric && r.year_start === fall)!.value_numeric;

  it("changes only the reviewed filing's C1 rows and keeps its Early Decision pair", () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const before = stored(), after = apply();
    const changed = after.filter((row, i) => JSON.stringify(row) !== JSON.stringify(before[i]));
    expect(changed.map((r) => [r.metric_key, r.year_start, r.value_numeric])).toEqual([
      ["admitted", 2022, 1_800], ["admit_rate", 2022, 0.18], ["enrolled_share", 2022, 0.5],
    ]);
    expect([at(after, "ed_applicants"), at(after, "ed_admitted")]).toEqual([1_234, 321]);
    expect(apply(after)).toEqual(after);
  });

  it("drops a stored rate when half its reviewed pair moved and the other half is blank", () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: null });
    const rows = apply();
    expect([at(rows, "admit_rate"), at(rows, "enrolled"), at(rows, "enrolled_share")]).toEqual([0.18, 900, null]);
    review(2022, { applied: 10_000, admitted: 2_700, enrolled: null });
    expect(at(apply(), "enrolled_share")).toBe(900 / 2_700);
  });

  it("holds a rate whose count is withheld", () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 }, { withhold: ["admitted"] });
    const rows = apply();
    expect(["applicants", "admitted", "admit_rate", "enrolled", "enrolled_share"].map((m) => at(rows, m))).toEqual([10_000, null, null, 900, null]);
  });

  it("leaves suppressed rows suppressed", () => {
    review(2022, { applied: 10_000, admitted: 1_800, enrolled: 900 });
    const row = trendRow("admitted", 2022, null);
    expect(apply([row])).toEqual([row]);
  });
});

describe("the year's share image", () => {
  const image = async (year = "2022-23") => {
    const response = await ShareImage({ params: Promise.resolve({ school_id: SCHOOL, year }) });
    return renderToStaticMarkup((response as unknown as { element: ReactElement }).element);
  };
  const reviewed = { applied: 10_000, admitted: 1_800, enrolled: 900 };
  const project = (admitted: number) => [{
    document_id: `${SCHOOL}-2022-23`, canonical_year: "2022-23", yearStart: 2022, ipeds_id: "100001",
    applied: 10_000, admitted, enrolledFirstYear: 900,
  }];

  it("shows the reviewed rate, as the year page does", async () => {
    expect(await image()).toContain("27.0%");
    review(2022, reviewed);
    expect(await image()).toContain("18.0%");
    expect(await image()).toContain("10,000");
    expect(await image()).not.toContain("15.0%");
    const page = await render(await SchoolYearPage({ params: Promise.resolve({ school_id: SCHOOL, year: "2022-23" }) }));
    expect(page).toContain("18.0%");
    expect(page).not.toContain("27.0%");
    // Another year's image does not move.
    expect(await image("2023-24")).toContain("27.0%");
  });

  it("starts from the same projected counts as the hub and year page", async () => {
    mocks.facts = project(2_650);
    mocks.extract = { ...mocks.extract, mergedValues: {} };
    expect(await image()).toContain("26.5%");
    review(2022, reviewed);
    expect(await image()).toContain("18.0%");
  });

  it("ignores a review of another file", async () => {
    review(2022, reviewed);
    mocks.docs = mocks.docs.map((doc) => ({ ...doc, source_storage_path: `example/${"c".repeat(64)}.pdf` }));
    expect(await image()).toContain("27.0%");
  });

  it("shows no figures when the extraction read another file", async () => {
    review(2022, reviewed);
    mocks.facts = project(2_700);
    mocks.extract = { canonical: null, mergedValues: {}, sourceMismatch: true };
    const html = await image();
    expect(html).toContain("Example College");
    expect(html).not.toMatch(/Acceptance Rate|Applications/);
  });

  it("does not restore a count the gate withheld", async () => {
    mocks.extract = { ...mocks.extract, mergedValues: {} };
    review(2022, reviewed);
    expect(await image()).not.toMatch(/Acceptance Rate|Applications/);
  });

  it("keeps editorial holds and source-check holds", async () => {
    review(2022, reviewed, { withhold: ["admitted", "admit_rate"] });
    expect(await image()).not.toContain("Acceptance Rate");
    expect(await image()).toContain("10,000");
    review(2022, reviewed);
    mocks.checks.push({
      document_id: `${SCHOOL}-2022-23`, metric: "applicants", verdict: "stored_wrong", stored_value: 1,
      source_sha256: "a".repeat(64), extraction_version: "tier4_docling-1",
    });
    expect(await image()).not.toMatch(/Acceptance Rate|Applications/);
  });

  it("shows an administrative unit no admissions", async () => {
    mocks.federal = ADMINISTRATIVE;
    review(2022, reviewed);
    expect(await image()).not.toMatch(/Acceptance Rate|Applications/);
  });

  it("draws nothing for a removed report", async () => {
    review(2022, reviewed);
    vi.mocked(fetchDocumentsBySchoolAndYear).mockResolvedValueOnce([]);
    expect(await image()).not.toMatch(/Example College|Acceptance Rate/);
  });
});
