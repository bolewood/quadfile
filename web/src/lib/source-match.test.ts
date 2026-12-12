// #712: an extraction of a different source file is never served.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { extractionMatchesSource } from "./source-match";

const NOW = "sha-now";
const none = async () => {
  throw new Error("an artifact with a recorded hash must not be attributed by date");
};
const made = (notes: Record<string, unknown>, created_at = "2026-05-01T00:00:00+00:00") => ({ notes, created_at });

describe("extractionMatchesSource", () => {
  it("judges a recorded hash on the record alone", async () => {
    expect(await extractionMatchesSource(made({ source_sha256: NOW }), NOW, none)).toBe(true);
    expect(await extractionMatchesSource(made({ source_sha256: "sha-old" }), NOW, none)).toBe(false);
    expect(await extractionMatchesSource(made({ source_artifact: { sha256: "sha-old" } }), NOW, none)).toBe(false);
  });

  it("accepts an earlier fillable file read in place of the current reprint", async () => {
    const notes = { source_sha256: "sha-fillable", source_selection: { latest_sha256: NOW } };
    expect(await extractionMatchesSource(made(notes), NOW, none)).toBe(true);
    expect(await extractionMatchesSource(made(notes), "sha-newer", none)).toBe(false);
  });

  it("serves nothing when the document has no hash", async () => {
    expect(await extractionMatchesSource(made({ source_sha256: NOW }), null, none)).toBe(false);
  });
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
