// Table-shaped school_trend_years rows for the PRD 041 band and chart tests.
// Test-only; nothing in the app imports this.
import { TREND_METRIC_UNITS, type SchoolTrendYearRow, type TrendMetricKey, type TrendSource } from "../trend-years";

// ── Fixtures ────────────────────────────────────────────────────────────────

function academic(yearStart: number): string {
  return `${yearStart}-${String((yearStart + 1) % 100).padStart(2, "0")}`;
}

export function trendRow(
  metric: TrendMetricKey,
  yearStart: number,
  value: number | null,
  source: TrendSource = "cds",
  overrides: Partial<SchoolTrendYearRow> = {},
): SchoolTrendYearRow {
  const year = academic(yearStart);
  return {
    school_id: "example",
    ipeds_id: "100001",
    metric_key: metric,
    academic_year: year,
    year_start: yearStart,
    value_numeric: value,
    unit: TREND_METRIC_UNITS[metric],
    source,
    source_year_label: source === "cds" ? `${year} CDS` : source === "ipeds" ? `${year} IPEDS` : `Scorecard ${year}`,
    gate_status: value == null ? "suppressed" : "passed",
    gate_reason: "test",
    is_level_only: metric === "avg_net_price" || metric === "earnings_10yr_median",
    combined_filing: false,
    source_document_id: source === "cds" ? `example-${year}` : null,
    ...overrides,
  };
}

export function series(metric: TrendMetricKey, values: Record<number, number>, source: TrendSource = "cds") {
  return Object.entries(values).map(([y, v]) => trendRow(metric, Number(y), v, source));
}

/** A school with every one of the nine band metrics, four CDS years and three IPEDS years. */
export function fullSchool(): SchoolTrendYearRow[] {
  return [
    ...series("applicants", { 2022: 40_000, 2023: 44_000, 2024: 48_000, 2025: 52_000 }),
    ...series("admitted", { 2022: 12_400, 2023: 12_000, 2024: 12_100, 2025: 12_480 }),
    ...series("enrolled", { 2022: 3_720, 2023: 3_600, 2024: 3_630, 2025: 3_744 }),
    ...series("admit_rate", { 2022: 0.31, 2023: 12_000 / 44_000, 2024: 12_100 / 48_000, 2025: 0.24 }),
    ...series("enrolled_share", { 2022: 0.3, 2023: 0.3, 2024: 0.3, 2025: 0.3 }),
    ...series("sat_25", { 2023: 1330, 2024: 1340, 2025: 1350 }),
    ...series("sat_75", { 2023: 1500, 2024: 1510, 2025: 1520 }),
    ...series("sat_submit_rate", { 2023: 0.37, 2024: 0.35, 2025: 0.34 }),
    ...series("act_25", { 2023: 30, 2024: 31, 2025: 31 }),
    ...series("act_75", { 2023: 33, 2024: 34, 2025: 34 }),
    ...series("act_submit_rate", { 2023: 0.42, 2024: 0.41, 2025: 0.4 }),
    ...series("retention_rate", { 2022: 0.95, 2023: 0.96, 2024: 0.96, 2025: 0.97 }),
    ...series("sticker_price_in_state", { 2022: 71_200, 2023: 74_000, 2024: 79_800 }, "ipeds"),
    ...series("sticker_price_out_of_state", { 2022: 71_200, 2023: 74_000, 2024: 79_800 }, "ipeds"),
    ...series("avg_need_grant", { 2022: 48_000, 2023: 50_000, 2024: 52_500, 2025: 55_000 }),
    trendRow("avg_net_price", 2022, 21_500, "scorecard"),
    trendRow("earnings_10yr_median", 2022, 81_000, "scorecard"),
  ];
}

