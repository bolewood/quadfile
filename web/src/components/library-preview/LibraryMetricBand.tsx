import Link from "next/link";
import type { BandCellKey, BandRangeBar, BandSparkline, MetricBandCell } from "@/lib/metric-band";
import { NetPriceDetails } from "../NetPriceDetails";
import { Sparkline } from "../Sparkline";

/**
 * Phase 1 Library 8-metric presentation.
 *
 * Consumes real production `MetricBandCell[]` from `lib/metric-band.ts`, keeps
 * every figure, sparkline, percentile bar, NetPriceDetails ⓘ, equal-weight
 * in-state/out-of-state lines, and source link, and reorganizes the visual
 * hierarchy into two tiers:
 *   1. Editorial lead strip (up to 4 high-decision metrics in Newsreader serif)
 *   2. Supporting archival ledger (up to 4 remaining metrics in compact cards)
 *
 * Early Decision renders ONLY when the institution publishes binding ED data —
 * never an empty "No binding ED" tile. Preserves the anti-subtraction guard so
 * `need_grant` and `sticker` are never adjacent in either tier.
 */

const LEAD_PRIORITY: readonly BandCellKey[] = [
  "admit_rate",
  "sticker",
  "net_price",
  "grad_rate_6yr",
  "enrolled_share",
  "enrollment",
  "sat",
  "act",
  "retention",
  "need_grant",
  "earnings",
];

function cellsTouchSingleRow(cells: readonly { key: BandCellKey }[]): boolean {
  const g = cells.findIndex((c) => c.key === "need_grant");
  const s = cells.findIndex((c) => c.key === "sticker");
  return g !== -1 && s !== -1 && Math.abs(g - s) === 1;
}

export function partitionLibraryMetrics(cells: readonly MetricBandCell[]): {
  lead: MetricBandCell[];
  supporting: MetricBandCell[];
} {
  if (cells.length === 0) return { lead: [], supporting: [] };

  const byKey = new Map(cells.map((c) => [c.key, c]));
  const leadCount = Math.min(4, cells.length);
  const pickedKeys: BandCellKey[] = [];

  for (const key of LEAD_PRIORITY) {
    if (pickedKeys.length >= leadCount) break;
    if (byKey.has(key)) pickedKeys.push(key);
  }

  const pickedSet = new Set(pickedKeys);
  const lead = pickedKeys.map((k) => byKey.get(k)!);
  const supporting = cells.filter((c) => !pickedSet.has(c.key));

  // Enforce anti-subtraction guard within the same tier even if few metrics exist.
  if (cellsTouchSingleRow(lead) && lead.length >= 3) {
    const g = lead.findIndex((c) => c.key === "need_grant");
    const target = lead[0].key === "sticker" ? lead.length - 1 : 0;
    const item = lead.splice(g, 1)[0];
    lead.splice(target, 0, item);
  }
  if (cellsTouchSingleRow(supporting) && supporting.length >= 3) {
    const g = supporting.findIndex((c) => c.key === "need_grant");
    const target = supporting[0].key === "sticker" ? supporting.length - 1 : 0;
    const item = supporting.splice(g, 1)[0];
    supporting.splice(target, 0, item);
  }

  return { lead, supporting };
}

function RangeBar({ bar }: { bar: BandRangeBar }) {
  const span = bar.max - bar.min;
  if (span <= 0) return null;
  const leftPct = Math.max(0, Math.min(100, ((bar.low - bar.min) / span) * 100));
  const rightPct = Math.max(leftPct, Math.min(100, ((bar.high - bar.min) / span) * 100));
  const widthPct = Math.max(4, rightPct - leftPct);
  const medPct =
    bar.median != null
      ? Math.max(0, Math.min(100, ((bar.median - bar.min) / span) * 100))
      : null;
  return (
    <div
      className="cd-ribbon-range"
      aria-hidden="true"
      title={`25th to 75th percentile on the ${bar.min} to ${bar.max} scale`}
    >
      <div className="cd-ribbon-range__track">
        <span
          className="cd-ribbon-range__fill"
          style={{ left: `${leftPct.toFixed(1)}%`, width: `${widthPct.toFixed(1)}%` }}
        />
        {medPct != null && (
          <span
            className="cd-ribbon-range__median"
            style={{ left: `${medPct.toFixed(1)}%` }}
          />
        )}
      </div>
    </div>
  );
}

function Spark({ sparkline }: { sparkline: BandSparkline }) {
  return (
    <span
      className="cd-ribbon__spark"
      title={`${sparkline.label}, ${sparkline.yearSpan}`}
    >
      <Sparkline segments={sparkline.segments} w={46} h={14} color="var(--forest)" />
      <span className="sr-only">{`${sparkline.label}, ${sparkline.yearSpan}`}</span>
    </span>
  );
}

function CellLabel({ cell }: { cell: MetricBandCell }) {
  if (cell.detail) {
    return (
      <NetPriceDetails {...cell.detail}>
        <span className="qf-lib-stat__label">{cell.label}</span>
      </NetPriceDetails>
    );
  }
  return <span className="qf-lib-stat__label">{cell.label}</span>;
}

function CellSource({ cell }: { cell: MetricBandCell }) {
  if (cell.sourceHref) {
    return (
      <Link href={cell.sourceHref} className="qf-lib-stat__source">
        {cell.sourceLabel}
      </Link>
    );
  }
  return <span className="qf-lib-stat__source">{cell.sourceLabel}</span>;
}

export type EarlyDecisionCallout = {
  rate: string;
  yearLabel: string;
  detail: string;
  href: string;
};

export function LibraryMetricBand({
  cells,
  ariaLabel,
  reportHref,
  reportYear,
  acceptanceRateHref,
  earlyDecision = null,
}: {
  cells: readonly MetricBandCell[];
  ariaLabel: string;
  reportHref?: string | null;
  reportYear?: string | null;
  acceptanceRateHref?: string | null;
  earlyDecision?: EarlyDecisionCallout | null;
}) {
  if (cells.length === 0) return null;
  const { lead, supporting } = partitionLibraryMetrics(cells);

  return (
    <section className="qf-lib-band" aria-label={ariaLabel}>
      <div className="qf-lib-band__head">
        <span className="qf-lib-eyebrow">Key figures at a glance · {cells.length} metrics</span>
        {reportHref && reportYear ? (
          <Link href={reportHref} className="mono cd-ribbon__band-link">
            § {reportYear} report →
          </Link>
        ) : null}
      </div>

      {/* Tier 1: Editorial headline metrics (zero empty ED box when earlyDecision is null) */}
      <div
        className="qf-lib-lead-strip"
        style={{ ["--lib-lead-cols" as string]: String(Math.max(1, lead.length)) }}
      >
        {lead.map((cell) => (
          <div key={cell.key} className="qf-lib-stat" data-band-key={cell.key}>
            <div className="qf-lib-stat__top">
              <CellLabel cell={cell} />
              <CellSource cell={cell} />
            </div>

            {cell.lines ? (
              <dl className="qf-lib-stat__lines">
                {cell.lines.map((line) => (
                  <div key={line.label} className="qf-lib-stat__line">
                    <dt>{line.label}</dt>
                    <dd className="nums">{line.value}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <div className="cd-ribbon__value-row">
                <span className="qf-lib-stat__value nums">{cell.value}</span>
                {cell.sparkline ? <Spark sparkline={cell.sparkline} /> : null}
              </div>
            )}

            {cell.rangeBar ? <RangeBar bar={cell.rangeBar} /> : null}

            <div className="qf-lib-stat__meta">
              {cell.caption ? <div>{cell.caption}</div> : null}
              {cell.deltaText ? <div className="mono">{cell.deltaText}</div> : null}
              {cell.lines?.some((l) => l.deltaText) ? (
                <div className="mono">
                  {cell.lines
                    .filter((l) => l.deltaText)
                    .map((l) => `${l.label}: ${l.deltaText}`)
                    .join(" · ")}
                </div>
              ) : null}
              {cell.key === "admit_rate" && acceptanceRateHref ? (
                <div style={{ marginTop: 4 }}>
                  <Link href={acceptanceRateHref} className="mono" style={{ fontSize: 11.5 }}>
                    Full history <span className="sr-only">of the acceptance rate</span> →
                  </Link>
                </div>
              ) : null}
            </div>
          </div>
        ))}
      </div>

      {/* Conditional Early Decision pill — present ONLY for institutions with binding ED */}
      {earlyDecision ? (
        <div className="qf-lib-ed-pill">
          <span className="mono" style={{ fontWeight: 600, color: "var(--forest)" }}>
            Early Decision · {earlyDecision.rate}
          </span>
          <span>
            ({earlyDecision.yearLabel} · {earlyDecision.detail})
          </span>
          <Link href={earlyDecision.href} className="mono" style={{ fontSize: 12 }}>
            See ED plan →
          </Link>
        </div>
      ) : null}

      {/* Tier 2: Supporting archival metrics — preserves every remaining metric, sparkline & band */}
      {supporting.length > 0 ? (
        <div className="qf-lib-support">
          <div className="qf-lib-support__head">
            <span className="meta">Supporting enrollment, scores & context</span>
            <span className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
              Every cell carries its own source & year
            </span>
          </div>
          <div
            className="qf-lib-support__grid"
            style={{ ["--lib-support-cols" as string]: String(Math.min(4, supporting.length)) }}
          >
            {supporting.map((cell) => (
              <div key={cell.key} className="qf-lib-support__cell" data-band-key={cell.key}>
                <div className="cd-ribbon__cell-head">
                  {cell.detail ? (
                    <NetPriceDetails {...cell.detail}>
                      <span className="meta cd-ribbon__label">{cell.label}</span>
                    </NetPriceDetails>
                  ) : (
                    <span className="meta cd-ribbon__label">{cell.label}</span>
                  )}
                  <CellSource cell={cell} />
                </div>

                {cell.lines ? (
                  <dl className="cd-band__lines">
                    {cell.lines.map((line) => (
                      <div key={line.label} className="cd-band__line">
                        <dt className="mono cd-band__line-label">{line.label}</dt>
                        <dd className="cd-ribbon__value-row">
                          <span className="nums cd-ribbon__value">{line.value}</span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <div className="cd-ribbon__value-row">
                    <span className="qf-lib-support__value nums">{cell.value}</span>
                    {cell.sparkline ? <Spark sparkline={cell.sparkline} /> : null}
                  </div>
                )}

                {cell.rangeBar ? <RangeBar bar={cell.rangeBar} /> : null}

                {cell.caption || cell.deltaText || cell.note ? (
                  <div className="mono cd-ribbon__sub">
                    {cell.caption ? <span>{cell.caption} </span> : null}
                    {cell.deltaText ? <span>· {cell.deltaText} </span> : null}
                    {cell.note ? <span>· {cell.note}</span> : null}
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
