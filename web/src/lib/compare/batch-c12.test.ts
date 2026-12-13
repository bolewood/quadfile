import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rows: [] as Row[],
  error: null as null | { message: string },
  calls: [] as Array<[string, unknown[]]>,
}));

vi.mock("../source-mismatch", () => ({
  sourcesAtOrBefore: async () => [],
  mismatchedDocumentIds: async () => new Set<string>(),
  withoutMismatched: async (_client: unknown, rows: unknown[]) => rows,
}));
vi.mock("../supabase-friendly-api", () => {
  function query() {
    const q: Record<string, unknown> = {};
    for (const method of ["select", "in", "order", "eq", "is"]) {
      q[method] = (...args: unknown[]) => {
        state.calls.push([method, args]);
        return q;
      };
    }
    q.limit = (n: number) => {
      state.calls.push(["limit", [n]]);
      return q;
    };
    q.abortSignal = () => {
      const limit = state.calls.find(([m]) => m === "limit")?.[1][0] as number;
      return Promise.resolve(state.error ? { data: null, error: state.error } : { data: state.rows.slice(0, limit), error: null });
    };
    return q;
  }
  return { friendlyApiSupabase: { from: (table: string) => (state.calls.push(["from", [table]]), query()) } };
});

import { compareSchemaVersions, fetchC12AvgGpaRows } from "./batch";

const row = (document_id: string, field_id: string, schema_version: string, value_num: number | null, value_text?: string) => ({
  document_id,
  field_id,
  schema_version,
  value_num,
  value_text: value_text ?? null,
});

beforeEach(() => {
  state.rows = [];
  state.error = null;
  state.calls = [];
});

describe("compareSchemaVersions", () => {
  it("compares digit runs as numbers", () => {
    expect(compareSchemaVersions("v10", "v2")).toBeGreaterThan(0);
    expect(compareSchemaVersions("2025-26", "2024-25")).toBeGreaterThan(0);
    expect(compareSchemaVersions("2024-25", "2024-25")).toBe(0);
  });
});

describe("fetchC12AvgGpaRows", () => {
  it("reads one bounded query and keeps the newest schema version per field, numerically", async () => {
    // Text order would put v2 first; the numeric comparison must pick v10.
    state.rows = [
      row("doc-a", "C.1201", "v2", 3.1),
      row("doc-a", "C.1201", "v10", 3.85),
      row("doc-a", "C.1202", "v2", 0.5),
      row("doc-a", "C.1202", "v10", 0.94),
    ];
    const result = await fetchC12AvgGpaRows(["doc-a", "doc-a"]);
    expect(result.failed).toBe(false);
    expect(result.rows.get("doc-a")).toEqual({ avgHsGpa: 3.85, hsGpaSubmitRate: 0.94 });
    expect(state.calls.filter(([m]) => m === "from")).toEqual([["from", ["cds_fields"]]]);
    expect(state.calls).toContainEqual(["in", ["document_id", ["doc-a"]]]);
    expect(state.calls).toContainEqual(["in", ["field_id", ["C.1201", "C.1202"]]]);
  });

  it("reads C.1202 stored as 0-1 or 0-100, and from value_text", async () => {
    state.rows = [
      row("doc-a", "C.1202", "2025-26", 0.83),
      row("doc-b", "C.1202", "2025-26", 83),
      row("doc-c", "C.1201", "2025-26", null, "3.91"),
    ];
    const result = await fetchC12AvgGpaRows(["doc-a", "doc-b", "doc-c"]);
    expect(result.rows.get("doc-a")?.hsGpaSubmitRate).toBe(0.83);
    expect(result.rows.get("doc-b")?.hsGpaSubmitRate).toBe(0.83);
    expect(result.rows.get("doc-c")?.avgHsGpa).toBe(3.91);
  });

  it("asks for limit + 1 rows with a floor of 64, accepts exactly limit and fails past it", async () => {
    state.rows = Array.from({ length: 64 }, (_, i) => row("doc-a", i % 2 ? "C.1201" : "C.1202", `v${i}`, 3.5));
    const full = await fetchC12AvgGpaRows(["doc-a"]);
    expect(state.calls).toContainEqual(["limit", [65]]);
    expect(full.failed).toBe(false);
    expect(full.rows.get("doc-a")?.avgHsGpa).toBe(3.5);

    state.calls = [];
    state.rows = Array.from({ length: 65 }, (_, i) => row("doc-a", "C.1201", `v${i}`, 3.5));
    const cut = await fetchC12AvgGpaRows(["doc-a"]);
    expect(cut).toEqual({ rows: new Map(), failed: true });
  });

  it("scales the limit with the document count: 25 documents read up to 200 rows", async () => {
    await fetchC12AvgGpaRows(Array.from({ length: 25 }, (_, i) => `doc-${i}`));
    expect(state.calls).toContainEqual(["limit", [201]]);
  });

  it("reports a query error as failed, without the database message", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    state.error = { message: "canceling statement doc-secret" };
    const result = await fetchC12AvgGpaRows(["doc-a"]);
    expect(result.failed).toBe(true);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("doc-secret");
    warn.mockRestore();
  });

  it("skips the network when there are no documents", async () => {
    expect(await fetchC12AvgGpaRows([])).toEqual({ rows: new Map(), failed: false });
    expect(state.calls).toEqual([]);
  });
});
