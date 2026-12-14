import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

// PRD 050: a school the current Scorecard release dropped keeps older values.
// Every reader says so or leaves it out, and counts only current rows. Before
// the first load (null release_id) nothing changes.

type Query = { table: string; calls: [string, ...unknown[]][] };

const db = vi.hoisted(() => ({
  queries: [] as { table: string; calls: [string, ...unknown[]][] }[],
  answer: (_query: { table: string; calls: [string, ...unknown[]][] }): unknown => ({ data: null, error: null }),
}));

function projected(query: { calls: [string, ...unknown[]][] }, result: unknown) {
  const columns = String(query.calls.find(([method]) => method === "select")?.[1] ?? "*");
  const answer = result as { data?: unknown };
  if (columns === "*" || !answer?.data) return result;
  const keys = columns.split(",").map((key) => key.trim());
  const pick = (r: Record<string, unknown>) => Object.fromEntries(keys.filter((k) => k in r).map((k) => [k, r[k]]));
  const data = answer.data;
  return { ...answer, data: Array.isArray(data) ? data.map(pick) : pick(data as Record<string, unknown>) };
}

vi.mock("./supabase", () => ({
  STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources",
  supabase: {
    from: (table: string) => {
      const query: Query = { table, calls: [] };
      db.queries.push(query);
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "gte", "is", "not", "or", "in", "order", "limit", "range", "abortSignal", "maybeSingle"]) {
        builder[method] = (...args: unknown[]) => {
          query.calls.push([method, ...args]);
          return builder;
        };
      }
      builder.then = (resolve: (r: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve(db.answer(query))
          .then((result) => projected(query, result))
          .then(resolve, reject);
      return builder;
    },
  },
}));

import {
  fetchMeritProfileBySchoolId,
  fetchScorecardByIpedsId,
  fetchScorecardByIpedsIds,
  fetchSiteStats,
  resetSchoolQueryCachesForTests,
} from "./queries";
import { loadBrowserRowsForSchools } from "./browse-schools-server";
import { releaseMonth, retainedNote } from "./scorecard-release";
import { buildFallbackBandCells, buildTrendBandCells, enrollmentGradFacts } from "./metric-band";
import type { SchoolTrendYearRow } from "./trend-years";
import { OutcomesSection } from "@/components/OutcomesSection";
import { MeritProfileCard } from "@/components/MeritProfileCard";
import type { MeritProfileRow, ScorecardSummary } from "./types";

const NOTE = "From the March 2026 Scorecard release; the June 2026 release no longer includes this school.";
const OLD = { release_id: "2026-03-23", is_current_release: false };
const CURRENT = { release_id: "2026-06-10", is_current_release: true };
const BEFORE_LOAD = { release_id: null, is_current_release: false };

const row = (stamp: object) =>
  ({
    ipeds_id: "100001",
    school_name: "Example College",
    scorecard_data_year: "2022-23",
    avg_net_price: 21_500,
    earnings_10yr_median: 81_000,
    graduation_rate_6yr: 0.61,
    retention_rate_ft: 0.8,
    enrollment: 900,
    pell_grant_rate: 0.3,
    ...stamp,
  }) as unknown as ScorecardSummary;

const has = (query: Query, method: string, ...args: unknown[]) =>
  query.calls.some(([m, ...a]) => m === method && JSON.stringify(a.slice(0, args.length)) === JSON.stringify(args));

function answerScorecard(stamp: object) {
  db.answer = (query) => {
    if (query.table === "scorecard_releases") return { data: { release_id: "2026-06-10" }, error: null };
    if (query.table !== "scorecard_summary") return { data: null, error: null };
    return has(query, "maybeSingle") ? { data: row(stamp), error: null } : { data: [row(stamp)], error: null };
  };
}

beforeEach(() => {
  db.queries.length = 0;
  db.answer = () => ({ data: null, error: null });
  resetSchoolQueryCachesForTests();
});

describe("retainedNote", () => {
  it("names both releases, only for a retained row", () => {
    expect(retainedNote({ ...OLD, current_release_id: "2026-06-10" })).toBe(NOTE);
    expect(retainedNote(OLD)).toContain("the current release no longer includes");
    expect(retainedNote(CURRENT)).toBeNull();
    expect(retainedNote(BEFORE_LOAD)).toBeNull();
    expect(retainedNote({})).toBeNull();
    expect(releaseMonth("2026-01-01")).toBe("January 2026");
  });
});

describe("school fetches", () => {
  it("attach the current release to a retained row", async () => {
    answerScorecard(OLD);
    expect(retainedNote(await fetchScorecardByIpedsId("100001"))).toBe(NOTE);
    expect(retainedNote((await fetchScorecardByIpedsIds(["100001"])).get("100001"))).toBe(NOTE);
  });

  it("read no release table for current or pre-load rows", async () => {
    for (const stamp of [CURRENT, BEFORE_LOAD, {}]) {
      db.queries.length = 0;
      resetSchoolQueryCachesForTests();
      answerScorecard(stamp);
      await fetchScorecardByIpedsId("100001");
      await fetchScorecardByIpedsIds(["100001"]);
      expect(db.queries.map((q) => q.table)).not.toContain("scorecard_releases");
    }
  });

  it("give the merit profile the note", async () => {
    // Only the merit view holds a row; the source check (#712) finds no artifacts to judge.
    db.answer = (query) => ({
      data: query.table === "school_merit_profile"
        ? { document_id: "d", school_id: "s", school_name: "S", canonical_year: "2025-26", ...OLD, current_release_id: "2026-06-10" }
        : [],
      error: null,
    });
    expect((await fetchMeritProfileBySchoolId("s"))?.scorecardNote).toBe(NOTE);
    expect(db.queries.find((q) => q.table === "school_merit_profile")!.calls).toContainEqual(["select", "*"]);
  });
});

describe("site stats", () => {
  const filtered = "is_current_release.is.true,release_id.is.null";
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  type Kind = "count" | "latest";
  type Failure = { name: string; code: string | null; status: number; thrown?: boolean };
  const TIMEOUT: Failure = { name: "statement timeout", code: "57014", status: 500 };
  const transient: Failure[] = [
    TIMEOUT,
    { name: "502", code: null, status: 502 },
    { name: "request timeout", code: null, status: 0, thrown: true },
  ];
  const missing: Failure[] = [
    { name: "undefined column", code: "42703", status: 400 },
    { name: "schema cache", code: "PGRST204", status: 400 },
  ];
  // Unfiltered answers include the retained rows; filtered ones do not.
  const CURRENT_ONLY = { count: 6273, latest: { scorecard_data_year: "2022-23", refreshed_at: "current" } };
  const EVERY_ROW = { count: 6413, latest: { scorecard_data_year: "2030-31", refreshed_at: "retained" } };

  type Read = { kind: Kind; filtered: boolean; order: string };
  const reads: Read[] = [];

  /** `fail(read, attempt)` names the failure for that attempt, or null. */
  async function stats(mode: "runtime" | "static", fail: (read: Read, attempt: number) => Failure | null, empty = false) {
    reads.length = 0;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const failureFor = (read: Read) => {
      reads.push(read);
      return fail(read, reads.filter((r) => r.kind === read.kind).length);
    };
    if (mode === "runtime") {
      db.answer = (query) => {
        if (query.table === "cds_manifest") return { data: [], error: null };
        if (query.table !== "scorecard_summary") return { data: null, count: 0, error: null };
        const kind: Kind = has(query, "maybeSingle") ? "latest" : "count";
        const read = {
          kind,
          filtered: has(query, "or", filtered),
          order: query.calls.filter(([m]) => m === "order").map(([, column, options]) => `${column} ${JSON.stringify(options)}`).join("; "),
        };
        const failure = failureFor(read);
        if (failure?.thrown) throw new DOMException("timed out", "TimeoutError");
        // A HEAD request's error has no body, so no code.
        const head = query.calls.some(([m, , options]) => m === "select" && (options as { head?: boolean } | undefined)?.head);
        if (failure) return { data: null, count: null, error: { message: failure.name, code: head ? undefined : (failure.code ?? undefined) } };
        const answer = read.filtered ? CURRENT_ONLY : EVERY_ROW;
        return kind === "count" ? { data: [], count: answer.count, error: null } : { data: empty ? null : answer.latest, error: null };
      };
    } else {
      vi.stubEnv("npm_lifecycle_event", "build");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
      vi.stubGlobal("fetch", async (input: unknown) => {
        const url = new URL(String(input));
        if (!url.pathname.endsWith("/scorecard_summary")) return new Response("[]", { headers: { "content-range": "0-0/0" } });
        const kind: Kind = url.searchParams.get("select") === "ipeds_id" ? "count" : "latest";
        const read = { kind, filtered: url.searchParams.get("or") === `(${filtered})`, order: url.searchParams.get("order") ?? "" };
        const failure = failureFor(read);
        if (failure?.thrown) throw new DOMException("timed out", "TimeoutError");
        if (failure) return new Response(JSON.stringify(failure.code ? { code: failure.code } : {}), { status: failure.status });
        const answer = read.filtered ? CURRENT_ONLY : EVERY_ROW;
        return new Response(JSON.stringify(empty ? [] : [answer.latest]), { headers: { "content-range": `0-0/${answer.count}` } });
      });
    }
    return fetchSiteStats();
  }

  const value = (result: Awaited<ReturnType<typeof fetchSiteStats>>, kind: Kind) =>
    kind === "count" ? result.scorecard_institution_count : result.scorecard_refreshed_at;
  const current = (kind: Kind) => (kind === "count" ? 6273 : "current");
  const every = (kind: Kind) => (kind === "count" ? 6413 : "retained");

  describe.each(["runtime", "static"] as const)("%s reads", (mode) => {
    describe.each(["count", "latest"] as const)("%s", (kind) => {
      const of = () => reads.filter((r) => r.kind === kind);

      it.each(transient)("retries the filtered read once after a $name", async (failure) => {
        const result = await stats(mode, (read, attempt) => (read.kind === kind && attempt === 1 ? failure : null));
        expect(value(result, kind)).toBe(current(kind));
        expect(of().map((r) => r.filtered)).toEqual([true, true]);
      });

      it.each(transient)("reports unavailable after two $name failures, never unfiltered", async (failure) => {
        const result = await stats(mode, (read) => (read.kind === kind ? failure : null));
        expect(value(result, kind)).toBeNull();
        expect(of().map((r) => r.filtered)).toEqual([true, true]);
      });

      it.each(missing)("reads every row only for $name", async (failure) => {
        const result = await stats(mode, (read) => (read.kind === kind && read.filtered ? failure : null));
        expect(value(result, kind)).toBe(every(kind));
        expect(of().map((r) => r.filtered)).toEqual([true, false]);
      });
    });

    it("orders the latest row as site_stats_cache does", async () => {
      await stats(mode, () => null);
      expect(reads.find((r) => r.kind === "latest")!.order).toBe(
        mode === "static"
          ? "scorecard_data_year.desc.nullslast,refreshed_at.desc"
          : 'scorecard_data_year {"ascending":false,"nullsFirst":false}; refreshed_at {"ascending":false}',
      );
    });

    it("takes an empty filtered result as the answer", async () => {
      const result = await stats(mode, () => null, true);
      expect(result.scorecard_refreshed_at).toBeNull();
      expect(reads.filter((r) => r.kind === "latest").map((r) => r.filtered)).toEqual([true]);
    });
  });
});

describe("browse fallback rows", () => {
  async function fallbackFor(stamp: object) {
    db.answer = (query) => {
      if (query.table === "institution_directory")
        return { data: [{ ipeds_id: "100001", school_id: "example", school_name: "Example College", undergraduate_enrollment: 700 }], error: null };
      if (query.table === "scorecard_summary") return { data: [row(stamp)], error: null };
      return { data: [], error: null };
    };
    return (await loadBrowserRowsForSchools(["example"])).rows[0];
  }

  it("keeps a retained row's values and labels the release", async () => {
    const old = await fallbackFor(OLD);
    expect(old.avg_net_price).toBe(21_500);
    expect(old.canonical_year).toBe("Scorecard");
    expect(old.sub_institutional).toBe("IPEDS / Scorecard baseline · Scorecard values from the March 2026 release");
    expect(old.scorecard_data_year).toBeNull();
  });

  it("adds no label for current and pre-load rows", async () => {
    for (const stamp of [CURRENT, BEFORE_LOAD]) {
      const fallback = await fallbackFor(stamp);
      expect(fallback.sub_institutional).toBe("IPEDS / Scorecard baseline");
      expect(fallback.scorecard_data_year).toBe("2022-23");
    }
  });
});

describe("school page parts", () => {
  const retained = row({ ...OLD, current_release_id: "2026-06-10" });

  it("print the note and tag each tile in federal outcomes", () => {
    const html = renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={retained} />);
    expect(html).toContain(NOTE);
    expect(html).toContain("SCORECARD · MARCH 2026");
    const current = renderToStaticMarkup(<OutcomesSection control="unknown" scorecard={row(CURRENT)} />);
    expect(current).not.toContain("From the");
    expect(current).not.toContain("SCORECARD ·");
  });

  it("label every Scorecard band cell with its release", () => {
    const cells = buildFallbackBandCells({ schoolId: "s", schoolName: "S", latestFacts: null, positioningSchool: null, scorecard: retained, federalFacts: [], control: "unknown" });
    const scorecardCells = cells.filter((c) => c.sourceHref === "#outcomes");
    expect(scorecardCells.map((c) => c.key).sort()).toEqual(["earnings", "enrollment", "grad_rate_6yr", "net_price", "retention"]);
    for (const cell of scorecardCells) expect(cell.sourceLabel).toBe("Scorecard, March 2026 release");
    const facts = enrollmentGradFacts({ federalFacts: [], scorecard: retained });
    expect([facts.enrollmentSourceLabel, facts.gradRateSourceLabel]).toEqual([
      "Scorecard, March 2026 release",
      "Scorecard, March 2026 release",
    ]);
  });

  it("label stored trend cells of a retained school", () => {
    const stored = (metric_key: string, value_numeric: number) =>
      ({
        school_id: "s", ipeds_id: "100001", metric_key, academic_year: "2022-23", year_start: 2022, value_numeric,
        unit: "usd", source: "scorecard", source_year_label: "Scorecard", gate_status: "passed", gate_reason: "unchanged",
        is_level_only: true, combined_filing: false, source_document_id: null,
      }) as unknown as SchoolTrendYearRow;
    const rows = [stored("avg_net_price", 21_500), stored("earnings_10yr_median", 81_000)];
    const labels = (scorecard: ScorecardSummary) =>
      Object.fromEntries(
        buildTrendBandCells({ schoolId: "s", schoolName: "S", rows, control: "unknown", federalFacts: [], scorecard }).map((c) => [c.key, c.sourceLabel]),
      );
    const marked = "Scorecard, March 2026 release";
    expect(labels(retained)).toMatchObject({ net_price: marked, earnings: marked, enrollment: marked, grad_rate_6yr: marked });
    expect(Object.values(labels(row(CURRENT)))).not.toContain(marked);
  });

  it("note the net price in the merit card", () => {
    const profile = { cdsMeritFieldCount: 1, meritProfileQuality: "partial", avgNetPrice: 21_500, scorecardNote: NOTE } as unknown as MeritProfileRow;
    expect(renderToStaticMarkup(<MeritProfileCard profile={profile} sourceHref={null} control="unknown" />)).toContain(NOTE);
  });
});
