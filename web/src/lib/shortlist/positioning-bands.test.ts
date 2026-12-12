import { describe, expect, it, vi } from "vitest";

// Pure helpers only: no database client is built.
vi.mock("../supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("../supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));

import { scorePosition, STALE_CDS_YEAR_AGE, type SchoolAcademicProfile } from "../positioning";
import {
  bandCaveats,
  parsePositioningBandsParams,
  POSITIONING_RULES,
  readGpa,
  STUDENT_SCORE_PARAM,
} from "./positioning-bands";

/** Applies the published percentile rule as an agent would read it. */
function publishedPercentile(score: number, p25: number, p50: number, p75: number): number {
  const low = Math.max(1, p50 - p25);
  const high = Math.max(1, p75 - p50);
  let pct: number;
  if (score <= p25) pct = 25 - ((p25 - score) / low) * 25;
  else if (score <= p50) pct = 25 + ((score - p25) / low) * 25;
  else if (score <= p75) pct = 50 + ((score - p50) / high) * 25;
  else pct = 75 + ((score - p75) / high) * 25;
  return Math.round(Math.min(95, Math.max(5, pct)));
}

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
  // Asymmetric spans (80 below p50, 120 above) so the two slopes differ.
  const school = (acceptanceRate: number): SchoolAcademicProfile => ({
    schoolId: "x",
    schoolName: "X",
    cdsYear: "2025-26",
    acceptanceRate,
    satSubmitRate: 0.9,
    actSubmitRate: null,
    satCompositeP25: 1320,
    satCompositeP50: 1400,
    satCompositeP75: 1520,
    actCompositeP25: null,
    actCompositeP50: null,
    actCompositeP75: null,
    avgHsGpa: null,
    hsGpaSubmitRate: null,
    dataQualityFlag: null,
  });
  const SCORES = [400, 1100, 1250, 1300, 1319, 1320, 1321, 1360, 1400, 1460, 1519, 1520, 1521, 1550, 1600];
  const RATES = [0.04, 0.09, 0.1, 0.12, 0.149, 0.15, 0.2, 0.249, 0.25, 0.4, 0.499, 0.5, 0.8];

  it("tells agents, in the serialized rules, never to display the tier percentile", () => {
    const published = JSON.parse(JSON.stringify(POSITIONING_RULES));
    expect(published.percentile).toMatch(/^tier only, never display/);
    expect(published.percentile_display.join(" ")).toContain("Above 75th");
    expect(published.percentile_display.join(" ")).toContain("≈63rd");
  });

  it("reproduces scorePosition's percentile from the published text", () => {
    for (const sat of SCORES) {
      expect([sat, scorePosition({ sat }, school(0.3)).satPercentile]).toEqual([sat, publishedPercentile(sat, 1320, 1400, 1520)]);
    }
  });

  it("reproduces scorePosition's tier, suppression included, from the published rules", () => {
    for (const sat of SCORES) {
      for (const rate of RATES) {
        const actual = scorePosition({ sat }, school(rate)).tier;
        const published = publishedTier(publishedPercentile(sat, 1320, 1400, 1520), rate);
        expect([sat, rate, published]).toEqual([sat, rate, actual]);
      }
    }
  });

  /** Applies a published first_match_wins list ("name: lhs op rhs [+ term]" or "name: else"). */
  function firstMatch(rules: readonly string[], values: Record<string, number>): string {
    const value = (expr: string) =>
      expr
        .split("+")
        .map((term) => term.trim())
        .reduce((sum, term) => sum + (term in values ? values[term] : Number(term)), 0);
    for (const rule of rules) {
      const [name, condition] = rule.split(": ");
      if (condition === "else") return name;
      const match = condition.match(/^(.+?)\s*(<=|>=|<|>)\s*(.+)$/)!;
      const [left, op, right] = [value(match[1]), match[2], value(match[3])];
      const holds = op === "<" ? left < right : op === "<=" ? left <= right : op === ">" ? left > right : left >= right;
      if (holds) return name;
    }
    return "unknown";
  }

  it("reproduces scorePosition's academic fit at the p25, p75 and p75 + delta boundaries", () => {
    const fit = POSITIONING_RULES.academic_fit;
    for (const sat of [1319, 1320, 1321, 1519, 1520, 1521, 1600]) {
      const published = firstMatch(fit.first_match_wins, { score: sat, p25: 1320, p75: 1520, delta: fit.delta.sat });
      expect([sat, published]).toEqual([sat, scorePosition({ sat }, school(0.3)).academicFit]);
    }
    // A lower band puts p75 + delta (1500) inside the SAT score bounds.
    const lower: SchoolAcademicProfile = { ...school(0.3), satCompositeP25: 1200, satCompositeP50: 1300, satCompositeP75: 1400 };
    for (const sat of [1399, 1400, 1499, 1500, 1501]) {
      const published = firstMatch(fit.first_match_wins, { score: sat, p25: 1200, p75: 1400, delta: fit.delta.sat });
      expect([sat, published]).toEqual([sat, scorePosition({ sat }, lower).academicFit]);
    }
  });

  it("prefers the published both_tests_prefer order when SAT and ACT disagree", () => {
    const fit = POSITIONING_RULES.academic_fit;
    const withAct: SchoolAcademicProfile = { ...school(0.3), actCompositeP25: 30, actCompositeP50: 32, actCompositeP75: 34 };
    for (const [sat, act] of [[1530, 36], [1600, 31], [1300, 35], [1400, 29]] as const) {
      const satFit = firstMatch(fit.first_match_wins, { score: sat, p25: 1320, p75: 1520, delta: fit.delta.sat });
      const actFit = firstMatch(fit.first_match_wins, { score: act, p25: 30, p75: 34, delta: fit.delta.act });
      const published = [satFit, actFit].sort(
        (a, b) => fit.both_tests_prefer.indexOf(a as never) - fit.both_tests_prefer.indexOf(b as never),
      )[0];
      expect([sat, act, published]).toEqual([sat, act, scorePosition({ sat, act }, withAct).academicFit]);
    }
  });

  it("reproduces scorePosition's admissions outlook at each threshold", () => {
    for (const rate of RATES) {
      const published = firstMatch(POSITIONING_RULES.admissions_outlook.first_match_wins, { acceptance_rate: rate });
      expect([rate, published]).toEqual([rate, scorePosition({ sat: 1400 }, school(rate)).admissionsOutlook]);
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

  it("calls a band with any anchor present data_incomplete, and only an all-null band no data", () => {
    const base = { cdsYear: "2025-26", act: band(30, 32, 34, 0.9), acceptanceRate: 0.5, now };
    expect(bandCaveats({ ...base, sat: band(1400, null, 1520, 0.9) })).toEqual(["data_incomplete"]);
    expect(bandCaveats({ ...base, sat: band(null, null, 1520, 0.9) })).toEqual(["data_incomplete"]);
    expect(bandCaveats({ ...base, sat: band(null, null, null, 0.9) })).toEqual(["no_sat_data"]);
    // /match applies the same rule.
    const profile: SchoolAcademicProfile = {
      schoolId: "x",
      schoolName: "X",
      cdsYear: "2025-26",
      acceptanceRate: 0.5,
      satSubmitRate: 0.9,
      actSubmitRate: 0.9,
      satCompositeP25: 1400,
      satCompositeP50: null,
      satCompositeP75: 1520,
      actCompositeP25: 30,
      actCompositeP50: 32,
      actCompositeP75: 34,
      avgHsGpa: null,
      hsGpaSubmitRate: null,
      dataQualityFlag: null,
    };
    expect(scorePosition({ sat: 1450 }, profile).caveats).toContain("data_incomplete");
    expect(scorePosition({ sat: 1450 }, profile).caveats).not.toContain("no_sat_data");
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
  it("never reports a 0 submit share beside a real average", () => {
    expect(readGpa({ avgHsGpa: 3.85, hsGpaSubmitRate: 0 })).toEqual({ avg: 3.85, submitRate: null, flag: null });
    expect(readGpa({ avgHsGpa: 3.85, hsGpaSubmitRate: -0.2 })).toEqual({ avg: 3.85, submitRate: null, flag: null });
  });
  it("keeps a positive submit share when the average cell is a stored 0", () => {
    expect(readGpa({ avgHsGpa: 0, hsGpaSubmitRate: 0.61 })).toEqual({ avg: null, submitRate: 0.61, flag: null });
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

  it("refuses attribution look-alikes that carry a score, and unknown attribution names", () => {
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit&cd_sat=1420"))).toMatchObject({
      ok: false,
      error: "student_data_not_accepted",
    });
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit&qf_gpa=3.9"))).toMatchObject({
      ok: false,
      error: "student_data_not_accepted",
    });
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit&cd_exam=1"))).toMatchObject({ ok: false, error: "unknown_parameter" });
  });

  it("merges repeated schools params, de-duplicates, and refuses more than 25 distinct ids", () => {
    expect(parsePositioningBandsParams(new URLSearchParams("schools=mit,yale&schools=MIT,brown"))).toEqual({
      ok: true,
      schools: ["mit", "yale", "brown"],
    });
    const twentyFive = Array.from({ length: 25 }, (_, i) => `s${i}`).join(",");
    expect(parsePositioningBandsParams(new URLSearchParams(`schools=${twentyFive},s0`))).toMatchObject({ ok: true });
    expect(parsePositioningBandsParams(new URLSearchParams(`schools=${twentyFive},s25`))).toMatchObject({
      ok: false,
      error: "too_many_schools",
    });
  });
});
