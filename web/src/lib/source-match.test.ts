// #712: an extraction of a different source file is never served.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractionMatchesSource, type SourceRow } from "./source-match";
import cases from "../../../tools/browser_backend/fixtures/source_match_cases.json";

const NOW = "sha-now";

/** What a reader's source query returns: rows at or before, newest first. */
const atOrBefore = (sources: SourceRow[]) => async (createdAt: string) => {
  const micro = (t: string) => t.replace(/(:\d\d)(\.\d+)?(?=[+Z])/, (_, s, f = ".") => s + (f + "000000").slice(0, 7));
  return sources.filter((r) => micro(r.created_at) <= micro(createdAt)).sort((a, b) => micro(b.created_at).localeCompare(micro(a.created_at)));
};

describe("extractionMatchesSource: the cases the Python and SQL copies run too", () => {
  for (const c of cases.cases) {
    it(c.name, async () => {
      const sources = c.sources as SourceRow[];
      expect(await extractionMatchesSource(c.canonical, c.document_sha, atOrBefore(sources))).toBe(c.matches);
      expect(await extractionMatchesSource(c.canonical, c.document_sha, atOrBefore([...sources].reverse()))).toBe(c.matches);
    });
  }
});

describe("fetchExtract", () => {
  let tables: Record<string, Record<string, unknown>[]>;
  const source = (sha256: string, created_at: string) => ({ document_id: "d1", kind: "source", sha256, created_at });
  const canonical = (notes: Record<string, unknown>, created_at = "2026-05-01T00:00:00+00:00") => ({
    id: "c1", document_id: "d1", kind: "canonical", producer: "tier4_docling", producer_version: "1", created_at,
    notes: { values: { "B.101": { value: "7" } }, ...notes },
  });

  beforeEach(() => {
    vi.resetModules();
    vi.doMock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
    vi.doMock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: (fn: unknown) => fn }));
    vi.doMock("./supabase", () => ({
      supabase: {
        from(table: string) {
          const filters: ((r: Record<string, unknown>) => boolean)[] = [];
          let newestFirst = false;
          const rows = () => {
            const out = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
            return newestFirst ? out.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))) : out;
          };
          const chain = {
            select: () => chain,
            eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), chain),
            lte: (k: string, v: string) => (filters.push((r) => String(r[k]) <= v), chain),
            order: () => ((newestFirst = true), chain),
            limit: () => chain,
            in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), chain),
            range: (from: number, to: number) => Promise.resolve({ data: rows().slice(from, to + 1), error: null }),
            then: (resolve: (r: unknown) => unknown) => Promise.resolve({ data: rows(), error: null }).then(resolve),
            maybeSingle: () => Promise.resolve({ data: rows()[0] ?? null, error: null }),
          };
          return chain;
        },
      },
    }));
  });
  afterEach(() => vi.doUnmock("./supabase"));

  const read = async (artifacts: Record<string, unknown>[], documentSha = NOW) => {
    tables = { cds_documents: [{ id: "d1", source_sha256: documentSha }], cds_artifacts: artifacts };
    const { fetchExtract } = await import("./queries");
    return fetchExtract("d1", "school-1");
  };

  it("does not serve a canonical whose recorded hash is another file's", async () => {
    const out = await read([source(NOW, "2026-04-01T00:00:00+00:00"), canonical({ source_sha256: "sha-old" })]);
    expect(out).toMatchObject({ canonical: null, fallback: null, mergedValues: {}, sourceMismatch: true });
  });

  it("serves a canonical with no recorded hash when the source then current is still current", async () => {
    const out = await read([source("sha-old", "2026-03-01T00:00:00+00:00"), source(NOW, "2026-04-01T00:00:00+00:00"), canonical({})]);
    expect(out.mergedValues["B.101"]).toEqual({ value: "7" });
    expect(out.sourceMismatch).toBeUndefined();
  });

  it("does not serve it when the current file was archived after it was written", async () => {
    const out = await read([source("sha-old", "2026-04-01T00:00:00+00:00"), source(NOW, "2026-06-01T00:00:00+00:00"), canonical({})]);
    expect(out).toMatchObject({ canonical: null, mergedValues: {}, sourceMismatch: true });
  });
});
