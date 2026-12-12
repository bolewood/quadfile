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
        Promise.resolve(db.answer(query)).then(resolve, reject);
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
import { buildFallbackBandCells, enrollmentGradFacts } from "./metric-band";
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
    db.answer = () => ({
      data: { document_id: "d", school_id: "s", school_name: "S", canonical_year: "2025-26", ...OLD, current_release_id: "2026-06-10" },
      error: null,
    });
    expect((await fetchMeritProfileBySchoolId("s"))?.scorecardNote).toBe(NOTE);
    expect(db.queries.at(-1)!.calls).toContainEqual(["select", "*"]);
  });
});

describe("site stats", () => {
  const filtered = "is_current_release.is.true,release_id.is.null";
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("count and date current rows only when the cache is missing", async () => {
    db.answer = (query) => {
      if (query.table === "cds_manifest") return { data: [], error: null };
      if (query.table !== "scorecard_summary") return { data: null, count: 0, error: null };
      return { data: { scorecard_data_year: "2022-23", refreshed_at: "x" }, count: has(query, "or", filtered) ? 6273 : 6413, error: null };
    };
    const stats = await fetchSiteStats();
    expect(stats.scorecard_institution_count).toBe(6273);
    const reads = db.queries.filter((q) => q.table === "scorecard_summary");
    expect(reads.length).toBe(2);
    expect(reads.every((q) => has(q, "or", filtered))).toBe(true);
  });

  it("fall back to every row before the release columns exist", async () => {
    db.answer = (query) => {
      if (query.table === "cds_manifest") return { data: [], error: null };
      if (query.table !== "scorecard_summary") return { data: null, count: 0, error: null };
      return has(query, "or")
        ? { data: null, count: null, error: { message: "column does not exist" } }
        : { data: { scorecard_data_year: "2022-23", refreshed_at: "x" }, count: 6322, error: null };
    };
    const stats = await fetchSiteStats();
    expect(stats.scorecard_institution_count).toBe(6322);
    expect(stats.scorecard_data_year).toBe("2022-23");
  });

  it("filter the static build reads too", async () => {
    vi.stubEnv("npm_lifecycle_event", "build");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.test");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (input: unknown) => {
      const url = decodeURIComponent(String(input));
      if (url.includes("/scorecard_summary")) urls.push(url);
      return new Response("[]", { headers: { "content-range": "0-0/5" } });
    });
    await fetchSiteStats();
    expect(urls.length).toBeGreaterThanOrEqual(2);
    // The count and the latest-row read both ask for current rows first.
    expect(urls.filter((u) => u.includes("select=*") && u.includes(`or=(${filtered})`)).length).toBe(1);
    expect(urls.filter((u) => u.includes("select=scorecard_data_year") && u.includes(`or=(${filtered})`)).length).toBe(1);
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
    const cells = buildFallbackBandCells({ schoolId: "s", latestFacts: null, positioningSchool: null, scorecard: retained, federalFacts: [], control: "unknown" });
    const scorecardCells = cells.filter((c) => c.sourceHref === "#outcomes");
    expect(scorecardCells.map((c) => c.key).sort()).toEqual(["earnings", "enrollment", "grad_rate_6yr", "net_price", "retention"]);
    for (const cell of scorecardCells) expect(cell.sourceLabel).toBe("Scorecard, March 2026 release");
    const facts = enrollmentGradFacts({ federalFacts: [], scorecard: retained });
    expect([facts.enrollmentSourceLabel, facts.gradRateSourceLabel]).toEqual([
      "Scorecard, March 2026 release",
      "Scorecard, March 2026 release",
    ]);
  });

  it("note the net price in the merit card", () => {
    const profile = { cdsMeritFieldCount: 1, meritProfileQuality: "partial", avgNetPrice: 21_500, scorecardNote: NOTE } as unknown as MeritProfileRow;
    expect(renderToStaticMarkup(<MeritProfileCard profile={profile} sourceHref={null} control="unknown" />)).toContain(NOTE);
  });
});
