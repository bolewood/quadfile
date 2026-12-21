// PRD 041 / issue #631: the band's change must agree with its year span and
// with the summary paragraph when one source has a missing year, and must
// never run across a change of source.
import { describe, expect, it } from "vitest";
import {
  BAND_DISPLAY_ORDER,
  BAND_PRIORITY,
  buildFallbackBandCells,
  buildTrendBandCells,
  enrollmentGradCells,
  enrollmentGradFacts,
  type MetricBandCell,
} from "./metric-band";
import type { ScorecardSummary, SchoolFactUnifiedRow } from "./types";
import { series } from "./__fixtures__/trend-row-fixtures";
import type { SchoolTrendYearRow } from "./trend-years";

function grantCell(rows: SchoolTrendYearRow[]): MetricBandCell {
  const cell = buildTrendBandCells({ schoolName: "Example College", schoolId: "example", rows, control: "private" }).find((c) => c.key === "need_grant");
  if (!cell) throw new Error("no need_grant cell");
  return cell;
}

it("keeps the IPEDS citation without linking to an absent federal table", () => {
  const rows = series("retention_rate", { 2024: 0.72 }, "ipeds");
  const retention = (federalFacts: SchoolFactUnifiedRow[]) =>
    buildTrendBandCells({
      schoolName: "Example College", schoolId: "example", rows, control: "public", federalFacts,
    }).find((cell) => cell.key === "retention");
  expect(retention([])?.sourceLabel).toContain("IPEDS");
  expect(retention([])?.sourceHref).toBeNull();
  expect(retention(TOWSON)?.sourceHref).toBe("#federal-baseline-heading");
});

describe("trend change across a gap year and a source switch", () => {
  it("spans a same-source gap year, matching the year span (Harvard avg_need_grant shape)", () => {
    const cell = grantCell(series("avg_need_grant", { 2022: 65_595, 2024: 73_497, 2025: 72_749 }));
    // The line still breaks at the missing 2023-24.
    expect(cell.sparkline?.segments.map((s) => s.map((p) => p.x))).toEqual([[2022], [2024, 2025]]);
    expect(cell.sparkline?.yearSpan).toBe("2022–23 to 2025–26");
    expect(cell.deltaText).toBe("+$7,154 since 2022–23");
    expect(cell.deltaText).toContain(cell.sparkline!.yearSpan.split(" to ")[0]);
    expect(cell.note).toBeNull();
  });

  it("never runs the change across a switch from IPEDS to CDS", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 60_000 }, "ipeds"),
      ...series("avg_need_grant", { 2023: 70_000, 2024: 71_000, 2025: 72_000 }),
    ]);
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([1, 3]);
    expect(cell.sparkline?.yearSpan).toBe("2022–23 to 2025–26");
    expect(cell.deltaText).toBe("+$2,000 since 2023–24");
    expect(cell.note).toMatch(/source changes from federal IPEDS data to the school's Common Data Set/);
  });

  it("shows no change when the newest same-source run is a single year", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 60_000, 2023: 61_000 }, "ipeds"),
      ...series("avg_need_grant", { 2024: 72_000 }),
    ]);
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([2, 1]);
    expect(cell.deltaText).toBeNull();
    expect(cell.note).toMatch(/source changes/);
  });

  it("spans a gap inside the newest same-source run after a source switch", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 50_000 }, "ipeds"),
      ...series("avg_need_grant", { 2023: 60_000, 2025: 64_000, 2026: 65_000 }),
    ]);
    // IPEDS 2022, then CDS 2023, gap, CDS 2025-2026: three runs on the line.
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([1, 1, 2]);
    // The change spans the CDS gap but not the switch from IPEDS.
    expect(cell.deltaText).toBe("+$5,000 since 2023\u201324");
    expect(cell.note).toMatch(/source changes/);
  });
});

// ── #622: undergraduate enrollment and six-year graduation rate ────────────

function fact(field_key: string, value: number | null, extra: Partial<SchoolFactUnifiedRow> = {}): SchoolFactUnifiedRow {
  return {
    field_key,
    value_numeric: value,
    value_label: null,
    data_year: 2024,
    collection_year: "2024-25",
    ...extra,
  } as SchoolFactUnifiedRow;
}

const SC = { scorecard_data_year: "2022-23", enrollment: 15_900, graduation_rate_6yr: 0.6946 } as unknown as ScorecardSummary;
const TOWSON = [
  fact("undergraduate_enrollment", 16_264),
  fact("total_enrollment", 19_401),
  fact("bachelor_6yr_grad_rate", 69),
  fact("graduation_rate_total_150pct", 66),
  fact("sector", null, { value_label: "Public, 4-year or above" }),
];

describe("enrollment and six-year graduation rate (#622)", () => {
  it("places the two cells right after the admissions cells in both orders", () => {
    expect(BAND_PRIORITY.slice(0, 4)).toEqual(["admit_rate", "enrolled_share", "enrollment", "grad_rate_6yr"]);
    expect(BAND_DISPLAY_ORDER.slice(0, 4)).toEqual(["admit_rate", "enrolled_share", "enrollment", "grad_rate_6yr"]);
  });

  it("reads IPEDS rates stored as 0–100, so 69 shows as 69%, never 6900%", () => {
    const facts = enrollmentGradFacts({ federalFacts: TOWSON, scorecard: SC });
    expect(facts).toMatchObject({
      undergradEnrollment: 16_264,
      totalEnrollment: 19_401,
      enrollmentFall: 2024,
      enrollmentSourceLabel: "Fall 2024 IPEDS",
      gradRate6yr: 0.69,
      gradRateSourceLabel: "2024-25 IPEDS",
      gradRateMeasure: "bachelor_6yr",
    });
    const cells = enrollmentGradCells({ federalFacts: TOWSON, scorecard: SC });
    expect(cells.map((c) => [c.key, c.value, c.sourceLabel, c.caption])).toEqual([
      ["enrollment", "16,264", "Fall 2024 IPEDS", "19,401 total"],
      ["grad_rate_6yr", "69%", "2024-25 IPEDS", "Full-time first-time bachelor's students"],
    ]);
    expect(cells.every((c) => c.sourceHref === "#federal-baseline-heading")).toBe(true);
  });

  it("falls back to Scorecard fractions (0.6946 → 69%) and Scorecard enrollment", () => {
    const cells = enrollmentGradCells({ federalFacts: [], scorecard: SC });
    expect(cells.map((c) => [c.key, c.value, c.sourceLabel, c.sourceHref, c.caption])).toEqual([
      ["enrollment", "15,900", "Scorecard 2022-23", "#outcomes", null],
      ["grad_rate_6yr", "69%", "Scorecard 2022-23", "#outcomes", "Full-time first-time students"],
    ]);
  });

  it("uses the 150%-time rate only at a four-year school", () => {
    const noBachelor = TOWSON.filter((f) => f.field_key !== "bachelor_6yr_grad_rate");
    const four = enrollmentGradFacts({ federalFacts: noBachelor });
    expect(four).toMatchObject({ gradRate6yr: 0.66, gradRateMeasure: "total_150pct" });
    const twoYear = noBachelor.map((f) => (f.field_key === "sector" ? { ...f, value_label: "Public, 2-year" } : f));
    expect(enrollmentGradFacts({ federalFacts: twoYear }).gradRate6yr).toBeNull();
    expect(enrollmentGradFacts({ federalFacts: twoYear, scorecard: SC }).gradRateSource).toBe("scorecard");
  });

  it("omits the total when it is not larger, takes the newest year, and rejects out-of-range rates", () => {
    const facts = enrollmentGradFacts({
      federalFacts: [
        fact("undergraduate_enrollment", 900, { data_year: 2023 }),
        fact("undergraduate_enrollment", 1_000),
        fact("total_enrollment", 1_000),
        fact("bachelor_6yr_grad_rate", 6900),
      ],
    });
    expect(facts.undergradEnrollment).toBe(1_000);
    expect(facts.totalEnrollment).toBeNull();
    expect(facts.gradRate6yr).toBeNull();
  });

  it("reads the newest labelled sector row, and ignores non-finite totals and Scorecard enrollment", () => {
    const rows = [
      fact("graduation_rate_total_150pct", 60),
      fact("sector", null, { value_label: "Public, 2-year", data_year: 2022 }),
      fact("sector", null, { value_label: "Public, 4-year or above", data_year: 2023 }),
      fact("sector", null, { value_label: null, data_year: 2024 }),
    ];
    expect(enrollmentGradFacts({ federalFacts: rows }).gradRateMeasure).toBe("total_150pct");
    expect(
      enrollmentGradFacts({ federalFacts: [fact("undergraduate_enrollment", 1_000), fact("total_enrollment", Number.NaN)] })
        .totalEnrollment,
    ).toBeNull();
    const nanScorecard = { ...SC, enrollment: Number.POSITIVE_INFINITY } as ScorecardSummary;
    expect(enrollmentGradFacts({ scorecard: nanScorecard }).undergradEnrollment).toBeNull();
  });

  it("leaves both cells out for an administrative unit", () => {
    expect(enrollmentGradCells({ federalFacts: TOWSON, scorecard: SC, administrativeUnit: true })).toEqual([]);
    const fallback = buildFallbackBandCells({
      schoolName: "Example College",
      schoolId: "x",
      latestFacts: null,
      federalFacts: TOWSON,
      scorecard: SC,
      control: "public",
      administrativeUnit: true,
    });
    expect(fallback.map((c) => c.key)).not.toContain("enrollment");
    expect(fallback.map((c) => c.key)).not.toContain("grad_rate_6yr");
  });

  it("adds both cells on the fallback path", () => {
    const fallback = buildFallbackBandCells({ schoolName: "Example College", schoolId: "x", latestFacts: null, federalFacts: TOWSON, control: "public" });
    expect(fallback.map((c) => c.key)).toEqual(["enrollment", "grad_rate_6yr"]);
  });

  it("adds both cells on the trend path, but returns [] when the trend rows give nothing so the page falls back", () => {
    const rows = series("avg_need_grant", { 2023: 70_000, 2024: 71_000 });
    const withTrend = buildTrendBandCells({ schoolName: "Example College", schoolId: "x", rows, control: "public", federalFacts: TOWSON, scorecard: SC });
    expect(withTrend.map((c) => c.key)).toEqual(["enrollment", "grad_rate_6yr", "need_grant"]);
    // Rows that all predate fall 2022 give the band nothing from the table.
    const old = series("avg_need_grant", { 2015: 50_000, 2016: 51_000 });
    expect(buildTrendBandCells({ schoolName: "Example College", schoolId: "x", rows: old, control: "public", federalFacts: TOWSON, scorecard: SC })).toEqual([]);
  });
});
