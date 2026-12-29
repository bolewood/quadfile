// Offline. The filing's identity is real; every other value is invented.
import { describe, expect, it } from "vitest";
import history from "../../web/src/data/cds-history.json";
import { annualValues, cdsHistory, historyFacts } from "../../web/src/lib/cds-history.ts";
import { buildReconstructedTables } from "../../web/src/lib/reconstructed-tables.ts";
import { buildCdsCsv, buildFieldRows, type SpreadsheetInput } from "../../web/src/lib/spreadsheet.ts";
import type { ManifestRow } from "../../web/src/lib/types.ts";
import { preview, type Snapshot } from "./preview_reviewed_cells.ts";
import { buildSchool, makeRest } from "./trend-builder.ts";

const SCHOOL = "university-of-san-francisco";
const ID = "566a1532-35ac-4646-87ce-eed6fc5cb6cf";
const SHA = "c2bfa0cc358c5eb19b810a2e054b64c8b5c36fc81dd79a4099008a4738798960";
const C1 = { "C.101": "4000", "C.102": "6000", "C.116": "10000", "C.104": "2000", "C.105": "3000", "C.117": "5000",
  "C.110": "700", "C.112": "850", "C.118": "1550" };
const field = (values: Record<string, string>) => Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { value }]));

function snapshot(values: Record<string, string> = { ...C1, "C.901": "3", "C.905": "1200", "C.907": "1400" }): Snapshot {
  return {
    document: {
      document_id: ID, school_id: SCHOOL, school_name: "University of San Francisco", ipeds_id: "122612",
      canonical_year: "2022-23", extraction_status: "extracted", data_quality_flag: null, sub_institutional: null,
      source_storage_path: `${SCHOOL}/2022-23/${SHA}.pdf`, source_format: "pdf_flat", source_url: null,
      participation_status: "published", removed_at: null,
    } as unknown as Snapshot["document"],
    source_sha256: SHA,
    canonical: { id: "a", producer: "tier4_docling", producer_version: "0.3.0", created_at: "2026-05-01T00:00:00Z",
      notes: { schema_version: "2025-26", values: field(values) } },
    fallback: null,
    sources: [{ sha256: SHA, created_at: "2026-04-01T00:00:00Z" }],
    insight: { review_status: "suppressed", public_visible: false },
  };
}

describe("USF 2022-23 reviewed C9 cells (#737)", () => {
  it("previews four cells and the two shares, and nothing else", async () => {
    const out = await preview(snapshot());
    expect(out.cells.map((c) => [c.id, c.before, c.after])).toEqual([
      ["C.901", "3", "17.3"], ["C.902", null, "7.9"], ["C.903", null, "269"], ["C.904", null, "123"]]);
    expect(out.trends.map((t) => [t.metric, t.before?.value ?? null, t.after?.gate]).sort()).toEqual([
      ["act_submit_rate", null, "passed"], ["sat_submit_rate", 0.03, "passed"]]);
    expect(out.trends.find((t) => t.metric === "sat_submit_rate")?.after?.value).toBeCloseTo(0.173);
    expect(out.trends.find((t) => t.metric === "act_submit_rate")?.after?.value).toBeCloseTo(0.079);
  });

  it.each<[string, RegExp, (s: Snapshot) => void]>([
    ["another file", /another file/, (s) => { s.source_sha256 = "other"; }],
    ["another storage path", /no reviewed cells/, (s) => { s.document.source_storage_path = "x/other.pdf"; }],
    ["another year", /no reviewed cells/, (s) => { s.document.canonical_year = "2023-24"; }],
    ["another school", /no reviewed cells/, (s) => { s.document.school_id = "san-francisco-state-university"; }],
    ["withdrawn", /no reviewed cells/, (s) => { s.document.participation_status = "withdrawn"; }],
    ["removed", /no reviewed cells/, (s) => { s.document.removed_at = "2026-12-01"; }],
    ["an extraction of another file", /extraction read/, (s) => { (s.canonical.notes as { source_sha256?: string }).source_sha256 = "other"; }],
    ["no source record", /extraction read/, (s) => { s.sources = []; }],
    ["a changed stored share", /C.901 holds 17,/, (s) => { s.canonical = snapshot({ "C.901": "17" }).canonical; }],
    ["an unexpected stored count", /C.903 holds 5,/, (s) => { s.canonical = snapshot({ "C.901": "3", "C.903": "5" }).canonical; }],
    ["a public summary", /suppress it first/, (s) => { s.insight = { review_status: "approved", public_visible: true }; }],
    ["an unread summary", /no insight entry/, (s) => { delete (s as Partial<Snapshot>).insight; }],
  ])("stops on %s", async (_, message, change) => {
    const s = snapshot();
    change(s);
    await expect(preview(s)).rejects.toThrow(message);
  });

  it("keeps the units on the annual table and in the CSV, and leaves other cells alone", () => {
    const doc = snapshot().document as unknown as ManifestRow;
    const stored = field({ ...C1, "C.901": "3", "C.905": "1200" });
    const values = annualValues(doc, stored);
    for (const id of [...Object.keys(C1), "C.905"]) expect(values[id]).toBe(stored[id]);
    expect(stored["C.901"].value).toBe("3");
    const table = buildReconstructedTables(values, "2025-26", undefined, { enrolled: 1550, producer: "tier4_docling" })
      .find((t) => t.key === "c9-submission")!;
    expect(table.rows.map((r) => r.cells.map((c) => c.display))).toEqual([["17.3%", "269"], ["7.9%", "123"]]);
    const input: SpreadsheetInput = { schoolId: SCHOOL, schoolName: "USF", year: "2022-23", generatedAt: "2026-12-25",
      documents: [{ variant: null, schemaVersion: "2025-26", sourceUrl: null, values }] };
    const cells = buildFieldRows(input).filter((r) => /^C\.90[1-4]$/.test(r.fieldId));
    expect(cells.map((r) => [r.fieldId, r.raw, r.numeric, r.source])).toEqual([
      ["C.901", "17.3", 17.3, "reported"], ["C.902", "7.9", 7.9, "reported"],
      ["C.903", "269", 269, "reported"], ["C.904", "123", 123, "reported"]]);
    expect(cells[0].label).toMatch(/percent/i);
    expect(buildCdsCsv(input)).toContain(",C.902,");
  });

  it("adds no history topic and touches one filing", () => {
    const doc = snapshot().document;
    expect(historyFacts(cdsHistory(SCHOOL, [doc])).map((r) => r.topic)).toEqual(["C2", "C21", "I3"]);
    const filings = Object.entries(history as unknown as Record<string, Record<string, object>>)
      .flatMap(([school, docs]) => Object.entries(docs).filter(([, d]) => "cells" in d).map(([id]) => [school, id]));
    expect(filings).toEqual([[SCHOOL, ID]]);
  });

  it("reaches the real trend builder, and stays out when the file differs", async () => {
    const run = async (path: string) => {
      const s = snapshot();
      const tables: Record<string, unknown[]> = {
        institution_slug_crosswalk: [], cds_manifest: [{ ...s.document, source_storage_path: path }],
        cds_documents: [{ id: ID, source_sha256: SHA }],
      };
      const fetchImpl = (async (input: string | URL | Request) => {
        const url = new URL(String(input));
        const table = url.pathname.split("/").pop()!;
        const kind = url.searchParams.get("kind");
        const rows = table === "cds_artifacts"
          ? kind === "eq.canonical" ? [s.canonical] : kind === "eq.source" ? s.sources : []
          : tables[table] ?? [];
        return Response.json(Number(url.searchParams.get("offset") ?? 0) ? [] : rows);
      }) as typeof fetch;
      const rest = makeRest("https://db.test", "key", { fetchImpl, sleepImpl: async () => {} });
      const { build } = await buildSchool(rest, { byAlias: new Map(), bySchoolId: new Map() }, SCHOOL);
      return Object.fromEntries(build.rows.filter((r) => /submit/.test(r.metric_key)).map((r) => [r.metric_key, r.value_numeric]));
    };
    const good = await run(`x/${SHA}.pdf`);
    expect(good.sat_submit_rate).toBeCloseTo(0.173);
    expect(good.act_submit_rate).toBeCloseTo(0.079);
    expect(await run("x/other.pdf")).toEqual({ sat_submit_rate: 0.03 });
  });
});
