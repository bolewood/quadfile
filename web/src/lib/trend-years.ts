// PRD 041: the shared, materialized trend projection (public.school_trend_years).
//
// One row per school, metric, source and year, written in batch by
// tools/trends/build_school_trend_years.ts from the same gate code the site
// runs (trend-gates.ts imports c1-hub-gate.ts and acceptance-history.ts).
// The hub's MetricBand and TrendCharts read the table; nothing here
// recomputes a gate.
//
// Pure module: types, the metric catalogue, and helpers that turn table rows
// into chart series. No Supabase, React or Next imports, so the Node builder
// imports it too. The migration (supabase/migrations/*_school_trend_years.sql)
// is pinned to this file by trend-years.test.ts.

/** Every metric the table may hold. The migration's CHECK list must match (tested). */
export const TREND_METRIC_KEYS = [
  "admit_rate",
  "enrolled_share",
  "applicants",
  "admitted",
  "enrolled",
  "sat_25",
  "sat_75",
  "sat_submit_rate",
  "act_25",
  "act_75",
  "act_submit_rate",
  "retention_rate",
  "sticker_price_in_state",
  "sticker_price_out_of_state",
  "avg_need_grant",
  "avg_net_price",
  "earnings_10yr_median",
  "ed_applicants",
  "ed_admitted",
] as const;
export type TrendMetricKey = (typeof TREND_METRIC_KEYS)[number];

/**
 * `rate` is always a fraction on [0, 1] (0.24 = 24%), the same scale as
 * AcceptanceYear.rate and the browser rows; IPEDS percentages are divided
 * by 100 when the row is built. `score` is an SAT or ACT scale score.
 */
export const TREND_UNITS = ["rate", "count", "usd", "score"] as const;
export type TrendUnit = (typeof TREND_UNITS)[number];

export const TREND_SOURCES = ["cds", "ipeds", "scorecard"] as const;
export type TrendSource = (typeof TREND_SOURCES)[number];

export const TREND_GATE_STATUSES = ["passed", "suppressed"] as const;
export type TrendGateStatus = (typeof TREND_GATE_STATUSES)[number];

/** Scorecard publishes one snapshot per school: a level to compare, never a trend line. */
export const LEVEL_ONLY_METRICS: ReadonlySet<TrendMetricKey> = new Set(["avg_net_price", "earnings_10yr_median"]);

export const TREND_METRIC_UNITS: Readonly<Record<TrendMetricKey, TrendUnit>> = {
  admit_rate: "rate",
  enrolled_share: "rate",
  applicants: "count",
  admitted: "count",
  enrolled: "count",
  sat_25: "score",
  sat_75: "score",
  sat_submit_rate: "rate",
  act_25: "score",
  act_75: "score",
  act_submit_rate: "rate",
  retention_rate: "rate",
  sticker_price_in_state: "usd",
  sticker_price_out_of_state: "usd",
  avg_need_grant: "usd",
  avg_net_price: "usd",
  earnings_10yr_median: "usd",
  ed_applicants: "count",
  ed_admitted: "count",
};

/** First year the band and charts show by default (PRD 041: fall 2022 onward; never anchor on fall 2021). */
export const TREND_DEFAULT_MIN_YEAR_START = 2022;
/** A sparkline needs at least this many passing years from one source (PRD 041 metric band rules). */
export const TREND_SPARKLINE_MIN_YEARS = 3;

/** One row of public.school_trend_years, as the builder writes it and PostgREST returns it. */
export type SchoolTrendYearRow = {
  school_id: string;
  ipeds_id: string | null;
  metric_key: TrendMetricKey;
  /** "2024-25" for CDS and IPEDS; the Scorecard release label ("2022-23") for Scorecard. */
  academic_year: string;
  year_start: number;
  /** Null only when suppressed. */
  value_numeric: number | null;
  unit: TrendUnit;
  source: TrendSource;
  /** Per-source label to print next to the number: "2025-26 CDS", "2024-25 IPEDS", "Scorecard 2022-23". */
  source_year_label: string;
  gate_status: TrendGateStatus;
  /** Why the row passed or was suppressed (c1-hub-gate GateReason, or a code from trend-gates.ts). */
  gate_reason: string;
  is_level_only: boolean;
  /** The CDS filing covers several campuses together (campus-filings.ts `combined`); exclude from peer buckets. */
  combined_filing: boolean;
  source_document_id: string | null;
};

/** Columns to select when reading the table; same order as the migration. */
export const SCHOOL_TREND_YEARS_COLUMNS = [
  "school_id",
  "ipeds_id",
  "metric_key",
  "academic_year",
  "year_start",
  "value_numeric",
  "unit",
  "source",
  "source_year_label",
  "gate_status",
  "gate_reason",
  "is_level_only",
  "combined_filing",
  "source_document_id",
  "refreshed_at",
] as const;
export const SCHOOL_TREND_YEARS_SELECT = SCHOOL_TREND_YEARS_COLUMNS.join(", ");

export type TrendPoint = {
  note?: string;
  yearStart: number;
  academicYear: string;
  value: number;
  sourceDocumentId: string | null;
};

/**
 * One unbroken run of a metric from a single source. A chart draws each
 * segment as its own line: a gap year or a source switch (CDS B22 to IPEDS
 * retention) starts a new segment, and nothing is interpolated.
 */
export type TrendSegment = {
  source: TrendSource;
  /** "2022-23 to 2025-26 CDS". */
  label: string;
  points: TrendPoint[];
};

export type TrendSeries = {
  metric: TrendMetricKey;
  unit: TrendUnit;
  isLevelOnly: boolean;
  /** Oldest first. */
  segments: TrendSegment[];
  /** Newest passing point across sources, with its own label. */
  latest: (TrendPoint & { source: TrendSource; sourceYearLabel: string }) | null;
};

function sourceSuffix(source: Exclude<TrendSource, "scorecard">): string {
  return source === "cds" ? "CDS" : "IPEDS";
}

/**
 * Build the chart series for one metric from table rows. Only passing rows
 * are used (the public policy already hides the rest). When two sources
 * cover the same year, the one listed first in `preferSources` is kept for
 * that year, so the line never shows two values for one year.
 */
export function trendSeries(
  rows: readonly SchoolTrendYearRow[],
  metric: TrendMetricKey,
  {
    minYearStart = TREND_DEFAULT_MIN_YEAR_START,
    noteForRow,
    preferSources = ["cds", "ipeds", "scorecard"] as readonly TrendSource[],
  }: { noteForRow?: (row: SchoolTrendYearRow) => string | null; minYearStart?: number; preferSources?: readonly TrendSource[] } = {},
): TrendSeries {
  const rank = (source: TrendSource) => {
    const i = preferSources.indexOf(source);
    return i === -1 ? preferSources.length : i;
  };
  const byYear = new Map<number, SchoolTrendYearRow>();
  for (const row of rows) {
    if (row.metric_key !== metric || row.gate_status !== "passed" || row.value_numeric == null) continue;
    if (row.year_start < minYearStart) continue;
    const held = byYear.get(row.year_start);
    if (!held || rank(row.source) < rank(held.source)) byYear.set(row.year_start, row);
  }
  const ordered = Array.from(byYear.values()).sort((a, b) => a.year_start - b.year_start);
  const segments: TrendSegment[] = [];
  for (const row of ordered) {
    const note = noteForRow?.(row);
    const point: TrendPoint = {
      ...(note && { note }),
      yearStart: row.year_start,
      academicYear: row.academic_year,
      value: row.value_numeric as number,
      sourceDocumentId: row.source_document_id,
    };
    const last = segments.at(-1);
    const lastPoint = last?.points.at(-1);
    if (last && lastPoint && lastPoint.note === point.note && last.source === row.source && lastPoint.yearStart === row.year_start - 1) {
      last.points.push(point);
    } else {
      segments.push({ source: row.source, label: "", points: [point] });
    }
  }
  for (const segment of segments) {
    const first = segment.points[0].academicYear;
    const last = segment.points.at(-1)!.academicYear;
    const span = first === last ? first : `${first} to ${last}`;
    // Same order as source_year_label: "2022-23 to 2024-25 CDS", "Scorecard 2022-23".
    segment.label = segment.source === "scorecard" ? `Scorecard ${span}` : `${span} ${sourceSuffix(segment.source)}`;
  }
  const newest = ordered.at(-1) ?? null;
  return {
    metric,
    unit: TREND_METRIC_UNITS[metric],
    isLevelOnly: LEVEL_ONLY_METRICS.has(metric),
    segments,
    latest: newest
      ? {
          ...segments.at(-1)!.points.at(-1)!,
          source: newest.source,
          sourceYearLabel: newest.source_year_label,
        }
      : null,
  };
}

/**
 * The segment a sparkline may draw: the newest segment, when it has enough
 * consecutive passing years and the metric is not level-only. Null otherwise,
 * and the cell shows the latest value alone.
 */
export function sparklineSegment(series: TrendSeries): TrendSegment | null {
  if (series.isLevelOnly) return null;
  const newest = series.segments.at(-1);
  return newest && newest.points.length >= TREND_SPARKLINE_MIN_YEARS ? newest : null;
}

/**
 * Change over a segment's own years, in the unit a reader sees: percentage
 * points for rates (never a percent change), raw difference otherwise.
 * Null for level-only metrics and one-point segments.
 */
export function segmentChange(
  series: TrendSeries,
  segment: TrendSegment,
): { from: TrendPoint; to: TrendPoint; delta: number; unit: "points" | TrendUnit } | null {
  if (series.isLevelOnly || segment.points.length < 2) return null;
  const from = segment.points[0];
  const to = segment.points.at(-1)!;
  if (series.unit === "rate") return { from, to, delta: (to.value - from.value) * 100, unit: "points" };
  return { from, to, delta: to.value - from.value, unit: series.unit };
}
