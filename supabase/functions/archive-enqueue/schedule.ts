import {
  DEFAULT_COOLDOWN_DAYS,
  HTTP_403_REPEAT,
  type TerminalOutcome,
} from "../_shared/probe_outcome.ts";

const WEEKLY_SUCCESS_COOLDOWN_DAYS = 7;
const HTTP_403_COOLDOWN_DAYS = 1;
const HTTP_403_REPEAT_COOLDOWN_DAYS = 7;
const FAILING_COOLDOWN_DAYS = 7;
// Include a prior check even after a 90-day auth wall and a week of deferral.
const FAILURE_LOOKBACK_DAYS = 105;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAILY_ESCALATION_COOLDOWN_DAYS = 1;
const DAILY_ESCALATION_MONTHS = 9;
// held and partial keep the success cadence: the site answered, and a new
// year may still appear.
const WEEKLY_SUCCESS_OUTCOMES = new Set<TerminalOutcome>([
  "inserted",
  "refreshed",
  "unchanged_verified",
  "unchanged_repaired",
  "checked_unchanged",
  "held",
  "partial",
]);

export type PublishAlertCooldownContext = {
  isDemandTier?: boolean;
  freshnessAt?: Date | null;
  // The seed was replaced since that probe, so its refusal says nothing about
  // the new one.
  seedChanged?: boolean;
};

export function parseCooldownDaysOverride(raw: string | null): number | null {
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) {
    throw new Error("cooldown_days must be a non-negative integer");
  }
  const days = Number(raw);
  if (!Number.isSafeInteger(days) || days > 3650) {
    throw new Error("cooldown_days must be between 0 and 3650");
  }
  return days;
}

export function parseSchoolIdsOverride(raw: string | null): string[] | null {
  if (raw === null) return null;
  const ids = raw.split(/[,\s]+/).map((value) => value.trim()).filter(Boolean);
  if (ids.length === 0) {
    throw new Error("school_ids must list at least one school id");
  }
  return ids;
}

export function restrictSchoolsToIds<T extends { id: string }>(
  schools: T[],
  ids: string[] | null,
): T[] {
  if (ids === null) return schools;
  const allow = new Set(ids);
  return schools.filter((school) => allow.has(school.id));
}

export function schoolIdsFilterMeta(
  filter: string[] | null,
  matchedCount: number,
): {
  school_ids_requested: number | null;
  school_ids_matched: number | null;
} {
  if (filter === null) {
    return { school_ids_requested: null, school_ids_matched: null };
  }
  return {
    school_ids_requested: filter.length,
    school_ids_matched: matchedCount,
  };
}

// Calls that change what a run covers. They get their own run_id, so that rows
// with the daily one are the scheduled check.
export function isManualRun(params: URLSearchParams): boolean {
  return ["force_recheck", "cooldown_days", "school_ids"].some((name) => params.has(name));
}

export function archiveEnqueueRunKey(now: Date, manual = false): string {
  const yyyy = now.getUTCFullYear().toString().padStart(4, "0");
  const mm = (now.getUTCMonth() + 1).toString().padStart(2, "0");
  const dd = now.getUTCDate().toString().padStart(2, "0");
  return `archive-enqueue${manual ? "-manual" : ""}:${yyyy}-${mm}-${dd}`;
}

export async function archiveEnqueueRunId(now: Date, manual = false): Promise<string> {
  const data = new TextEncoder().encode(archiveEnqueueRunKey(now, manual));
  const hashBuf = await crypto.subtle.digest("SHA-256", data);
  const hex = Array.from(new Uint8Array(hashBuf).slice(0, 16))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return (
    hex.slice(0, 8) + "-" +
    hex.slice(8, 12) + "-" +
    hex.slice(12, 16) + "-" +
    hex.slice(16, 20) + "-" +
    hex.slice(20, 32)
  );
}

export function monthsElapsedUtc(from: Date, to: Date): number {
  return (
    (to.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (to.getUTCMonth() - from.getUTCMonth()) -
    (to.getUTCDate() < from.getUTCDate() ? 1 : 0)
  );
}

// Why a latest_archive_terminal_rows reply cannot be used, or null when it can.
// An empty array is a valid reply: none of the schools has a recent probe.
export function terminalRowsFailure(
  data: unknown,
  error: { message: string } | null,
): string | null {
  if (error) return error.message || "unknown error";
  return Array.isArray(data) ? null : "reply is not a list of rows";
}

// Exact comparison of the seed the last probe used with the one in schools.yaml.
export function seedChanged(attemptedHint: string | null | undefined, seed: string | undefined): boolean {
  return Boolean(attemptedHint) && attemptedHint !== seed;
}

export function archiveCooldownDaysForOutcome(
  outcome: TerminalOutcome,
  now: Date,
  context?: PublishAlertCooldownContext,
): number {
  if (outcome === "http_403" || outcome === HTTP_403_REPEAT) {
    if (context?.seedChanged) return 0;
    return outcome === HTTP_403_REPEAT ? HTTP_403_REPEAT_COOLDOWN_DAYS : HTTP_403_COOLDOWN_DAYS;
  }
  if (!WEEKLY_SUCCESS_OUTCOMES.has(outcome)) {
    return DEFAULT_COOLDOWN_DAYS[outcome] ?? 0;
  }
  if (
    context?.isDemandTier &&
    context.freshnessAt &&
    monthsElapsedUtc(context.freshnessAt, now) >= DAILY_ESCALATION_MONTHS
  ) {
    return DAILY_ESCALATION_COOLDOWN_DAYS;
  }
  return WEEKLY_SUCCESS_COOLDOWN_DAYS;
}

export type ScheduledCheckRow = {
  school_id: string;
  cds_url_hint: string | null;
  status: string;
  processed_at: string;
};

// The run_id of every scheduled check in the lookback, today's included. A
// row's own timestamps cannot tell: a retry moves enqueued_at.
export async function scheduledRunIds(now: Date): Promise<string[]> {
  return await Promise.all(
    Array.from(
      { length: FAILURE_LOOKBACK_DAYS + 1 },
      (_, daysAgo) => archiveEnqueueRunId(new Date(now.getTime() - daysAgo * DAY_MS)),
    ),
  );
}

// Postgres reads a UUID in any case, with or without hyphens or braces.
export function isScheduledRunId(runId: string, scheduled: string[]): boolean {
  const bare = (id: string) => id.toLowerCase().replace(/[^0-9a-f]/g, "");
  return scheduled.some((id) => bare(id) === bare(runId));
}

// Schools whose last two scheduled checks both failed on exactly the current
// seed, the last one under 7 days ago. Rows are scheduled checks only, oldest
// first. Each is a whole check, however many attempts it took.
export function schoolsInWeeklyBackoff(
  rows: ScheduledCheckRow[],
  seedBySchool: Map<string, string>,
  now: Date,
): Set<string> {
  const streaks = new Map<string, { failures: number; lastFailedAt: string }>();
  for (const row of rows) {
    const failedOnSeed = row.status === "failed_permanent" &&
      Boolean(row.cds_url_hint) && row.cds_url_hint === seedBySchool.get(row.school_id);
    if (!failedOnSeed) {
      streaks.delete(row.school_id);
      continue;
    }
    streaks.set(row.school_id, {
      failures: (streaks.get(row.school_id)?.failures ?? 0) + 1,
      lastFailedAt: row.processed_at,
    });
  }
  const weekAgo = now.getTime() - FAILING_COOLDOWN_DAYS * DAY_MS;
  return new Set(
    [...streaks]
      .filter(([, s]) => s.failures >= 2 && Date.parse(s.lastFailedAt) > weekAgo)
      .map(([schoolId]) => schoolId),
  );
}

// Reads the history schoolsInWeeklyBackoff needs. Only a school with a
// scheduled failure in the last 7 days can be held, so find those first and
// read the successes of no other school.
export async function fetchFailingHistory(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  schoolIds: string[],
  scheduled: string[],
  now: Date,
): Promise<{ rows: ScheduledCheckRow[]; error: string | null }> {
  const recent = await fetchScheduledChecks(
    supabase, schoolIds, scheduled, ["failed_permanent"],
    new Date(now.getTime() - FAILING_COOLDOWN_DAYS * DAY_MS),
  );
  if (recent.error) return recent;
  return await fetchScheduledChecks(
    supabase, [...new Set(recent.rows.map((row) => row.school_id))], scheduled,
    ["done", "failed_permanent"],
    new Date(now.getTime() - FAILURE_LOOKBACK_DAYS * DAY_MS),
  );
}

// Oldest first, so rows archive-process finishes meanwhile land after the pages
// already read. Advances by what came back, because the server may cap a page
// below the size asked for.
async function fetchScheduledChecks(
  // deno-lint-ignore no-explicit-any
  supabase: any,
  schoolIds: string[],
  scheduled: string[],
  statuses: string[],
  since: Date,
): Promise<{ rows: ScheduledCheckRow[]; error: string | null }> {
  const rows: ScheduledCheckRow[] = [];
  // Filter the daily IDs locally. Putting the entire UUID list alongside
  // the school slugs in a GET risks exceeding the gateway request line.
  const daily = new Set(scheduled);
  const chunkSize = 50;
  for (let i = 0; i < schoolIds.length; i += chunkSize) {
    for (let offset = 0, total = 1; offset < total;) {
      const { data, error, count } = await supabase
        .from("archive_queue")
        .select("enqueued_run_id,school_id,cds_url_hint,status,processed_at", { count: "exact" })
        .eq("source", "schools_yaml")
        .in("school_id", schoolIds.slice(i, i + chunkSize))
        .in("status", statuses)
        .gte("processed_at", since.toISOString())
        .order("processed_at")
        .order("id")
        .range(offset, offset + 999);
      const failure = terminalRowsFailure(data, error);
      if (failure) return { rows: [], error: failure };
      if (typeof count !== "number" || (data.length === 0 && offset < count)) {
        return { rows: [], error: "history page is incomplete" };
      }
      for (const row of data) {
        if (daily.has(row.enqueued_run_id)) rows.push(row);
      }
      offset += data.length;
      total = count;
    }
  }
  return { rows, error: null };
}
