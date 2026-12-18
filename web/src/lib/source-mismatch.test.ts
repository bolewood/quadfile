// #712: a mismatched canonical with a fully populated projection exposes
// nothing through any reader the site, the API or MCP uses.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Transform the full reviewed collection outside the timed reader assertions.
import "../data/cds-history.json";

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let reads: string[] = [];

function client() {
  return {
    rpc: async () => ({ data: null, error: null }),
    from(table: string) {
      reads.push(table);
      const filters: ((r: Row) => boolean)[] = [];
      const orders: [string, boolean][] = [];
      let limit: number | undefined;
      const rows = () =>
        (tables[table] ?? [])
          .filter((r) => filters.every((f) => f(r)))
          .sort((a, b) => {
            for (const [k, ascending] of orders) {
              const d = String(a[k]).localeCompare(String(b[k]));
              if (d !== 0) return ascending ? d : -d;
            }
            return 0;
          })
          .slice(0, limit);
      const chain: Record<string, unknown> = {
        eq: (k: string, v: unknown) => (filters.push((r) => !(k in r) || r[k] === v), chain),
        is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), chain),
        in: (k: string, v: unknown[]) => (filters.push((r) => !(k in r) || v.includes(r[k])), chain),
        gte: (k: string, v: number) => (filters.push((r) => !(k in r) || Number(r[k]) >= v), chain),
        lte: (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), chain),
        order: (k: string, o?: { ascending?: boolean }) => (orders.push([k, o?.ascending !== false]), chain),
        limit: (n: number) => ((limit = n), chain),
        range: async (from: number, to: number) => ({ data: rows().slice(from, to + 1), error: null }),
        maybeSingle: async () => ({ data: rows()[0] ?? null, error: null }),
        then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve),
      };
      for (const method of ["select", "neq", "not", "or", "abortSignal"]) chain[method] = () => chain;
      return chain;
    },
  };
}

const canonical = (id: string, read: string, created_at = "2026-05-01T00:00:00+00:00"): Row => ({
  id: `c-${id}-${read}`, document_id: id, kind: "canonical", producer: "tier4_docling", producer_version: "1",
  created_at, notes: { source_sha256: read, values: { "B.101": { value: read } } },
});

/** One school with a current 2024-25 filing and, newer, one whose extraction read a replaced file. */
function world() {
  const perDocument = (row: (id: string, year: number) => Row) => [row("bad", 2025), row("good", 2024)];
  const base = (id: string, year: number): Row => ({
    document_id: id, school_id: "s", school_name: "S College", sub_institutional: null,
    canonical_year: `${year}-${String(year + 1).slice(2)}`, year_start: year,
  });
  return {
    cds_documents: [{ id: "bad", source_sha256: "new" }, { id: "good", source_sha256: "new" }],
    cds_artifacts: [canonical("bad", "old"), canonical("good", "new")],
    school_browser_rows: perDocument((id, year) => ({ ...base(id, year), applied: year, admitted: 10, acceptance_rate: 0.5 })),
    cds_fields: perDocument((id, year) => ({ ...base(id, year), field_id: "C.1201", value_num: id === "bad" ? 2.2 : 3.3 })),
    school_merit_profile: [{ ...base("bad", 2025), cds_merit_field_count: 3 }],
    school_trend_years: perDocument((id, year) => ({
      school_id: "s", metric_key: "admit_rate", year_start: year, value_numeric: 0.5, source: "cds",
      source_document_id: id, gate_status: "passed",
    })),
  };
}

describe("a mismatched canonical with a populated projection", () => {
  beforeEach(() => {
    vi.resetModules();
    tables = world();
    reads = [];
    const cached = new Map<string, unknown>();
    vi.doMock("next/cache", () => ({
      unstable_cache: (fn: () => unknown, keys: string[]) => () => {
        const key = JSON.stringify(keys);
        if (!cached.has(key)) cached.set(key, fn());
        return cached.get(key);
      },
      revalidateTag: () => {},
    }));
    vi.doMock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: (fn: unknown) => fn }));
    vi.doMock("./supabase", () => ({ supabase: client(), STORAGE_BASE_URL: "https://example.test/storage" }));
    vi.doMock("./supabase-friendly-api", () => ({ friendlyApiSupabase: client() }));
  });
  afterEach(() => {
    vi.doUnmock("./supabase");
    vi.doUnmock("./supabase-friendly-api");
  });

  const ids = (rows: { documentId?: string | null; document_id?: string | null }[]) => rows.map((r) => r.documentId ?? r.document_id);

  it("is left out of year facts, the hub row, strategy, GPA, merit and trends", async () => {
    const q = await import("./queries");
    expect(ids(await q.fetchSchoolYearFacts("s"))).toEqual(["good"]);
    expect((await q.fetchBrowserRowBySchoolId("s"))?.documentId).toBe("good");
    expect((await q.fetchAdmissionStrategyBySchoolId("s"))?.documentId).toBe("good");
    expect(await q.fetchAdmissionStrategyByDocumentId("bad", "s")).toBeNull();
    expect((await q.fetchAvgGpaBySchoolId("s")).avgHsGpa).toBe(3.3);
    expect(await q.fetchMeritProfileBySchoolId("s")).toBeNull();
    expect((await q.fetchSchoolTrendYears("s")).map((r) => r.source_document_id)).toEqual(["good"]);
  });

  it("judges a school's documents once, whatever number of readers ask", async () => {
    const q = await import("./queries");
    await q.fetchSchoolYearFacts("s");
    await q.fetchAvgGpaBySchoolId("s");
    await q.fetchSchoolTrendYears("s");
    await q.fetchMeritProfileBySchoolId("s");
    await q.fetchAdmissionStrategyByDocumentId("bad", "s");
    expect(reads.filter((t) => t === "cds_artifacts")).toHaveLength(1);
  });

  it("judges a row of a document the school's list does not hold (an alias merge)", async () => {
    tables.cds_documents = [{ id: "bad", source_sha256: "new", school_id: "old-slug" }, { id: "good", source_sha256: "new", school_id: "s" }];
    const q = await import("./queries");
    expect((await q.fetchSchoolTrendYears("s")).map((r) => r.source_document_id)).toEqual(["good"]);
  });

  it("reads canonicals and sources once per batch, not once per document", async () => {
    for (const row of tables.cds_artifacts) delete (row.notes as Row).source_sha256;
    tables.cds_artifacts.push(
      { id: "s1", document_id: "bad", kind: "source", sha256: "old", created_at: "2026-01-01T00:00:00+00:00" },
      { id: "s2", document_id: "good", kind: "source", sha256: "new", created_at: "2026-01-01T00:00:00+00:00" },
    );
    const { mismatchedDocumentIds } = await import("./source-mismatch");
    expect([...(await mismatchedDocumentIds(client(), ["bad", "good"]))]).toEqual(["bad"]);
    expect(reads.filter((t) => t === "cds_artifacts")).toHaveLength(2);
    expect(reads.filter((t) => t === "cds_documents")).toHaveLength(1);
  });

  it("is left out of the acceptance history and the year page's figures", async () => {
    const doc = (id: string, year: number) => ({
      document_id: id, school_id: "s", school_name: "S College", canonical_year: `${year}-${String(year + 1).slice(2)}`,
      extraction_status: "extracted", sub_institutional: null,
    });
    tables.cds_manifest = [doc("bad", 2025), doc("good", 2024)];
    const data = await import("./acceptance-history-data");
    const q = await import("./queries");
    const { factsForYear } = await import("./school-summary");
    const { history } = await data.fetchAcceptanceHistory("s");
    expect(history.years.map((y) => [y.documentId, y.applied])).toEqual([["good", 2024]]);
    // The other filing is listed as left out, with no figure.
    expect(history.excluded).toEqual([{ year: "2025-26", documentId: "bad", reason: "no extract" }]);
    const { current } = factsForYear(await q.fetchSchoolYearFacts("s"), "2025-26");
    expect(current).toBeNull();
    expect(await data.gatedYearFacts(current, tables.cds_manifest as never, { schoolId: "s", ipedsId: null, federalFacts: [] })).toBeNull();
  });

  it("builds the history without the school-wide check, which the sitemap cannot afford", async () => {
    tables.cds_manifest = [{
      document_id: "good", school_id: "s", school_name: "S College", canonical_year: "2024-25",
      extraction_status: "extracted", sub_institutional: null,
    }];
    await (await import("./acceptance-history-data")).fetchAcceptanceHistory("s");
    // Only the one filing's own canonical and fallback reads: none across all the school's documents.
    expect(reads.filter((t) => t === "cds_artifacts")).toHaveLength(2);
  });

  it("is left out of the compare reads behind the API and MCP", async () => {
    const batch = await import("./compare/batch");
    const browser = await batch.fetchBrowserFactsRows(["s"]);
    expect([...browser.rows.values()].map((r) => r.document_id)).toEqual(["good"]);
    expect((await batch.fetchMeritFactsRows(["s"])).rows.size).toBe(0);
  });

  it("exposes nothing when it is the only filing", async () => {
    tables.school_browser_rows = tables.school_browser_rows.slice(0, 1);
    tables.cds_fields = tables.cds_fields.slice(0, 1);
    tables.school_trend_years = tables.school_trend_years.slice(0, 1);
    const q = await import("./queries");
    expect(await q.fetchSchoolYearFacts("s")).toEqual([]);
    expect(await q.fetchBrowserRowBySchoolId("s")).toBeNull();
    expect(await q.fetchAvgGpaBySchoolId("s")).toEqual({ avgHsGpa: null, hsGpaSubmitRate: null });
    expect(await q.fetchSchoolTrendYears("s")).toEqual([]);
    expect((await (await import("./compare/batch")).fetchBrowserFactsRows(["s"])).rows.size).toBe(0);
  });

  it("serves the older canonical again when the file reverts (A, B, A)", async () => {
    tables.cds_artifacts = [canonical("bad", "new", "2026-01-01T00:00:00+00:00"), canonical("bad", "old")];
    const q = await import("./queries");
    expect((await q.fetchExtract("bad", "s")).mergedValues["B.101"]).toEqual({ value: "new" });
    expect(ids(await q.fetchSchoolYearFacts("s"))).toEqual(["bad", "good"]);
  });
  it("does not blank a file named by more than 50 sources tied at one instant", async () => {
    const tied = (id: string, sha: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `s-${id}-${String(i).padStart(3, "0")}`, document_id: id, kind: "source", sha256: sha,
        created_at: "2026-01-01T00:00:00+00:00",
      }));
    for (const row of tables.cds_artifacts) delete (row.notes as Row).source_sha256;
    tables.cds_artifacts.push(...tied("bad", "new", 120), ...tied("good", "new", 120));
    const mismatch = await import("./source-mismatch");
    expect((await mismatch.sourcesAtOrBefore(client(), "good", "2026-05-01T00:00:00+00:00")).length).toBeGreaterThan(100);
    expect([...(await mismatch.mismatchedDocumentIds(client(), ["bad", "good"]))]).toEqual([]);
    expect((await (await import("./queries")).fetchExtract("good", "s")).sourceMismatch).toBeFalsy();
    // One other file anywhere in the tied group, past the first page, is still ambiguous.
    // ("bad" for the single-file read: fetchExtract is cached per document.)
    tables.cds_artifacts.push(...tied("bad", "other", 1).map((r) => ({ ...r, id: "s-bad-000a" })));
    expect([...(await mismatch.mismatchedDocumentIds(client(), ["bad"]))]).toEqual(["bad"]);
    expect((await (await import("./queries")).fetchExtract("bad", "s")).sourceMismatch).toBe(true);
  });

  // Known limitation (#720, Codex round 2 M1). A stored row does not record which file it was made from, so a
  // row written from another file before the source-change trigger existed is served while any older
  // extraction of the current file exists. The rollout re-projects those documents, which closes it.
  it.fails("known limitation: an older matching canonical authorizes a stored row made from another file", async () => {
    tables.cds_artifacts.push(canonical("bad", "new", "2026-01-01T00:00:00+00:00"));
    const q = await import("./queries");
    expect(ids(await q.fetchSchoolYearFacts("s"))).not.toContain("bad");
  });

  it.fails("known limitation: history borrows that row's counts when the matching canonical has no C1", async () => {
    tables.cds_artifacts.push(canonical("bad", "new", "2026-01-01T00:00:00+00:00"));
    tables.cds_manifest = [{
      document_id: "bad", school_id: "s", school_name: "S College", canonical_year: "2025-26",
      extraction_status: "extracted", sub_institutional: null,
    }];
    const { history } = await (await import("./acceptance-history-data")).fetchAcceptanceHistory("s");
    expect(history.years.map((y) => [y.documentId, y.applied])).not.toContainEqual(["bad", 2025]);
  });

});
