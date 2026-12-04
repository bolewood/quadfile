import { test } from "node:test";
import assert from "node:assert/strict";
import { extractFromArtifacts, fallbackMatches, gatedC1Years, ipedsForFall, type ArtifactRow } from "./c1.ts";
import { ipedsRows, vals } from "./fixtures.ts";

const doc = (year: string, id = `doc-${year}`) => ({
  document_id: id, canonical_year: year, extraction_status: "extracted", data_quality_flag: null, sub_institutional: null,
  source_storage_path: null, source_format: "pdf_flat",
});
const extract = (applied: number, admitted: number, enrolled: number) => ({
  values: vals({ "C.117": applied, "C.118": admitted, "C.119": enrolled }), schemaVersion: "2024-25", producer: "tier4_docling", markdown: null,
});
const ipeds = (year: number, applied: number, admitted: number) => ipedsRows("999001", [
  ["applicants_total", year, applied, null], ["admissions_total", year, admitted, null],
  ["open_admissions_policy", year, null, "No"], ["sector", year, null, "Private not-for-profit, 4-year or above"],
  ["degree_granting_status", year, null, "Degree-granting"],
]);

test("ipedsForFall: the same fall when loaded, else the fall before, never several years", () => {
  const rows = [...ipeds(2023, 9000, 3000), ...ipeds(2024, 10000, 3000)];
  assert.equal(ipedsForFall(rows, 2024).usedYear, 2024);
  assert.equal(ipedsForFall(rows, 2025).usedYear, 2024);
  assert.equal(ipedsForFall(rows, 2027).usedYear, null);
  assert.ok(ipedsForFall(rows, 2024).facts.every((f) => f.data_year === 2024));
});

test("ipedsForFall: HD attributes survive a year without ADM counts (open admission, administrative unit)", () => {
  // 2025 has only HD rows (an open-admission school reports no applicants); 2026 has nothing.
  const rows = [...ipeds(2024, 10000, 3000), ["open_admissions_policy", 2025, null, "Yes"], ["sector", 2025, null, "Administrative Unit Only"]]
    .map((r: any) => (Array.isArray(r) ? { ipeds_id: "999001", field_key: r[0], data_year: r[1], value_numeric: r[2], value_label: r[3] } : r));
  const f25 = ipedsForFall(rows as any, 2025);
  assert.equal(f25.usedYear, 2024);
  assert.equal(f25.facts.find((f) => f.field_key === "open_admissions_policy")!.value_label, "Yes");
  assert.equal(f25.facts.find((f) => f.field_key === "sector")!.value_label, "Administrative Unit Only");
  const f27 = ipedsForFall(rows as any, 2027);
  assert.equal(f27.usedYear, null);
  assert.equal(f27.facts.find((f) => f.field_key === "sector")!.value_label, "Administrative Unit Only", "falls back to the latest year");
});

test("gate: a reading IPEDS corroborates is shown", () => {
  const [y] = gatedC1Years({
    schoolId: "example-college", ipedsId: "999001", documents: [doc("2024-25")],
    extracts: new Map([["doc-2024-25", extract(10200, 3100, 900)]]), browserByDocument: new Map(),
    ipeds: [...ipeds(2018, 100, 99), ...ipeds(2024, 10000, 3000)],
  });
  assert.equal(y.status, "shown");
  assert.equal(y.reason, "ipeds_accept_resolver");
  assert.equal(y.ipedsYearUsed, 2024);
  assert.deepEqual([y.applied, y.admitted, y.enrolled], [10200, 3100, 900]);
});

test("gate (reinsertion): the same reading is suppressed when IPEDS disagrees", () => {
  const [y] = gatedC1Years({
    schoolId: "example-college", ipedsId: "999001", documents: [doc("2024-25")],
    extracts: new Map([["doc-2024-25", extract(10200, 3100, 900)]]), browserByDocument: new Map(),
    ipeds: ipeds(2024, 20000, 3000),
  });
  assert.equal(y.status, "suppressed_by_gate");
  assert.equal(y.reason, "ipeds_suppress");
  assert.equal(y.applied, null);
});

test("gate: administrative units show no counts", () => {
  const rows = ipeds(2024, 10000, 3000).map((r) => (r.field_key === "sector" ? { ...r, value_label: "Administrative Unit" } : r));
  const [y] = gatedC1Years({
    schoolId: "example-college", ipedsId: "999001", documents: [doc("2024-25")],
    extracts: new Map([["doc-2024-25", extract(10200, 3100, 900)]]), browserByDocument: new Map(), ipeds: rows,
  });
  assert.equal(y.reason, "administrative_unit");
});

test("history: an unreadable year is excluded with its reason, not estimated", () => {
  const ys = gatedC1Years({
    schoolId: "example-college", ipedsId: "999001", documents: [doc("2024-25"), doc("2023-24")],
    extracts: new Map([["doc-2024-25", extract(10200, 3100, 900)], ["doc-2023-24", null]]), browserByDocument: new Map(),
    ipeds: [...ipeds(2023, 10000, 3000), ...ipeds(2024, 10000, 3000)],
  });
  const ex = ys.find((y) => y.year === "2023-24")!;
  assert.equal(ex.status, "excluded_by_history");
  assert.equal(ex.reason, "no extract");
});

const art = (o: Partial<ArtifactRow>): ArtifactRow => ({
  id: "a", kind: "canonical", producer: "tier4_docling", producer_version: "0.3.45", schema_version: null, created_at: "2026-01-01",
  values: {}, notes_schema_version: "2024-25", markdown: "md", base_artifact_id: null, base_producer_version: null, markdown_sha256: null, cleaner_version: null, ...o,
});

test("extract merge: LLM fallback fills gaps only when it was built on this canonical", () => {
  const canonical = art({ id: "c1", values: vals({ "C.117": 100 }) });
  const fallback = art({ id: "f1", kind: "cleaned", producer: "tier4_llm_fallback", base_artifact_id: "c1", values: vals({ "C.117": 999, "C.118": 50 }) });
  assert.equal(fallbackMatches(canonical, fallback), true);
  const merged = extractFromArtifacts([fallback, canonical])!;
  assert.equal(merged.values["C.117"].value, "100", "canonical wins on collision");
  assert.equal(merged.values["C.118"].value, "50");
  const stale = { ...fallback, base_artifact_id: "older" };
  assert.equal(extractFromArtifacts([stale, canonical])!.values["C.118"], undefined);
});
