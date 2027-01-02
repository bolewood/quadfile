import { admissionsTrendScope } from "@/lib/admissions-scope";
import Link from "next/link";
import { CPI_U_BASE_YEAR, CPI_U_PARTIAL_YEARS, toBaseYearDollars } from "@/lib/cpi-u";
import type { SchoolControl } from "@/lib/metric-band";
import {
  admissionsChartData as rawAdmissionsChartData,
  costAidChartData,
  formatValue,
  valueAt,
  yearLabel,
  yearSlots,
  type ChartPanel,
} from "@/lib/trend-charts";
import type { SchoolTrendYearRow } from "@/lib/trend-years";
import { buildAdmissionsChange } from "@/lib/admissions-change";
import { AdmissionsTrendPlot } from "./AdmissionsTrendPlot";
import { TrendPanelGroup, type GroupToggle } from "./TrendPanelGroup";

// PRD 041 trend charts, below the documents ledger on /schools/[school_id]:
// admissions over time, and cost and aid on two separate axes. Server
// component: it builds the panels from school_trend_years rows and renders
// the exact-value tables. AdmissionsTrendPlot draws admissions as the
// percentage change since one shared base year beside an actual-counts
// ledger; TrendPanelGroup adds the dollar toggle and hover readout.
// No endowment chart (waits for PRD 027 Phase 2) and no summary paragraph.

export const CPI_NOTE =
  `Adjusted for inflation to ${CPI_U_BASE_YEAR} dollars with the CPI-U (Consumer Price Index for All Urban Consumers, ` +
  `U.S. city average, from the Bureau of Labor Statistics). Each academic year uses the annual average for the ` +
  `calendar year it starts in` +
  (CPI_U_PARTIAL_YEARS[CPI_U_BASE_YEAR] ? `; ${CPI_U_PARTIAL_YEARS[CPI_U_BASE_YEAR]}.` : ".");

const NOMINAL_NOTE = "As published each year, not adjusted for inflation.";

export const DOLLAR_TOGGLE: GroupToggle = {
  label: "Dollars",
  options: [
    { id: "nominal", label: "As published" },
    { id: "cpi", label: `In ${CPI_U_BASE_YEAR} dollars` },
  ],
  initial: "nominal",
  notes: { nominal: NOMINAL_NOTE, cpi: CPI_NOTE },
};

function cellText(value: number | null, panel: ChartPanel): string {
  return value == null ? "—" : formatValue(value, panel.format);
}

// The review identifies a single edition. Keep its reported count in
// the ledger and table, but never use it as an overall comparison point.
function admissionsChartData(rows: readonly SchoolTrendYearRow[]) {
  const chart = rawAdmissionsChartData(rows);
  const restricted = rows.find((row) => row.metric_key === "admitted" &&
    row.gate_status === "passed" && row.value_numeric != null && admissionsTrendScope(row));
  if (chart && restricted) chart.counts.septemberYear = restricted.year_start;
  return chart;
}

function PanelTable({ panel, adjusted, caption }: { panel: ChartPanel; adjusted: boolean; caption: string }) {
  const slots = yearSlots(panel);
  return (
    <table>
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">{panel.axis === "fall" ? "Fall entering class" : "Academic year"}</th>
          {panel.lines.map((line) => (
            <th key={line.key} scope="col">
              {line.label}
            </th>
          ))}
          {adjusted
            ? panel.lines.map((line) => (
                <th key={`${line.key}-cpi`} scope="col">
                  {line.label}, {CPI_U_BASE_YEAR} dollars
                </th>
              ))
            : null}
        </tr>
      </thead>
      <tbody>
        {[...slots].reverse().map((year) => (
          <tr key={year}>
            <th scope="row">{yearLabel(year, panel.axis)}</th>
            {panel.lines.map((line) => (
              <td key={line.key} className="nums">
                {cellText(valueAt(line, year), panel)}
                {line.key === "admitted" && year === panel.septemberYear && " (September only)"}
              </td>
            ))}
            {adjusted
              ? panel.lines.map((line) => {
                  const raw = valueAt(line, year);
                  const real = raw == null ? null : toBaseYearDollars(raw, year);
                  return (
                    <td key={`${line.key}-cpi`} className="nums">
                      {raw == null ? "—" : real == null ? "Not yet published" : formatValue(real, "usd")}
                    </td>
                  );
                })
              : null}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Disclosure({ summary, children }: { summary: string; children: React.ReactNode }) {
  return (
    <details className="admission-strategy-data">
      <summary>{summary}</summary>
      <div className="admission-strategy-data__wrap">{children}</div>
    </details>
  );
}

export function TrendCharts({
  schoolName,
  rows,
  control,
  acceptanceRateHref = null,
  includeAdmissions = true,
}: {
  includeAdmissions?: boolean;
  schoolName: string;
  rows: readonly SchoolTrendYearRow[];
  control: SchoolControl;
  /** The school's multi-year acceptance-rate page, when it is served (#622). */
  acceptanceRateHref?: string | null;
}) {
  const admissions = includeAdmissions ? admissionsChartData(rows) : null;
  const admissionsModel = admissions ? buildAdmissionsChange(admissions.counts) : null;
  const cost = costAidChartData(rows, control);
  if (!admissions && !cost) return null;
  const costPanels = cost ? [cost.sticker, cost.grant].filter((p): p is ChartPanel => p != null) : [];

  return (
    <section className="trend-charts rule-2" aria-labelledby="trend-charts-title" data-testid="trend-charts">
      <div className="meta">§ Over time</div>
      <h2 id="trend-charts-title" className="serif trend-charts__title">
        How the numbers have moved.
      </h2>

      {admissions && admissionsModel ? (
        <div id="admissions-trends" className="trend-charts__card cd-card" data-testid="trend-admissions">
          <div className="trend-charts__card-head">
            <h3 className="serif trend-charts__card-title">Admissions over time</h3>
            {acceptanceRateHref ? (
              <Link href={acceptanceRateHref} className="mono cd-ribbon__band-link" data-testid="trend-admissions-deep-link">
                Acceptance rate by year →
              </Link>
            ) : null}
          </div>
          <p className="trend-charts__lede">
            {admissionsModel.sharedBaseYear != null
              ? `How much first-year applicants, admitted students, and enrolled students have changed since Fall ${admissionsModel.sharedBaseYear}, as the school reported in its Common Data Set.`
              : "How much first-year applicants, admitted students, and enrolled students have changed since each was first reported in the school’s Common Data Set."}{" "}
            A break in a line is a year with no usable figure.{" "}
            {admissions.counts.septemberYear != null &&
              `Fall ${admissions.counts.septemberYear} counts September admits only, so the change line leaves that count out.`}
          </p>
          <AdmissionsTrendPlot model={admissionsModel} />
          <Disclosure summary="Exact admissions data">
            <PanelTable panel={admissions.counts} adjusted={false} caption={`${schoolName} applicants, admitted and enrolled by fall entering class`} />
          </Disclosure>
        </div>
      ) : null}

      {cost && costPanels.length > 0 ? (
        <div id="cost-aid-trends" className="trend-charts__card cd-card" data-testid="trend-cost-aid">
          <div className="trend-charts__card-head">
            <h3 className="serif trend-charts__card-title">Cost and aid</h3>
          </div>
          <p className="trend-charts__lede">
            The published price from federal IPEDS data and the average need-based grant from the school’s
            Common Data Set. Each panel has its own years: federal price data usually ends a year before the
            school’s report.
          </p>
          <TrendPanelGroup panels={costPanels} toggle={DOLLAR_TOGGLE} />
          <Disclosure summary="Exact cost and aid data">
            {costPanels.map((panel) => (
              <PanelTable key={panel.id} panel={panel} adjusted caption={`${schoolName}: ${panel.title}`} />
            ))}
          </Disclosure>
        </div>
      ) : null}
    </section>
  );
}
