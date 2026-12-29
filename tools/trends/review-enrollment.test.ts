import { expect, it, vi } from "vitest";
import * as trends from "./trend-builder.ts";
import raw from "../../web/src/data/cds-history.json";
import { annualValues, approvedC1, approvedFiling, cdsHistory, historyFacts } from "../../web/src/lib/cds-history.ts";
import { buildCdsCsv, buildCdsWorkbook, buildFieldRows } from "../../web/src/lib/spreadsheet.ts";
import { shownC1Totals } from "../../web/src/lib/reconstructed-tables.ts";
import type { ManifestRow } from "../../web/src/lib/types.ts";
import { previewEnrollment } from "./review-enrollment.ts";

const schools = raw as unknown as Record<string, Record<string, NonNullable<ReturnType<typeof approvedFiling>>>>;

it.each([
  ["brigham-young-university", "2025-26", 6743, "calculated", []],
  ["california-state-university-chico", "2021-22", 1926, "calculated", [861, 1065, 835]],
  ["western-michigan-university", "2021-22", 2112, "reported", [1043, 1069, 1032]],
] as const)("regenerates a review without publishing it for %s", (school, year, enrolled, source, parts) => {
  const [id, prior] = Object.entries(schools[school]).find(([, f]) => f.year === year)!;
  const doc = { school_id: school, document_id: id, canonical_year: year, participation_status: "published",
    removed_at: null, data_quality_flag: null, source_sha256: prior.pdf, source_storage_path: prior.pdf + ".pdf" } as ManifestRow & { source_sha256: string };
  const baseline = structuredClone(prior);
  const { filing } = previewEnrollment(doc);
  expect(previewEnrollment(doc)).toEqual({ decision: "pending review", filing });
  expect(prior).toEqual(baseline);
  for (const change of [{ removed_at: "now" }, { participation_status: "withdrawn" },
    { source_sha256: "other" }, { source_storage_path: "changed.pdf" }, { data_quality_flag: "wrong_file" },
    { canonical_year: "unknown" }]) expect(() => previewEnrollment({ ...doc, ...change })).toThrow();
  const checks = vi.spyOn(trends, "loadVerifications").mockReturnValueOnce([{
    school_id: school, document_id: id, year_start: Number(year.slice(0, 4)), source_sha256: prior.pdf,
    extraction_version: "test", metric: "enrolled", stored_value: 1, file_value: null,
    verdict: "stored_wrong", file_value_basis: "incomplete_enrollment", date: "2026-12-26", issue: 753,
  }]);
  try {
    expect(() => previewEnrollment(doc)).toThrow("Review existing source checks");
  } finally {
    checks.mockRestore();
  }
  try {
    schools[school][id] = { ...prior, edition: "changed" };
    expect(() => previewEnrollment(doc)).toThrow();
    schools[school][id] = { ...prior, annualCells: { ...prior.annualCells, "C.118": null } };
    expect(() => previewEnrollment(doc)).toThrow();
    schools[school][id] = filing;
    const history = cdsHistory(school, [doc]);
    const facts = historyFacts(history).find(f => f.topic === "C1")!;
    expect(Object.keys(facts.counts).sort()).toEqual(["admitted", "applied", "enrolled"]);
    expect(facts.counts.enrolled.value).toBe(enrolled);
    expect(facts.note).toContain("B1");
    if (source === "calculated")
      expect(facts.counts.enrolled.inputs!.reduce((n, x) => n + x.value, 0)).toBe(enrolled);
    expect(approvedC1({ applied: null, admitted: null, enrolled: null }, history).enrolled).toBeNull();

    const legacy = { "B.101": { value: "44" }, "C.118": { value: "2021" }, "C.127": { value: "999" },
      "C.121": { value: "2536" }, "C.124": { value: "4087" } };
    const values = annualValues(doc, legacy);
    expect(values["B.101"]).toEqual(legacy["B.101"]);
    expect(values["C.127"]).toBeUndefined();
    expect(shownC1Totals(values, filing.schema).get("enrolled")).toBe(enrolled);
    if (parts.length) {
      expect([107, 108, 110].map(n => Number(values["C." + n].value))).toEqual(parts);
      expect(values["C.121"] ?? values["C.124"]).toBeUndefined();
    } else {
      expect(values["C.121"]).toEqual(legacy["C.121"]);
      expect(values["C.124"]).toEqual(legacy["C.124"]);
      expect(filing.annualCells!["C.130"]).toBeNull();
    }
    const input = { schoolId: school, schoolName: school, year, generatedAt: "2026-12-26",
      documents: [{ variant: null, schemaVersion: filing.schema!, sourceUrl: null, values }] };
    expect(buildFieldRows(input).find(r => r.fieldId === "C.118")).toMatchObject({ numeric: enrolled, source });
    expect(buildCdsCsv(input)).toContain(`,${enrolled},Number,${source},false,`);
    const again = { ...input, documents: [{ ...input.documents[0], values: annualValues(doc, values) }] };
    expect(buildCdsWorkbook(again).equals(buildCdsWorkbook(input))).toBe(true);
    expect(buildCdsCsv(again)).toBe(buildCdsCsv(input));
  } finally {
    schools[school][id] = prior;
  }
});
