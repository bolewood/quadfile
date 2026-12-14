import { describe, expect, it } from "vitest";
import { buildShortlistObservations } from "../shortlist-observations";
import { makeSchool } from "./discovery-test-school";

describe("buildShortlistObservations", () => {
  it("flags high selectivity concentration factually without scores or admission predictions", () => {
    const bowdoin = makeSchool(1, {
      slug: "bowdoin",
      name: "Bowdoin College",
      control: 2,
      admit: { rate_pct: 7.1, source: "CDS 2025-26", open_admission: false },
      cost: { ...makeSchool(1).cost, net_price: { avg: 22400, "0_48k": 4200, "48_75k": 9100, "75_110k": 18200, "110k_plus": 39500 } },
      cds: { admissions: { year: "2025-26", admit_rate_pct: 7.1, sat25: 1410, sat75: 1540, yield_pct: 52, retention_pct: 97 }, merit: null, campus: null },
    });
    const harvard = makeSchool(2, {
      slug: "harvard",
      name: "Harvard University",
      control: 2,
      admit: { rate_pct: 3.6, source: "CDS 2025-26", open_admission: false },
      cost: { ...makeSchool(2).cost, net_price: { avg: 19200, "0_48k": 2100, "48_75k": 6500, "75_110k": 15400, "110k_plus": 38900 } },
      cds: { admissions: { year: "2025-26", admit_rate_pct: 3.6, sat25: 1500, sat75: 1580, yield_pct: 84, retention_pct: 98 }, merit: null, campus: null },
    });

    const obs = buildShortlistObservations([bowdoin, harvard], 2, 0, "avg", {
      bowdoin: { kind: "early-decision", label: "ED I+II" },
      harvard: { kind: "early-action", label: "REA" },
    });

    expect(obs.selectivity.under15).toBe(2);
    expect(obs.selectivity.highConcentration).toBe(true);
    expect(obs.selectivity.caution).toContain("Every college on this list admits under 15%");
    expect(obs.selectivity.caution).not.toMatch(/chance|probability|safety|reach|score/i);
    expect(obs.cost.controlMix).toBe("private");
    expect(obs.cost.spreadDollars).toBe(3200);
    expect(obs.cost.qualification).not.toContain("in-state");
    expect(obs.earlyRounds.edColleges.map((c) => c.href)).toEqual(["/schools/bowdoin/early-decision"]);
    expect(obs.earlyRounds.eaColleges.map((c) => c.href)).toEqual(["/schools/harvard/early-action"]);
    expect(obs.earlyRounds.scopeNote).toContain("66 colleges in Quadfile’s Early Index");
  });

  it("distinguishes mixed public/private net price, mixed CDS years, and federal-only records", () => {
    const purdue = makeSchool(10, {
      slug: "purdue",
      name: "Purdue University-Main Campus",
      control: 1,
      admit: { rate_pct: 50.3, source: "CDS 2024-25", open_admission: false },
      cost: { ...makeSchool(10).cost, net_price: { avg: 12100, "0_48k": 6500, "48_75k": 9400, "75_110k": 14900, "110k_plus": 21200 } },
      cds: { admissions: { year: "2024-25", admit_rate_pct: 50.3, sat25: 1210, sat75: 1470, yield_pct: 32, retention_pct: 92 }, merit: null, campus: null },
    });
    const goshen = makeSchool(11, {
      slug: "goshen-college",
      name: "Goshen College",
      control: 2,
      admit: { rate_pct: 79, source: "IPEDS Fall 2024", open_admission: false },
      cost: { ...makeSchool(11).cost, net_price: { avg: 18900, "0_48k": 14100, "48_75k": 16200, "75_110k": 20100, "110k_plus": 22500 } },
      cds: { admissions: null, merit: null, campus: null },
    });

    const obs = buildShortlistObservations([purdue, goshen], 2, 0, "75_110k");

    expect(obs.selectivity.highConcentration).toBe(false);
    expect(obs.selectivity.caution).toBeNull();
    expect(obs.cost.controlMix).toBe("unknown");
    expect(obs.cost.summary).toContain("$75–110k income");
    expect(obs.cost.summary).toContain("$5,200 gap");
    expect(obs.cost.qualification).toContain("in-state only at public colleges");
    expect(obs.coverage.cdsCount).toBe(1);
    expect(obs.coverage.federalOnlyCount).toBe(1);
    expect(obs.coverage.summary).toContain("1 with Common Data Set figures (2024-25)");
    expect(obs.coverage.summary).toContain("1 with federal IPEDS & College Scorecard data only");
    expect(obs.earlyRounds.edColleges).toHaveLength(0);
  });
});
