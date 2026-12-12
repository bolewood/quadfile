// PRD 041 Amendment A: the positioning API and MCP publish no band behind a 0% share.
import { describe, expect, it, vi } from "vitest";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/public-data", () => ({ loadShortlistFacts: load }));
vi.mock("@/lib/compare/batch", () => ({ fetchC12AvgGpaRows: async () => ({ rows: new Map(), failed: false }) }));

import { getPositioningBands } from "./positioning-bands";

async function bands(sat: number, act: number) {
  const values = {
    sat_composite_p25: 1050,
    sat_composite_p50: 1150,
    sat_composite_p75: 1280,
    sat_submit_rate: sat,
    act_composite_p25: 22,
    act_composite_p50: 25,
    act_composite_p75: 28,
    act_submit_rate: act,
  };
  load.mockResolvedValue({
    warnings: [],
    schools: [
      {
        entry: { school_id: "x", found: true, school_name: "X" },
        documentId: null,
        cdsYear: "2025-26",
        facts: new Map(Object.entries(values).map(([key, value]) => [key, { value, quality: { flag: "reported" } }])),
      },
    ],
  });
  return (await getPositioningBands(["x"])).schools[0];
}

describe("positioning bands at a 0% share", () => {
  it("drops the SAT band, keeps the ACT band and says there is no SAT data", async () => {
    const school = await bands(0, 0.4);
    expect(school.sat).toEqual({ p25: null, p50: null, p75: null, submit_rate: 0 });
    expect(school.act).toEqual({ p25: 22, p50: 25, p75: 28, submit_rate: 0.4 });
    expect(school.caveats).toContain("no_sat_data");
    expect(school.caveats).not.toContain("no_act_data");
  });

  it("does the reverse for ACT", async () => {
    const school = await bands(0.4, 0);
    expect(school.act).toEqual({ p25: null, p50: null, p75: null, submit_rate: 0 });
    expect(school.sat).toMatchObject({ p25: 1050, p75: 1280 });
    expect(school.caveats).toContain("no_act_data");
  });

  it("keeps a band behind a share under 1%", async () => {
    const school = await bands(0.00004, 0.4);
    expect(school.sat).toMatchObject({ p25: 1050, p50: 1150, p75: 1280 });
  });
});
