import Link from "next/link";
import type { BandRangeBar, BandSparkline, MetricBandCell } from "@/lib/metric-band";
import { NetPriceDetails } from "./NetPriceDetails";
import { Sparkline } from "./Sparkline";

// PRD 041 metric band: one cell per metric, at most eight, above the
// documents ledger on /schools/[school_id]. Cells come from metric-band.ts;
// this file only draws them. The year page keeps SchoolFactRibbon.

function RangeTickBar({ bar }: { bar: BandRangeBar }) {
  const span = bar.max - bar.min;
  if (span <= 0) return null;
  const leftPct = Math.max(0, Math.min(100, ((bar.low - bar.min) / span) * 100));
  const rightPct = Math.max(leftPct, Math.min(100, ((bar.high - bar.min) / span) * 100));
  const widthPct = Math.max(4, rightPct - leftPct);
  const medPct = bar.median != null ? Math.max(0, Math.min(100, ((bar.median - bar.min) / span) * 100)) : null;
  return (
    <div className="cd-ribbon-range" aria-hidden="true" title={`25th to 75th percentile on the ${bar.min} to ${bar.max} scale`}>
      <div className="cd-ribbon-range__track">
        <span className="cd-ribbon-range__fill" style={{ left: `${leftPct.toFixed(1)}%`, width: `${widthPct.toFixed(1)}%` }} />
        {medPct != null && <span className="cd-ribbon-range__median" style={{ left: `${medPct.toFixed(1)}%` }} />}
      </div>
    </div>
  );
}

function Spark({ sparkline, testId }: { sparkline: BandSparkline; testId: string }) {
  return (
    <span className="cd-ribbon__spark" title={`${sparkline.label}, ${sparkline.yearSpan}`} data-testid={testId}>
      <Sparkline segments={sparkline.segments} w={44} h={14} color="var(--forest)" />
      <span className="sr-only">{`${sparkline.label}, ${sparkline.yearSpan}`}</span>
    </span>
  );
}

/** A "Full history" link under one cell; `context` is read only by screen readers ("of the acceptance rate"). */
type BandDeepLink = { href: string; context: string };

function BandCell({ cell, deepLink }: { cell: MetricBandCell; deepLink?: BandDeepLink | null }) {
  return (
    <div className="cd-ribbon__cell" data-testid={`band-cell-${cell.key}`} data-band-key={cell.key}>
      <div className="cd-ribbon__cell-head">
        {cell.detail ? (
          <NetPriceDetails {...cell.detail}>
            <span className="meta cd-ribbon__label">{cell.label}</span>
          </NetPriceDetails>
        ) : (
          <span className="meta cd-ribbon__label">{cell.label}</span>
        )}
        {cell.sourceHref ? (
          <Link href={cell.sourceHref} className="mono cd-ribbon__source">
            {cell.sourceLabel}
          </Link>
        ) : (
          <span className="mono cd-ribbon__source">{cell.sourceLabel}</span>
        )}
      </div>
      {cell.lines ? (
        // Equal-weight values (in-state and out-of-state sticker price, decision D3: B).
        <dl className="cd-band__lines">
          {cell.lines.map((line) => (
            <div key={line.label} className="cd-band__line" data-testid={`band-line-${cell.key}`}>
              <dt className="mono cd-band__line-label">{line.label}</dt>
              <dd className="cd-ribbon__value-row">
                <span className="nums cd-ribbon__value">{line.value}</span>{line.sparkline ? (
                  <Spark sparkline={line.sparkline} testId={`band-spark-${cell.key}`} />
                ) : null}
              </dd>
              {line.deltaText ? <dd className="mono cd-ribbon__delta cd-band__line-delta">{line.deltaText}</dd> : null}
            </div>
          ))}
        </dl>
      ) : (
        <div className="cd-ribbon__value-row">
          <span className="nums cd-ribbon__value">{cell.value}</span>
          {cell.sparkline ? <Spark sparkline={cell.sparkline} testId={`band-spark-${cell.key}`} /> : null}
        </div>
      )}
      {cell.rangeBar ? <RangeTickBar bar={cell.rangeBar} /> : null}
      {cell.caption || cell.deltaText || cell.note ? (
        <div className="mono cd-ribbon__sub">
          {cell.caption ? <span className="cd-ribbon__sub-text">{cell.caption}</span> : null}
          {cell.deltaText ? <span className="cd-ribbon__delta">{cell.deltaText}</span> : null}
          {cell.note ? <span className="cd-band__note">{cell.note}</span> : null}
        </div>
      ) : null}
      {deepLink ? (
        <Link
          href={deepLink.href}
          className="mono cd-ribbon__band-link"
          style={{ marginTop: 6 }}
          data-testid={`band-deep-link-${cell.key}`}
        >
          Full history<span className="sr-only"> {deepLink.context}</span> →
        </Link>
      ) : null}
    </div>
  );
}

export function MetricBand({
  cells,
  ariaLabel,
  reportHref,
  reportYear,
  acceptanceRateHref,
}: {
  cells: MetricBandCell[];
  ariaLabel: string;
  /** Latest year page, for the band's head link. */
  reportHref?: string | null;
  reportYear?: string | null;
  /** The school's multi-year acceptance-rate page, linked from the admit-rate cell when it is served. */
  acceptanceRateHref?: string | null;
}) {
  if (cells.length === 0) return null;
  const columns = Math.min(4, cells.length);
  return (
    <section className="cd-ribbon cd-band" aria-label={ariaLabel} data-testid="metric-band">
      <div className="cd-ribbon__band-head">
        <span className="meta">Key figures, each with its own source and year</span>
        {reportHref && reportYear ? (
          <Link href={reportHref} className="mono cd-ribbon__band-link">
            § {reportYear} report →
          </Link>
        ) : null}
      </div>
      <div
        className="cd-band__grid"
        style={{ ["--band-cols" as string]: String(columns), ["--band-cols-narrow" as string]: String(Math.min(2, cells.length)) }}
      >
        {cells.map((cell) => (
          <BandCell
            key={cell.key}
            cell={cell}
            deepLink={
              cell.key === "admit_rate" && acceptanceRateHref
                ? { href: acceptanceRateHref, context: "of the acceptance rate" }
                : null
            }
          />
        ))}
      </div>
    </section>
  );
}
