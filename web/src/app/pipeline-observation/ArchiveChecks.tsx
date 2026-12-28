import type { ReactNode } from "react";
import type { ArchiveBatchStatus } from "@/lib/archive-batch";
import {
  formatAgo,
  type PipelineSnapshot,
  type PipelineStationView,
} from "@/lib/pipeline-observation";

// Outcome pills stay neutral. Green would read as "every school worked".
const BATCH_PILL: Record<ArchiveBatchStatus, { label: string; lamp: "slate" | "late" }> = {
  in_progress: { label: "In progress", lamp: "slate" },
  finished: { label: "Finished", lamp: "slate" },
  stale: { label: "Older batch", lamp: "late" },
  unavailable: { label: "Not reported", lamp: "slate" },
};

const n = (value: number) => value.toLocaleString("en-US");
const schools = (value: number) => `${n(value)} ${value === 1 ? "school" : "schools"}`;

// A zero means nothing was reported, not that nothing happened, so zeros are
// left out. Each item stays on one line.
function Outcomes({ items }: { items: Array<[string, number]> }) {
  const shown = items.filter(([, value]) => value > 0);
  if (!shown.length) return "None reported";
  return <Items items={shown.map(([label, value]) => `${label}: ${n(value)}`)} />;
}

function Items({ items }: { items: string[] }) {
  return items.map((item, index) => (
    <span key={item}>
      {index > 0 ? " · " : null}
      <span className="po-nowrap">{item}</span>
    </span>
  ));
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className="nums">{children}</dd>
    </div>
  );
}

function clockText(station: PipelineStationView | undefined): string {
  if (!station?.last_scheduled_finished_at) return "No scheduled finish recorded";
  const state = station.last_scheduled_status === "error"
    ? "Last run failed"
    : station.lamp === "ok" ? "On time" : "Overdue";
  return `${state} · finished ${station.ago_label} ago`;
}

export function ArchiveChecks({ snapshot }: { snapshot: PipelineSnapshot }) {
  const find = (id: string) => snapshot.stations.find((s) => s.station_id === id);
  const processor = find("archive_process");
  const scheduler = find("archive_enqueue");
  const running = processor?.lamp === "ok" && scheduler?.lamp === "ok";
  const jobs = snapshot.load_error
    ? { label: "Unknown", lamp: "slate" }
    : running
      ? { label: "On time", lamp: "ok" }
      : { label: "Needs attention", lamp: "down" };
  const { batch, status, stale_after_hours } = snapshot.archive_batch;
  const pill = BATCH_PILL[status];

  return (
    <section className="po-scorecard" aria-labelledby="archive-checks-heading">
      <h2 id="archive-checks-heading" className="serif">Archive checks</h2>
      <div className="po-scorecard-grid">
        <article className="po-scorecard-card">
          <div className="po-scorecard-head">
            <h3>Are the jobs running?</h3>
            <span className={`po-pill po-pill--${jobs.lamp}`}>{jobs.label}</span>
          </div>
          {snapshot.load_error ? (
            <p className="po-archive-note">The job clocks could not be loaded.</p>
          ) : (
            <dl className="po-scorecard-dl">
              <Row label="Scheduler (Enqueue)">{clockText(scheduler)}</Row>
              <Row label="Processor (Process)">{clockText(processor)}</Row>
              {batch ? (
                <Row label="Attempts in this batch">
                  <Items
                    items={[
                      `${n(batch.claims)} started`,
                      `${n(batch.retryable)} retryable ${batch.retryable === 1 ? "error" : "errors"}`,
                      `${n(batch.timed_out)} timed out`,
                    ]}
                  />
                </Row>
              ) : null}
            </dl>
          )}
          <p className="po-archive-note">
            A job can run on time while individual schools fail, so school
            results are counted separately.
          </p>
        </article>

        <article className="po-scorecard-card">
          <div className="po-scorecard-head">
            <h3>What did we find?</h3>
            <span className={`po-pill po-pill--${pill.lamp}`}>{pill.label}</span>
          </div>
          {batch ? (
            <>
              <dl className="po-scorecard-dl">
                <Row label="Latest reported batch">
                  {`Started ${formatAgo(batch.started_at, new Date(snapshot.as_of))} ago, on `}
                  <time dateTime={batch.started_at}>{batch.started_at.slice(0, 10)}</time>
                  {status === "stale" ? (
                    <div>{`Over ${stale_after_hours} hours old, so these may not be current.`}</div>
                  ) : null}
                </Row>
                <Row label="Schools">
                  <strong>{n(batch.schools)}</strong>
                  {` total · ${n(batch.done)} done · ${n(batch.failed)} failed · ${n(batch.unfinished)} unfinished`}
                  {batch.unfinished > 0 && processor?.lamp !== "ok" ? (
                    <div>Processor needs attention; checks may be stuck.</div>
                  ) : null}
                </Row>
                <Row label="Held for review">
                  {batch.review > 0 ? `Main result for ${schools(batch.review)}` : "None reported"}
                </Row>
                {batch.legacy > 0 ? (
                  <Row label="Unclear older results">
                    {`${schools(batch.legacy)} marked unchanged; some may be holds`}
                  </Row>
                ) : null}
                <Row label="Schools refused or incomplete">
                  <Outcomes items={[["HTTP 403", batch.refused], ["Partial checks", batch.partial]]} />
                </Row>
                <Row label="Schools by source file">
                  <Outcomes
                    items={[
                      ["New or refreshed", batch.with_insert],
                      ["Unchanged", batch.verified],
                      ["Gone", batch.source_gone],
                    ]}
                  />
                </Row>
              </dl>
              <p className="po-archive-note">
                A batch can target a subset of schools. We show one main result per school, which can hide other
                files, including new or held ones. Counts can overlap. A new
                file may not be published yet.
              </p>
            </>
          ) : (
            <p className="po-archive-note">
              No usable school results were reported, so the outcome of the
              latest batch is unknown.
            </p>
          )}
        </article>
      </div>
    </section>
  );
}
