/**
 * The latest batch of scheduled archive checks, counted by school.
 *
 * The Process heartbeat says whether the job is running. It says nothing about
 * how the schools turned out, so these counts never feed a lamp. They arrive as
 * an optional `archive_batch` object on the archive_process scheduled summary.
 */

const SCHOOL_COUNT_KEYS = [
  "schools",
  "done",
  "failed",
  "unfinished",
  "refused",
  "partial",
  "review",
  "with_insert",
  "verified",
  // Done, but written by an older processor that filed holds as unchanged.
  "legacy",
  "source_gone",
] as const;

const TRY_COUNT_KEYS = ["claims", "retryable", "timed_out"] as const;

type ArchiveBatchCountKey =
  | (typeof SCHOOL_COUNT_KEYS)[number]
  | (typeof TRY_COUNT_KEYS)[number];

export type ArchiveBatch = { started_at: string } & Record<ArchiveBatchCountKey, number>;

/** `unavailable` means nothing usable was reported. It is never a set of zeros. */
export type ArchiveBatchStatus = "in_progress" | "finished" | "stale" | "unavailable";

export type ArchiveBatchView = {
  status: ArchiveBatchStatus;
  stale_after_hours: number;
  batch: ArchiveBatch | null;
};

/** Same window as the daily enqueue clock: a batch should start every day. */
export const ARCHIVE_BATCH_STALE_HOURS = 36;

const HOUR_MS = 60 * 60 * 1000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const TIMESTAMPTZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:?\d{2})$/;

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/**
 * Copy the known keys, or return null when any is missing, malformed or
 * inconsistent. A partial object is rejected whole so that a gap in the
 * producer cannot be read as a zero.
 */
export function parseArchiveBatch(value: unknown, now: Date): ArchiveBatch | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.started_at !== "string" || !TIMESTAMPTZ_RE.test(raw.started_at)) return null;
  const started = Date.parse(raw.started_at);
  if (!Number.isFinite(started) || started > now.getTime() + CLOCK_SKEW_MS) return null;

  const counts = {} as Record<ArchiveBatchCountKey, number>;
  for (const key of [...SCHOOL_COUNT_KEYS, ...TRY_COUNT_KEYS]) {
    const count = raw[key];
    if (!isCount(count)) return null;
    counts[key] = count;
  }
  if (counts.schools === 0) return null;
  if (counts.done + counts.failed + counts.unfinished !== counts.schools) return null;
  if (SCHOOL_COUNT_KEYS.some((key) => counts[key] > counts.schools)) return null;
  // One terminal label per school. A refusal can also be a partial
  // completion. Other completion labels are mutually exclusive.
  const labelled = counts.partial + counts.review + counts.with_insert
    + counts.verified + counts.legacy + counts.source_gone;
  if (labelled > counts.done || counts.refused > counts.failed + counts.partial) return null;
  if (counts.retryable + counts.timed_out > counts.claims) return null;

  return { started_at: new Date(started).toISOString(), ...counts };
}

export function archiveBatchView(value: unknown, now: Date): ArchiveBatchView {
  const batch = parseArchiveBatch(value, now);
  const base = { stale_after_hours: ARCHIVE_BATCH_STALE_HOURS, batch };
  if (!batch) return { status: "unavailable", ...base };
  if (now.getTime() - Date.parse(batch.started_at) > ARCHIVE_BATCH_STALE_HOURS * HOUR_MS) {
    return { status: "stale", ...base };
  }
  return { status: batch.unfinished > 0 ? "in_progress" : "finished", ...base };
}

/** Preserve the original flat tick contract. Publish the batch only at the top level. */
export function archiveTick(summary: Record<string, unknown>): Record<string, unknown> {
  const { archive_batch: _raw, ...tick } = summary;
  return tick;
}
