import { beforeEach, describe, expect, it, vi } from "vitest";

// PRD 050: the API, compare and MCP payloads say when a school's Scorecard
// values are from an earlier release.

const queryMocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(async () => null),
  fetchInstitutionCoverage: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  fetchSchoolDocuments: vi.fn(async () => []),
  fetchSchoolFederalBaselineIndex: vi.fn(),
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchScorecardByIpedsId: vi.fn(),
  fetchScorecardByIpedsIds: vi.fn(),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
}));

vi.mock("./queries", () => queryMocks);
vi.mock("./supabase-friendly-api", () => ({ friendlyApiSupabase: { from: vi.fn(), rpc: vi.fn() } }));
vi.mock("./supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources" }));

import { compareSchoolsCompact, getSchoolFacts } from "./public-data";
import { netPriceShort } from "./net-price-copy";

const NOTE = "From the March 2026 Scorecard release; the June 2026 release no longer includes this school.";
const FIELDS = ["avg_net_price", "net_price_0_30k", "graduation_rate_6yr"];

function load(stamp: object) {
  const scorecard = { ipeds_id: "100001", scorecard_data_year: "2022-23", avg_net_price: 11111, net_price_0_30k: 9000, graduation_rate_6yr: 0.5, ...stamp };
  queryMocks.fetchInstitutionCoverage.mockResolvedValue({ school_id: "alpha", school_name: "Alpha College", ipeds_id: "100001" });
  queryMocks.fetchScorecardByIpedsId.mockResolvedValue(scorecard);
  queryMocks.fetchScorecardByIpedsIds.mockResolvedValue(new Map([["100001", scorecard]]));
}

const retained = { release_id: "2026-03-23", is_current_release: false, current_release_id: "2026-06-10" };

describe("retained Scorecard facts", () => {
  beforeEach(() => vi.clearAllMocks());

  it("carry the release, the flag and the whole note in verbose facts", async () => {
    load(retained);
    const facts = await getSchoolFacts("alpha", { fields: FIELDS });
    expect(facts!.facts.length).toBe(3);
    for (const fact of facts!.facts) {
      expect(fact.source).toMatchObject({ release_id: "2026-03-23", is_current_release: false });
      expect(fact.quality.note?.startsWith(NOTE)).toBe(true);
    }
    // Nothing cut by the note cap.
    expect(facts!.facts[0].quality.note).toBe(`${NOTE} ${netPriceShort("unknown")}`);
  });

  it("reach the compact payload MCP compare_schools returns", async () => {
    load(retained);
    const compact = JSON.stringify(await compareSchoolsCompact(["alpha"], { fields: FIELDS }));
    expect(compact).toContain(NOTE);
    expect(compact).toContain('"release_id":"2026-03-23"');
    expect(compact).toContain('"is_current_release":"false"');
  });

  it("date a retained ref by its own row, in the same form as a current one", async () => {
    const own = (ipeds_id: string, stamp: object) => ({ ipeds_id, scorecard_data_year: "2022-23", avg_net_price: 11111, ...stamp });
    queryMocks.fetchInstitutionCoverage.mockImplementation(async (id: string) => ({
      school_id: id, school_name: id, ipeds_id: id === "alpha" ? "100001" : "100002",
    }));
    queryMocks.fetchScorecardByIpedsIds.mockResolvedValue(
      new Map([
        ["100001", own("100001", retained)],
        ["100002", own("100002", { release_id: "2026-06-10", is_current_release: true })],
      ]),
    );
    const payload = JSON.parse(JSON.stringify(await compareSchoolsCompact(["alpha", "beta"], { fields: ["avg_net_price"] })));
    // Only the retained school needs its own ref; both keep the same year form.
    expect(Object.keys(payload.source_refs)).toEqual(["alpha:scorecard:2022-23"]);
    expect(payload.source_refs["alpha:scorecard:2022-23"]).toEqual({ release_id: "2026-03-23", is_current_release: "false" });
    expect(payload.source_layers.scorecard.vintage).toBe("2022-23");
    expect(payload.mixed_vintages).toBe(false);
  });

  it("say nothing for current or pre-load rows", async () => {
    for (const stamp of [{ release_id: "2026-06-10", is_current_release: true }, { release_id: null, is_current_release: false }]) {
      load(stamp);
      const payload = JSON.stringify([
        await getSchoolFacts("alpha", { fields: FIELDS }),
        await compareSchoolsCompact(["alpha"], { fields: FIELDS }),
      ]);
      expect(payload).not.toContain("From the");
      expect(payload).not.toContain("release_id");
    }
  });
});
