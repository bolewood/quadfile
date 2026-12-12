// PRD 041 Amendment A §2.1: how much more the published on-campus price is for
// out-of-state students, from IPEDS prices for one and the same year.

import type { OutOfStatePrice } from "./net-price-copy";
import { STICKER_PRICE_BOUNDS_USD } from "./trend-gates";
import { trendSeries, type SchoolTrendYearRow, type TrendMetricKey } from "./trend-years";
import type { SchoolFactUnifiedRow } from "./types";

type Price = { value: number; academicYear: string };
type Pair = { inState: Price; outOfState: Price };

/** Years with both prices, keyed by year start. */
function pairs(inState: Map<number, Price>, outOfState: Map<number, Price>): [number, Pair][] {
  return [...inState].flatMap(([year, price]): [number, Pair][] => {
    const other = outOfState.get(year);
    return other ? [[year, { inState: price, outOfState: other }]] : [];
  });
}

function fromTrend(rows: readonly SchoolTrendYearRow[], metric: TrendMetricKey): Map<number, Price> {
  const points = trendSeries(rows, metric, { minYearStart: 0 }).segments.flatMap((s) => s.points);
  return new Map(points.map((p) => [p.yearStart, { value: p.value, academicYear: p.academicYear }]));
}

function fromFacts(facts: readonly SchoolFactUnifiedRow[], key: string): Map<number, Price> {
  const out = new Map<number, Price>();
  for (const f of facts) {
    const v = f.value_numeric;
    if (f.field_key !== key || v == null) continue;
    if (v < STICKER_PRICE_BOUNDS_USD.min || v > STICKER_PRICE_BOUNDS_USD.max) continue;
    out.set(f.data_year, { value: v, academicYear: f.collection_year });
  }
  return out;
}

/**
 * The newest year with both prices, or null when there is none or out-of-state
 * is not higher in it. Public colleges only.
 */
export function outOfStateGap({
  control,
  school,
  trendRows = [],
  federalFacts = [],
}: {
  control: "public" | "private" | "unknown";
  school: string;
  trendRows?: readonly SchoolTrendYearRow[];
  federalFacts?: readonly SchoolFactUnifiedRow[];
}): OutOfStatePrice | null {
  if (control !== "public") return null;
  // Later entries win, so a year both cover takes the gated trend values.
  const byYear = new Map<number, Pair>([
    ...pairs(
      fromFacts(federalFacts, "total_price_in_state_on_campus"),
      fromFacts(federalFacts, "total_price_out_of_state_on_campus"),
    ),
    ...pairs(fromTrend(trendRows, "sticker_price_in_state"), fromTrend(trendRows, "sticker_price_out_of_state")),
  ]);
  if (byYear.size === 0) return null;
  const { inState, outOfState } = byYear.get(Math.max(...byYear.keys()))!;
  const gap = Math.round(outOfState.value) - Math.round(inState.value);
  return gap > 0 ? { school, year: inState.academicYear.replace("-", "–"), gap } : null;
}
