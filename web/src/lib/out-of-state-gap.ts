// PRD 041 Amendment A §2.1: how much more the published on-campus price is for
// out-of-state students, from IPEDS prices for one and the same year.

import type { OutOfStatePrice } from "./net-price-copy";
import { gateIpedsFact } from "./trend-gates";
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
    if (f.field_key !== key) continue;
    // The trend builder's own gate. Its rejected rows are hidden from the
    // public key, so the same rule has to run on the facts here.
    const { value } = gateIpedsFact(f);
    if (value != null) out.set(f.data_year, { value, academicYear: f.collection_year });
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
  // A year the builder rejected stays rejected, whatever the facts say.
  for (const row of trendRows) {
    if (row.gate_status !== "passed" && /^sticker_price_(in|out_of)_state$/.test(row.metric_key)) byYear.delete(row.year_start);
  }
  if (byYear.size === 0) return null;
  const { inState, outOfState } = byYear.get(Math.max(...byYear.keys()))!;
  const gap = Math.round(outOfState.value) - Math.round(inState.value);
  return gap > 0 ? { school, year: inState.academicYear.replace("-", "–"), gap } : null;
}
