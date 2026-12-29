// Offline tests for the trend builder's I/O half: a fake PostgREST answers
// every request, so pagination, retries, truncation guards, the hub's
// document filtering order, and the prune guard run with no network.
// Run from web/ (vitest.config.ts includes ../tools/trends/**/*.test.ts).
import { describe, expect, it, vi } from "vitest";
import {
  PAGE,
  buildSchool, readExtract,
  catalogSchoolIds,
  getUnpaged,
  loadCrosswalk,
  loadVerifications,
  parseVerifications,
  makeRest,
  parseSchoolList,
  publicSchoolDocuments,
  readSchoolsFile,
  redactError,
  retryableStatus,
  runBuild,
  servedBrowserCounts,
  type Rest,
} from "./trend-builder.ts";
import type { TrendManifestDocument, Verification } from "../../web/src/lib/trend-gates.ts";
import { parseOptions as parseBuildOptions } from "./build_school_trend_years.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;

const noSleep = async () => {};

function manifestRow(schoolId: string, year: string, overrides: Row = {}): Row {
  return {
    document_id: `${schoolId}-${year}`,
    school_id: schoolId,
    school_name: schoolId,
    ipeds_id: "100001",
    canonical_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: null,
    source_format: "pdf_flat",
    participation_status: "published",
    removed_at: null,
    ...overrides,
  };
}

function artifact(documentId: string, values: Record<string, string>, sha = "sha"): Row {
  return {
    id: `art-${documentId}`,
    document_id: documentId,
    kind: "canonical",
    producer: "tier4_docling",
    producer_version: "1",
    created_at: "2026-01-01T00:00:00Z",
    notes: { source_sha256: sha, schema_version: "2025-26", markdown: null, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }])) },
  };
}

/** Values for a filing with a sane C1 table (2025-26 ids, totals and rows by sex). */
const C1 = { "C.101": "500", "C.102": "500", "C.103": "0", "C.116": "1000", "C.104": "100", "C.105": "100", "C.106": "0", "C.117": "200" };

/**
 * A minimal PostgREST: eq / in / is filters on the columns the builder uses,
 * limit and offset. Records every URL. `respond` can override a request.
 */
function fakePostgrest(tables: Tables, respond?: (url: URL) => Response | null) {
  const urls: URL[] = [];
  const rpcs: { fn: string; body: unknown }[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    urls.push(url);
    const override = respond?.(url);
    if (override) return override;
    const path = url.pathname.replace(/^\/rest\/v1\//, "");
    if (path.startsWith("rpc/")) {
      rpcs.push({ fn: path.slice(4), body: JSON.parse(String(init?.body)) });
      return Response.json(path === "rpc/prune_school_trend_years" ? 0 : 1);
    }
    // #712: unless a test says otherwise, every document holds the file its extraction read.
    const id = url.searchParams.get("id")?.slice(3);
    let rows = [...(tables[path] ?? (path === "cds_documents" ? [{ id, source_sha256: "sha" }] : []))];
    for (const [key, raw] of url.searchParams) {
      if (["select", "order", "limit", "offset"].includes(key)) continue;
      const value = raw;
      if (value.startsWith("eq.")) rows = rows.filter((r) => String(r[key]) === value.slice(3));
      else if (value.startsWith("in.(")) {
        const set = new Set(value.slice(4, -1).split(",").map((v) => v.replace(/^"|"$/g, "")));
        rows = rows.filter((r) => set.has(String(r[key])));
      } else if (value.startsWith("not.in.(")) {
        const set = new Set(value.slice(8, -1).split(","));
        rows = rows.filter((r) => !set.has(String(r[key])));
      } else if (value === "is.null") rows = rows.filter((r) => r[key] == null);
      else if (value === "is.true") rows = rows.filter((r) => r[key] !== false);
    }
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const limit = Number(url.searchParams.get("limit") ?? PAGE);
    // Only the selected columns come back, as from PostgREST.
    const columns = url.searchParams.get("select");
    if (columns && columns !== "*") {
      // A column is a name, or alias:column->key->>key.
      const keys = columns.split(",").map((c) => {
        const [alias, path = alias] = c.split(":");
        return { alias, path: path.split(/->>?/) };
      });
      rows = rows.map((r) =>
        Object.fromEntries(
          keys
            .filter((k) => k.path[0] in r)
            .map((k) => [k.alias, k.path.reduce<unknown>((v, part) => (v as Row | null | undefined)?.[part], r)]),
        ),
      );
    }
    return Response.json(rows.slice(offset, offset + Math.min(limit, PAGE)));
  }) as typeof fetch;
  return { rest: makeRest("https://db.test", "key", { fetchImpl, sleepImpl: noSleep }), urls, rpcs };
}

function school(schoolId: string, overrides: Partial<Tables> = {}): Tables {
  const docs = [manifestRow(schoolId, "2025-26"), manifestRow(schoolId, "2024-25")];
  return {
    institution_slug_crosswalk: [{ school_id: schoolId, alias: schoolId, is_primary: true, ipeds_id: "100001" }],
    cds_manifest: docs,
    cds_artifacts: docs.map((d) => artifact(String(d.document_id), C1)),
    school_browser_rows: [],
    school_facts_unified: [],
    ipeds_facts: [],
    scorecard_summary: [],
    ...overrides,
  };
}

// PRD 050: a school the current Scorecard release dropped gets no Scorecard rows.
describe("retained Scorecard rows", () => {
  const periods = [
    { release_id: "2026-06-10", column_name: "avg_net_price", period_label: "2023–24 school year" },
    { release_id: "2026-06-10", column_name: "earnings_10yr_median", period_label: "students who started in 2010–11" },
    { release_id: "2026-11-02", column_name: "avg_net_price", period_label: "2024–25 school year" },
  ];
  const buildRows = async (stamp: object) => {
    const tables = school("x-college", {
      scorecard_summary: [{ ipeds_id: "100001", scorecard_data_year: "2022-23", avg_net_price: 21_500, earnings_10yr_median: 81_000, ...stamp }],
      scorecard_field_provenance: periods,
    });
    const fake = fakePostgrest(tables);
    const result = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "x-college");
    return result.build.rows.filter((r) => r.source === "scorecard");
  };
  const scorecardRows = async (stamp: object) => (await buildRows(stamp)).map((r) => r.metric_key).sort();

  it("builds none for a retained row", async () => {
    expect(await scorecardRows({ release_id: "2026-03-23", is_current_release: false })).toEqual([]);
  });

  it("builds them for current and pre-load rows", async () => {
    for (const stamp of [{ release_id: "2026-06-10", is_current_release: true }, { release_id: null, is_current_release: false }]) {
      expect(await scorecardRows(stamp)).toEqual(["avg_net_price", "earnings_10yr_median"]);
    }
  });

  it("labels each level with its own period from the row's release", async () => {
    const rows = await buildRows({ release_id: "2026-06-10", is_current_release: true });
    expect(Object.fromEntries(rows.map((r) => [r.metric_key, r.source_year_label]))).toEqual({
      avg_net_price: "Scorecard · 2023–24 school year",
      earnings_10yr_median: "Scorecard · students who started in 2010–11",
    });
  });

  it("fails the school when its release has no recorded period", async () => {
    await expect(buildRows({ release_id: "2026-11-02", is_current_release: true })).rejects.toThrow(
      "no recorded period for earnings_10yr_median",
    );
  });
});

describe("makeRest", () => {
  it("retries rate limiting, timeouts and server errors, and nothing else", () => {
    expect([429, 408, 500, 502, 503].every(retryableStatus)).toBe(true);
    expect([400, 401, 404, 409].some(retryableStatus)).toBe(false);
  });

  it("backs off and retries a 429, then returns the rows", async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchImpl = (async () => {
      calls++;
      return calls === 1 ? new Response("slow down", { status: 429 }) : Response.json([{ ok: 1 }]);
    }) as typeof fetch;
    const rest = makeRest("https://db.test", "key", { fetchImpl, sleepImpl: async (ms) => void sleeps.push(ms) });
    await expect(rest.get("t?select=*")).resolves.toEqual([{ ok: 1 }]);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([2000]);
  });

  it("fails a 404 at once and gives up on a persistent 500 after three tries", async () => {
    let calls = 0;
    const notFound = makeRest("https://db.test", "key", {
      fetchImpl: (async () => (calls++, new Response("no", { status: 404 }))) as typeof fetch,
      sleepImpl: noSleep,
    });
    await expect(notFound.get("t")).rejects.toThrow(/HTTP 404/);
    expect(calls).toBe(1);
    calls = 0;
    const down = makeRest("https://db.test", "key", {
      fetchImpl: (async () => (calls++, new Response("down", { status: 500 }))) as typeof fetch,
      sleepImpl: noSleep,
    });
    await expect(down.get("t")).rejects.toThrow(/HTTP 500/);
    expect(calls).toBe(3);
  });
});

describe("pagination and truncation", () => {
  it("pages the catalog on a unique order and keeps every school across the page boundary", async () => {
    const rows = Array.from({ length: PAGE + 1 }, (_, i) =>
      manifestRow(i < PAGE - 1 ? "aaa-college" : i === PAGE - 1 ? "bbb-college" : "ccc-college", `20${10 + (i % 15)}-${11 + (i % 15)}`, {
        document_id: `doc-${String(i).padStart(5, "0")}`,
      }),
    );
    const { rest, urls } = fakePostgrest({ cds_manifest: rows, institution_slug_crosswalk: [] });
    const ids = await catalogSchoolIds(rest, await loadCrosswalk(rest));
    expect(ids).toEqual(["aaa-college", "bbb-college", "ccc-college"]);
    const catalog = urls.filter((u) => u.pathname.endsWith("/cds_manifest"));
    expect(catalog.map((u) => u.searchParams.get("offset"))).toEqual(["0", String(PAGE)]);
    // Unique tie-breaker: school_id alone ties across a school's filings.
    expect(catalog.every((u) => u.searchParams.get("order") === "school_id,document_id")).toBe(true);
  });

  it("refuses a one-school read that hits the row cap instead of building from a truncated list", async () => {
    const rest: Rest = { get: async () => Array.from({ length: PAGE }, () => ({})) as never, rpc: async () => null as never };
    await expect(getUnpaged(rest, "cds_manifest?school_id=eq.x")).rejects.toThrow(/row cap/);
    const tables = school("x-college", {
      cds_manifest: Array.from({ length: PAGE }, (_, i) => manifestRow("x-college", "2025-26", { document_id: `d${i}` })),
    });
    const fake = fakePostgrest(tables);
    await expect(buildSchool(fake.rest, await loadCrosswalk(fake.rest), "x-college")).rejects.toThrow(/row cap/);
  });

  it("encodes an alias with '&' so it does not split the query string (w&m)", async () => {
    const tables = school("william-and-mary", {
      institution_slug_crosswalk: [
        { school_id: "william-and-mary", alias: "william-and-mary", is_primary: true, ipeds_id: "100001" },
        { school_id: "william-and-mary", alias: "w&m", is_primary: false, ipeds_id: "100001" },
      ],
      cds_manifest: [manifestRow("w&m", "2025-26", { document_id: "doc-wm-2025-26" }), manifestRow("william-and-mary", "2024-25")],
    });
    tables.cds_artifacts = (tables.cds_manifest as Row[]).map((d) => artifact(String(d.document_id), C1));
    const fake = fakePostgrest(tables);
    const result = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "william-and-mary");

    const manifestReads = fake.urls.filter((u) => u.pathname.endsWith("/cds_manifest"));
    expect(manifestReads).toHaveLength(1);
    const [read] = manifestReads;
    expect(read.search).toContain("%26");
    expect(read.search).not.toMatch(/w&m/);
    expect(read.searchParams.get("school_id")).toBe('in.("william-and-mary","w&m")');
    // Unencoded, "m\")" would become its own query key.
    expect([...read.searchParams.keys()].sort()).toEqual(["order", "school_id", "select"]);
    for (const u of fake.urls.filter((x) => x.pathname.endsWith("/school_browser_rows"))) {
      expect(u.searchParams.get("school_id")).toBe('in.("william-and-mary","w&m")');
    }
    // The filing under the alias is read, not dropped.
    expect(fake.urls.some((u) => u.searchParams.get("document_id") === "eq.doc-wm-2025-26")).toBe(true);
    expect(result.school_id).toBe("william-and-mary");
  });

  it("does not select the unused cds_artifacts.schema_version column", async () => {
    const fake = fakePostgrest(school("x-college"));
    await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "x-college");
    const artifactReads = fake.urls.filter((u) => u.pathname.endsWith("/cds_artifacts"));
    expect(artifactReads.length).toBe(4);
    for (const u of artifactReads) expect(u.searchParams.get("select")).toBe("id,producer,producer_version,notes,created_at");
  });
});

describe("an extraction of another source file (#712)", () => {
  it("is skipped, and the projected counts that came from it too", async () => {
    const tables = school("x-college", {
      school_browser_rows: ["2025-26", "2024-25"].map((year) => ({
        document_id: `x-college-${year}`, school_id: "x-college", ipeds_id: "100001", canonical_year: year,
        sub_institutional: null, applied: 1000, admitted: 200, enrolled_first_year: 100, ed_applicants: null, ed_admitted: null,
      })),
      cds_documents: [
        { id: "x-college-2025-26", source_sha256: "newer-file" },
        { id: "x-college-2024-25", source_sha256: "sha" },
      ],
    });
    const fake = fakePostgrest(tables);
    const result = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "x-college");
    const fromStale = result.build.rows.filter((r) => r.source_document_id === "x-college-2025-26");
    const fromMatching = result.build.rows.filter((r) => r.source_document_id === "x-college-2024-25");
    expect(fromStale).toEqual([]);
    expect(fromMatching.length).toBeGreaterThan(0);
    expect(result.extracts_read).toBe(1);
  });
});

describe("readExtract after a file reverts (#712, A, B, A)", () => {
  it("reads the older canonical of the current file, not the newer one of the other", async () => {
    const read = (id: string, sha: string, value: string, created_at: string) => ({
      id, document_id: "d", kind: "canonical", producer: "tier4_docling", producer_version: "1", created_at,
      notes: { source_sha256: sha, values: { "B.101": { value } } },
    });
    const fake = fakePostgrest(school("x-college", {
      cds_documents: [{ id: "d", source_sha256: "a" }],
      cds_artifacts: [read("new-b", "b", "2", "2026-05-01T00:00:00+00:00"), read("old-a", "a", "1", "2026-04-01T00:00:00+00:00")],
    }));
    const extract = await readExtract(fake.rest, "d");
    expect(JSON.stringify(extract)).toContain('"value":"1"');
    expect(JSON.stringify(extract)).not.toContain('"value":"2"');
  });
});

describe("readExtract with many sources tied at one instant (#712)", () => {
  it("reads the whole group: one file is served, a second file past the first page is not", async () => {
    const sources = (n: number) =>
      Array.from({ length: n }, () => ({ document_id: "d", kind: "source", sha256: "a", created_at: "2026-01-01T00:00:00+00:00" }));
    const read = async (rows: Row[]) => {
      const fake = fakePostgrest(school("x-college", {
        cds_documents: [{ id: "d", source_sha256: "a" }],
        cds_artifacts: [{
          id: "c", document_id: "d", kind: "canonical", producer: "tier4_docling", producer_version: "1",
          created_at: "2026-05-01T00:00:00+00:00", notes: { values: { "B.101": { value: "1" } } },
        }, ...rows],
      }));
      return readExtract(fake.rest, "d");
    };
    expect(await read(sources(120))).not.toBe("other_file");
    expect(await read([...sources(120), { ...sources(1)[0], sha256: "b" }])).toBe("other_file");
  });
});

describe("document filtering in fetchSchoolDocuments' order", () => {
  const doc = (schoolId: string, year: string, overrides: Row = {}) => manifestRow(schoolId, year, overrides) as TrendManifestDocument;

  it("drops a withdrawn own filing before the alias merge, so the alias filing serves the year", () => {
    const docs = publicSchoolDocuments(
      "canon",
      [doc("canon", "2024-25", { participation_status: "withdrawn" }), doc("old-slug", "2024-25")],
      "100001",
    );
    expect(docs.map((d) => d.document_id)).toEqual(["old-slug-2024-25"]);
  });

  it("drops a blank-template own filing after the merge, so the year is hidden as on the hub", () => {
    const docs = publicSchoolDocuments(
      "canon",
      [doc("canon", "2024-25", { data_quality_flag: "blank_template" }), doc("old-slug", "2024-25"), doc("canon", "2023-24")],
      "100001",
    );
    expect(docs.map((d) => d.document_id)).toEqual(["canon-2023-24"]);
  });

  it("keeps projected counts only for documents the page serves", () => {
    const served = [doc("canon", "2024-25")];
    const counts = servedBrowserCounts(
      "canon",
      [
        { document_id: "canon-2024-25", school_id: "canon", ipeds_id: "100001", canonical_year: "2024-25", sub_institutional: null, applied: 10, admitted: 5, enrolled_first_year: 2, ed_applicants: null, ed_admitted: null },
        { document_id: "canon-withdrawn", school_id: "canon", ipeds_id: "100001", canonical_year: "2023-24", sub_institutional: null, applied: 99, admitted: 9, enrolled_first_year: 1, ed_applicants: null, ed_admitted: null },
      ],
      served,
      "100001",
    );
    expect([...counts.keys()]).toEqual(["canon-2024-25"]);
  });

  it("lists real years newest first and unknown years last, whatever order the read returns (#651)", () => {
    // PostgREST's canonical_year.desc is text order: "unknown" sorts above "2025-26".
    const docs = publicSchoolDocuments(
      "canon",
      [doc("canon", "unknown"), doc("canon", "2023-24"), doc("canon", "2025-26"), doc("canon", "2024-25")],
      "100001",
    );
    expect(docs.map((d) => d.canonical_year)).toEqual(["2025-26", "2024-25", "2023-24", "unknown"]);
  });

  it("keys served counts newest real year first when null-year rows come back first", () => {
    const served = [doc("canon", "unknown"), doc("canon", "2025-26"), doc("canon", "2024-25")];
    const row = (year: string) => ({
      document_id: `canon-${year}`, school_id: "canon", ipeds_id: "100001", canonical_year: year, sub_institutional: null,
      applied: 10, admitted: 5, enrolled_first_year: 2, ed_applicants: null, ed_admitted: null,
    });
    const counts = servedBrowserCounts("canon", [row("unknown"), row("2024-25"), row("2025-26")], served, "100001");
    expect([...counts.keys()]).toEqual(["canon-2025-26", "canon-2024-25", "canon-unknown"]);
  });
});

describe("runBuild", () => {
  const two = (): Tables => {
    const a = school("a-college");
    const b = school("b-college");
    return Object.fromEntries(Object.keys(a).map((k) => [k, [...a[k], ...b[k]]]));
  };

  it("a dry run never writes", async () => {
    const fake = fakePostgrest(two());
    const report = await runBuild(fake.rest, { schools: null, apply: false, delayMs: 0, limit: null, log: () => {}, warn: () => {} });
    expect(report.failures).toEqual([]);
    expect(report.summary.schools).toBe(2);
    expect(fake.rpcs).toEqual([]);
  });

  it("a clean full-catalog apply replaces each school and then prunes to exactly the built list", async () => {
    const fake = fakePostgrest(two());
    const report = await runBuild(fake.rest, { schools: null, apply: true, delayMs: 0, limit: null, log: () => {}, warn: () => {} });
    expect(fake.rpcs.map((r) => r.fn)).toEqual(["replace_school_trend_years", "replace_school_trend_years", "prune_school_trend_years"]);
    expect(fake.rpcs[2].body).toEqual({ p_keep_school_ids: ["a-college", "b-college"] });
    expect(report.pruned).toBe(0);
  });

  it("skips the prune when any school fails, so a failed read never deletes a school's rows", async () => {
    const warn = vi.fn();
    const fake = fakePostgrest(two(), (url) =>
      url.pathname.endsWith("/school_facts_unified") && url.searchParams.get("school_id") === "eq.b-college"
        ? new Response("bad request", { status: 400 })
        : null,
    );
    const report = await runBuild(fake.rest, { schools: null, apply: true, delayMs: 0, limit: null, log: () => {}, warn });
    expect(report.failures.map((f) => f.school_id)).toEqual(["b-college"]);
    expect(fake.rpcs.map((r) => r.fn)).toEqual(["replace_school_trend_years"]);
    expect(report.pruned).toBeNull();
    expect(warn).toHaveBeenCalledWith("not pruning: 1 school(s) failed");
  });

  it("never prunes a named-school or limited run", async () => {
    for (const options of [{ schools: ["a-college"], limit: null }, { schools: null, limit: 1 }]) {
      const fake = fakePostgrest(two());
      await runBuild(fake.rest, { ...options, apply: true, delayMs: 0, log: () => {}, warn: () => {} });
      expect(fake.rpcs.some((r) => r.fn === "prune_school_trend_years")).toBe(false);
    }
  });

  it("warns on a slug the crosswalk does not know", async () => {
    const warn = vi.fn();
    const fake = fakePostgrest(two());
    const report = await runBuild(fake.rest, { schools: ["earlham"], apply: false, delayMs: 0, limit: null, log: () => {}, warn });
    expect(warn).toHaveBeenCalledWith("warning: earlham is not in institution_slug_crosswalk; check the slug");
    expect(report.summary.rows).toBe(0);
  });
});

describe("daily refresh inputs (ops-page-refresh.yml)", () => {
  const two = (): Tables => {
    const a = school("a-college");
    const b = school("b-college");
    return Object.fromEntries(Object.keys(a).map((k) => [k, [...a[k], ...b[k]]]));
  };
  const file = (text: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "trend-schools-")), "schools.txt");
    writeFileSync(path, text);
    return path;
  };

  it("schools: [] builds nothing, reads nothing, writes nothing and never prunes", async () => {
    for (const apply of [false, true]) {
      const fake = fakePostgrest(two());
      const report = await runBuild(fake.rest, { schools: [], apply, delayMs: 0, limit: null, log: () => {}, warn: () => {} });
      expect(report.summary.schools).toBe(0);
      expect(report.full_catalog).toBe(false);
      expect(report.pruned).toBeNull();
      expect(fake.urls).toEqual([]);
      expect(fake.rpcs).toEqual([]);
    }
  });

  it("quiet: no line names a school, the report still does", async () => {
    const lines: string[] = [];
    const fake = fakePostgrest(two(), (url) =>
      url.pathname.endsWith("/school_facts_unified") && url.searchParams.get("school_id") === "eq.b-college"
        ? new Response("bad request for b-college", { status: 400 })
        : null,
    );
    const report = await runBuild(fake.rest, {
      schools: ["a-college", "b-college", "earlham"],
      apply: true,
      quiet: true,
      delayMs: 0,
      limit: null,
      log: (l) => lines.push(l),
      warn: (l) => lines.push(l),
    });
    const printed = lines.join("\n");
    for (const id of ["a-college", "b-college", "earlham"]) expect(printed).not.toContain(id);
    expect(printed).toContain("APPLY: 3 school(s)");
    expect(printed).toContain("1 not in institution_slug_crosswalk");
    expect(printed).toMatch(/FAILED HTTP 400 https:\/\/db\.test\/rest\/v1\/school_facts_unified$/m);
    expect(report.schools.map((r) => r.school_id)).toEqual(["a-college", "earlham"]);
    expect(report.failures.map((f) => f.school_id)).toEqual(["b-college"]);

    // Without quiet, the per-school lines are back.
    const loud: string[] = [];
    await runBuild(fakePostgrest(two()).rest, { schools: ["a-college"], apply: false, delayMs: 0, limit: null, log: (l) => loud.push(l), warn: () => {} });
    expect(loud.join("\n")).toContain("[1/1] a-college:");
  });

  it("parses newline- or comma-separated school lists; empty text is []", () => {
    expect(parseSchoolList("yale\n mit ,brown\n\n")).toEqual(["yale", "mit", "brown"]);
    expect(parseSchoolList("")).toEqual([]);
    expect(parseSchoolList("\n \n")).toEqual([]);
  });

  it("--schools-file: a populated file is the list, an empty file is [] (never the full catalog)", () => {
    expect(readSchoolsFile(file("b-college\na-college\n"))).toEqual(["b-college", "a-college"]);
    expect(parseBuildOptions(["--schools-file", file("b-college\na-college\n"), "--quiet"])).toMatchObject({
      schools: ["b-college", "a-college"],
      quiet: true,
    });
    expect(parseBuildOptions(["--schools-file", file("")]).schools).toEqual([]);
    expect(parseBuildOptions([]).schools).toBeNull();
    expect(parseBuildOptions(["--schools", ""]).schools).toEqual([]);
    expect(() => parseBuildOptions(["--schools", "a", "--schools-file", file("b")])).toThrow(/exclusive/);
  });

  it("redactError keeps ids out of a public log line", () => {
    const http = new Error('HTTP 500 https://db.test/rest/v1/cds_manifest?school_id=in.(%22yale%22): {"message":"Key (school_id)=(yale)"}');
    expect(redactError(http)).toBe("HTTP 500 https://db.test/rest/v1/cds_manifest");
    expect(redactError(new Error("rows from x?school_id=eq.yale cut"))).toBe("Error: rows from x?… cut");
    expect(redactError(new Error("read x?updated_at=gt.2026-12-05T11:35:00Z&school_id=eq.yale failed"))).toBe("Error: read x?… failed");
  });
});

describe("same-fall IPEDS and hand holds (#708)", () => {
  /** A filing whose printed C1 totals are these, with no projected browser row. */
  const filing = (applied: number, admitted: number, enrolled: number) => ({
    "C.116": String(applied),
    "C.117": String(admitted),
    "C.118": String(enrolled),
  });
  const fall = (year: number, applied: number, admitted: number, enrolled: number) =>
    (
      [
        ["applicants_total", applied],
        ["admissions_total", admitted],
        ["enrolled_total", enrolled],
      ] as const
    ).map(([field_key, value_numeric]) => ({
      ipeds_id: "100001", field_key, data_year: year, collection_year: `${year}-${(year + 1) % 100}`,
      value_numeric, release_type: "final", quality_flag: "reported", public_visible: true, created_at: "2026-01-01",
    }));
  /** The hub's current federal facts: the latest fall only, as school_facts_unified holds them. */
  const latest = [
    { school_id: "iu", field_key: "applicants_total", value_numeric: 67658, value_label: null, data_year: 2024 },
    { school_id: "iu", field_key: "admissions_total", value_numeric: 52918, value_label: null, data_year: 2024 },
  ];
  const tables = (values: Record<string, string>, ipeds: Row[], year = "2019-20"): Tables => {
    const doc = manifestRow("iu", year);
    return school("iu", {
      cds_manifest: [doc],
      cds_artifacts: [artifact(String(doc.document_id), values, "sha-1")],
      school_facts_unified: latest,
      ipeds_facts: ipeds,
    });
  };
  const check = (metric: Verification["metric"], stored: number, file: number, overrides: Partial<Verification> = {}): Verification => ({
    school_id: "iu", document_id: "iu-2019-20", source_sha256: "sha-1", extraction_version: "tier4_docling-1",
    metric, year_start: 2019, stored_value: stored, file_value: file,
    verdict: stored === file ? "file_matches_stored" : "stored_wrong", date: "2026-12-12", issue: 708, ...overrides,
  });
  const withSha = (t: Tables): Tables => ({ ...t, cds_documents: [{ id: "iu-2019-20", source_sha256: "sha-1" }] });
  const build = async (t: Tables, verifications: Verification[] = []) => {
    const fake = fakePostgrest(withSha(t));
    return (await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "iu", { verifications })).build;
  };
  const C1_KEYS = ["applicants", "admitted", "enrolled", "admit_rate", "enrolled_share"];
  type Shown = { metric_key: string; gate_status: string; gate_reason: string; value_numeric: number | null };
  const byMetric = (rows: Shown[]) =>
    Object.fromEntries(rows.filter((r) => C1_KEYS.includes(r.metric_key)).map((r) => [r.metric_key, [r.gate_status, r.gate_reason]]));
  const all = (status: string, reason: string) => Object.fromEntries(C1_KEYS.map((k) => [k, [status, reason]]));
  const passed = (reason: string) => ["passed", reason];
  const held = (reason: string) => ["suppressed", reason];

  it("holds an old year that disagrees with IPEDS for that fall (Indiana fall 2019)", async () => {
    const result = await build(tables(filing(15050, 12150, 4295), fall(2019, 42902, 33425, 8291)));
    expect(byMetric(result.rows)).toEqual(all("suppressed", "ipeds_mismatch_unverified"));
  });

  it("keeps an old year that agrees with IPEDS for that fall", async () => {
    const result = await build(tables(filing(42902, 33425, 8291), fall(2019, 42902, 33425, 8291)));
    expect(byMetric(result.rows)).toEqual(all("passed", "ipeds_accept_resolver"));
  });

  it("checks a year whose two readers agree with each other but not with IPEDS", async () => {
    const t = tables(filing(15050, 12150, 4295), fall(2019, 42902, 33425, 8291));
    t.school_browser_rows = [
      { document_id: "iu-2019-20", school_id: "iu", ipeds_id: "100001", canonical_year: "2019-20", sub_institutional: null,
        applied: 15050, admitted: 12150, enrolled_first_year: 4295, ed_applicants: null, ed_admitted: null },
    ];
    expect((await build(t)).years[0].c1Reason).toBe("ipeds_mismatch_unverified");
  });

  it("holds only enrolled and its share when enrolled alone is over 10% off", async () => {
    const result = await build(tables(filing(42902, 33425, 4295), fall(2019, 42902, 33425, 8291)));
    expect(byMetric(result.rows)).toEqual({
      ...all("passed", "ipeds_accept_resolver"),
      enrolled: held("ipeds_mismatch_unverified"),
      enrolled_share: held("ipeds_mismatch_unverified"),
    });
  });

  // The school's own file differs from IPEDS: the CDS is the authority once someone has read it.
  const differs = () => tables(filing(15050, 12150, 4295), fall(2019, 42902, 33425, 8291));
  const matching = [check("applicants", 15050, 15050), check("admitted", 12150, 12150), check("enrolled", 4295, 4295)];

  it("releases a value the source file prints, even where IPEDS differs", async () => {
    const result = await build(differs(), matching);
    expect(byMetric(result.rows)).toEqual(all("passed", "verified_against_source"));
    expect(result.rows.find((r) => r.metric_key === "applicants")?.value_numeric).toBe(15050);
    expect(result.staleVerifications).toEqual([]);
  });

  it.each([
    ["source file", { source_sha256: "sha-0" }, "source file changed"],
    ["extraction version", { extraction_version: "tier4_docling-0" }, "extraction version changed to tier4_docling-1"],
    ["value", { stored_value: 15000, file_value: 15000 }, "value changed to 15050"],
    ["document", { document_id: "iu-old" }, "document not used for its year"],
  ])("ignores and lists a check once the %s has changed", async (_what, change, why) => {
    const result = await build(differs(), [check("applicants", 15050, 15050, change)]);
    expect(byMetric(result.rows)).toEqual(all("suppressed", "ipeds_mismatch_unverified"));
    expect(result.staleVerifications?.map((v) => v.why)).toEqual([why]);
  });

  it("holds an incomplete enrollment and yield without inventing a file value", async () => {
    const record = { ...check("enrolled", 8291, 8291), verdict: "stored_wrong",
      file_value: null, file_value_basis: "incomplete_enrollment" };
    for (const invalid of [{ metric: "admitted" }, { file_value: 0 }, { verdict: "file_matches_stored" }]) {
      expect(() => parseVerifications(JSON.stringify({ ...record, ...invalid }))).toThrow();
    }
    for (const stored_value of [8291, 8292]) {
      const checks = parseVerifications(JSON.stringify({ ...record, stored_value }));
      const result = await build(tables(filing(42902, 33425, 8291), fall(2019, 42902, 33425, 8291)), checks);
      expect(byMetric(result.rows)).toEqual({
        ...all("passed", "ipeds_accept_resolver"),
        enrolled: held("held_source_check"),
        enrolled_share: held("held_source_check"),
      });
    }
  });

  it.each(["stored_wrong", "wrong_document"] as const)("holds a %s value through a rebuild, whatever IPEDS says", async (verdict) => {
    const t = withSha(tables(filing(42902, 33425, 8291), fall(2019, 42902, 33425, 8291)));
    for (let rebuild = 0; rebuild < 2; rebuild++) {
      const fake = fakePostgrest(t);
      await runBuild(fake.rest, {
        schools: ["iu"], apply: true, delayMs: 0, limit: null, log: () => {}, warn: () => {},
        verifications: [check("enrolled", 8291, 1, { verdict })],
      });
      const rows = (fake.rpcs[0].body as { p_rows: Shown[] }).p_rows;
      expect(byMetric(rows)).toEqual({
        ...all("passed", "ipeds_accept_resolver"),
        enrolled: held("held_source_check"),
        enrolled_share: held("held_source_check"),
      });
      expect(rows.filter((r) => r.gate_status === "suppressed").every((r) => r.value_numeric === null)).toBe(true);
    }
  });

  it.each([
    ["applicants", 42902, ["applicants", "admit_rate"]],
    ["admitted", 33425, ["admitted", "admit_rate", "enrolled_share"]],
  ] as const)("holding %s suppresses exactly its own rates", async (metric, value, gone) => {
    const result = await build(tables(filing(42902, 33425, 8291), fall(2019, 42902, 33425, 8291)), [check(metric, value, 1)]);
    expect(result.rows.filter((r) => r.gate_status === "suppressed").map((r) => r.metric_key).sort()).toEqual([...gone].sort());
  });

  it("shows a verified count beside an unverified one, but no rate from the pair", async () => {
    const result = await build(differs(), [matching[0]]);
    expect(byMetric(result.rows)).toEqual({
      ...all("suppressed", "ipeds_mismatch_unverified"),
      applicants: passed("verified_against_source"),
    });
  });

  it("applies the checked-in records by default", async () => {
    const records = loadVerifications().filter((v) => v.school_id === "indiana-bloomington" && v.year_start === 2019);
    expect(records.map((v) => v.verdict)).toEqual(["stored_wrong", "stored_wrong", "stored_wrong"]);
    const stored = Object.fromEntries(records.map((v) => [v.metric, v.stored_value]));
    const doc = manifestRow("indiana-bloomington", "2019-20", { document_id: records[0].document_id });
    const art = artifact(records[0].document_id, filing(stored.applicants, stored.admitted, stored.enrolled), records[0].source_sha256);
    const [producer, producerVersion] = records[0].extraction_version.split(/-(?=[^-]*$)/);
    const fake = fakePostgrest(school("indiana-bloomington", {
      cds_manifest: [doc],
      cds_artifacts: [{ ...art, producer, producer_version: producerVersion }],
      cds_documents: [{ id: records[0].document_id, source_sha256: records[0].source_sha256 }],
    }));
    await runBuild(fake.rest, { schools: ["indiana-bloomington"], apply: true, delayMs: 0, limit: null, log: () => {}, warn: () => {} });
    expect(byMetric((fake.rpcs[0].body as { p_rows: Shown[] }).p_rows)).toEqual(all("suppressed", "held_source_check"));
  });

  // The checked-in records for one school and fall, against a fake database
  // whose extract reads what was stored.
  async function fromRecords(
    schoolId: string,
    year: string,
    { extract, projected, ipeds, version }: { extract?: number[]; projected?: (number | null)[]; ipeds?: number[]; version?: string } = {},
  ) {
    const records = loadVerifications().filter((v) => v.school_id === schoolId && v.year_start === Number(year.slice(0, 4)));
    const stored = Object.fromEntries(records.map((v) => [v.metric, v.stored_value]));
    const id = records[0].document_id;
    const [producer, producerVersion] = records[0].extraction_version.split(/-(?=[^-]*$)/);
    const [applied, admitted, enrolled] = extract ?? [stored.applicants, stored.admitted, stored.enrolled ?? 100];
    const t = school(schoolId, {
      cds_manifest: [manifestRow(schoolId, year, { document_id: id })],
      cds_artifacts: [{ ...artifact(id, filing(applied, admitted, enrolled), records[0].source_sha256), producer, producer_version: version ?? producerVersion }],
      cds_documents: [{ id, source_sha256: records[0].source_sha256 }],
    });
    t.ipeds_facts = ipeds ? fall(Number(year.slice(0, 4)), ipeds[0], ipeds[1], ipeds[2]) : [];
    if (projected) {
      t.school_browser_rows = [
        { document_id: id, school_id: schoolId, ipeds_id: "100001", canonical_year: year, sub_institutional: null,
          applied: projected[0], admitted: projected[1], enrolled_first_year: projected[2], ed_applicants: null, ed_admitted: null },
      ];
    }
    const fake = fakePostgrest(t);
    const { build } = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), schoolId, {});
    const rows = build.rows.filter((r) => C1_KEYS.includes(r.metric_key));
    return {
      shown: byMetric(rows),
      values: Object.fromEntries(rows.map((r) => [r.metric_key, r.value_numeric])),
      stale: build.staleVerifications,
    };
  }

  it.each([
    ["before", [9371, 9371, 3554]],
    ["after", [null, null, null]],
  ])("holds Weber State 2025, never serving the printed totals, %s the projection is held", async (_when, projected) => {
    const result = await fromRecords("weber-state-university", "2025-26", { extract: [9371, 9371, 3554], projected });
    expect(result.shown).toEqual(all("suppressed", "held_source_check"));
    expect(Object.values(result.values).every((value) => value == null)).toBe(true);
    expect(result.stale).toEqual([]);
  });

  it("holds Saint Mary's 2024 applicants and the rate over them, keeping the verified counts", async () => {
    const result = await fromRecords("saint-marys-college-of-california", "2024-25", { ipeds: [5175, 4478, 424] });
    expect(result.values).toMatchObject({ applicants: null, admitted: 3816, admit_rate: null });
    expect(result.shown.applicants).toEqual(held("held_source_check"));
    expect(result.shown.admitted).toEqual(passed("verified_against_source"));
    expect(result.shown.admit_rate).toEqual(held("held_source_check"));
  });

  it.each([
    ["extraction version", { version: "9.9.9" }],
    ["value", { extract: [9400, 9400, 3560] }],
    ["value, with the old projection still in place", { extract: [9400, 9400, 3560], projected: [9371, 9371, 3554] }],
  ])("keeps the hold once the %s has changed", async (_what, change) => {
    const result = await fromRecords("weber-state-university", "2025-26", change);
    expect(result.shown).toEqual(all("suppressed", "held_source_check"));
    expect(result.stale).toHaveLength(3);
  });

  it("judges freshness on the extract, not on a projection that is already held", async () => {
    const result = await fromRecords("kentucky-state-university", "2024-25", { extract: [1419, 1365, 355], projected: [null, null, 355] });
    expect(result.shown.applicants).toEqual(held("held_source_check"));
    expect(result.stale?.filter((check) => check.year_start === 2024)).toEqual([]);
  });

  it("keeps a count held when the file only gives a sum of detail rows (Kentucky State 2024)", async () => {
    const result = await fromRecords("kentucky-state-university", "2024-25", { extract: [1419, 1365, 355] });
    expect(result.shown.applicants).toEqual(held("held_source_check"));
    expect(result.shown.admitted).toEqual(held("held_source_check"));
    expect(result.shown.admit_rate).toEqual(held("held_source_check"));
    expect(result.values.applicants).toBeNull();
  });

  it("holds Fairleigh Dickinson's two-campus total whatever IPEDS says", async () => {
    for (const campus of ["florham", "metropolitan"]) {
      const result = await fromRecords(`fairleigh-dickinson-university-${campus}-campus`, "2024-25", { ipeds: [11478, 10665, 1188] });
      expect(result.shown).toEqual(all("suppressed", "held_source_check"));
    }
  });

  // #712 with #708: after the file changes, the old extraction is not read, so
  // a rebuild cannot write its figures back for a checked document.
  it("publishes no C1 figure for a checked document whose extraction read another file", async () => {
    const t = tables(filing(42902, 33425, 8291), fall(2019, 42902, 33425, 8291));
    t.cds_documents = [{ id: "iu-2019-20", source_sha256: "sha-2" }];
    for (const verdict of ["stored_wrong", "file_matches_stored"] as const) {
      const fake = fakePostgrest(t);
      const { build: result } = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "iu", {
        verifications: [check("enrolled", 8291, verdict === "stored_wrong" ? 1 : 8291, { verdict })],
      });
      const c1 = result.rows.filter((r) => r.source === "cds" && C1_KEYS.includes(r.metric_key));
      expect(c1.filter((r) => r.value_numeric !== null || r.gate_status === "passed")).toEqual([]);
    }
  });

  it("the checked-in file parses, and a malformed line stops the build", () => {
    expect(loadVerifications().filter((v) => v.verdict === "stored_wrong")).toHaveLength(21);
    expect(() => parseVerifications(JSON.stringify(check("applicants", 1, 2)))).toThrow(/file_value_basis/);
    expect(() => parseVerifications("- nope")).toThrow(/line 1: not JSON/);
    expect(() => parseVerifications(JSON.stringify({ ...check("applicants", 1, 2), verdict: "file_matches_stored" }))).toThrow(/file_value/);
    expect(() => parseVerifications(JSON.stringify({ ...check("applicants", 1, 1), metric: "admit_rate" }))).toThrow(/metric/);
  });
});

// Vitest compiles TypeScript itself; the daily workflow runs plain Node, whose
// type stripping rejects syntax Vitest accepts.
describe("the CLI under plain Node", () => {
  it("loads", () => {
    const root = join(__dirname, "../..");
    const out = execFileSync(
      process.execPath,
      ["--import", "./tools/trends/register-ts.mjs", "tools/trends/build_school_trend_years.ts", "--help"],
      { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    expect(out).toContain("Usage:");
  });
});
