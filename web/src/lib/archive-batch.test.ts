import { describe, expect, it } from "vitest";
import { archiveBatchView, parseArchiveBatch } from "./archive-batch";
import { snapshotFromFacts, seedPipelineSnapshot, toPublicJson, type PipelineFactRow } from "./pipeline-observation";

// Synthetic figures only.
const NOW = new Date("2026-08-21T20:00:00.000Z");
const BATCH = {
  started_at: "2026-08-21T02:00:00.123456+00:00",
  schools: 100, done: 80, failed: 12, unfinished: 8,
  claims: 110, retryable: 9, timed_out: 2,
  refused: 15, partial: 11, review: 6, with_insert: 7, verified: 40,
  legacy: 14, source_gone: 2,
};
const TICK = { dequeued: 1, queue_depth: 8, inserted: 1, refreshed: 0, walled: 0, events_written: 2 };

const processFact = (over: Partial<PipelineFactRow> = {}): PipelineFactRow => ({
  station_id: "archive_process", display_name: "Process", cadence_label: "every 30s",
  class: "continuous_sla", on_board: true, sort_order: 50,
  last_started_at: null, last_finished_at: "2026-08-21T19:59:30Z", last_status: "ok",
  last_trigger: "cron", last_summary: {},
  last_scheduled_finished_at: "2026-08-21T19:59:30Z", last_scheduled_status: "ok",
  last_scheduled_summary: { ...TICK, archive_batch: BATCH },
  last_scheduled_error_code: "none", last_error_code: "none", source_url: null,
  queue_unfinished: 8, extraction_pending: null, ...over,
});
const jsonFor = (over: Partial<PipelineFactRow> = {}) => toPublicJson(snapshotFromFacts([processFact(over)], NOW));
const station = (json: ReturnType<typeof jsonFor>) => json.stations.find((s) => s.station_id === "archive_process")!;

describe("archive batch parsing", () => {
  it("copies only the known keys and normalizes the start time", () => {
    const parsed = parseArchiveBatch({ ...BATCH, school_id: "private", errors: ["secret"] }, NOW);
    expect(parsed).toEqual({ ...BATCH, started_at: "2026-08-21T02:00:00.123Z" });
  });

  it.each(Object.keys(BATCH))("rejects the whole batch when %s is missing or null", (key) => {
    const { [key as keyof typeof BATCH]: _gone, ...rest } = BATCH;
    expect(parseArchiveBatch(rest, NOW)).toBeNull();
    expect(parseArchiveBatch({ ...BATCH, [key]: null }, NOW)).toBeNull();
  });

  it.each([
    ["a list", []], ["text", "x"], ["nothing", undefined],
    ["a text count", { ...BATCH, done: "80" }],
    ["a negative count", { ...BATCH, review: -1 }],
    ["a fractional count", { ...BATCH, verified: 1.5 }],
    ["a total that does not add up", { ...BATCH, unfinished: 9 }],
    ["more refusals than schools", { ...BATCH, refused: 101 }],
    ["more distinct results than completed schools", { ...BATCH, verified: 60 }],
    ["refusals outside failed and partial checks", { ...BATCH, refused: 24 }],
    ["more failed attempts than claims", { ...BATCH, timed_out: 102 }],
    ["more skipped than done", { ...BATCH, partial: 81 }],
    ["more older results than done", { ...BATCH, legacy: 81 }],
    ["more missing sources than done", { ...BATCH, source_gone: 81 }],
    ["more timeouts than tries", { ...BATCH, timed_out: 111 }],
    ["an empty batch", Object.fromEntries(Object.entries(BATCH).map(([k, v]) => [k, typeof v === "number" ? 0 : v]))],
    ["a bad time", { ...BATCH, started_at: "yesterday" }],
    ["a time without a zone", { ...BATCH, started_at: "2026-08-21T02:00:00" }],
    ["a future time", { ...BATCH, started_at: "2026-08-22T02:00:00Z" }],
  ])("rejects %s", (_name, value) => {
    expect(archiveBatchView(value, NOW)).toMatchObject({ status: "unavailable", batch: null });
  });

  it("labels in progress, finished and stale batches", () => {
    expect(archiveBatchView(BATCH, NOW).status).toBe("in_progress");
    expect(archiveBatchView({ ...BATCH, done: 88, unfinished: 0 }, NOW).status).toBe("finished");
    expect(archiveBatchView({ ...BATCH, started_at: "2026-08-20T08:00:00Z" }, NOW).status).toBe("in_progress");
    expect(archiveBatchView({ ...BATCH, started_at: "2026-08-20T07:59:59Z" }, NOW).status).toBe("stale");
  });
});

describe("archive batch in the public feed", () => {
  it("keeps the flat tick fields and publishes a checked batch beside them", () => {
    const json = jsonFor({
      last_scheduled_summary: { ...TICK, archive_batch: { ...BATCH, school_id: "hidden-school", last_error: "https://private.example/file" } },
    });
    const checked = { ...BATCH, started_at: "2026-08-21T02:00:00.123Z" };
    expect(station(json).summary).toEqual(TICK);
    expect(json.archive_batch).toEqual({ status: "in_progress", stale_after_hours: 36, batch: checked });
    expect(station(json).result_line).toBe("queue 8 · last check: 1 inserted, 2 events");
    expect(JSON.stringify(json)).not.toMatch(/hidden-school|private\.example|last_error/);
  });

  it("does not let school failures change the processor lamp, or a dead processor hide the batch", () => {
    const failing = jsonFor({ last_scheduled_summary: { ...TICK, archive_batch: { ...BATCH, done: 0, failed: 100, unfinished: 0, partial: 0, legacy: 0, source_gone: 0, review: 0, with_insert: 0, verified: 0 } } });
    expect(station(failing).lamp).toBe("ok");
    expect(failing.archive_batch.status).toBe("finished");
    const stopped = jsonFor({ last_scheduled_finished_at: "2026-08-21T10:00:00Z" });
    expect(station(stopped).lamp).toBe("down");
    expect(stopped.archive_batch.status).toBe("in_progress");
  });

  it("drops a malformed batch without touching the tick", () => {
    const json = jsonFor({ last_scheduled_summary: { ...TICK, archive_batch: { note: "raw" } } });
    expect(station(json).summary).toEqual(TICK);
    expect(json.archive_batch).toMatchObject({ status: "unavailable", batch: null });
  });

  it("reports an old heartbeat or failed load as unknown, not zero", () => {
    const old = jsonFor({ last_scheduled_summary: {}, queue_unfinished: null });
    expect(old.archive_batch.batch).toBeNull();
    expect(station(old).result_line).toBe("No figures reported.");
    const failed = toPublicJson(seedPipelineSnapshot(NOW, true));
    expect(failed.archive_batch.batch).toBeNull();
    expect(station(failed).result_line).not.toMatch(/\d/);
  });

  it("keeps real zeros in the tick", () => {
    const json = jsonFor({ queue_unfinished: 0, last_scheduled_summary: { ...TICK, inserted: 0, events_written: 0 } });
    expect(station(json).result_line).toBe("queue 0 · last check: 0 inserted, 0 events");
  });
});
