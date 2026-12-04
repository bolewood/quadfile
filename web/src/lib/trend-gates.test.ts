// PRD 041 per-metric gates. Each "reinsertion" case is a fixture that only
// one gate catches: delete that gate (or the filter it names) and the test
// fails with the wrong reason or a value that should not be there.
import { describe, expect, it } from "vitest";
import {
  B22_IPEDS_TOLERANCE_POINTS,
  buildSchoolTrendRows,
  gateAvgNeedGrant,
  gateB22,
  gateIpedsFact,
  gateScoreRange,
  gateScorecardLevel,
  gateSubmitRate,
  latestIpedsFacts,
  readB22Percent,
  readNumber,
  readPercent,
  C9_ACT_BOUNDS,
  C9_SAT_BOUNDS,
  TREND_GATE_REASONS as R,
} from "./trend-gates";
import { LEVEL_ONLY_METRICS, TREND_METRIC_UNITS, type SchoolTrendYearRow } from "./trend-years";
import { isAcceptancePilotSchool } from "./acceptance-pilot";
import { campusFiling } from "./campus-filings";
import {
  doc,
  extract2425,
  extract2526,
  federalAdmissions,
  ipedsFact,
  schoolInput,
  vals,
} from "./__fixtures__/trend-fixtures";

const SCHOOL = "example-college";

function find(rows: SchoolTrendYearRow[], metric: string, source: string, year: string) {
  return rows.find((r) => r.metric_key === metric && r.source === source && r.academic_year === year);
}

/** The table's CHECK constraints, restated so every built row is checked against them. */
function expectRowSatisfiesTableChecks(row: SchoolTrendYearRow) {
  expect(TREND_METRIC_UNITS[row.metric_key]).toBe(row.unit);
  if (row.gate_status === "passed") expect(row.value_numeric).not.toBeNull();
  else expect(row.value_numeric).toBeNull();
  if (row.unit === "rate" && row.value_numeric != null) {
    expect(row.value_numeric).toBeGreaterThanOrEqual(0);
    expect(row.value_numeric).toBeLessThanOrEqual(1);
  }
  if (row.value_numeric != null) expect(row.value_numeric).toBeGreaterThanOrEqual(0);
  expect(row.is_level_only).toBe(LEVEL_ONLY_METRICS.has(row.metric_key));
  if (row.source === "cds") expect(row.source_document_id).toBeTruthy();
  else expect(row.source_document_id).toBeNull();
  expect(row.gate_reason.length).toBeGreaterThan(0);
}

describe("fixtures", () => {
  it("uses a school outside the acceptance pilot, so the non-pilot gate path runs", () => {
    expect(isAcceptancePilotSchool(SCHOOL)).toBe(false);
  });
});

describe("value readers", () => {
  it("reads plain numbers and dollar amounts, and flags unreadable text", () => {
    const v = vals({ a: "1,450", b: "$ 61,250", c: "n/a" });
    expect(readNumber(v, "a")).toBe(1450);
    expect(readNumber(v, "b")).toBe(61250);
    expect(readNumber(v, "c")).toBeNaN();
    expect(readNumber(v, "missing")).toBeNull();
  });

  it("reads percentages the way SchoolFactRibbon's parsePercentField does", () => {
    const v = vals({ pct: "68%", whole: "68", frac: "0.68", over: "140", neg: "-3", overPct: "101%" });
    expect(readPercent(v, "pct")).toBeCloseTo(68);
    expect(readPercent(v, "whole")).toBeCloseTo(68);
    expect(readPercent(v, "frac")).toBeCloseTo(68);
    expect(readPercent(v, "over")).toBeNaN();
    expect(readPercent(v, "neg")).toBeNaN();
    expect(readPercent(v, "overPct")).toBeNaN();
    expect(readPercent(v, "missing")).toBeNull();
  });
});

describe("C9 gates", () => {
  it("passes an in-scale, ordered SAT range", () => {
    const g = gateScoreRange(1450, 1560, C9_SAT_BOUNDS)!;
    expect(g.p25).toEqual({ value: 1450, reason: R.c9Reported, passed: true });
    expect(g.p75.value).toBe(1560);
  });

  it("reinsertion c9_bounds: out-of-scale or fractional scores suppress both ends", () => {
    expect(gateScoreRange(1450, 1610, C9_SAT_BOUNDS)!.p25.reason).toBe(R.c9Bounds);
    expect(gateScoreRange(380, 1400, C9_SAT_BOUNDS)!.p75.reason).toBe(R.c9Bounds);
    expect(gateScoreRange(1450.5, 1500, C9_SAT_BOUNDS)!.p25.reason).toBe(R.c9Bounds);
    expect(gateScoreRange(0, 34, C9_ACT_BOUNDS)!.p25.reason).toBe(R.c9Bounds);
    expect(gateScoreRange(30, 37, C9_ACT_BOUNDS)!.p25.reason).toBe(R.c9Bounds);
    expect(gateScoreRange(Number.NaN, 34, C9_ACT_BOUNDS)!.p25.passed).toBe(false);
  });

  it("reinsertion c9_order and c9_incomplete", () => {
    expect(gateScoreRange(1560, 1450, C9_SAT_BOUNDS)!.p25.reason).toBe(R.c9Order);
    expect(gateScoreRange(1450, null, C9_SAT_BOUNDS)!.p75.reason).toBe(R.c9Incomplete);
    expect(gateScoreRange(null, null, C9_SAT_BOUNDS)).toBeNull();
  });

  it("stores submit shares as fractions and suppresses impossible ones", () => {
    expect(gateSubmitRate(54)).toEqual({ value: 0.54, reason: R.c9Reported, passed: true });
    expect(gateSubmitRate(0)?.value).toBe(0);
    expect(gateSubmitRate(Number.NaN)?.reason).toBe(R.c9SubmitBounds);
    expect(gateSubmitRate(130)?.reason).toBe(R.c9SubmitBounds);
    expect(gateSubmitRate(null)).toBeNull();
  });
});

describe("B22 gates", () => {
  const ipeds = new Map([[2024, 0.91]]);

  it("reads B.2201 as the rate on the 2024-25 template", () => {
    expect(readB22Percent(extract2425({ "B.2201": "96%" }), 2024)).toEqual({ percent: 96 });
  });

  it("reads B.2203 (not the B.2201 cohort count) on the 2025-26 template", () => {
    const extract = extract2526(null, { "B.2201": 1650, "B.2202": 1600, "B.2203": "97%" });
    expect(readB22Percent(extract, 2025)).toEqual({ percent: 97 });
  });

  it("computes the 2025-26 rate from B.2202 / B.2201 when B.2203 is blank", () => {
    const extract = extract2526(null, { "B.2201": 1600, "B.2202": 1552 });
    expect((readB22Percent(extract, 2025) as { percent: number }).percent).toBeCloseTo(97);
  });

  it("refuses to guess the cell when the template is unknown", () => {
    const extract = { values: vals({ "B.2201": 95 }), schemaVersion: null, producer: "tier1_xlsx", markdown: null };
    expect(readB22Percent(extract, 2024)).toEqual({ noTemplate: true });
  });

  it("reinsertion b22_ipeds_mismatch: 9% against IPEDS 91% is an extraction spike", () => {
    expect(gateB22(9, 2024, ipeds)).toEqual({ value: null, reason: R.b22IpedsMismatch, passed: false });
  });

  it("corroborates within the tolerance, using the adjacent fall when the same fall is missing", () => {
    expect(gateB22(93, 2024, ipeds)).toEqual({ value: 0.93, reason: R.b22IpedsCorroborated, passed: true });
    expect(gateB22(93, 2025, ipeds)?.reason).toBe(R.b22IpedsCorroborated);
    expect(gateB22(91 - B22_IPEDS_TOLERANCE_POINTS - 1, 2024, ipeds)?.reason).toBe(R.b22IpedsMismatch);
  });

  it("passes on bounds alone without IPEDS, and says so", () => {
    expect(gateB22(88, 2019, ipeds)).toEqual({ value: 0.88, reason: R.b22NoIpeds, passed: true });
    expect(gateB22(0, 2019, ipeds)?.reason).toBe(R.b22Bounds);
    expect(gateB22(104, 2019, ipeds)?.reason).toBe(R.b22Bounds);
  });
});

describe("H2 gates", () => {
  it("passes a plausible average need-based grant", () => {
    expect(gateAvgNeedGrant(52_310, 640, 80_000)).toEqual({ value: 52_310, reason: R.h2Reported, passed: true });
  });

  it("reinsertion h2_total_vs_average_sanity: total aid dollars read as an average", () => {
    expect(gateAvgNeedGrant(14_924_610, 640, null)?.reason).toBe(R.h2TotalVsAverageSanity);
    // Above 1.25× the sticker price, even though under the hard ceiling.
    expect(gateAvgNeedGrant(76_000, 640, 60_000)?.reason).toBe(R.h2TotalVsAverageSanity);
    expect(gateAvgNeedGrant(74_000, 640, 60_000)?.passed).toBe(true);
  });

  it("suppresses zero recipients in line e and non-positive grants", () => {
    expect(gateAvgNeedGrant(30_000, 0, null)?.reason).toBe(R.h2NoRecipients);
    expect(gateAvgNeedGrant(0, 10, null)?.reason).toBe(R.h2Bounds);
    expect(gateAvgNeedGrant(null, 10, null)).toBeNull();
  });
});

describe("IPEDS and Scorecard gates", () => {
  it("keeps one fact per field and year: final over a newer provisional", () => {
    const facts = latestIpedsFacts([
      ipedsFact("retention_rate_full_time", 2023, 90, { release_type: "provisional", created_at: "2026-09-01T00:00:00Z" }),
      ipedsFact("retention_rate_full_time", 2023, 92),
      ipedsFact("graduation_rate_6yr", 2023, 80),
    ]);
    expect(facts).toHaveLength(1);
    expect(facts[0].value_numeric).toBe(92);
  });

  it("divides IPEDS percentages to fractions and bounds sticker prices", () => {
    expect(gateIpedsFact(ipedsFact("retention_rate_full_time", 2023, 92)).value).toBeCloseTo(0.92);
    expect(gateIpedsFact(ipedsFact("total_price_in_state_on_campus", 2023, 800)).reason).toBe(R.ipedsBounds);
    expect(gateIpedsFact(ipedsFact("total_price_in_state_on_campus", 2023, 89_315)).passed).toBe(true);
    expect(gateIpedsFact(ipedsFact("retention_rate_full_time", 2023, 92, { quality_flag: "suppressed" })).reason).toBe(
      R.ipedsQualityFlag,
    );
  });

  it("bounds Scorecard levels", () => {
    expect(gateScorecardLevel("avg_net_price", 19_066)?.reason).toBe(R.levelOnly);
    expect(gateScorecardLevel("avg_net_price", 0)?.reason).toBe(R.scorecardBounds);
    expect(gateScorecardLevel("earnings_10yr_median", null)).toBeNull();
  });
});

describe("buildSchoolTrendRows", () => {
  const ipedsHistory = [
    ipedsFact("retention_rate_full_time", 2024, 91),
    ipedsFact("retention_rate_full_time", 2025, 92),
    ipedsFact("total_price_in_state_on_campus", 2024, 60_000),
    ipedsFact("total_price_out_of_state_on_campus", 2024, 60_000),
  ];
  const scorecard = { scorecard_data_year: "2022-23", avg_net_price: 21_400, earnings_10yr_median: 61_000 };

  function school(overrides: Parameters<typeof schoolInput>[1] = {}) {
    const d25 = doc(SCHOOL, "2025-26");
    const d24 = doc(SCHOOL, "2024-25");
    return schoolInput(SCHOOL, {
      documents: [d25, d24],
      extracts: new Map([
        [d25.document_id as string, extract2526([20_000, 4_000, 1_000], {
          "C.901": "54%", "C.902": "30%", "C.905": 1350, "C.907": 1500, "C.914": 30, "C.916": 34,
          "B.2201": 1000, "B.2202": 930, "B.2203": "93%",
          "H.205": 640, "H.211": "$52,310",
        })],
        [d24.document_id as string, extract2526([19_000, 4_100, 980], {
          "C.905": 1350, "C.907": 1610,
          "B.2203": "9",
          "H.205": 600, "H.211": "14924610",
        })],
      ]),
      federalFacts: federalAdmissions(2024, 19_000, 4_100),
      ipedsHistory,
      scorecard,
      ...overrides,
    });
  }

  it("builds rows that satisfy every table constraint, one per key", () => {
    const { rows } = buildSchoolTrendRows(school());
    const keys = rows.map((r) => `${r.school_id}|${r.metric_key}|${r.source}|${r.year_start}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const row of rows) expectRowSatisfiesTableChecks(row);
  });

  it("passes good CDS values with their own labels and fractions", () => {
    const { rows } = buildSchoolTrendRows(school());
    expect(find(rows, "admit_rate", "cds", "2025-26")).toMatchObject({ value_numeric: 0.2, source_year_label: "2025-26 CDS" });
    expect(find(rows, "sat_submit_rate", "cds", "2025-26")?.value_numeric).toBeCloseTo(0.54);
    expect(find(rows, "act_submit_rate", "cds", "2025-26")?.value_numeric).toBeCloseTo(0.3);
    expect(find(rows, "retention_rate", "cds", "2025-26")).toMatchObject({ value_numeric: 0.93, gate_reason: R.b22IpedsCorroborated });
    expect(find(rows, "avg_need_grant", "cds", "2025-26")).toMatchObject({ value_numeric: 52_310, gate_reason: R.h2Reported });
    expect(find(rows, "retention_rate", "ipeds", "2024-25")).toMatchObject({ value_numeric: 0.91, source_year_label: "2024-25 IPEDS" });
  });

  it("reinsertion: each gate suppresses its own bad 2024-25 value with its own reason", () => {
    const { rows } = buildSchoolTrendRows(school());
    expect(find(rows, "sat_75", "cds", "2024-25")).toMatchObject({ gate_status: "suppressed", gate_reason: R.c9Bounds });
    expect(find(rows, "retention_rate", "cds", "2024-25")).toMatchObject({
      gate_status: "suppressed",
      gate_reason: R.b22IpedsMismatch,
    });
    expect(find(rows, "avg_need_grant", "cds", "2024-25")).toMatchObject({
      gate_status: "suppressed",
      gate_reason: R.h2TotalVsAverageSanity,
    });
  });

  it("reinsertion c9_template_unverified: C9 cells before the 2022-23 template are not trusted", () => {
    // Harvard 2019-20 shape: legacy Tier 4 extract, no 50th-percentile columns,
    // so the ACT 75th landed in C.915 and C.916 holds another score.
    const d = doc(SCHOOL, "2019-20");
    const { rows } = buildSchoolTrendRows(schoolInput(SCHOOL, {
      documents: [d],
      extracts: new Map([[d.document_id as string, extract2526([40_000, 2_000, 1_600], {
        "C.901": "71", "C.902": "45", "C.905": 1460, "C.907": 1580, "C.914": 33, "C.915": 35, "C.916": 34,
      })]]),
    }));
    for (const metric of ["sat_25", "sat_75", "act_25", "act_75", "sat_submit_rate", "act_submit_rate"]) {
      expect(find(rows, metric, "cds", "2019-20"), metric).toMatchObject({
        gate_status: "suppressed",
        gate_reason: R.c9TemplateUnverified,
      });
    }
    // C1 for the same year still passes through the hub gate.
    expect(find(rows, "admit_rate", "cds", "2019-20")?.gate_status).toBe("passed");
  });

  it("keeps CDS and IPEDS retention as separate sources for the same year", () => {
    const { rows } = buildSchoolTrendRows(school());
    expect(find(rows, "retention_rate", "cds", "2025-26")).toBeDefined();
    expect(find(rows, "retention_rate", "ipeds", "2025-26")).toBeDefined();
  });

  it("reinsertion is_level_only: Scorecard rows are levels, nothing else is", () => {
    const { rows } = buildSchoolTrendRows(school());
    const levels = rows.filter((r) => r.is_level_only).map((r) => r.metric_key).sort();
    expect(levels).toEqual(["avg_net_price", "earnings_10yr_median"]);
    expect(find(rows, "avg_net_price", "scorecard", "2022-23")).toMatchObject({
      source_year_label: "Scorecard 2022-23",
      year_start: 2022,
      gate_reason: R.levelOnly,
    });
  });

  it("reinsertion administrativeUnit: a system office gets no CDS numbers, federal rows stay", () => {
    const facts = federalAdmissions(2024, 19_000, 4_100, [
      { field_key: "sector", value_numeric: null, value_label: "Administrative Unit", data_year: 2024 },
    ]);
    const { rows } = buildSchoolTrendRows(school({ federalFacts: facts }));
    const cds = rows.filter((r) => r.source === "cds");
    expect(cds.length).toBeGreaterThan(0);
    expect(cds.every((r) => r.gate_status === "suppressed" && r.gate_reason === R.administrativeUnit)).toBe(true);
    expect(rows.some((r) => r.source === "ipeds" && r.gate_status === "passed")).toBe(true);
  });

  it("reinsertion participation_status: a withdrawn filing contributes nothing", () => {
    const base = school();
    const withdrawn = school({
      documents: base.documents.map((d) =>
        d.canonical_year === "2025-26" ? { ...d, participation_status: "withdrawn" } : d,
      ),
    });
    const { rows } = buildSchoolTrendRows(withdrawn);
    expect(rows.some((r) => r.source_document_id === `${SCHOOL}-2025-26`)).toBe(false);
    expect(rows.some((r) => r.source_document_id === `${SCHOOL}-2024-25`)).toBe(true);
  });

  it("reinsertion participation_status: a school with every filing withdrawn or removed gets no rows at all", () => {
    const base = school();
    const gone = school({
      documents: [
        { ...base.documents[0], participation_status: "withdrawn" },
        { ...base.documents[1], removed_at: "2026-12-01T00:00:00Z" },
      ],
    });
    expect(buildSchoolTrendRows(gone).rows).toEqual([]);
    const absent = school({ documents: base.documents.map((d) => ({ ...d, participation_status: "verified_absent" })) });
    expect(buildSchoolTrendRows(absent).rows).toEqual([]);
  });

  it("hides blank-template filings like the public listings do", () => {
    const base = school();
    const { rows } = buildSchoolTrendRows(school({
      documents: base.documents.map((d) => (d.canonical_year === "2025-26" ? { ...d, data_quality_flag: "blank_template" } : d)),
    }));
    expect(rows.some((r) => r.source_document_id === `${SCHOOL}-2025-26`)).toBe(false);
  });

  it("campus filings: a not-included campus shows none of the parent's CDS numbers", () => {
    const id = "miami-university-hamilton";
    expect(campusFiling(id)?.kind).toBe("not_included");
    const base = school();
    const { rows } = buildSchoolTrendRows({
      ...base,
      schoolId: id,
      documents: base.documents.map((d) => ({ ...d, school_id: id })),
    });
    const cds = rows.filter((r) => r.source === "cds");
    expect(cds.length).toBeGreaterThan(0);
    expect(cds.every((r) => r.gate_reason === R.notIncludedCampus && r.gate_status === "suppressed")).toBe(true);
  });

  it("campus filings: a combined filing keeps its CDS numbers, flagged for peer buckets", () => {
    const id = "fairleigh-dickinson-university-florham-campus";
    expect(campusFiling(id)?.kind).toBe("combined");
    const { rows } = buildSchoolTrendRows({ ...school(), schoolId: id });
    expect(find(rows, "admit_rate", "cds", "2025-26")).toMatchObject({ gate_status: "passed", combined_filing: true });
    expect(rows.filter((r) => r.source !== "cds").every((r) => !r.combined_filing)).toBe(true);
  });

  it("drops sub-institutional and quality-hidden filings from the CDS years", () => {
    const base = school();
    const { years } = buildSchoolTrendRows(school({
      documents: [
        ...base.documents,
        doc(SCHOOL, "2023-24", { sub_institutional: "law" }),
        doc(SCHOOL, "2022-23", { data_quality_flag: "wrong_file" }),
      ],
    }));
    expect(years.map((y) => y.year)).toEqual(["2025-26", "2024-25"]);
  });
});
