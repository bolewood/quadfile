import { ArchiveChecks } from "./ArchiveChecks";
import { ComparisonCheck } from "./ComparisonCheck";
import type { Metadata } from "next";
import { ListLink } from "@/components/ListLink";
import { fetchPipelineObservation } from "@/lib/pipeline-observation";
import type { ExtractionActivityItem } from "@/lib/pipeline-observation";
import type { Lamp } from "@/lib/pipeline-lamps";
import { formatLabel } from "@/lib/format-labels";
import { fetchSiteStats } from "@/lib/queries";
import { formatCount, formatShortDate } from "@/lib/format";
import "./pipeline-observation.css";

// Live clocks: ISR + stale-while-revalidate served the build-time seed
// (all stations `never`, activity_load_error) as x-vercel-cache: STALE.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Pipeline status",
  description:
    "Live schedule status for automated jobs on Quadfile, when each last ran on time, and recent extraction activity.",
  alternates: { canonical: "/pipeline-observation" },
};

const LAMP_WORD: Record<Lamp, string> = {
  capped: "Run limit reached",
  down: "DOWN",
  late: "LATE",
  ok: "OK",
  run: "RUN",
  slate: "SLATE",
};

const MONITOR_STATUS_LABEL = {
  healthy: "Healthy",
  unhealthy: "Unhealthy",
  unregistered: "Pending setup",
} as const;

const DATASET_STATUS_LABEL = {
  current: "Current",
  update_available: "Newer release available",
  update_overdue: "Update overdue (>30d)",
  unknown: "Unknown",
} as const;

const TIER_LABEL: Record<ExtractionActivityItem["extraction_tier"], string> = {
  tier1: "Tier 1",
  tier2: "Tier 2",
  tier3: "Tier 3",
  tier4: "Tier 4",
  tier4_ocr: "Tier 4 + OCR",
  tier4_fallback: "Tier 4 fallback",
  tier6: "Tier 6",
  reconciliation: "Reconcile",
  unsupported: "Unsupported",
  unknown: "Unknown tier",
};

const OUTCOME_LABEL: Record<ExtractionActivityItem["outcome"], string> = {
  extracted: "First extraction",
  re_extracted: "Re-extraction",
  already_current: "Already current",
  reconciled: "Reconciled",
  held: "Prior reading kept",
  failed_or_held: "Failed or held",
  failed: "Failed",
};

function compactYearRange(earliest: string | null, latest: string | null): string {
  if (!earliest || !latest) return earliest ?? latest ?? "—";
  const startOf = (y: string) => y.split("-")[0];
  return `${startOf(earliest)}\u2013${startOf(latest)}`;
}

function PipelineStatCell({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div className="po-stat">
      <div className="meta po-stat__label">{label}</div>
      <div className="po-stat__value">{value}</div>
      <div className="mono po-stat__note">{note}</div>
    </div>
  );
}

export default async function PipelineObservationPage() {
  const [snapshot, stats] = await Promise.all([
    fetchPipelineObservation(),
    fetchSiteStats().catch(() => null),
  ]);

  const schoolsNote =
    stats?.scorecard_institution_count != null
      ? `With archived reports · ${stats.scorecard_institution_count.toLocaleString("en-US")} total with federal data`
      : "Colleges with archived reports";
  const yearRangeValue = stats
    ? compactYearRange(stats.earliest_year, stats.latest_year)
    : "—";

  return (
    <div className="po-page mx-auto max-w-5xl px-4 sm:px-6 py-8">
      <div className="meta">Operations</div>
      <div
        className={`po-strip po-strip--${snapshot.strip.lamp}`}
        role="status"
        aria-live="polite"
      >
        {snapshot.strip.text}
      </div>
      <header style={{ paddingTop: 16, paddingBottom: 8 }}>
        <h1
          style={{
            fontFamily: "var(--serif)",
            fontWeight: 400,
            fontSize: "clamp(40px, 6vw, 64px)",
            lineHeight: 1.05,
            margin: 0,
            letterSpacing: "-0.02em",
          }}
        >
          Pipeline status
        </h1>
        <p
          style={{
            marginTop: 18,
            fontSize: 16,
            lineHeight: 1.55,
            color: "var(--ink-2)",
            maxWidth: 720,
          }}
        >
          Each tile shows when a scheduled job last finished and what it found.
          Red marks a failed or overdue job, a missed target or an overdue data
          update. A successful manual run leaves the scheduled clock unchanged.
        </p>
      </header>

      {stats ? (
        <section className="po-stats" aria-label="Archive overview">
          <div className="po-stat-grid">
            <PipelineStatCell
              label="Schools"
              value={stats.total_schools.toLocaleString("en-US")}
              note={schoolsNote}
            />
            <PipelineStatCell
              label="Source files"
              value={stats.total_documents.toLocaleString("en-US")}
              note={`Original school reports, ${yearRangeValue}`}
            />
            <PipelineStatCell
              label="Data points"
              value={formatCount(stats.queryable_field_count)}
              note="Admissions, cost, and aid values across recent reports"
            />
            <PipelineStatCell
              label="Recent reports"
              value={formatCount(stats.browser_primary_row_count)}
              note={`2024\u201325 and newer · updated ${formatShortDate(stats.browser_updated_at)}`}
            />
          </div>
        </section>
      ) : null}

      <section>
        <h2
          className="serif"
          style={{ fontSize: 22, lineHeight: 1.2, margin: "48px 0 16px" }}
        >
          Dispatch board
        </h2>
        <div className="po-board">
          {snapshot.stations.map((station) => (
            <article
              key={station.station_id}
              className={`po-tile po-tile--${station.lamp}`}
              tabIndex={0}
              aria-label={`${station.display_name}: ${LAMP_WORD[station.lamp]}, ${station.ago_label}`}
              aria-describedby={`po-result-${station.station_id} po-tip-${station.station_id}`}
            >
              <div>
                <div className="po-tile-id">{station.cadence_label}</div>
                <h3>{station.display_name}</h3>
                <div className="po-tile-lamp">{LAMP_WORD[station.lamp]}</div>
                <div className="po-tile-ago">{station.ago_label}</div>
                <div id={`po-result-${station.station_id}`}>
                  <div className="po-tile-result">{station.result_line}</div>
                  {station.detail_line ? (
                    <div className="po-tile-result">{station.detail_line}</div>
                  ) : null}
                  {station.manual_success_line ? (
                    <div className="po-tile-result">{station.manual_success_line}</div>
                  ) : null}
                </div>
              </div>
              <p
                id={`po-tip-${station.station_id}`}
                className="po-tile-tip"
                role="tooltip"
              >
                <span className="po-tile-tip-kicker">What this does</span>{" "}
                {station.help}
              </p>
            </article>
          ))}
        </div>
        <p className="po-manual">
          Manual sources (not on the strip):{" "}
          {snapshot.manual_sources
            .map((source) => `${source.display_name} — ${source.ago_label}`)
            .join(" · ")}
        </p>
      </section>
      <ArchiveChecks snapshot={snapshot} />
      <ComparisonCheck />

      <section className="po-scorecard" aria-labelledby="scorecard-release-heading">
        <div className="meta">Federal release freshness</div>
        <h2 id="scorecard-release-heading" className="serif">
          College Scorecard release monitor
        </h2>
        <div className="po-scorecard-grid">
          <article className="po-scorecard-card">
            <div className="po-scorecard-head">
              <h3>Release monitor health</h3>
              <span
                className={`po-pill po-pill--${snapshot.scorecard_release_monitor.monitor.lamp}`}
              >
                {MONITOR_STATUS_LABEL[snapshot.scorecard_release_monitor.monitor.status]}
              </span>
            </div>
            <dl className="po-scorecard-dl">
              <div>
                <dt>Last successful check</dt>
                <dd>
                  {snapshot.scorecard_release_monitor.monitor.last_successful_check_at
                    ? `${snapshot.scorecard_release_monitor.monitor.last_successful_check_ago} ago (${snapshot.scorecard_release_monitor.monitor.last_successful_check_at.slice(0, 10)})`
                    : "No successful check recorded"}
                </dd>
              </div>
              <div>
                <dt>Latest upstream release</dt>
                <dd>
                  {snapshot.scorecard_release_monitor.dataset.latest_upstream_release_date ? (
                    <>
                      <strong>
                        {snapshot.scorecard_release_monitor.dataset.latest_upstream_release_date}
                      </strong>
                      {snapshot.scorecard_release_monitor.dataset.latest_upstream_release_file
                        ? ` · ${snapshot.scorecard_release_monitor.dataset.latest_upstream_release_file}`
                        : ""}
                    </>
                  ) : (
                    "Not yet detected"
                  )}
                </dd>
              </div>
              <div>
                <dt>Monitor SLA</dt>
                <dd>
                  Weekly check · turns red if no successful check in{" "}
                  {snapshot.scorecard_release_monitor.monitor.stale_after_days} days
                </dd>
              </div>
            </dl>
          </article>

          <article className="po-scorecard-card">
            <div className="po-scorecard-head">
              <h3>Published dataset currency</h3>
              <span
                className={`po-pill po-pill--${snapshot.scorecard_release_monitor.dataset.lamp}`}
              >
                {DATASET_STATUS_LABEL[snapshot.scorecard_release_monitor.dataset.status]}
              </span>
            </div>
            <dl className="po-scorecard-dl">
              <div>
                <dt>Currently loaded release</dt>
                <dd>
                  {snapshot.scorecard_release_monitor.dataset.loaded_release_date ? (
                    <>
                      <strong>
                        {snapshot.scorecard_release_monitor.dataset.loaded_release_date}
                      </strong>
                      {snapshot.scorecard_release_monitor.dataset.loaded_release_file
                        ? ` · ${snapshot.scorecard_release_monitor.dataset.loaded_release_file}`
                        : ""}
                    </>
                  ) : (
                    "Not yet established"
                  )}
                </dd>
              </div>
              <div>
                <dt>Update status</dt>
                <dd>{snapshot.scorecard_release_monitor.dataset.summary_text}</dd>
              </div>
              <div>
                <dt>Thresholds</dt>
                <dd>
                  Green when current · amber when a newer release is available · red after{" "}
                  {snapshot.scorecard_release_monitor.dataset.overdue_after_days} days
                </dd>
              </div>
            </dl>
          </article>
        </div>
      </section>

      <section className="po-activity">
        <div className="meta">Legacy worker · Last 14 days · Up to 50 attempts</div>
        <h2 className="serif">Recent extraction activity</h2>
        {snapshot.extraction_activity.length ? (
          <div className="po-ledger" role="list">
            {snapshot.extraction_activity.map((item, index) => (
              <article
                className="po-ledger-row"
                key={`${item.activity_at}-${item.school_id}-${index}`}
                role="listitem"
              >
                <time dateTime={item.activity_at} className="po-ledger-time">
                  {item.ago_label} ago
                </time>
                <div className="po-ledger-school">
                  <ListLink href={`/schools/${item.school_id}`}>
                    {item.school_name}
                  </ListLink>
                  <span>{item.canonical_year}</span>
                </div>
                <div className="po-ledger-method">
                  {formatLabel(item.source_format)} ·{" "}
                  {TIER_LABEL[item.extraction_tier]}
                </div>
                <div className={`po-ledger-outcome po-ledger-outcome--${item.outcome}`}>
                  <strong>{OUTCOME_LABEL[item.outcome]}</strong>
                  {item.field_count !== null ? (
                    <span>{item.field_count} fields</span>
                  ) : null}
                </div>
                <div className="po-ledger-run">
                  <span>{item.trigger_label}</span>
                  {item.run_url ? (
                    <a
                      href={item.run_url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Run ↗
                    </a>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <p
            className={`po-ledger-empty${
              snapshot.activity_load_error ? " po-ledger-empty--error" : ""
            }`}
          >
            {snapshot.activity_load_error
              ? "Recent extraction activity could not be loaded. Refresh this page or check the latest extraction run."
              : "No extraction finishes recorded in the last 14 days."}
          </p>
        )}
      </section>

      <section style={{ marginTop: 64 }}>
        <h2
          id="methodology"
          className="serif"
          style={{ fontSize: 22, lineHeight: 1.2, margin: "0 0 16px" }}
        >
          Methodology
        </h2>
        <div className="po-method">
          <p style={{ margin: 0 }}>
            Each station writes a public heartbeat when it starts and when it
            finishes. Lamps are computed at read time from the{" "}
            <strong>scheduled</strong> clock and job results. The time on a
            tile refers to the last scheduled finish. A later successful manual
            run appears separately until the next run starts. Annual jobs stay
            gray until their first heartbeat.
          </p>
          <p style={{ margin: 0 }}>
            Each row records one attempt. The same file can appear more than once.
            A hold keeps the prior reading when a new one would lose data.
            Older records sometimes combine failures and holds. The Extract tile
            and this list cover the legacy worker only. Deliveries of portable
            editions are tracked separately. See the{" "}
            <a href="/pipeline-observation.json">/pipeline-observation.json</a>.
          </p>
        </div>
      </section>
    </div>
  );
}
