import { RateTrendPlot } from "./RateTrendPlot";
import {
  buildRateTrend,
  type RtSeries,
  type TrendDomain,
  type TrendFormat,
  type TrendSeriesInput,
  type TrendSlotInput,
} from "@/lib/rate-trend";

// One line-and-point chart for every rate trend on the acceptance-rate,
// early-round and GPA pages. Shape carries the series as well as colour:
// a circle is all first-year applicants (or the page's only series), a
// diamond is the early decision pool. A line joins only adjacent years that
// both have a value, so a missing year is a break, never a bridge.

function Swatch({ series }: { series: RtSeries }) {
  const ink = series.tone === "ink";
  const stroke = ink ? "var(--chart-ink)" : "var(--chart-accent)";
  const dashed = series.marker === "diamond" && !ink;
  return (
    <svg className="rt-swatch" width="30" height="12" viewBox="0 0 30 12" aria-hidden="true" focusable="false">
      <line x1="1" x2="29" y1="6" y2="6" stroke={stroke} strokeWidth="2" strokeDasharray={dashed ? "4 3" : undefined} />
      {series.marker === "circle" ? (
        <circle cx="15" cy="6" r="4" fill={stroke} stroke="var(--paper)" strokeWidth="1.5" />
      ) : (
        <path
          d="M15 1 L20 6 L15 11 L10 6 Z"
          fill={ink ? stroke : "var(--paper)"}
          stroke={ink ? "var(--paper)" : stroke}
          strokeWidth={ink ? 1.5 : 2}
          strokeLinejoin="miter"
        />
      )}
    </svg>
  );
}

function coverageNote(series: RtSeries, index: number): string {
  if (index === 0) return "";
  const { reported, of } = series.coverage;
  return reported < of ? ` (reported for ${reported} of ${of} years)` : "";
}

export function RateTrendChart({
  dek,
  slots,
  series,
  format,
  domain,
  ariaLabel,
  footnote,
  onSource,
  onYear,
  yearLabel,
}: {
  /** Says what the percentage is of, above the legend. */
  dek: string;
  /** Every year from the oldest to the newest, oldest first. */
  slots: TrendSlotInput[];
  /** One or two series; the first is the page's primary series. */
  series: TrendSeriesInput[];
  format: TrendFormat;
  domain: TrendDomain;
  /** Sentence naming every year's value, for screen readers. */
  ariaLabel: string;
  footnote?: string;
  onYear?: (year: number) => void;
  yearLabel?: string;
  onSource?: (year: number) => void;
}) {
  const model = buildRateTrend({ slots, series, format, domain });
  const showLegend = model.series.length > 1 || model.hasGap;
  return (
    <figure className="rt-chart" data-testid="rate-trend-chart">
      <figcaption className="rt-chart__dek">{dek}</figcaption>
      {showLegend ? (
        <ul className="rt-chart__legend">
          {model.series.map((s, i) => (
            <li key={s.key} data-series={s.key}>
              <Swatch series={s} />
              <span>
                <strong>{s.name}</strong>
                {s.definition ? `: ${s.definition}` : ""}
                {coverageNote(s, i) ? <span className="rt-chart__coverage">{coverageNote(s, i)}</span> : null}
              </span>
            </li>
          ))}
          {model.gapLegend ? (
            <li data-series="gap">
              <span className="rt-swatch rt-swatch--gap" aria-hidden="true" />
              <span>{model.gapLegend}</span>
            </li>
          ) : null}
        </ul>
      ) : null}
      <RateTrendPlot model={model} ariaLabel={ariaLabel} yearLabel={yearLabel} onYear={onYear} onSource={onSource} />
      {footnote ? <p className="rt-chart__note">{footnote}</p> : null}
    </figure>
  );
}
