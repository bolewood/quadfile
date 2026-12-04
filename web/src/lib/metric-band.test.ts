// PRD 041 / issue #631: the band's change must agree with its year span and
// with the summary paragraph when one source has a missing year, and must
// never run across a change of source.
import { describe, expect, it } from "vitest";
import { buildTrendBandCells, type MetricBandCell } from "./metric-band";
import { series } from "./__fixtures__/trend-row-fixtures";
import type { SchoolTrendYearRow } from "./trend-years";

function grantCell(rows: SchoolTrendYearRow[]): MetricBandCell {
  const cell = buildTrendBandCells({ schoolId: "example", rows, control: "private" }).find((c) => c.key === "need_grant");
  if (!cell) throw new Error("no need_grant cell");
  return cell;
}

describe("trend change across a gap year and a source switch", () => {
  it("spans a same-source gap year, matching the year span (Harvard avg_need_grant shape)", () => {
    const cell = grantCell(series("avg_need_grant", { 2022: 65_595, 2024: 73_497, 2025: 72_749 }));
    // The line still breaks at the missing 2023-24.
    expect(cell.sparkline?.segments.map((s) => s.map((p) => p.x))).toEqual([[2022], [2024, 2025]]);
    expect(cell.sparkline?.yearSpan).toBe("2022–23 to 2025–26");
    expect(cell.deltaText).toBe("+$7,154 since 2022–23");
    expect(cell.deltaText).toContain(cell.sparkline!.yearSpan.split(" to ")[0]);
    expect(cell.note).toBeNull();
  });

  it("never runs the change across a switch from IPEDS to CDS", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 60_000 }, "ipeds"),
      ...series("avg_need_grant", { 2023: 70_000, 2024: 71_000, 2025: 72_000 }),
    ]);
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([1, 3]);
    expect(cell.sparkline?.yearSpan).toBe("2022–23 to 2025–26");
    expect(cell.deltaText).toBe("+$2,000 since 2023–24");
    expect(cell.note).toMatch(/source changes from federal IPEDS data to the school's Common Data Set/);
  });

  it("shows no change when the newest same-source run is a single year", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 60_000, 2023: 61_000 }, "ipeds"),
      ...series("avg_need_grant", { 2024: 72_000 }),
    ]);
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([2, 1]);
    expect(cell.deltaText).toBeNull();
    expect(cell.note).toMatch(/source changes/);
  });

  it("spans a gap inside the newest same-source run after a source switch", () => {
    const cell = grantCell([
      ...series("avg_need_grant", { 2022: 50_000 }, "ipeds"),
      ...series("avg_need_grant", { 2023: 60_000, 2025: 64_000, 2026: 65_000 }),
    ]);
    // IPEDS 2022, then CDS 2023, gap, CDS 2025-2026: three runs on the line.
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([1, 1, 2]);
    // The change spans the CDS gap but not the switch from IPEDS.
    expect(cell.deltaText).toBe("+$5,000 since 2023\u201324");
    expect(cell.note).toMatch(/source changes/);
  });
});
