// Batched cold extract reads (extract-batch.ts + fetchExtract in queries.ts): the
// same results, cache keys and tags as reading each document alone, for every
// #712 / fallback / overlay case, in far fewer requests.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type Call = { table: string; select: string; filters: Row };

const state = vi.hoisted(() => ({
  tables: { cds_artifacts: [] as Row[], cds_documents: [] as Row[] },
  calls: [] as { table: string; select: string; filters: Row }[],
  store: new Map<string, unknown>(),
  entries: [] as { key: string[]; tags: string[] }[],
}));

/** PostgREST-style path: `col`, `notes->a`, `notes->a->>b`. */
function pathValue(row: Row, path: string): unknown {
  const parts = path.split(/(->>|->)/);
  let value: unknown = row[parts[0]];
  let op = "";
  for (let i = 1; i < parts.length; i += 2) {
    op = parts[i];
    value = value && typeof value === "object" ? (value as Row)[parts[i + 1]] : undefined;
  }
  if (value === undefined) return null;
  return op === "->>" && value !== null ? (typeof value === "object" ? JSON.stringify(value) : String(value)) : value;
}

function project(row: Row, select: string): Row {
  if (select.trim() === "*") return structuredClone(row);
  const out: Row = {};
  for (const part of select.split(",")) {
    const [alias, path] = part.includes(":") ? part.split(":") : [part, part];
    out[alias] = pathValue(row, path);
  }
  return out;
}

function client() {
  return {
    from(table: "cds_artifacts" | "cds_documents") {
      const call: Call = { table, select: "*", filters: {} };
      const tests: ((row: Row) => boolean)[] = [];
      const order: [string, boolean][] = [];
      let range: [number, number] | null = null;
      let limit: number | null = null;
      const resolve = () => {
        state.calls.push(call);
        let rows = state.tables[table].filter((row) => tests.every((t) => t(row)));
        rows = [...rows].sort((a, b) => {
          for (const [col, asc] of order) {
            const l = String(a[col] ?? "");
            const r = String(b[col] ?? "");
            if (l !== r) return (l < r ? -1 : 1) * (asc ? 1 : -1);
          }
          return 0;
        });
        if (call.select.includes("canonical:cds_artifacts")) {
          return rows.map(row => {
            const latest = (key: string, value: string) => state.tables.cds_artifacts
              .filter(a => a.document_id === row.id && a[key] === value)
              .sort((a,b) => String(b.created_at).localeCompare(String(a.created_at)) ||
                String(b.id).localeCompare(String(a.id))).slice(0, 1);
            return { ...row, canonical: latest("kind","canonical"), fallback: latest("producer","tier4_llm_fallback") };
          });
        }
        if (range) rows = rows.slice(range[0], range[1] + 1);
        if (limit != null) rows = rows.slice(0, limit);
        return rows.map((row) => project(row, call.select));
      };
      const chain: Row = {
        select: (s: string) => ((call.select = s), chain),
        eq: (k: string, v: unknown) => ((call.filters[k] = v), !k.includes(".") && tests.push((r) => pathValue(r, k) === v), chain),
        in: (k: string, vs: unknown[]) => ((call.filters[k] = vs), tests.push((r) => vs.includes(r[k])), chain),
        lte: (k: string, v: string) => (tests.push((r) => String(r[k]) <= v), chain),
        order: (col: string, o?: { ascending?: boolean }) => (order.push([col, o?.ascending ?? true]), chain),
        range: (from: number, to: number) => ((range = [from, to]), chain),
        limit: (n: number) => ((limit = n), chain),
        maybeSingle: () => Promise.resolve({ data: resolve()[0] ?? null, error: null }),
        then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
          Promise.resolve({ data: resolve(), error: null }).then(ok, bad),
      };
      return chain;
    },
  };
}

vi.mock("./supabase", () => ({ supabase: client(), STORAGE_BASE_URL: "https://example.test/storage" }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: (fn: unknown) => fn }));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => Promise<unknown>, key: string[], opts: { tags: string[] }) => async () => {
    state.entries.push({ key, tags: opts.tags });
    const k = JSON.stringify(key);
    if (state.store.has(k)) return state.store.get(k);
    const value = await fn();
    state.store.set(k, value);
    return value;
  },
}));

// --- fixtures ---------------------------------------------------------------

const at = (day: number) => `2026-01-${String(day).padStart(2, "0")}T00:00:00+00:00`;
const value = (v: string) => ({ value: v });

function canonical(id: string, doc: string, day: number, notes: Row, extra: Row = {}): Row {
  return {
    id, document_id: doc, kind: "canonical", producer: "tier4_docling", producer_version: "1",
    schema_version: "2025-26", created_at: at(day),
    notes: { values: { "C.101": value(id) }, markdown: `| ${id} |`, schema_version: "2025-26", ...notes },
    ...extra,
  };
}
function fallback(id: string, doc: string, day: number, base: string): Row {
  return {
    id, document_id: doc, kind: "cleaned", producer: "tier4_llm_fallback", producer_version: "1",
    schema_version: "2025-26", created_at: at(day),
    notes: { base_artifact_id: base, values: { "C.101": value("fallback loses"), "C.102": value(`fb ${id}`) } },
  };
}
function overlay(id: string, doc: string, day: number, sha: string, held: boolean): Row {
  return {
    id, document_id: doc, kind: "cleaned", producer: "tier2_template_overlay", producer_version: "0.7.0",
    schema_version: "2025-26", created_at: at(day),
    notes: { source_sha256: sha, held, values: { "C.103": { value: `ov ${id}`, emission_class: "numeric", lane: "text" } } },
  };
}
const source = (id: string, doc: string, day: number, sha: string): Row =>
  ({ id, document_id: doc, kind: "source", sha256: sha, created_at: at(day) });

/** A plain year: canonical read the current file, compatible fallback. */
function plainYear(doc: string): Row[] {
  return [canonical(`c-${doc}`, doc, 10, { source_sha256: `sha-${doc}` }), fallback(`f-${doc}`, doc, 11, `c-${doc}`)];
}

/** Every case the single path handles; ids sorted so a history reads them in this order. */
function corpus(): string[] {
  const artifacts: Row[] = [];
  const docs: string[] = [];
  const add = (doc: string, rows: Row[], sha: string | null = `sha-${doc}`) => {
    docs.push(doc);
    artifacts.push(...rows);
    if (sha !== null) state.tables.cds_documents.push({ id: doc, source_sha256: sha });
  };
  // Recorded hash, compatible fallback, an eligible overlay behind 30 newer held ones.
  add("a-overlay", [
    ...plainYear("a-overlay"),
    overlay("ov-ok", "a-overlay", 12, "sha-a-overlay", false),
    ...Array.from({ length: 30 }, (_, i) => overlay(`ov-held-${i}`, "a-overlay", 13 + (i % 15), "sha-a-overlay", true)),
    overlay("ov-stale", "a-overlay", 28, "sha-other", false),
  ]);
  // No recorded hash: attributed to the newest source at or before it; a later source is ignored.
  add("b-unrecorded", [
    canonical("c-b", "b-unrecorded", 10, {}),
    source("s-b1", "b-unrecorded", 5, "sha-b-unrecorded"),
    source("s-b2", "b-unrecorded", 20, "sha-later"),
  ]);
  // Newest read another file; an older canonical read this one (single path, older-canonical search).
  add("c-reverted", [
    canonical("c-c-new", "c-reverted", 20, { source_sha256: "sha-old" }),
    canonical("c-c-old", "c-reverted", 10, { source_sha256: "sha-c-reverted" }),
    fallback("f-c", "c-reverted", 21, "c-c-new"),
  ]);
  // Every canonical read another file.
  add("d-mismatch", [canonical("c-d", "d-mismatch", 10, { source_sha256: "sha-other" })]);
  // No canonical at all, only a fallback.
  add("e-none", [fallback("f-e", "e-none", 10, "nothing")]);
  // No recorded hash and sources tied at one instant naming two files: not served.
  add("f-tied", [
    canonical("c-f", "f-tied", 10, {}),
    source("s-f1", "f-tied", 5, "sha-f-tied"),
    source("s-f2", "f-tied", 5, "sha-other"),
  ]);
  // A fallback made from another canonical is not merged.
  add("g-foreign-fallback", [
    canonical("c-g", "g-foreign-fallback", 10, { source_sha256: "sha-g-foreign-fallback" }),
    fallback("f-g", "g-foreign-fallback", 11, "someone-else"),
  ]);
  // The worker's verified flattened-reprint equivalence.
  add("h-reprint", [
    canonical("c-h", "h-reprint", 10, {
      source_sha256: "sha-fillable",
      source_selection: {
        reason: "flattened_reprint_same_data", needs_review: false,
        chosen_sha256: "sha-fillable", latest_sha256: "sha-h-reprint",
      },
    }),
  ]);
  // The document row is gone: nothing can match.
  add("i-no-document", plainYear("i-no-document"), null);
  // Recorded hashes that disagree with each other.
  add("j-disagree", [
    canonical("c-j", "j-disagree", 10, { source_sha256: "sha-j-disagree", source_artifact: { sha256: "sha-x" } }),
  ]);
  // Not a Tier 4 base: no fallback merge and no overlay.
  add("k-not-docling", [
    canonical("c-k", "k-not-docling", 10, { source_artifact: { sha256: "sha-k-not-docling" } }, { producer: "tier1_acroform" }),
    fallback("f-k", "k-not-docling", 11, "c-k"),
  ]);
  for (let i = 0; i < 9; i++) add(`z-plain-${i}`, plainYear(`z-plain-${i}`));
  state.tables.cds_artifacts = artifacts;
  return docs;
}

// --- helpers ----------------------------------------------------------------

async function readAlone(ids: string[]) {
  const { fetchExtract } = await import("./queries");
  return Promise.all(ids.map((id) => fetchExtract(id, "s")));
}

async function readBatched(ids: string[]) {
  const { fetchExtract } = await import("./queries");
  const { inExtractBatch } = await import("./extract-batch");
  return inExtractBatch(ids, (id) => fetchExtract(id, "s"));
}

/** Run `read` cold (empty cache, fresh modules); the results and the requests it sent. */
async function cold<T>(read: () => Promise<T>) {
  state.store.clear();
  state.entries.length = 0;
  state.calls.length = 0;
  vi.resetModules();
  const out = await read();
  return { out, calls: [...state.calls], entries: [...state.entries] };
}

beforeEach(() => {
  state.tables.cds_artifacts = [];
  state.tables.cds_documents = [];
});
afterEach(() => vi.unstubAllEnvs());

// --- tests ------------------------------------------------------------------

describe.each([
  ["overlays served (default)", undefined],
  ["overlays off", "none"],
])("inExtractBatch, %s", (_label, env) => {
  beforeEach(() => {
    if (env !== undefined) vi.stubEnv("OVERLAY_SERVE_CLASSES", env);
  });

  it("returns exactly what each document's own read returns, for every case", async () => {
    const ids = corpus();
    const alone = await cold(() => readAlone(ids));
    const batched = await cold(() => readBatched(ids));
    expect(batched.out).toEqual(alone.out);

    // The cases resolved as intended (so the equality above is not vacuous).
    const byId = Object.fromEntries(ids.map((id, i) => [id, alone.out[i]]));
    expect(byId["a-overlay"].fallback?.id).toBe("f-a-overlay");
    expect(byId["a-overlay"].overlay?.id).toBe(env === "none" ? undefined : "ov-ok");
    expect(byId["b-unrecorded"].canonical?.id).toBe("c-b");
    expect(byId["c-reverted"].canonical?.id).toBe("c-c-old");
    expect(byId["c-reverted"].fallback).toBeNull();
    for (const id of ["d-mismatch", "f-tied", "i-no-document", "j-disagree"]) expect(byId[id].sourceMismatch).toBe(true);
    expect(byId["e-none"]).toEqual({ canonical: null, fallback: null, mergedValues: {}, ...(env === "none" ? {} : { overlay: null }) });
    expect(byId["g-foreign-fallback"].fallback).toBeNull();
    expect(byId["h-reprint"].canonical?.id).toBe("c-h");
    expect(byId["k-not-docling"].fallback).toBeNull();
  });

  it("writes the same cache entries, keys and tags as the single reads", async () => {
    const ids = corpus();
    const alone = await cold(() => readAlone(ids));
    const batched = await cold(() => readBatched(ids));
    expect(batched.entries).toEqual(alone.entries);
    const { schoolCacheTag } = await import("./school-cache-tags");
    for (const entry of batched.entries) expect(entry.tags).toContain(schoolCacheTag("s"));
  });

  it("bounds the joins for 20 years and preserves overlay lookups", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `y-${String(i).padStart(2, "0")}`);
    for (const id of ids) {
      state.tables.cds_artifacts.push(...plainYear(id));
      state.tables.cds_documents.push({ id, source_sha256: `sha-${id}` });
    }
    const alone = await cold(() => readAlone(ids));
    const batched = await cold(() => readBatched(ids));
    expect(batched.out).toEqual(alone.out);
    // Alone: canonical, fallback, document hash (and overlays) per year.
    expect(alone.calls).toHaveLength(env === "none" ? 60 : 80);
    expect(batched.calls).toHaveLength(env === "none" ? 5 : 25);
    const joined = batched.calls.filter(c => c.table === "cds_documents");
    expect(joined).toHaveLength(5);
    for (const call of joined) expect(call.filters.id).toHaveLength(4);
  });

  it("sends nothing when every entry is warm", async () => {
    const ids = corpus();
    await cold(() => readBatched(ids));
    state.calls.length = 0;
    const again = await readBatched(ids);
    expect(state.calls).toHaveLength(0);
    expect(again).toEqual((await cold(() => readAlone(ids))).out);
  });

});
