// PRD 046 benchmark: the neutral 15-school deck, driven only through the
// hosted POST /api/mcp JSON-RPC handler, over the recorded real fixture
// (__fixtures__/compare-15-schools.json, including its C12 GPA rows).
// Supabase and the per-school cached queries are faked; the Discovery
// dataset and the early-round store are the real checked-in files.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fixture from "../__fixtures__/compare-15-schools.json";
import retiredAliases from "../../data/school-redirects.json";
import { resolveRetiredSchoolAlias } from "../school-alias";

type Row = Record<string, any>;

const CANONICAL_15 = fixture.school_ids;
/** The benchmark as a family types it: six natural slugs are not canonical. */
const NATURAL_15 = [
  "mit", "yale", "brown", "cornell", "wustl", "bu", "uva", "ut-austin", "georgia-tech",
  "uiuc", "amherst", "williams", "swarthmore", "howard", "spelman",
];

const queryMocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(),
  fetchInstitutionCoverage: vi.fn(),
  fetchInstitutionCoverageByIpedsId: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolFederalBaselineIndex: vi.fn(),
  fetchSchoolFederalFacts: vi.fn(),
  fetchScorecardByIpedsIds: vi.fn(),
  fetchFsaNonpaymentBySchoolId: vi.fn(),
}));

const db = vi.hoisted(() => ({
  calls: [] as Array<{ table: string; filters: Record<string, string[]>; limit: number | null; abortSignal: boolean }>,
  rows: {} as Record<string, Row[]>,
  failing: new Set<string>(),
}));

vi.mock("../queries", () => queryMocks);
vi.mock("../supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("../supabase-friendly-api", () => ({
  friendlyApiSupabase: {
    from: (table: string) => {
      const call = { table, filters: {} as Record<string, string[]>, limit: null as number | null, abortSignal: false };
      db.calls.push(call);
      const query: Record<string, unknown> = {};
      for (const method of ["select", "gte", "is", "eq", "order"]) query[method] = () => query;
      query.in = (column: string, values: string[]) => {
        call.filters[column] = values;
        return query;
      };
      query.limit = (n: number) => {
        call.limit = n;
        return query;
      };
      query.abortSignal = (signal: AbortSignal) => {
        call.abortSignal = signal instanceof AbortSignal;
        return query;
      };
      query.then = (resolve: (r: unknown) => unknown) => {
        if (db.failing.has(table)) {
          return Promise.resolve({ data: null, error: { message: "canceling statement due to statement timeout" } }).then(resolve);
        }
        const data = (db.rows[table] ?? [])
          .filter((row) => Object.entries(call.filters).every(([column, values]) => values.includes(row[column])))
          .sort(
            (a, b) =>
              (b.year_start ?? 0) - (a.year_start ?? 0) ||
              String(b.schema_version ?? "").localeCompare(String(a.schema_version ?? "")),
          )
          .slice(0, call.limit ?? undefined);
        return Promise.resolve({ data, error: null }).then(resolve);
      };
      return query;
    },
    rpc: vi.fn(),
  },
}));
vi.mock("../early-index-data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../early-index-data")>();
  const { allBindingEdSchools } = await import("../early-rounds");
  return {
    ...actual,
    loadEarlyIndex: vi.fn(async () =>
      actual.buildEarlyIndex(allBindingEdSchools(), db.rows.school_browser_rows as never, []),
    ),
  };
});

import { POST as mcpRoute } from "../../app/api/mcp/route";
import { GET as bandsRoute } from "../../app/api/shortlist/positioning-bands/route";
import { COMPARE_VIEW_NAMES } from "../compare/request";
import { GPA_BATCH_WARNING, POSITIONING_RULES, type PositioningSchool } from "../shortlist/positioning-bands";
import { ABOVE_RANGE_DELTA, LOW_SUBMIT_RATE, STALE_CDS_YEAR_AGE, SUB_15_ADMIT_RATE } from "../positioning";

const byId = <T extends Row>(rows: T[]) => (id: string) => rows.filter((row) => row.school_id === id);
const bytes = (text: string) => Buffer.byteLength(text, "utf8");
const BUDGET = 18 * 1024;
const HEADROOM = 1024;

beforeAll(() => {
  // stale_cds depends on today's date: freeze it at the fixture's recording day.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  db.calls.length = 0;
  db.failing.clear();
  db.rows = {
    school_browser_rows: fixture.browser_rows,
    school_merit_profile: fixture.merit_rows,
    cds_fields: fixture.c12_rows,
  };
  queryMocks.fetchCanonicalSchoolId.mockImplementation(async (id: string) => resolveRetiredSchoolAlias(id, retiredAliases) ?? null);
  queryMocks.fetchSchoolDocuments.mockImplementation(async (id: string) => byId(fixture.documents as Row[])(id));
  queryMocks.fetchInstitutionCoverage.mockImplementation(
    async (id: string) => (fixture.coverage as Row[]).find((row) => row.school_id === id) ?? null,
  );
  queryMocks.fetchSchoolFederalFacts.mockImplementation(async (id: string) => byId(fixture.federal_facts as Row[])(id));
  queryMocks.fetchFsaNonpaymentBySchoolId.mockImplementation(
    async (id: string) => (fixture.nonpayment as Row[]).find((row) => row.school_id === id) ?? null,
  );
  queryMocks.fetchScorecardByIpedsIds.mockImplementation(async (ids: Array<string | null>) => {
    const out = new Map<string, Row>();
    for (const row of fixture.scorecard as Row[]) if (ids.includes(row.ipeds_id)) out.set(row.ipeds_id, row);
    return out;
  });
});

let rpcId = 0;
/** One tools/call through the hosted route, as an MCP client sends it. Returns the tool text. */
async function callTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
  rpcId += 1;
  const response = await mcpRoute(
    new Request("https://www.quadfile.org/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${rpcId % 250}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: rpcId, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  expect(response.status).toBe(200);
  const body = (await response.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  return { text: body.result.content[0].text, isError: body.result.isError === true };
}

/** The newest projected row per school, as fetchBrowserFactsRows picks it. */
function newestRow(schoolId: string): Row {
  return (fixture.browser_rows as Row[])
    .filter((row) => row.school_id === schoolId)
    .sort((a, b) => b.year_start - a.year_start || String(b.document_id).localeCompare(String(a.document_id)))[0];
}

describe("PRD 046 benchmark: the 15-school deck through POST /api/mcp", () => {
  it("builds the whole deck in 5 calls, recovering all natural slugs via did_you_mean", async () => {
    const calls: string[] = [];
    const call = async (name: string, args: Record<string, unknown>) => {
      calls.push(name);
      const result = await callTool(name, args);
      expect(result.isError).toBe(false);
      return JSON.parse(result.text);
    };

    // 1. Overview with the slugs as a family types them.
    const first = await call("compare_schools", { school_ids: NATURAL_15, view: "overview" });
    const unknown = (first.schools as Array<{ school_id: string; found: boolean; did_you_mean?: Array<{ school_id: string }> }>)
      .filter((school) => !school.found);
    const corrections = Object.fromEntries(unknown.map((school) => [school.school_id, school.did_you_mean?.[0]?.school_id]));
    for (const [natural, canonical] of [
      ["wustl", "washington-university-in-st-louis"],
      ["bu", "boston-university"],
      ["howard", "howard-university"],
      ["spelman", "spelman-college"],
    ]) {
      expect(corrections[natural]).toBe(canonical);
    }
    const corrected = NATURAL_15.map((id) => corrections[id] ?? id);
    expect(new Set(corrected)).toEqual(new Set(CANONICAL_15));

    // 2-4. Admissions, cost/aid and academic bands on the corrected list.
    const admissions = await call("compare_schools", { school_ids: corrected, view: "admissions" });
    const cost = await call("compare_schools", { school_ids: corrected, view: "cost_aid" });
    const bands = await call("get_positioning_bands", { school_ids: corrected });
    // 5. Overview for the schools the first call could not resolve.
    const rest = await call("compare_schools", { school_ids: Object.values(corrections), view: "overview" });

    expect(calls).toHaveLength(5);
    for (const payload of [admissions, cost, bands]) {
      expect(payload.unknown_school_ids).toEqual([]);
      expect(payload).not.toHaveProperty("warnings");
    }
    expect(rest.unknown_school_ids).toEqual([]);
    expect(rest.schools).toHaveLength(unknown.length);
  });

  for (const view of COMPARE_VIEW_NAMES) {
    it(`keeps the compact ${view} view at or under 18 KB with 1 KB of headroom`, async () => {
      const { text } = await callTool("compare_schools", { school_ids: CANONICAL_15, view });
      const size = bytes(text);
      console.info(`[benchmark] ${view}: ${size} B`);
      expect(JSON.parse(text).format).toBe("compact");
      expect(size).toBeLessThanOrEqual(BUDGET - HEADROOM);
    });
  }

  it("never emits usn_rank anywhere in the deck", async () => {
    const texts = await Promise.all([
      ...COMPARE_VIEW_NAMES.map((view) => callTool("compare_schools", { school_ids: CANONICAL_15, view })),
      callTool("get_positioning_bands", { school_ids: CANONICAL_15 }),
    ]);
    for (const { text } of texts) expect(text).not.toMatch(/usn_rank|usn rank|U\.S\. News/i);
  });
});

describe("get_positioning_bands on the 15-school fixture", () => {
  async function bands() {
    const { text, isError } = await callTool("get_positioning_bands", { school_ids: CANONICAL_15 });
    expect(isError).toBe(false);
    return { text, payload: JSON.parse(text) as { schools: PositioningSchool[]; [key: string]: any } };
  }

  it("is compact JSON and stays small for 15 schools", async () => {
    const { text, payload } = await bands();
    console.info(`[benchmark] get_positioning_bands 15 schools: ${bytes(text)} B`);
    expect(text).not.toContain("\n");
    expect(payload.format).toBe("positioning_bands");
    expect(bytes(text)).toBeLessThanOrEqual(12 * 1024);
  });

  it("returns each school's newest CDS bands, as the compare pipeline reads them", async () => {
    const { payload } = await bands();
    expect(payload.schools.map((school) => school.school_id)).toEqual(CANONICAL_15);
    for (const school of payload.schools) {
      const row = newestRow(school.school_id);
      expect(school.found).toBe(true);
      expect(school.cds_year).toBe(row.canonical_year);
      expect(school.source_ref).toBe(`${school.school_id}:cds:${row.canonical_year}`);
      const ref = payload.source_refs[school.source_ref!];
      expect(ref).toBeDefined();
      // The mirror link comes from the layer template unless this filing's differs.
      const archive =
        ref.archive_url === undefined
          ? payload.source_layers.cds.archive_url.replace("{school_id}", school.school_id).replace("{vintage}", row.canonical_year)
          : ref.archive_url;
      expect(archive).toBe(row.archive_url?.replace("https://www.collegedata.fyi", "https://www.quadfile.org") ?? archive);
      if (!school.flags?.sat) {
        expect(school.sat).toEqual({
          p25: row.sat_composite_p25,
          p50: row.sat_composite_p50,
          p75: row.sat_composite_p75,
          submit_rate: row.sat_submit_rate,
        });
      }
      if (!school.flags?.act) {
        expect(school.act).toEqual({
          p25: row.act_composite_p25,
          p50: row.act_composite_p50,
          p75: row.act_composite_p75,
          submit_rate: row.act_submit_rate,
        });
      }
      if (!school.flags?.acceptance_rate) {
        expect(school.acceptance_rate).toBeCloseTo(row.acceptance_rate, 4);
      }
    }
    const mit = payload.schools.find((school) => school.school_id === "mit")!;
    expect(mit.sat).toEqual({ p25: 1520, p50: 1550, p75: 1570, submit_rate: 0.83 });
    expect(mit.acceptance_rate).toBe(0.0456);
  });

  it("reads C12 GPA by the same CDS document, newest schema first, gating zeros and parse errors", async () => {
    const { payload } = await bands();
    const gpa = Object.fromEntries(
      payload.schools.map((school) => [school.school_id, [school.avg_hs_gpa, school.hs_gpa_submit_rate, school.flags?.avg_hs_gpa ?? null]]),
    );
    expect(gpa["georgia-tech"]).toEqual([4.17, 0.9531, null]);
    expect(gpa["howard-university"]).toEqual([3.68, 1, null]);
    expect(gpa["spelman-college"]).toEqual([3.96, 0.99, null]);
    expect(gpa["boston-university"]).toEqual([3.86, 0.14, null]);
    // Only a submit share was filed for 2025-26.
    expect(gpa["williams-college"]).toEqual([null, 0.7425, null]);
    // A "-" in the form is a parse error: no value.
    expect(gpa.cornell).toEqual([null, null, null]);
    // The 2024-25 GPA belongs to another filing: never borrowed for 2025-26 bands.
    expect(gpa["washington-university-in-st-louis"]).toEqual([null, null, null]);
    expect(gpa.mit).toEqual([null, null, null]);
    // One bounded cds_fields read for all 15 documents.
    const c12 = db.calls.filter((call) => call.table === "cds_fields");
    expect(c12).toHaveLength(1);
    expect(c12[0].filters.document_id).toHaveLength(15);
    expect(c12[0].filters.field_id).toEqual(["C.1201", "C.1202"]);
    expect(c12[0].abortSignal).toBe(true);
    expect(c12[0].limit).toBeGreaterThan(0);
  });

  it("flags sub-15% admit-rate suppression for every school under the threshold, and low submit rates", async () => {
    const { payload } = await bands();
    const caveated = (code: string) =>
      payload.schools.filter((school) => school.caveats?.includes(code as never)).map((school) => school.school_id).sort();
    const sub15 = caveated("sub_15_admit_rate_suppression");
    for (const id of ["mit", "yale", "brown", "cornell", "amherst", "williams-college", "swarthmore"]) {
      expect(sub15).toContain(id);
    }
    // Derived from the fixture, not a hand list: every newest admit rate under the threshold.
    const expected = CANONICAL_15.filter((id) => newestRow(id).acceptance_rate < SUB_15_ADMIT_RATE).sort();
    expect(sub15).toEqual(expected);
    expect(caveated("low_sat_submit_rate")).toEqual(
      CANONICAL_15.filter((id) => newestRow(id).sat_submit_rate != null && newestRow(id).sat_submit_rate < LOW_SUBMIT_RATE).sort(),
    );
    const austin = payload.schools.find((school) => school.school_id === "ut-austin")!;
    expect(austin.caveats).toEqual(expect.arrayContaining(["no_sat_data", "no_act_data", "no_test_data"]));
    // Every newest filing here is 2024-25 or later: nothing is stale on the recording day.
    expect(caveated("stale_cds")).toEqual([]);
  });

  it("decides caveats on unrounded rates, and rounds only the output", async () => {
    db.rows.school_browser_rows = (fixture.browser_rows as Row[]).map((row) =>
      row.document_id === newestRow("uva").document_id ? { ...row, acceptance_rate: 0.149996, sat_submit_rate: 0.499996 } : row,
    );
    const { text } = await callTool("get_positioning_bands", { school_ids: ["uva"] });
    const [uva] = JSON.parse(text).schools as PositioningSchool[];
    expect(uva.acceptance_rate).toBe(0.15);
    expect(uva.sat?.submit_rate).toBe(0.5);
    expect(uva.caveats).toEqual(expect.arrayContaining(["sub_15_admit_rate_suppression", "low_sat_submit_rate"]));
  });

  it("marks schools outside the early-round tracker not_tracked, never a bare null", async () => {
    const { payload } = await bands();
    const { getEarlyRoundSchool } = await import("../early-rounds");
    for (const school of payload.schools) {
      if (getEarlyRoundSchool(school.school_id)) {
        expect(school.early_plan_code).toEqual(expect.any(String));
        expect(school.flags?.early_plan_code).toBeUndefined();
      } else {
        expect(school.early_plan_code).toBeNull();
        expect(school.flags?.early_plan_code).toBe("not_tracked");
        expect(school.flags?.early_index).toBe("not_tracked");
      }
    }
    expect(payload.schools.some((school) => school.flags?.early_plan_code === "not_tracked")).toBe(true);
  });

  it("publishes the /match rules from positioning.ts and the exact wording", async () => {
    const { payload } = await bands();
    expect(payload.rules).toEqual(JSON.parse(JSON.stringify(POSITIONING_RULES)));
    expect(payload.rules.academic_fit.above_range_delta).toEqual({ sat: ABOVE_RANGE_DELTA.sat, act: ABOVE_RANGE_DELTA.act });
    expect(payload.rules.sub_15_admit_rate_suppression.acceptance_rate_below).toBe(SUB_15_ADMIT_RATE);
    expect(payload.rules.low_submit_rate_below).toBe(LOW_SUBMIT_RATE);
    expect(payload.rules.stale_cds_after_years).toBe(STALE_CDS_YEAR_AGE);
    expect(payload.wording.c9_scores).toBe(
      "CDS Section C9 reports scores of enrolled first-year students who submitted scores, not admitted applicants.",
    );
    expect(payload.wording.not_a_probability).toBe("Academic bands are not an admission probability or chance estimate.");
  });

  it("recovers natural slugs the same way compare does", async () => {
    const { text } = await callTool("get_positioning_bands", { school_ids: ["wustl", "howard", "university-of-virginia-main-campus"] });
    const payload = JSON.parse(text);
    expect(payload.schools[0]).toMatchObject({ school_id: "wustl", found: false });
    expect(payload.schools[0].did_you_mean[0].school_id).toBe("washington-university-in-st-louis");
    expect(payload.schools[1].did_you_mean[0].school_id).toBe("howard-university");
    expect(payload.schools[2]).toMatchObject({ school_id: "uva", requested_id: "university-of-virginia-main-campus", found: true });
    expect(payload.unknown_school_ids).toEqual(["wustl", "howard"]);
  });

  it("refuses student scores and stray arguments as a tool error, echoing none of them", async () => {
    for (const args of [
      { school_ids: ["mit"], sat: 1420 },
      { school_ids: ["mit"], student: { gpa: 3.9 } },
      { school_ids: ["mit,yale"] },
      { school_ids: [] },
    ]) {
      const { text, isError } = await callTool("get_positioning_bands", args);
      expect(isError).toBe(true);
      expect(text).not.toMatch(/1420|3\.9/);
    }
    expect(db.calls).toEqual([]);
  });
});

describe("GET /api/shortlist/positioning-bands", () => {
  const get = (query: string) => bandsRoute(new Request(`https://www.quadfile.org/api/shortlist/positioning-bands?${query}`));

  it("is CDN-cacheable when every read succeeds", async () => {
    const response = await get(`schools=${CANONICAL_15.join(",")}&cd_client=mcp&cd_tool=get_positioning_bands`);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, s-maxage=3600, stale-while-revalidate=86400");
    const payload = await response.json();
    expect(payload.schools).toHaveLength(15);
  });

  it("warns and sends no-store when the C12 read fails", async () => {
    db.failing.add("cds_fields");
    const response = await get("schools=mit,georgia-tech");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const payload = await response.json();
    expect(payload.warnings).toEqual([GPA_BATCH_WARNING]);
    expect(payload.schools[1].sat.p50).toBe(1460);
    expect(payload.schools[1].avg_hs_gpa).toBeNull();
  });

  it("warns and sends no-store when the CDS batch read fails", async () => {
    db.failing.add("school_browser_rows");
    const response = await get("schools=mit");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).warnings.length).toBeGreaterThan(0);
  });

  for (const [label, query, error] of [
    ["a SAT score", "schools=mit&sat=1420", "student_data_not_accepted"],
    ["an ACT score", "schools=mit&act_composite=33", "student_data_not_accepted"],
    ["a GPA", "schools=mit&gpa=3.9", "student_data_not_accepted"],
    ["a student_ prefixed score", "schools=mit&student_sat=1420", "student_data_not_accepted"],
    ["an hs_gpa", "schools=mit&hs_gpa=3.9", "student_data_not_accepted"],
    ["an unknown parameter", "schools=mit&view=admissions", "unknown_parameter"],
    ["no schools", "", "missing_schools"],
  ] as const) {
    it(`refuses ${label} with 400, no-store, no echo and no read`, async () => {
      const response = await get(query);
      expect(response.status).toBe(400);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const text = await response.text();
      expect(JSON.parse(text).error).toBe(error);
      expect(text).not.toMatch(/1420|33|3\.9|act_composite|hs_gpa|student_sat|view/);
      expect(db.calls).toEqual([]);
    });
  }
});
