import { expect, it } from "vitest";
import { auditC1 } from "./audit_c1.ts";

const doc = { document_id: "fixture", producer: "tier4_docling", year: "2025-26", schema: "2025-26", binding: "match" } as const;

it("flags a shared error even when both downstream copies agree", () => {
  const counts = [null, null, 2026];
  const enrolled = auditC1({ ...doc, values: { "C.118": 2026, "C.107": "2,890", "C.108": 3853, "C.130": 2025 },
    browse: counts, trends: counts }).stages![2];
  expect(enrolled.flags).toEqual(["gender conflict"]);
  expect(enrolled.yearLike).toEqual(["C.118", "C.130"]);
});

it("keeps year-like counts, blanks and zeros distinct", () => {
  const values = { "C.116": 2025, "C.101": 1000, "C.102": 999, "C.103": "", "C.117": "0" };
  const rows = auditC1({ ...doc, values }).stages!;
  expect(rows[0].flags).toEqual([]);
  expect(rows[1].total).toBe(0);
  expect(rows[2].total).toBeNull();
  expect(auditC1({ ...doc, values: { ...values, "C.103": 0 } }).stages![0].flags).toContain("gender conflict");
});

it("uses the artifact layout, including distinct additional categories and total aliases", () => {
  const values = { "C.101": 8, "C.102": 9, "C.103": 2, "C.104": 2, "C.117": 19 };
  const applied = auditC1({ ...doc, schema: "2024-25", values }).stages![0];
  expect(applied.flags).toContain("gender repeated excess");
  expect(auditC1({ ...doc, schema: "2024-25", values: { ...values, "C.117": 21 } }).stages![0].flags).toEqual([]);
  expect(auditC1({ ...doc, schema: "2026-27", values: { "C.1T01": 1, "C.116": 2 } }).stages![0].flags)
    .toContain("two totals disagree");
});

it("does not interpret mismatched, unsupported or undated records", () => {
  for (const overrides of [{ binding: "mismatch" as const }, { year: "unknown" }, { schema: "other" }]) {
    expect(auditC1({ ...doc, values: {}, ...overrides }).excluded).toBeTruthy();
  }
});

it("keeps the adjacent evidence in the queue even after a headline is repaired", () => {
  const values = { "C.121": 2024, "C.124": 2025, "C.127": 2024 };
  expect(auditC1({ ...doc, values }).signals).toEqual(["alternating residency years"]);
  expect(auditC1({ ...doc, values: { ...values, "C.118": 2025 } }).signals).toEqual(["alternating years"]);
  expect(auditC1({ ...doc, values: { "C.118": 2026, "C.130": 2025, "C.127": 55 }, masters: 55 }).signals)
    .toEqual(["adjacent heading years", "masters count repeated"]);
});

it("stops full and residency-only alternating years even outside the edition", () => {
  for (const n of [2024, 2025]) {
    for (const total of [null, 73, n]) {
      const values = { "C.118": total, "C.121": n - 1, "C.124": n, "C.127": n - 1 };
      const result = auditC1({ ...doc, values });
      expect(result.stop).toBe(true);
      expect(result.signals!.includes("sequence outside edition")).toBe(n !== 2025);
    }
  }
  expect(auditC1({ ...doc, values: { "C.117": 2025 } }).stop).toBe(false);
  expect(auditC1({ ...doc, values: { "C.118": 2026, "C.130": 2025 } }).stop).toBe(true);
});
