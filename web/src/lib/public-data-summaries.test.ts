// PRD 041: the `trends` and `insight` blocks on /api/schools/{id}/facts and
// MCP get_school_facts. Supabase is faked per table; no network.

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SchoolTrendYearRow } from "./trend-years";

const queryMocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(async () => null),
  fetchInstitutionCoverage: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolFederalBaselineIndex: vi.fn(),
  fetchSchoolFederalFacts: vi.fn(),
  fetchScorecardByIpedsId: vi.fn(),
  fetchScorecardByIpedsIds: vi.fn(),
  fetchFsaNonpaymentBySchoolId: vi.fn(),
}));

type Result = { data: unknown; error: unknown };
const tables = vi.hoisted(() => ({
  responses: {} as Record<string, Result | (() => never)>,
  calls: [] as { table: string; filters: [string, unknown][] }[],
}));

const queryReads = vi.hoisted(() => ({ mismatched: new Set<string>() }));
vi.mock("./source-mismatch", () => ({
  withoutMismatched: async (_client: unknown, rows: Record<string, unknown>[], key = "document_id") =>
    rows.filter((row) => !queryReads.mismatched.has(String(row[key]))),
}));
vi.mock("./queries", () => queryMocks);
vi.mock("./supabase-friendly-api", () => ({
  friendlyApiSupabase: {
    from: (table: string) => {
      const call = { table, filters: [] as [string, unknown][] };
      tables.calls.push(call);
      const respond = (): Promise<Result> => {
        const r = tables.responses[table];
        if (typeof r === "function") return Promise.reject(new Error("statement timeout"));
        return Promise.resolve(r ?? { data: null, error: null });
      };
      const query: Record<string, unknown> = {};
      for (const method of ["select", "gte", "is", "order", "limit", "in", "abortSignal"]) query[method] = () => query;
      query.eq = (column: string, value: unknown) => {
        call.filters.push([column, value]);
        return query;
      };
      query.maybeSingle = () => respond().then((r) => ({ ...r, data: Array.isArray(r.data) ? (r.data[0] ?? null) : r.data }));
      query.then = (resolve: (r: Result) => unknown, reject: (e: unknown) => unknown) => respond().then(resolve, reject);
      return query;
    },
    rpc: vi.fn(),
  },
}));
vi.mock("./supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources" }));

import { compareSchools, getSchoolFacts } from "./public-data";
import { callMcpTool } from "./mcp/call-tool";
import { dataLicenseFields } from "./data-license";

const trendRow = (metric: SchoolTrendYearRow["metric_key"], source: SchoolTrendYearRow["source"], year: number, value: number, extra: Partial<SchoolTrendYearRow> = {}): SchoolTrendYearRow => ({
  school_id: "alpha", ipeds_id: "100001", metric_key: metric, academic_year: `${year}-${String((year + 1) % 100).padStart(2, "0")}`, year_start: year,
  value_numeric: value, unit: metric === "admit_rate" ? "rate" : "usd", source, source_year_label: `${year}-${(year + 1) % 100} ${source.toUpperCase()}`,
  gate_status: "passed", gate_reason: "unchanged", is_level_only: metric === "avg_net_price", combined_filing: false,
  source_document_id: source === "cds" ? `doc-${year}` : null, ...extra,
});

const ROWS = [
  trendRow("admit_rate", "cds", 2021, 0.4),
  trendRow("admit_rate", "cds", 2022, 0.31),
  trendRow("admit_rate", "cds", 2023, 0.27),
  trendRow("admit_rate", "cds", 2025, 0.24),
  trendRow("avg_net_price", "scorecard", 2019, 31500),
];
const PUBLISHED = {
  school_id: "alpha",
  paragraph_text: "Alpha College admitted 24% of applicants for fall 2025, down 7 points from 31% for fall 2022 (Common Data Set).",
  source_summary: "Based on CDS 2022–23 to 2025–26",
  updated_with_cds_year: "2025–26",
  published_at: "2026-12-04T00:00:00Z",
  public_visible: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  tables.calls.length = 0;
  tables.responses = {};
  queryReads.mismatched = new Set();
  queryMocks.fetchSchoolDocuments.mockResolvedValue([]);
  queryMocks.fetchSchoolFederalFacts.mockResolvedValue([]);
  queryMocks.fetchFsaNonpaymentBySchoolId.mockResolvedValue(null);
  queryMocks.fetchScorecardByIpedsId.mockResolvedValue(null);
  queryMocks.fetchScorecardByIpedsIds.mockResolvedValue(new Map());
  queryMocks.fetchInstitutionCoverage.mockImplementation(async (schoolId: string) => ({ school_id: schoolId, school_name: "Alpha College", ipeds_id: "100001" }));
});

// PRD 050: stored trend rows of a retained school are dropped as they are read.
describe("retained school trends", () => {
  const row = (stamp: object) => ({ ipeds_id: "100001", scorecard_data_year: "2022-23", ...stamp }) as never;
  const metrics = async (options?: Parameters<typeof getSchoolFacts>[1]) => {
    tables.responses.school_trend_years = { data: ROWS, error: null };
    const payload = await getSchoolFacts("alpha", options);
    return { payload: payload!, keys: payload!.trends!.metrics.map((m) => m.metric) };
  };

  // "acceptance_rate" is a CDS field: the request loads no Scorecard row of its own.
  it.each([undefined, { fields: ["acceptance_rate"] }])("leave Scorecard points out (%o)", async (options) => {
    queryMocks.fetchScorecardByIpedsId.mockResolvedValue(row({ release_id: "2026-03-23", is_current_release: false }));
    expect((await metrics(options)).keys).toEqual(["admit_rate"]);
    expect(queryMocks.fetchScorecardByIpedsId).toHaveBeenCalledWith("100001");
  });

  it("keep them for current and pre-load rows", async () => {
    for (const stamp of [{ release_id: "2026-06-10", is_current_release: true }, { release_id: null, is_current_release: false }]) {
      queryMocks.fetchScorecardByIpedsId.mockResolvedValue(row(stamp));
      expect((await metrics({ fields: ["acceptance_rate"] })).keys).toEqual(["admit_rate", "avg_net_price"]);
    }
  });

  it("leave them out, with a warning, when the stamp read fails", async () => {
    queryMocks.fetchScorecardByIpedsId.mockRejectedValue(new Error("timeout"));
    const { payload, keys } = await metrics({ fields: ["acceptance_rate"] });
    expect(keys).toEqual(["admit_rate"]);
    expect(payload.warnings?.join(" ")).toContain("College Scorecard");
  });
});

describe("getSchoolFacts trends and insight", () => {
  it("adds the trends block (fall 2022 on, Scorecard level kept) and the published insight", async () => {
    tables.responses.school_trend_years = { data: ROWS, error: null };
    tables.responses.school_insights = { data: [PUBLISHED], error: null };
    const payload = await getSchoolFacts("alpha");
    const admit = payload!.trends!.metrics.find((m) => m.metric === "admit_rate")!;
    expect(admit.segments.flatMap((s) => s.points.map((p) => p.year_start))).toEqual([2022, 2023, 2025]);
    expect(admit.segments).toHaveLength(2); // the 2024 gap breaks the line
    expect(admit.latest).toMatchObject({ year_start: 2025, value: 0.24, source: "cds" });
    expect(payload!.trends!.metrics.find((m) => m.metric === "avg_net_price")).toMatchObject({ is_level_only: true, latest: { year_start: 2019 } });
    expect(payload!.insight).toMatchObject({ paragraph: PUBLISHED.paragraph_text, source_summary: PUBLISHED.source_summary, updated_with_cds_year: "2025–26", license: "CC-BY-4.0" });
    // The nested data_license block stays; no top-level license.
    expect(payload).toMatchObject(dataLicenseFields());
    expect(payload).not.toHaveProperty("license");
  });

  it("#712: leaves trend values read from a replaced file out of the block", async () => {
    tables.responses.school_trend_years = { data: ROWS, error: null };
    queryReads.mismatched = new Set(["doc-2025"]);
    const payload = await getSchoolFacts("alpha");
    const admit = payload!.trends!.metrics.find((m) => m.metric === "admit_rate")!;
    expect(admit.latest).toMatchObject({ year_start: 2023 });
  });

  it("asks for passing trend rows and published insights only", async () => {
    tables.responses.school_trend_years = { data: ROWS, error: null };
    await getSchoolFacts("alpha");
    const trends = tables.calls.find((c) => c.table === "school_trend_years")!;
    const insight = tables.calls.find((c) => c.table === "school_insights")!;
    expect(trends.filters).toEqual(expect.arrayContaining([["school_id", "alpha"], ["gate_status", "passed"]]));
    expect(insight.filters).toEqual(expect.arrayContaining([["school_id", "alpha"], ["public_visible", true]]));
  });

  it("never returns a hidden draft, even if a misapplied policy lets it through", async () => {
    tables.responses.school_insights = { data: [{ ...PUBLISHED, public_visible: false }], error: null };
    const payload = await getSchoolFacts("alpha");
    expect(payload!.insight).toBeNull();
  });

  it("keeps working before the migrations are applied (PGRST205, 42P01) and on a timeout", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    tables.responses.school_trend_years = { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.school_trend_years' in the schema cache" } };
    tables.responses.school_insights = { data: null, error: { code: "42P01", message: 'relation "public.school_insights" does not exist' } };
    const payload = await getSchoolFacts("alpha");
    expect(payload).toMatchObject({ school_id: "alpha", trends: null, insight: null });
    expect(warn).not.toHaveBeenCalled();

    tables.responses.school_trend_years = (() => { throw new Error("x"); }) as never;
    const again = await getSchoolFacts("alpha");
    expect(again).toMatchObject({ trends: null });
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("compareSchools never reads trends or insights", async () => {
    queryMocks.fetchSchoolDocuments.mockResolvedValue([]);
    const compared = await compareSchools(["alpha"], { fields: ["avg_net_price"] });
    expect(tables.calls.some((c) => c.table === "school_trend_years" || c.table === "school_insights")).toBe(false);
    expect(compared.rows).toHaveLength(1);
  });

  it("MCP get_school_facts carries the same blocks", async () => {
    tables.responses.school_trend_years = { data: ROWS, error: null };
    tables.responses.school_insights = { data: [PUBLISHED], error: null };
    const payload = (await callMcpTool("get_school_facts", { school_id: "alpha" })) as Awaited<ReturnType<typeof getSchoolFacts>>;
    expect(payload!.insight!.paragraph).toBe(PUBLISHED.paragraph_text);
    expect(payload!.trends!.metrics.map((m) => m.metric)).toEqual(["admit_rate", "avg_net_price"]);
  });
});
