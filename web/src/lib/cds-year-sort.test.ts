import { describe, expect, it } from "vitest";
import { compareCdsYearDesc } from "./format";
import { mergeAliasDocuments } from "./school-alias";

describe("compareCdsYearDesc (#651)", () => {
  it("puts real academic years newest first and sentinels after them", () => {
    const years = ["unknown", "2024-25", null, "2025-26", "bad", "2018-19"];
    expect([...years].sort(compareCdsYearDesc)).toEqual(["2025-26", "2024-25", "2018-19", "unknown", "bad", null]);
  });
});

describe("mergeAliasDocuments ordering (#651)", () => {
  it("never lists an unknown-year document ahead of a dated one", () => {
    const row = (document_id: string, canonical_year: string) => ({
      document_id,
      school_id: "vanderbilt",
      ipeds_id: "221999",
      canonical_year,
      sub_institutional: null,
      extraction_status: "extracted",
    });
    const merged = mergeAliasDocuments("vanderbilt", [
      row("u", "unknown"),
      row("a", "2025-26"),
      row("b", "2024-25"),
    ]);
    expect(merged.map((doc) => doc.canonical_year)).toEqual(["2025-26", "2024-25", "unknown"]);
  });
});
