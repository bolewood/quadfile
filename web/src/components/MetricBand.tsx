import Link from "next/link";
import { formatCurrency } from "@/lib/format";
import {
  cellsTouch,
  type BandCellKey,
  type BandRangeBar,
  type BandSparkline,
  type MetricBandCell,
} from "@/lib/metric-band";
import type { EarlyDecisionSpotlight } from "@/lib/school-profile-meta";
import { NetPriceDetails } from "./NetPriceDetails";
import { Sparkline } from "./Sparkline";

// PRD 041 + PRD 051 two-tier Library metric band:
//   Tier 1: up to 4 high-decision lead metrics in Newsreader serif
//   Conditional Early Decision Editorial Spotlight (ONLY when binding ED exists)
//   Tier 2: supporting archival ledger (up to 4 remaining metrics)
// Preserves all production test selectors (`metric-band`, `band-cell-*`,
// `data-band-key`, `band-line-*`, `band-spark-*`, `band-deep-link-*`),
// anti-subtraction spacing between sticker price and need-based grant,
// equal-weight dual sticker lines (`<span className="nums cd-ribbon__value">`),
// and source provenance links.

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

function partitionLibraryMetrics(cells: readonly MetricBandCell[]): {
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

  // Enforce anti-subtraction guard when need_grant and sticker share a tier.
  for (const tier of [lead, supporting]) {
    const sIdx = tier.findIndex((c) => c.key === "sticker");
    const gIdx = tier.findIndex((c) => c.key === "need_grant");
    if (sIdx !== -1 && gIdx !== -1 && cellsTouch(sIdx, gIdx, tier.length)) {
      const rest = tier.filter((_, idx) => idx !== gIdx);
      const grant = tier[gIdx];
      let placed = false;
      for (let pos = tier.length - 1; pos >= 0; pos--) {
        const candidate = [...rest.slice(0, pos), grant, ...rest.slice(pos)];
        const cs = candidate.findIndex((c) => c.key === "sticker");
        const cg = candidate.findIndex((c) => c.key === "need_grant");
        if (!cellsTouch(cs, cg, candidate.length)) {
          tier.splice(0, tier.length, ...candidate);
          placed = true;
          break;
        }
      }
      if (!placed && tier.length === 4) {
        const swap = [tier[sIdx], ...tier.filter((c) => c.key !== "sticker" && c.key !== "need_grant"), grant];
        tier.splice(0, tier.length, ...swap);
      }
    }
  }

  return { lead, supporting };
}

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

function CellLabel({ cell, className }: { cell: MetricBandCell; className: string }) {
  if (cell.detail) {
    return (
      <NetPriceDetails {...cell.detail}>
        <span className={className}>{cell.label}</span>
      </NetPriceDetails>
    );
  }
  return <span className={className}>{cell.label}</span>;
}

function CellSource({ cell, className }: { cell: MetricBandCell; className: string }) {
  if (cell.sourceHref) {
    return (
      <Link href={cell.sourceHref} prefetch={false} className={className}>
        {cell.sourceLabel}
      </Link>
    );
  }
  return <span className={className}>{cell.sourceLabel}</span>;
}

function outOfStateNoteText(cell: MetricBandCell): string | null {
  if (cell.key !== "net_price" || cell.detail?.control !== "public" || !cell.detail.outOfState) return null;
  const { gap, year } = cell.detail.outOfState;
  return `Out-of-state published cost is ${formatCurrency(gap)} higher (${year} IPEDS, before aid)`;
}

function LeadCell({ cell, deepLink }: { cell: MetricBandCell; deepLink?: BandDeepLink | null }) {
  const oosNote = outOfStateNoteText(cell);
  return (
    <div className="qf-lib-stat" data-testid={`band-cell-${cell.key}`} data-band-key={cell.key}>
      <div className="qf-lib-stat__top">
        <CellLabel cell={cell} className="qf-lib-stat__label" />
        <CellSource cell={cell} className="mono cd-ribbon__source qf-lib-stat__source" />
      </div>

      {cell.lines ? (
        // Equal-weight values (in-state and out-of-state sticker price, decision D3: B).
        <dl className="qf-lib-stat__lines">
          {cell.lines.map((line) => (
            <div key={line.label} className="qf-lib-stat__line" data-testid={`band-line-${cell.key}`}>
              <dt className="mono">{line.label}</dt>
              <dd>
                <div className="cd-ribbon__value-row">
                  <span className="nums cd-ribbon__value">{line.value}</span>
                  {line.sparkline ? <Spark sparkline={line.sparkline} testId={`band-spark-${cell.key}`} /> : null}
                </div>
              </dd>
              {line.deltaText ? <dd className="mono cd-ribbon__delta cd-band__line-delta">{line.deltaText}</dd> : null}
            </div>
          ))}
        </dl>
      ) : (
        <div className="cd-ribbon__value-row">
          <span className="nums cd-ribbon__value qf-lib-stat__value">{cell.value}</span>
          {cell.sparkline ? <Spark sparkline={cell.sparkline} testId={`band-spark-${cell.key}`} /> : null}
        </div>
      )}

      {cell.rangeBar ? <RangeTickBar bar={cell.rangeBar} /> : null}

      {cell.caption || cell.deltaText || cell.note || oosNote || deepLink ? (
        <div className="qf-lib-stat__meta">
          {cell.caption ? <div className="cd-ribbon__sub-text">{cell.caption}</div> : null}
          {oosNote ? <div className="cd-band__note">{oosNote}</div> : null}
          {cell.deltaText ? <div className="mono cd-ribbon__delta">{cell.deltaText}</div> : null}
          {cell.note ? <div className="cd-band__note">{cell.note}</div> : null}
          {deepLink ? (
            <Link
              href={deepLink.href}
              prefetch={false}
              className="mono qf-lib-stat__deeplink"
              data-testid={`band-deep-link-${cell.key}`}
            >
              Full history<span className="sr-only"> {deepLink.context}</span> →
            </Link>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function SupportingCell({ cell, deepLink }: { cell: MetricBandCell; deepLink?: BandDeepLink | null }) {
  const oosNote = outOfStateNoteText(cell);
  return (
    <div className="qf-lib-support__cell" data-testid={`band-cell-${cell.key}`} data-band-key={cell.key}>
      <div className="cd-ribbon__cell-head">
        <CellLabel cell={cell} className="meta cd-ribbon__label" />
        <CellSource cell={cell} className="mono cd-ribbon__source" />
      </div>
      {cell.lines ? (
        <dl className="cd-band__lines">
          {cell.lines.map((line) => (
            <div key={line.label} className="cd-band__line" data-testid={`band-line-${cell.key}`}>
              <dt className="mono cd-band__line-label">{line.label}</dt>
              <dd>
                <div className="cd-ribbon__value-row">
                  <span className="nums cd-ribbon__value">{line.value}</span>
                  {line.sparkline ? <Spark sparkline={line.sparkline} testId={`band-spark-${cell.key}`} /> : null}
                </div>
              </dd>
              {line.deltaText ? <dd className="mono cd-ribbon__delta cd-band__line-delta">{line.deltaText}</dd> : null}
            </div>
          ))}
        </dl>
      ) : (
        <div className="cd-ribbon__value-row">
          <span className="nums cd-ribbon__value qf-lib-support__value">{cell.value}</span>
          {cell.sparkline ? <Spark sparkline={cell.sparkline} testId={`band-spark-${cell.key}`} /> : null}
        </div>
      )}
      {cell.rangeBar ? <RangeTickBar bar={cell.rangeBar} /> : null}
      {cell.caption || cell.deltaText || cell.note || oosNote ? (
        <div className="mono cd-ribbon__sub">
          {cell.caption ? <span className="cd-ribbon__sub-text">{cell.caption}</span> : null}
          {oosNote ? <span className="cd-band__note">{oosNote}</span> : null}
          {cell.deltaText ? <span className="cd-ribbon__delta">{cell.deltaText}</span> : null}
          {cell.note ? <span className="cd-band__note">{cell.note}</span> : null}
        </div>
      ) : null}
      {deepLink ? (
        <Link
          href={deepLink.href}
          prefetch={false}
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

function EarlyDecisionEditorialBlock({ spotlight }: { spotlight: EarlyDecisionSpotlight }) {
  const qualification = spotlight.hasEdCaution
    ? "Binding commitment if admitted. Early and overall applicant pools differ (including recruited athletes and institutional priorities); see Keep in mind above or read the"
    : "Binding commitment if admitted. Students applying Early Decision can differ from the overall applicant pool (including recruited athletes and institutional priorities), so a higher early rate does not tell us whether applying early improves an individual student’s chances. Read the";
  return (
    <div id="early-decision" className="qf-lib-ed-spotlight" data-testid="early-decision-spotlight">
      <div className="qf-lib-ed-spotlight__head">
        <div className="qf-lib-ed-spotlight__title-row">
          <svg
            width="28"
            height="13"
            viewBox="0 0 46 22"
            fill="none"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.7" />
            <circle cx="34" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.7" />
            <path d="M19.5 11.5C21 9.5 25 9.5 26.5 11.5" stroke="currentColor" strokeWidth="1.7" />
            <path d="M4.5 11L1 5M41.5 11L45 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
          <span className="mono qf-lib-ed-spotlight__kicker">
            {spotlight.planLabel} · Fall {spotlight.fall}
          </span>
        </div>
        <Link href={spotlight.earlyDecisionHref} prefetch={false} className="mono qf-lib-ed-spotlight__link">
          Full Early Decision history →
        </Link>
      </div>

      <div className="qf-lib-ed-spotlight__grid">
        <div className="qf-lib-ed-spotlight__item">
          <span className="qf-lib-ed-spotlight__label">Early Decision admit rate</span>
          <strong className="serif nums qf-lib-ed-spotlight__value">{spotlight.edRateText}</strong>
          <span className="mono qf-lib-ed-spotlight__sub">{spotlight.edCountsText}</span>
        </div>
        <div className="qf-lib-ed-spotlight__item">
          <span className="qf-lib-ed-spotlight__label">Share of admission offers made through ED</span>
          <strong className="serif nums qf-lib-ed-spotlight__value">{spotlight.edAdmitShareText}</strong>
          <span className="mono qf-lib-ed-spotlight__sub">{spotlight.edAdmitShareDetail}</span>
        </div>
        <div className="qf-lib-ed-spotlight__item">
          <span className="qf-lib-ed-spotlight__label">Overall admit rate ({spotlight.academicYear} CDS)</span>
          <strong className="serif nums qf-lib-ed-spotlight__value">{spotlight.overallRateText}</strong>
          <span className="mono qf-lib-ed-spotlight__sub">{spotlight.overallCountsText}</span>
        </div>
      </div>

      <p className="qf-lib-ed-spotlight__note">
        {qualification}{" "}<Link href="/early-index" prefetch={false}>Quadfile Early Index</Link>.
      </p>
    </div>
  );
}

export type SectionJumpLink = { href: string; label: string };

export function SectionJump({ links, id }: { links: readonly SectionJumpLink[]; id?: string }) {
  if (links.length < 2) return null;
  return (
    <nav id={id} aria-label="On this page" className="qf-section-jump mono" data-testid="on-this-page-nav">
      <span className="qf-section-jump__label">On this page:</span>
      <div className="qf-section-jump__links">
        {links.map((item) => (
          <a key={item.href} href={item.href}>
            {item.label}
          </a>
        ))}
      </div>
    </nav>
  );
}

export function MetricBand({
  cells,
  ariaLabel,
  reportHref,
  reportYear,
  acceptanceRateHref,
  earlyDecision = null,
  sectionLinks,
  eyebrow = "Admissions, cost, and outcomes",
  testId = "metric-band",
}: {
  cells: MetricBandCell[];
  ariaLabel: string;
  /** Latest year page, for the band's head link. */
  reportHref?: string | null;
  reportYear?: string | null;
  /** The school's multi-year acceptance-rate page, linked from the admit-rate cell when it is served. */
  acceptanceRateHref?: string | null;
  /** Optional verified binding Early Decision spotlight (omitted entirely when absent). */
  earlyDecision?: EarlyDecisionSpotlight | null;
  /** Optional compact on-page anchor navigation for long school profiles. */
  sectionLinks?: readonly SectionJumpLink[];
  /** Override section eyebrow (used on directory-only pages to keep Federal vs CDS distinct). */
  eyebrow?: string;
  /** Test identifier override (used on directory-only federal baseline band). */
  testId?: string;
}) {
  if (cells.length === 0) return null;
  const { lead, supporting } = partitionLibraryMetrics(cells);

  return (
    <section className="qf-lib-band" aria-label={ariaLabel} data-testid={testId}>
      {sectionLinks && <SectionJump links={sectionLinks} />}

      <div className="qf-lib-band__head">
        <span className="qf-lib-band__eyebrow">{eyebrow}</span>
        {reportHref && reportYear ? (
          <Link href={reportHref} prefetch={false} className="mono cd-ribbon__band-link">
            § {reportYear.replace("-", "–")} report →
          </Link>
        ) : null}
      </div>

      <div
        className="qf-lib-lead-strip"
        style={{ ["--lib-lead-cols" as string]: String(Math.max(1, lead.length)) }}
      >
        {lead.map((cell) => (
          <LeadCell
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

      {earlyDecision ? <EarlyDecisionEditorialBlock spotlight={earlyDecision} /> : null}

      {supporting.length > 0 ? (
        <div className="qf-lib-support">
          <div className="qf-lib-support__head">
            <span className="meta">Class profile and test scores</span>
          </div>
          <div
            className="qf-lib-support__grid"
            style={{ ["--lib-support-cols" as string]: String(Math.min(4, supporting.length)) }}
          >
            {supporting.map((cell) => (
              <SupportingCell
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
        </div>
      ) : null}
    </section>
  );
}
