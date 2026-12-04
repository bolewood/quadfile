// Synthetic, offline fixtures for the insight tests: school_trend_years rows
// for an invented "Example College" (the spike fixture, as the trend builder
// would have written it). No number here comes from a real school.

import type { SchoolTrendYearRow, TrendMetricKey, TrendSource } from "../../web/src/lib/trend-years.ts";
import { TREND_METRIC_UNITS, LEVEL_ONLY_METRICS } from "../../web/src/lib/trend-years.ts";
import { attachPeers, buildFactSheet, rankSignals, type FactSheet, type FactSheetInput, type PeerSchool, type Signal } from "./fact_sheet.ts";

const ay = (start: number) => `${start}-${String((start + 1) % 100).padStart(2, "0")}`;

export function row(metric: TrendMetricKey, source: TrendSource, yearStart: number, value: number | null, extra: Partial<SchoolTrendYearRow> = {}): SchoolTrendYearRow {
  return {
    school_id: "example-college",
    ipeds_id: "999001",
    metric_key: metric,
    academic_year: ay(yearStart),
    year_start: yearStart,
    value_numeric: value,
    unit: TREND_METRIC_UNITS[metric],
    source,
    source_year_label: source === "scorecard" ? `Scorecard ${ay(yearStart)}` : `${ay(yearStart)} ${source === "cds" ? "CDS" : "IPEDS"}`,
    gate_status: value == null ? "suppressed" : "passed",
    gate_reason: value == null ? "ipeds_suppress" : "unchanged",
    is_level_only: LEVEL_ONLY_METRICS.has(metric),
    combined_filing: false,
    source_document_id: source === "cds" ? `00000000-0000-0000-0000-00000000${yearStart}` : null,
    ...extra,
  };
}

const series = (metric: TrendMetricKey, source: TrendSource, values: Record<number, number | null>) =>
  Object.entries(values).map(([y, v]) => row(metric, source, Number(y), v));

/** Example College: admit rate 31% → 24% (fall 2024 suppressed by the C1 gate), rising prices and grants. */
export function exampleRows(): SchoolTrendYearRow[] {
  return [
    ...series("admit_rate", "cds", { 2021: 0.3667, 2022: 0.31, 2023: 0.27, 2024: null, 2025: 0.24 }),
    ...series("applicants", "cds", { 2021: 9000, 2022: 10000, 2023: 11000, 2024: null, 2025: 13400 }),
    ...series("enrolled_share", "cds", { 2022: 0.3, 2023: 0.303, 2024: null, 2025: 0.3 }),
    ...series("sat_submit_rate", "cds", { 2022: 0.4, 2023: 0.38, 2024: 0.36, 2025: 0.35 }),
    ...series("act_submit_rate", "cds", { 2022: 0.2, 2023: 0.19, 2024: 0.18, 2025: 0.2 }),
    ...series("retention_rate", "cds", { 2022: 0.88, 2023: 0.89, 2024: 0.9, 2025: 0.9 }),
    ...series("retention_rate", "ipeds", { 2022: 0.87, 2023: 0.88, 2024: 0.9 }),
    ...series("avg_need_grant", "cds", { 2022: 40000, 2023: 42000, 2024: 43500, 2025: 45000 }),
    ...series("sticker_price_in_state", "ipeds", { 2022: 71200, 2023: 75000, 2024: 79800 }),
    ...series("sticker_price_out_of_state", "ipeds", { 2022: 71200, 2023: 75000, 2024: 79800 }),
    ...series("sat_25", "cds", { 2022: 1300, 2025: 1310 }),
    ...series("sat_75", "cds", { 2022: 1480, 2025: 1490 }),
    ...series("act_25", "cds", { 2025: 28 }),
    ...series("act_75", "cds", { 2025: 33 }),
    // Scorecard levels: no 2022 floor (a 2020-21 release still shows).
    row("avg_net_price", "scorecard", 2022, 31500),
    row("earnings_10yr_median", "scorecard", 2022, 61000),
  ];
}

export function exampleInput(overrides: Partial<FactSheetInput> = {}): FactSheetInput {
  return {
    schoolId: "example-college",
    name: "Example College",
    ipedsId: "999001",
    control: "private",
    carnegie: 21,
    combinedFilingNote: null,
    rows: exampleRows(),
    openAdmissions: [{ yearStart: 2024, open: false }],
    ...overrides,
  };
}

export const exampleSheet = (overrides: Partial<FactSheetInput> = {}): FactSheet => buildFactSheet(exampleInput(overrides));

export function exampleSheetAndSignals(overrides: Partial<FactSheetInput> = {}, peers: PeerSchool[] = []): { sheet: FactSheet; signals: Signal[] } {
  const sheet = exampleSheet(overrides);
  if (peers.length) attachPeers(sheet, peers);
  return { sheet, signals: rankSignals(sheet) };
}

/** n peers in bucket private/21/band with admit-rate changes 2022→2025 spread around zero. */
export function peerSet(n: number, band: string | null = "15-49%", carnegie = 21): PeerSchool[] {
  return Array.from({ length: n }, (_, i) => {
    const r22 = 0.3 + (i % 5) * 0.01;
    const r25 = r22 + ((i % 3) - 1) * 0.01;
    return {
      schoolId: `peer-${carnegie}-${band}-${i}`, control: "private" as const, carnegie, band,
      series: { "cds:admit_rate": { 2022: r22, 2025: r25 } },
      levels: { avg_net_price: 25000 + i * 500 },
    };
  });
}
