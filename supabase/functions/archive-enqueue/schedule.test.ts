import { assertEquals, assertNotEquals } from "jsr:@std/assert";

import {
  archiveCooldownDaysForOutcome,
  archiveEnqueueRunId,
  archiveEnqueueRunKey,
  fetchFailingHistory,
  isManualRun,
  isScheduledRunId,
  parseCooldownDaysOverride,
  parseSchoolIdsOverride,
  restrictSchoolsToIds,
  type ScheduledCheckRow,
  scheduledRunIds,
  schoolIdsFilterMeta,
  schoolsInWeeklyBackoff,
  seedChanged,
  terminalRowsFailure,
} from "./schedule.ts";

Deno.test("archiveEnqueueRunKey uses daily attempt buckets year-round", () => {
  assertEquals(
    archiveEnqueueRunKey(new Date("2026-05-08T02:00:00Z")),
    "archive-enqueue:2026-05-08",
  );
  assertEquals(
    archiveEnqueueRunKey(new Date("2026-05-08T23:59:59Z")),
    "archive-enqueue:2026-05-08",
  );
  assertEquals(
    archiveEnqueueRunKey(new Date("2026-05-09T00:00:00Z")),
    "archive-enqueue:2026-05-09",
  );
});

Deno.test("archiveCooldownDaysForOutcome checks every successful outcome weekly", () => {
  for (
    const outcome of [
      "inserted",
      "refreshed",
      "unchanged_verified",
      "unchanged_repaired",
      "checked_unchanged",
      "held",
      "partial",
    ] as const
  ) {
    assertEquals(
      archiveCooldownDaysForOutcome(
        outcome,
        new Date("2026-01-08T02:00:00Z"),
      ),
      7,
    );
    assertEquals(
      archiveCooldownDaysForOutcome(
        outcome,
        new Date("2026-10-08T02:00:00Z"),
      ),
      7,
    );
  }
});

Deno.test("archiveCooldownDaysForOutcome daily-escalates only demand-tier success past 9 months", () => {
  const now = new Date("2026-08-18T12:00:00Z");
  const tenMonthsAgo = new Date("2025-10-18T12:00:00Z");
  const eightMonthsAgo = new Date("2025-12-18T12:00:00Z");
  assertEquals(
    archiveCooldownDaysForOutcome("unchanged_verified", now, {
      isDemandTier: true,
      freshnessAt: tenMonthsAgo,
    }),
    1,
  );
  assertEquals(
    archiveCooldownDaysForOutcome("unchanged_verified", now, {
      isDemandTier: true,
      freshnessAt: eightMonthsAgo,
    }),
    7,
  );
  assertEquals(
    archiveCooldownDaysForOutcome("unchanged_verified", now, {
      isDemandTier: false,
      freshnessAt: tenMonthsAgo,
    }),
    7,
  );
  assertEquals(
    archiveCooldownDaysForOutcome("auth_walled_microsoft", now, {
      isDemandTier: true,
      freshnessAt: tenMonthsAgo,
    }),
    90,
  );
  assertEquals(
    archiveCooldownDaysForOutcome("dead_url", now, {
      isDemandTier: true,
      freshnessAt: tenMonthsAgo,
    }),
    14,
  );
});

Deno.test("archiveCooldownDaysForOutcome preserves outcome-specific backoff", () => {
  assertEquals(
    archiveCooldownDaysForOutcome(
      "auth_walled_microsoft",
      new Date("2026-05-08T02:00:00Z"),
    ),
    90,
  );
  assertEquals(
    archiveCooldownDaysForOutcome(
      "transient",
      new Date("2026-05-08T02:00:00Z"),
    ),
    0,
  );
});

Deno.test("archiveCooldownDaysForOutcome: a refusal waits 1 day, then 7, and does not follow a replaced seed", () => {
  const now = new Date("2026-08-18T12:00:00Z");
  const stale = { isDemandTier: true, freshnessAt: new Date("2025-10-18T12:00:00Z") };
  assertEquals(archiveCooldownDaysForOutcome("http_403", now, stale), 1);
  assertEquals(archiveCooldownDaysForOutcome("http_403_repeat", now, stale), 7);
  assertEquals(archiveCooldownDaysForOutcome("http_403", now, { seedChanged: true }), 0);
  assertEquals(archiveCooldownDaysForOutcome("http_403_repeat", now, { seedChanged: true }), 0);
  // Only a refusal belongs to the seed.
  for (const [outcome, days] of [["dead_url", 14], ["checked_unchanged", 7], ["partial", 7], ["bot_challenge", 7]] as const) {
    assertEquals(archiveCooldownDaysForOutcome(outcome, now, { seedChanged: true }), days);
  }
  const seed = "https://synthetic.example.edu/cds";
  assertEquals([seedChanged(seed, seed), seedChanged(`${seed}/`, seed)], [false, true]);
  assertEquals(seedChanged(null, seed), false); // unknown is not a change
  // held and partial escalate with the other successes.
  assertEquals(archiveCooldownDaysForOutcome("held", now, stale), 1);
  assertEquals(archiveCooldownDaysForOutcome("partial", now, stale), 1);
});

Deno.test("terminalRowsFailure: only a list of rows is usable, and an empty one is", () => {
  assertEquals(terminalRowsFailure([], null), null);
  assertEquals(terminalRowsFailure([{ school_id: "a" }], null), null);
  assertEquals(terminalRowsFailure(null, { message: "timeout" }), "timeout");
  assertEquals(terminalRowsFailure([], { message: "" }), "unknown error");
  for (const data of [null, undefined, {}, "rows"]) {
    assertEquals(terminalRowsFailure(data, null), "reply is not a list of rows");
  }
});

Deno.test("archiveEnqueueRunId remains deterministic and changes across daily attempt buckets", async () => {
  const first = await archiveEnqueueRunId(new Date("2026-05-08T02:00:00Z"));
  const repeat = await archiveEnqueueRunId(new Date("2026-05-08T23:59:59Z"));
  const nextDay = await archiveEnqueueRunId(new Date("2026-05-09T02:00:00Z"));

  assertEquals(first, repeat);
  assertNotEquals(first, nextDay);
});

Deno.test("parseCooldownDaysOverride validates and bounds operator input", () => {
  assertEquals(parseCooldownDaysOverride(null), null);
  assertEquals(parseCooldownDaysOverride("0"), 0);
  assertEquals(parseCooldownDaysOverride("180"), 180);
  assertEquals(parseCooldownDaysOverride("3650"), 3650);

  for (const invalid of ["", "abc", "-1", "1.5", "3651"]) {
    let threw = false;
    try {
      parseCooldownDaysOverride(invalid);
    } catch {
      threw = true;
    }
    assertEquals(threw, true, `expected '${invalid}' to be rejected`);
  }
});

Deno.test("parseSchoolIdsOverride splits and rejects empty lists", () => {
  assertEquals(parseSchoolIdsOverride(null), null);
  assertEquals(parseSchoolIdsOverride("ou, uf"), ["ou", "uf"]);
  let threw = false;
  try {
    parseSchoolIdsOverride("  ,  ");
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test("restrictSchoolsToIds keeps only requested ids", () => {
  const rows = [{ id: "a" }, { id: "b" }, { id: "c" }];
  assertEquals(restrictSchoolsToIds(rows, null), rows);
  assertEquals(restrictSchoolsToIds(rows, ["c", "a"]), [{ id: "a" }, { id: "c" }]);
});

Deno.test("schoolIdsFilterMeta is a positive assertion that the filter ran", () => {
  assertEquals(schoolIdsFilterMeta(null, 2000), {
    school_ids_requested: null,
    school_ids_matched: null,
  });
  assertEquals(schoolIdsFilterMeta(["__canary__"], 0), {
    school_ids_requested: 1,
    school_ids_matched: 0,
  });
  assertEquals(schoolIdsFilterMeta(["a", "b"], 2), {
    school_ids_requested: 2,
    school_ids_matched: 2,
  });
});

// ── Weekly checks after two failed scheduled checks ──────────────────────
const NOW = new Date("2027-01-20T02:00:00Z");
const SEED = "https://synthetic.example.edu/cds";
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function check(days: number, over: Partial<ScheduledCheckRow> = {}): ScheduledCheckRow {
  return {
    school_id: "a",
    cds_url_hint: SEED,
    status: "failed_permanent",
    processed_at: ago(days).toISOString(),
    ...over,
  };
}
const held = (...rows: ScheduledCheckRow[]) =>
  [...schoolsInWeeklyBackoff(rows, new Map([["a", SEED], ["b", SEED]]), NOW)];

Deno.test("weekly backoff: starts at the second failure and lasts 7 days from the last one", () => {
  assertEquals(held(check(1)), []);
  assertEquals(held(check(2), check(1)), ["a"]);
  assertEquals(held(check(8), check(6.99)), ["a"]);
  assertEquals(held(check(8), check(7)), []);
  // The weekly check failed too: still weekly.
  assertEquals(held(check(9), check(8), check(0.9)), ["a"]);
});

Deno.test("weekly backoff: a finished check or another URL starts the count again", () => {
  const done = { status: "done" }; // including one that was partly refused
  const moved = { cds_url_hint: `${SEED}/` };
  assertEquals(held(check(3), check(2, done), check(1)), []);
  assertEquals(held(check(3), check(2), check(1, done)), []);
  assertEquals(held(check(4), check(3, done), check(2), check(1)), ["a"]);
  assertEquals(held(check(2, moved), check(1, moved)), []);
  assertEquals(held(check(2, moved), check(1)), []);
  assertEquals(held(check(3), check(2, moved), check(1)), []);
  for (const cds_url_hint of [null, ""]) {
    assertEquals(held(check(2, { cds_url_hint }), check(1, { cds_url_hint })), []);
  }
  assertEquals([...schoolsInWeeklyBackoff(
    [check(2, { cds_url_hint: "" }), check(1, { cds_url_hint: "" })],
    new Map([["a", ""]]),
    NOW,
  )], []);
});

Deno.test("weekly backoff: schools do not share a count", () => {
  const b = { school_id: "b" };
  assertEquals(held(check(2), check(1, b)), []);
  assertEquals(held(check(3), check(2, { ...b, status: "done" }), check(1)), ["a"]);
});

Deno.test("manual runs never share the scheduled run_id", async () => {
  const manual = (query: string) => isManualRun(new URLSearchParams(query));
  assertEquals(manual(""), false);
  for (const query of ["force_recheck=true", "cooldown_days=0", "school_ids=a"]) {
    assertEquals(manual(query), true, query);
  }
  const daily = await archiveEnqueueRunId(NOW);
  const operator = await archiveEnqueueRunId(NOW, true);
  assertNotEquals(operator, daily);
  assertEquals(operator, await archiveEnqueueRunId(new Date("2027-01-20T23:00:00Z"), true));

  const scheduled = await scheduledRunIds(NOW);
  assertEquals(scheduled[0], daily);
  assertEquals(scheduled.includes(await archiveEnqueueRunId(ago(30))), true);
  assertEquals(new Set(scheduled).size, 106);
  for (const id of [daily, daily.toUpperCase(), daily.replaceAll("-", ""), `{${daily}}`]) {
    assertEquals(isScheduledRunId(id, scheduled), true, id);
  }
  assertEquals(isScheduledRunId(operator, scheduled), false);
  assertEquals(isScheduledRunId(crypto.randomUUID(), scheduled), false);
});

// Applies the filters the way PostgREST does, with its own cap on a page.
// deno-lint-ignore no-explicit-any
function fakeQueue(table: any[], cap: number, broken?: { data: unknown; error: unknown; count: unknown }) {
  const requests: string[][] = [];
  return {
    requests,
    from() {
      let rows = table.map((r) => ({ source: "schools_yaml", ...r }));
      const query = {
        select: () => query,
        eq(column: string, value: string) {
          rows = rows.filter((row) => row[column] === value);
          return query;
        },
        in(column: string, values: string[]) {
          if (column === "school_id") requests.push(values);
          rows = rows.filter((row) => values.includes(row[column]));
          return query;
        },
        gte(column: string, value: string) {
          rows = rows.filter((row) => row[column] >= value);
          return query;
        },
        order(column: string) {
          if (column === "processed_at") {
            rows.sort((x, y) => x.processed_at.localeCompare(y.processed_at));
          }
          return query;
        },
        range: (from: number, to: number) =>
          Promise.resolve(broken ?? {
            data: rows.slice(from, Math.min(to + 1, from + cap)),
            error: null,
            count: rows.length,
          }),
      };
      return query;
    },
  };
}

Deno.test("failing history: manual and directory rows neither count, reset nor hide a streak", async () => {
  const scheduled = await scheduledRunIds(NOW);
  const row = (days: number, run: string, over = {}) => ({ ...check(days, over), enqueued_run_id: run });
  const other = crypto.randomUUID();
  const operator = await archiveEnqueueRunId(ago(1), true);
  const weekly = async (table: unknown[], ids = ["a"]) => {
    const { rows, error } = await fetchFailingHistory(fakeQueue(table, 1000), ids, scheduled, NOW);
    assertEquals(error, null);
    return [...schoolsInWeeklyBackoff(rows, new Map(ids.map((id) => [id, SEED])), NOW)];
  };
  // Same UUID alone cannot establish the source. Retain the preceding
  // scheduled failure even after a 90-day wall.
  assertEquals(await weekly([row(2, scheduled[2], { source: "institution_directory" }), row(1, scheduled[1])]), []);
  assertEquals(await weekly([row(92, scheduled[92]), row(1, scheduled[1])]), ["a"]);
  // One scheduled failure, however many others.
  assertEquals(await weekly([row(3, other), row(2, scheduled[2]), row(1.5, operator), row(1, other)]), []);
  // Two scheduled failures, with other successes between and after them.
  assertEquals(
    await weekly([
      row(3, scheduled[3]),
      row(2.5, other, { status: "done" }),
      row(2, scheduled[2]),
      row(1, operator, { status: "done" }),
    ]),
    ["a"],
  );
  // A scheduled success does reset.
  assertEquals(
    await weekly([row(3, scheduled[3]), row(2, scheduled[2], { status: "done" }), row(1, scheduled[1])]),
    [],
  );
});

Deno.test("failing history: reads past the server's cap, and only failing schools' successes", async () => {
  const scheduled = await scheduledRunIds(NOW);
  const ids = Array.from({ length: 150 }, (_, i) => `s${i}`);
  const table = ids.flatMap((school_id, i) =>
    [3, 2, 1].map((day) => ({
      ...check(day, { school_id, status: i % 2 ? "done" : "failed_permanent" }),
      enqueued_run_id: scheduled[day],
    }))
  );
  const queue = fakeQueue(table, 7);
  const { rows, error } = await fetchFailingHistory(queue, ids, scheduled, NOW);
  assertEquals(error, null);
  assertEquals(rows.length, 75 * 3);
  assertEquals(schoolsInWeeklyBackoff(rows, new Map(ids.map((id) => [id, SEED])), NOW).size, 75);
  assertEquals(queue.requests.every((chunk) => chunk.length <= 100), true);

  const idle = fakeQueue([], 7);
  assertEquals(await fetchFailingHistory(idle, [], scheduled, NOW), { rows: [], error: null });
  assertEquals(idle.requests.length, 0);
});

Deno.test("failing history: an unreadable or short answer is an error, not an empty history", async () => {
  const scheduled = await scheduledRunIds(NOW);
  for (const [broken, message] of [
    [{ data: null, error: { message: "timeout" }, count: null }, "timeout"],
    [{ data: null, error: null, count: 0 }, "reply is not a list of rows"],
    [{ data: [], error: null, count: 5 }, "history page is incomplete"],
    [{ data: [], error: null, count: null }, "history page is incomplete"],
  ] as const) {
    const result = await fetchFailingHistory(fakeQueue([], 1000, broken), ["a"], scheduled, NOW);
    assertEquals(result, { rows: [], error: message });
  }
});
