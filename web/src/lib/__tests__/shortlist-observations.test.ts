import { describe, expect, it } from "vitest";
import { buildShortlistObservations } from "../shortlist-observations";
import { makeSchool } from "./discovery-test-school";

describe("buildShortlistObservations", () => {
  it("flags high selectivity concentration in cautions without scores or admission predictions", () => {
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
      cost: { ...makeSchool(2).cost, net_price: { avg: 19200, "0_48k": 2100, "48_75k": 6500, "75_110k": 1540, "110k_plus": 38900 } },
      cds: { admissions: { year: "2025-26", admit_rate_pct: 3.6, sat25: 1500, sat75: 1580, yield_pct: 84, retention_pct: 98 }, merit: null, campus: null },
    });

    const obs = buildShortlistObservations([bowdoin, harvard], 2, 0, "avg", {
      bowdoin: { kind: "early-decision", label: "ED I+II" },
      harvard: { kind: "early-action", label: "REA" },
    });

    expect(obs.selectivity.under15).toBe(2);
    expect(obs.selectivity.highConcentration).toBe(true);
    expect(obs.cautions.map((c) => c.id)).toEqual(["selectivity_concentration"]);
    expect(obs.cautions[0].headline).toBe("All 2 colleges admit under 15%");
    expect(obs.cautions[0].body).not.toContain("under 15%");
    expect(obs.cautions[0].body).toContain("3.6% at Harvard University to 7.1% at Bowdoin College");
    expect(obs.cautions[0].body).toContain("do not predict individual outcomes");
    expect(obs.cautions[0].body).not.toMatch(/chance|probability|safety|reach|score/i);
    expect(obs.cautions[0].action?.href).toBe("/match?scope=shortlist");
    // Avoids repeating the <15% finding in both cautions and observations.
    expect(obs.observations.find((o) => o.id === "selectivity")).toBeUndefined();
    const earlyObs = obs.observations.find((o) => o.id === "early")!;
    expect(earlyObs.headline).toBe("1 college offers binding Early Decision and 1 offers Early Action.");
    expect(earlyObs.detail).not.toContain("Bowdoin College");
    expect(earlyObs.detail).not.toContain("Harvard University");
    expect(obs.routineCoverageNote).toContain("All 2 colleges include 2025-26 Common Data Set records");
    expect(obs.cost.controlMix).toBe("private");
    expect(obs.cost.spreadDollars).toBe(3200);
    expect(obs.cost.summary).toBe("$3,200 gap in average net price");
    const costObs = obs.observations.find((o) => o.id === "cost")!;
    expect(costObs.headline).toBe("$3,200 gap in average net price");
    expect(costObs.detail).not.toMatch(/same sticker framework/i);
    expect(obs.cost.qualification).toContain("not personalized financial aid offers");
    expect(obs.earlyRounds.edColleges.map((c) => c.href)).toEqual(["/schools/bowdoin/early-decision"]);
    expect(obs.earlyRounds.eaColleges.map((c) => c.href)).toEqual(["/schools/harvard/early-action"]);
    expect(obs.earlyRounds.scopeNote).toContain("66 colleges in Quadfile’s Early Index");
  });

  it("explicitly qualifies public in-state net prices in mixed sentences and separates mixed CDS/federal-only cautions", () => {
    const purdue = makeSchool(10, {
      slug: "purdue",
      name: "Purdue University-Main Campus",
      control: 1,
      admit: { rate_pct: 50.3, source: "CDS 2024-25", open_admission: false },
      cost: { ...makeSchool(10).cost, net_price: { avg: 12100, "0_48k": 6500, "48_75k": 9400, "75_110k": 14900, "110k_plus": 21200 } },
      cds: { admissions: { year: "2024-25", admit_rate_pct: 50.3, sat25: 1210, sat75: 1470, yield_pct: 32, retention_pct: 92 }, merit: null, campus: null },
    });
    const bowdoin = makeSchool(12, {
      slug: "bowdoin",
      name: "Bowdoin College",
      control: 2,
      admit: { rate_pct: 6.8, source: "CDS 2025-26", open_admission: false },
      cost: { ...makeSchool(12).cost, net_price: { avg: 14398, "0_48k": 4200, "48_75k": 9100, "75_110k": 18200, "110k_plus": 39500 } },
      cds: { admissions: { year: "2025-26", admit_rate_pct: 6.8, sat25: 1470, sat75: 1540, yield_pct: 54, retention_pct: 97 }, merit: null, campus: null },
    });
    const goshen = makeSchool(11, {
      slug: "goshen-college",
      name: "Goshen College",
      control: 2,
      admit: { rate_pct: 79, source: "IPEDS Fall 2024", open_admission: false },
      cost: { ...makeSchool(11).cost, net_price: { avg: 18900, "0_48k": 14100, "48_75k": 16200, "75_110k": 20100, "110k_plus": 22500 } },
      cds: { admissions: null, merit: null, campus: null },
    });

    const obs = buildShortlistObservations([purdue, bowdoin, goshen], 3, 0, "75_110k");

    expect(obs.selectivity.highConcentration).toBe(false);
    expect(obs.observations.find((o) => o.id === "selectivity")?.action?.href).toBe("/match?scope=shortlist");
    expect(obs.cost.controlMix).toBe("unknown");
    const costObs = obs.observations.find((o) => o.id === "cost")!;
    expect(costObs.headline).toBe("$5,200 gap in average net price at $75–110k");
    expect(costObs.detail).toContain("$14,900 in-state at Purdue");
    expect(costObs.detail).toContain("$20,100 at Goshen College");
    expect(costObs.detail).toContain("cover in-state students only");
    expect(costObs.qualification).toContain("in-state only at public colleges");
    expect(costObs.qualification).toContain("not personalized financial aid offers");
    expect(obs.cautions.map((c) => c.id)).toEqual(["mixed_cds_years", "federal_only"]);
    expect(obs.cautions.find((c) => c.id === "federal_only")?.body).toContain("Goshen College");
    expect(obs.routineCoverageNote).toBeNull();
  });
});
