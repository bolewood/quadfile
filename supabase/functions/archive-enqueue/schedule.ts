import {
  DEFAULT_COOLDOWN_DAYS,
  HTTP_403_REPEAT,
  type TerminalOutcome,
} from "../_shared/probe_outcome.ts";

const WEEKLY_SUCCESS_COOLDOWN_DAYS = 7;
const HTTP_403_COOLDOWN_DAYS = 1;
const HTTP_403_REPEAT_COOLDOWN_DAYS = 7;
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

export function archiveEnqueueRunKey(now: Date): string {
  const yyyy = now.getUTCFullYear().toString().padStart(4, "0");
  const mm = (now.getUTCMonth() + 1).toString().padStart(2, "0");
  const dd = now.getUTCDate().toString().padStart(2, "0");
  return `archive-enqueue:${yyyy}-${mm}-${dd}`;
}

export async function archiveEnqueueRunId(now: Date): Promise<string> {
  const data = new TextEncoder().encode(archiveEnqueueRunKey(now));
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
