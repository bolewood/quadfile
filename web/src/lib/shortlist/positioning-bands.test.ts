import { describe, expect, it, vi } from "vitest";

// Pure helpers only: no database client is built.
vi.mock("../supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("../supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));

import { classifyTier, STALE_CDS_YEAR_AGE, SUB_15_ADMIT_RATE } from "../positioning";
import {
  bandCaveats,
  parsePositioningBandsParams,
  POSITIONING_RULES,
  readGpa,
  STUDENT_SCORE_PARAM,
} from "./positioning-bands";

/** Applies the published tier rules as an agent would read them. */
function publishedTier(percentile: number, acceptanceRate: number): string {
  const holds = (cond: string) => {
    const [name, op, raw] = cond.trim().split(/\s+/);
    const left = name === "percentile" ? percentile : acceptanceRate;
    const right = Number(raw);
    return op === "<" ? left < right : left >= right;
  };
  let tier = "unknown";
  for (const rule of POSITIONING_RULES.tier.first_match_wins) {
    const [name, conditions] = rule.split(": ");
    if (conditions.split(" and ").every(holds)) {
      tier = name;
      break;
    }
  }
  const suppression = POSITIONING_RULES.sub_15_admit_rate_suppression;
  if (acceptanceRate < suppression.acceptance_rate_below && percentile >= 25 && percentile <= 75) tier = "unknown";
  return tier;
}

describe("published rules match positioning.ts", () => {
  it("reproduces scorePosition's tier on a grid of percentiles and admit rates", () => {
    for (const percentile of [5, 10, 24, 25, 40, 50, 75, 76, 90, 95]) {
      for (const rate of [0.04, 0.09, 0.1, 0.12, 0.149, 0.15, 0.2, 0.249, 0.25, 0.4, 0.499, 0.5, 0.8]) {
        let expected = classifyTier(percentile, null, rate);
        if (rate < SUB_15_ADMIT_RATE && percentile >= 25 && percentile <= 75) expected = "unknown";
        expect([percentile, rate, publishedTier(percentile, rate)]).toEqual([percentile, rate, expected]);
      }
    }
  });
});

const band = (p25: number | null, p50: number | null, p75: number | null, submit_rate: number | null) => ({
  p25,
  p50,
  p75,
  submit_rate,
});

describe("bandCaveats", () => {
  const now = new Date("2026-12-10T00:00:00Z");

  it("uses positioning.ts codes and thresholds", () => {
    expect(
      bandCaveats({ cdsYear: "2025-26", sat: band(1400, 1450, 1500, 0.4), act: band(30, 32, 34, 0.2), acceptanceRate: 0.12, now }),
    ).toEqual(["low_sat_submit_rate", "low_act_submit_rate", "sub_15_admit_rate_suppression"]);
    expect(bandCaveats({ cdsYear: "2025-26", sat: band(1400, 1450, 1500, 0.5), act: band(30, 32, 34, 0.5), acceptanceRate: 0.15, now })).toEqual([]);
  });

  it("marks a filing stale only past STALE_CDS_YEAR_AGE", () => {
    const edge = `${now.getFullYear() - STALE_CDS_YEAR_AGE}-${String((now.getFullYear() - STALE_CDS_YEAR_AGE + 1) % 100).padStart(2, "0")}`;
    const older = `${now.getFullYear() - STALE_CDS_YEAR_AGE - 1}-00`;
    const base = { sat: band(1400, 1450, 1500, 0.9), act: band(30, 32, 34, 0.9), acceptanceRate: 0.5, now };
    expect(bandCaveats({ ...base, cdsYear: edge })).toEqual([]);
    expect(bandCaveats({ ...base, cdsYear: older })).toEqual(["stale_cds"]);
  });

  it("separates missing from inconsistent bands", () => {
    expect(
      bandCaveats({ cdsYear: "2025-26", sat: band(1430, 1470, 1430, 0.9), act: band(null, null, null, null), acceptanceRate: null, now }),
    ).toEqual(["data_incomplete", "no_act_data", "no_test_data", "no_admit_rate"]);
  });
});

describe("readGpa", () => {
  it("keeps plausible GPAs and their submit share", () => {
    expect(readGpa({ avgHsGpa: 3.857, hsGpaSubmitRate: 0.94 })).toEqual({ avg: 3.86, submitRate: 0.94, flag: null });
  });
  it("treats a stored 0 as a blank cell", () => {
    expect(readGpa({ avgHsGpa: 0, hsGpaSubmitRate: 0 })).toEqual({ avg: null, submitRate: null, flag: null });
  });
  it("flags out-of-range values as low-confidence extracts", () => {
    expect(readGpa({ avgHsGpa: 93.4, hsGpaSubmitRate: 0.9 })).toEqual({ avg: null, submitRate: null, flag: "low_confidence_extract" });
  });
  it("keeps a submit share filed without an average", () => {
    expect(readGpa({ avgHsGpa: null, hsGpaSubmitRate: 0.7425 })).toEqual({ avg: null, submitRate: 0.7425, flag: null });
  });
});

describe("zero-PII parameters", () => {
  it("matches every score-shaped name and nothing else the API uses", () => {
    for (const name of ["sat", "SAT", "act", "gpa", "sat_score", "act_composite", "student_sat", "student-gpa", "hs_gpa", "hsgpa", "score", "scores", "psat"]) {
      expect(STUDENT_SCORE_PARAM.test(name), name).toBe(true);
    }
    for (const name of ["schools", "cd_client", "qf_tool", "saturday", "action", "state"]) {
      expect(STUDENT_SCORE_PARAM.test(name), name).toBe(false);
    }
  });

  it("accepts schools plus client markers only", () => {
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit,yale&cd_client=mcp&qf_tool=x"))).toEqual({
      ok: true,
      schools: ["mit", "yale"],
    });
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit&gpa=3.9"))).toMatchObject({ ok: false, error: "student_data_not_accepted" });
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit&compact=true"))).toMatchObject({ ok: false, error: "unknown_parameter" });
  });
});
