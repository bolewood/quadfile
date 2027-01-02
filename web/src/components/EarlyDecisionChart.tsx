import { buildEarlyDecisionChartModel } from "@/lib/early-decision-chart";
import type { AcceptanceTableRow } from "./AcceptanceRateTable";
import { EarlyDecisionPlot } from "./EarlyDecisionPlot";

/**
 * Aligned two-panel chart for /schools/[school_id]/early-decision:
 * C21 early-decision acceptance rate above total ED applicants with
 * proportional admits inset from zero, sharing one entering-fall axis.
 */
export function EarlyDecisionChart({
  schoolId,
  schoolName,
  rows,
}: {
  schoolId: string;
  schoolName: string;
  rows: AcceptanceTableRow[];
}) {
  const model = buildEarlyDecisionChartModel(schoolName, rows, schoolId);
  if (!model) return null;

  return (
    <figure className="ed-chart" data-testid="early-decision-chart">
      <div className="ed-chart__head">
        <ul className="ed-chart__legend">
          <li>
            <svg className="ed-swatch" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true" focusable="false">
              <line x1="1" x2="21" y1="6" y2="6" stroke="var(--chart-ink)" strokeWidth="2" />
              <circle cx="11" cy="6" r="3.2" fill="var(--chart-ink)" stroke="var(--paper)" strokeWidth="1.4" />
            </svg>
            <span>ED acceptance rate</span>
          </li>
          <li>
            <svg className="ed-swatch" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" focusable="false">
              <rect
                x="1.5"
                y="1.5"
                width="11"
                height="11"
                fill="rgba(30, 40, 34, 0.08)"
                stroke="rgba(30, 40, 34, 0.45)"
                strokeWidth="1"
              />
              <rect x="2" y="7" width="10" height="5.5" fill="var(--chart-ink)" />
            </svg>
            <span>ED applicants (dark portion: admitted)</span>
          </li>
        </ul>
        {model.truncated ? (
          <p className="ed-chart__span">
            Showing Fall {model.firstYearStart}–{model.lastYearStart}; full history in table below.
          </p>
        ) : null}
      </div>
      <EarlyDecisionPlot schoolId={schoolId} model={model} />
    </figure>
  );
}
