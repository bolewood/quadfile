import type { AcceptanceTableRow } from "./AcceptanceRateTable";
import { RateTrendChart } from "./RateTrendChart";
import { pct } from "@/lib/acceptance-rate-copy";
import { slotsFromRows, type TrendSeriesInput } from "@/lib/rate-trend";

/** Below this many usable years the table says everything; no chart. */
export const CHART_MIN_YEARS = 4;

export const ACCEPTANCE_DEK = "Share of applicants who were admitted, by fall entering class.";
export const EARLY_DECISION_DEK = "Share of early decision applicants who were admitted, by fall entering class.";
export const OVERALL_INCLUDES_ED_NOTE =
  "The overall rate already counts early decision admits. Early decision applicants agree to enroll if admitted.";

function counts(admitted: number, applied: number, suffix: string): string {
  return `${admitted.toLocaleString("en-US")} of ${applied.toLocaleString("en-US")}${suffix}`;
}

/**
 * Acceptance rate by entering class, oldest on the left, as a line and
 * points. When a school reports C21 early-decision counts, early decision
 * is a second series of diamonds, drawn only in the years it was reported.
 * The table below carries the same numbers and every source link.
 */
export function AcceptanceRateChart({
  schoolName,
  rows,
  series = "acceptance",
  minYears = CHART_MIN_YEARS,
}: {
  schoolName: string;
  rows: AcceptanceTableRow[];
  series?: "acceptance" | "early-decision";
  /** PRD 042 early-round pages chart from 3 usable years; elsewhere 4. */
  minYears?: number;
}) {
  const years = rows.flatMap((slot) => (slot.kind === "year" ? [slot.row] : []));
  if (years.length < minYears) return null;
  const edPage = series === "early-decision";
  const showEd = !edPage && years.some((row) => row.ed != null);
  const slots = slotsFromRows(rows);

  const primary: TrendSeriesInput = edPage
    ? {
        key: "ed",
        name: "Early decision",
        definition: "early decision applicants only",
        marker: "diamond",
        tone: "ink",
        points: years.map((row) => ({
          yearStart: row.yearStart,
          value: row.rate,
          detail: counts(row.admitted, row.applied, " admitted"),
        })),
      }
    : {
        key: "overall",
        name: showEd ? "Overall" : "Acceptance rate",
        definition: showEd ? "all first-year applicants, early and regular combined" : "all first-year applicants",
        marker: "circle",
        tone: "ink",
        points: years.map((row) => ({
          yearStart: row.yearStart,
          value: row.rate,
          detail: counts(row.admitted, row.applied, " admitted"),
        })),
      };
  const all: TrendSeriesInput[] = [primary];
  if (showEd) {
    all.push({
      key: "ed",
      name: "Early decision",
      definition: "early decision applicants only",
      marker: "diamond",
      tone: "accent",
      points: years.flatMap((row) =>
        row.ed ? [{ yearStart: row.yearStart, value: row.ed.rate, detail: counts(row.ed.admitted, row.ed.applied, "") }] : [],
      ),
    });
  }

  const rateNoun = edPage ? "early decision" : "acceptance rate";
  const ariaLabel = `${schoolName} ${rateNoun} by entering class, oldest first: ${[...rows]
    .reverse()
    .map((slot) => {
      if (slot.kind !== "year") return `fall ${slot.yearStart}, not available`;
      const ed = showEd && slot.row.ed ? `, early decision ${pct(slot.row.ed.rate)}` : "";
      return `fall ${slot.row.yearStart}, ${pct(slot.row.rate)}${ed}`;
    })
    .join("; ")}.`;

  return (
    <RateTrendChart
      dek={edPage ? EARLY_DECISION_DEK : ACCEPTANCE_DEK}
      slots={slots}
      series={all}
      format="pct"
      domain="zero"
      ariaLabel={ariaLabel}
      footnote={showEd ? OVERALL_INCLUDES_ED_NOTE : undefined}
    />
  );
}
