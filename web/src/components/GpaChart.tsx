import { CHART_MIN_YEARS } from "./AcceptanceRateChart";
import type { GpaTableRow } from "./GpaTable";
import { RateTrendChart } from "./RateTrendChart";
import { bandShare, gpa, gpaChartCaption, gpaChartKind } from "@/lib/gpa-copy";
import type { GpaHistory } from "@/lib/c11-gpa";
import { slotsFromRows, type TrendSeriesInput } from "@/lib/rate-trend";

/**
 * Enrolled first-year GPA by entering class: the average when the school
 * prints one for at least four years (an axis that hugs the data, since an
 * average never sits near zero), otherwise the share at 4.0 on a 0% axis.
 */
export function GpaChart({
  schoolName,
  history,
  rows,
}: {
  schoolName: string;
  history: GpaHistory;
  rows: GpaTableRow[];
}) {
  const kind = gpaChartKind(history);
  const years = rows.flatMap((slot) => (slot.kind === "year" ? [slot.row] : []));
  const points =
    kind === "average"
      ? years.flatMap((row) => (row.average != null ? [{ yearStart: row.yearStart, value: row.average }] : []))
      : years.map((row) => ({ yearStart: row.yearStart, value: row.bands.percents.gpa4 / 100 }));
  if (points.length < CHART_MIN_YEARS) return null;
  const series: TrendSeriesInput = {
    key: "gpa",
    name: kind === "average" ? "Average GPA" : "Share at 4.0",
    marker: "circle",
    tone: "ink",
    points,
  };
  const ariaLabel = `${schoolName} enrolled first-year GPA by entering class, oldest first: ${[...rows]
    .reverse()
    .map((slot) => {
      if (slot.kind !== "year") return `fall ${slot.yearStart}, not available`;
      if (kind === "average") {
        return slot.row.average != null
          ? `fall ${slot.row.yearStart}, ${gpa(slot.row.average)}`
          : `fall ${slot.row.yearStart}, not printed`;
      }
      return `fall ${slot.row.yearStart}, ${bandShare(slot.row.bands.percents.gpa4)} at 4.0`;
    })
    .join("; ")}.`;

  return (
    <RateTrendChart
      dek={gpaChartCaption(history)}
      slots={slotsFromRows(rows)}
      series={[series]}
      format={kind === "average" ? "gpa" : "pct"}
      domain={kind === "average" ? "fit" : "zero"}
      ariaLabel={ariaLabel}
    />
  );
}
