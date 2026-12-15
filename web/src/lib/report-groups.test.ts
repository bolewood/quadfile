import { afterEach, expect, it, vi } from "vitest";
import { inExtractBatch } from "./extract-batch";
import { fetchExtract } from "./queries";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("./supabase", async () => {
  const { createClient } = await import("@supabase/supabase-js");
  return { supabase: createClient("https://unit.invalid", "test", {
    auth: { persistSession: false }, global: { fetch: (url) => get(new URL(String(url))) },
  }) };
});
afterEach(() => { get.mockReset(); vi.restoreAllMocks(); });

function report(id: string) {
  return {
    id, source_sha256: "held",
    canonical: [{ id: "base-" + id, document_id: id, kind: "canonical", producer: "tier4_docling",
      notes: { source_sha256: "held", values: { first: { value: id } } } }],
    fallback: [{ id: "extra-" + id, document_id: id, producer: "tier4_llm_fallback",
      notes: { base_artifact_id: "base-" + id, values: { extra: { value: 1 } } } }],
  };
}
const load = (ids: string[]) => inExtractBatch(ids, id => fetchExtract(id, "test"));

it("limits each child per parent, groups four unique documents and restores input order", async () => {
  get.mockImplementation((url: URL) => {
    const ids = url.searchParams.get("id")!.slice(4, -1).split(",");
    return Response.json(ids.reverse().map(report));
  });
  const ids = ["a", "b", "c", "d", "e", "a"];
  const rows = await load(ids);
  expect(get).toHaveBeenCalledTimes(2);
  expect(rows.map(row => row.canonical?.document_id)).toEqual(ids);
  expect(rows.every(row => row.fallback)).toBe(true);
  for (const [url] of get.mock.calls) {
    expect(url.pathname).toBe("/rest/v1/cds_documents");
    for (const child of ["canonical", "fallback"]) {
      expect(url.searchParams.get(child + ".order")).toBe("created_at.desc,id.desc");
      expect(url.searchParams.get(child + ".limit")).toBe("1");
    }
    expect(url.searchParams.get("canonical.kind")).toBe("eq.canonical");
    expect(url.searchParams.get("fallback.producer")).toBe("eq.tier4_llm_fallback");
  }
});

it("withholds a mismatched file and rejects an unrelated fallback", async () => {
  const wrong = report("a");
  wrong.source_sha256 = "changed";
  const valid = report("b");
  valid.fallback[0].notes.base_artifact_id = "different";
  get.mockImplementation((url: URL) => Response.json(url.pathname.endsWith("cds_documents") ? [valid, wrong] : []));
  const [a, b] = await load(["a", "b"]);
  expect(a).toMatchObject({ sourceMismatch: true, canonical: null, fallback: null, mergedValues: {} });
  expect(b.canonical?.id).toBe("base-b");
  expect(b.fallback).toBeNull();
});

it.each(["error", "absent", "malformed", "missing hash"])("retries single reads on %s and propagates their errors", async mode => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  get.mockImplementation((url: URL) => {
    if (url.pathname.endsWith("cds_documents")) {
      if (mode === "missing hash") return Response.json([{ ...report("a"), source_sha256: undefined }]);
      if (mode === "error") return Response.json({message:"join unavailable", code:"PGRST200"}, {status:400});
      return Response.json(mode === "absent" ? [] : [{ ...report("a"), fallback: null }]);
    }
    return Response.json({ message: "read failed" }, {status:400});
  });
  await expect(load(["a"])).rejects.toThrow(/Failed to fetch canonical artifact/);
  if (mode === "error") expect(console.warn).toHaveBeenCalledWith(expect.any(String), "PGRST200");
  expect(get).toHaveBeenCalledTimes(3);
});
