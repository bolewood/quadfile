import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { seedPipelineSnapshot, snapshotFromFacts, type PipelineFactRow, type PipelineSnapshot } from "@/lib/pipeline-observation";
import type { StationClass } from "@/lib/pipeline-lamps";

const mocks = vi.hoisted(() => ({ snapshot: null as unknown }));
vi.mock("@/lib/pipeline-observation", async (original) => ({
  ...(await original<typeof import("@/lib/pipeline-observation")>()),
  fetchPipelineObservation: async () => mocks.snapshot,
}));
vi.mock("@/lib/queries", () => ({ fetchSiteStats: async () => null }));

import PipelineObservationPage from "./page";
import { ArchiveChecks } from "./ArchiveChecks";

// Synthetic figures only.
const NOW = new Date("2026-08-21T20:00:00.000Z");
const BATCH = {
  started_at: "2026-08-21T02:00:00+00:00",
  schools: 1200, done: 1080, failed: 112, unfinished: 8,
  claims: 1310, retryable: 93, timed_out: 21,
  refused: 151, partial: 117, review: 63, with_insert: 74, verified: 402,
  legacy: 341, source_gone: 5,
};
const row = (station_id: string, cls: StationClass, over: Partial<PipelineFactRow> = {}): PipelineFactRow => ({
  station_id, display_name: station_id, cadence_label: "test", class: cls, on_board: true, sort_order: 0,
  last_started_at: null, last_finished_at: null, last_status: "ok", last_trigger: "cron", last_summary: {},
  last_scheduled_finished_at: "2026-08-21T19:59:30Z", last_scheduled_status: "ok", last_scheduled_summary: {},
  last_scheduled_error_code: "none", last_error_code: "none", source_url: null,
  queue_unfinished: null, extraction_pending: null, ...over,
});
const snap = (archive_batch: unknown, over: Partial<PipelineFactRow> = {}) =>
  snapshotFromFacts([
    row("archive_enqueue", "daily_sla"),
    row("archive_process", "continuous_sla", { queue_unfinished: 8, last_scheduled_summary: { archive_batch }, ...over }),
  ], NOW);
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const render = (snapshot: PipelineSnapshot) => text(renderToStaticMarkup(<ArchiveChecks snapshot={snapshot} />));

describe("archive checks", () => {
  it("shows mixed results next to healthy jobs, with holds on their own row", () => {
    const out = render(snap(BATCH));
    expect(out).toMatch(/Are the jobs running\? On time/);
    expect(out).toMatch(/1,200 total · 1,080 done · 112 failed · 8 unfinished/);
    expect(out).toMatch(/Held for review Main result for 63 schools/);
    expect(out).toMatch(/one main result per school, which can hide other files, including new or held ones/);
    for (const figure of ["HTTP 403: 151", "Partial checks: 117", "Gone: 5", "341 schools marked unchanged; some may be holds", "New or refreshed: 74", "Unchanged: 402", "1,310 started", "93 retryable errors", "21 timed out"]) {
      expect(out).toContain(figure);
    }
    expect(out).not.toMatch(/needs attention/i);
    expect(out).not.toMatch(/reported by|school reports/i);
    expect(out).toMatch(/Attempts in this batch.*What did we find\?/);
  });

  it("names an older batch and drops the green light when the processor stops", () => {
    const out = render(snap({ ...BATCH, started_at: "2026-08-18T02:00:00Z" }, { last_scheduled_finished_at: "2026-08-18T09:00:00Z" }));
    expect(out).toMatch(/Older batch/);
    expect(out).toMatch(/Over 36 hours old/);
    expect(out).not.toMatch(/no (newer )?batch/i);
    expect(out).toContain("2026-08-18");
    expect(out).toMatch(/Processor \(Process\) Overdue/);
    expect(out).toMatch(/may be stuck/);
  });

  it("shows no figures when the batch is missing or malformed", () => {
    for (const value of [undefined, { ...BATCH, failed: null }]) {
      const out = render(snap(value));
      expect(out).toMatch(/Not reported/);
      expect(out).toMatch(/On time/);
      expect(out).not.toMatch(/\b0\b|total|Held for review/);
    }
  });

  it("does not claim either state when clocks fail to load", () => {
    const out = render(seedPipelineSnapshot(NOW, true));
    expect(out).toMatch(/Unknown/);
    expect(out).toMatch(/Not reported/);
    expect(out).not.toMatch(/On time|Overdue|\d/);
  });

  it("shows real totals of zero, but never turns an unreported outcome into an all-clear", () => {
    const out = render(snap({
      ...BATCH, schools: 1, done: 1, failed: 0, unfinished: 0, claims: 1, retryable: 0, timed_out: 0,
      refused: 0, partial: 0, review: 0, with_insert: 0, verified: 1, legacy: 0, source_gone: 0,
    }));
    expect(out).toMatch(/Finished/);
    expect(out).toMatch(/1 total · 1 done · 0 failed · 0 unfinished/);
    expect(out).toMatch(/Held for review None reported/);
    expect(out).toMatch(/can hide other files/);
    expect(out).toMatch(/refused or incomplete None reported/);
    expect(out).toMatch(/Unchanged: 1 /);
  });

  it("says so when every result came from the older processor", () => {
    const out = render(snap({
      ...BATCH, schools: 90, done: 90, failed: 0, unfinished: 0, claims: 90, retryable: 0, timed_out: 0,
      refused: 0, partial: 0, review: 0, with_insert: 0, verified: 0, legacy: 90, source_gone: 0,
    }));
    expect(out).toMatch(/Held for review None reported/);
    expect(out).toMatch(/90 schools marked unchanged; some may be holds/);
    expect(out).not.toMatch(/no schools?\b|\b0 schools/i);
  });

  it("appears on the page, below the board", async () => {
    mocks.snapshot = snap(BATCH);
    const out = text(renderToStaticMarkup(await PipelineObservationPage()));
    expect(out.indexOf("Archive checks", out.indexOf("Manual sources"))).toBeGreaterThan(0);
    expect(out).toContain("1,200 total");
  });
});
