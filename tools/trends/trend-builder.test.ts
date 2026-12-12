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
import type { TrendManifestDocument } from "../../web/src/lib/trend-gates.ts";
import { parseOptions as parseBuildOptions } from "./build_school_trend_years.ts";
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

function artifact(documentId: string, values: Record<string, string>): Row {
  return {
    id: `art-${documentId}`,
    document_id: documentId,
    kind: "canonical",
    producer: "tier4_docling",
    producer_version: "1",
    created_at: "2026-01-01T00:00:00Z",
    notes: { source_sha256: "sha", schema_version: "2025-26", markdown: null, values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { value: v }])) },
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
  const scorecardRows = async (stamp: object) => {
    const tables = school("x-college", {
      scorecard_summary: [{ ipeds_id: "100001", scorecard_data_year: "2022-23", avg_net_price: 21_500, earnings_10yr_median: 81_000, ...stamp }],
    });
    const fake = fakePostgrest(tables);
    const result = await buildSchool(fake.rest, await loadCrosswalk(fake.rest), "x-college");
    return result.build.rows.filter((r) => r.source === "scorecard").map((r) => r.metric_key).sort();
  };

  it("builds none for a retained row", async () => {
    expect(await scorecardRows({ release_id: "2026-03-23", is_current_release: false })).toEqual([]);
  });

  it("builds them for current and pre-load rows", async () => {
    for (const stamp of [{ release_id: "2026-06-10", is_current_release: true }, { release_id: null, is_current_release: false }]) {
      expect(await scorecardRows(stamp)).toEqual(["avg_net_price", "earnings_10yr_median"]);
    }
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
