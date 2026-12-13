import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { partitionLibraryMetrics } from "@/components/library-preview/LibraryMetricBand";
import type { BandCellKey, MetricBandCell } from "./metric-band";

function cell(key: BandCellKey): MetricBandCell {
  return {
    key,
    label: key,
    value: "10",
    sourceLabel: "2025–26 CDS",
    sourceHref: null,
    caption: null,
    deltaText: null,
    note: null,
    rangeBar: null,
    sparkline: null,
    lines: null,
  };
}

function adjacent(list: readonly MetricBandCell[], a: BandCellKey, b: BandCellKey): boolean {
  const ia = list.findIndex((c) => c.key === a);
  const ib = list.findIndex((c) => c.key === b);
  return ia !== -1 && ib !== -1 && Math.abs(ia - ib) === 1;
}

describe("library-tokens.css isolation and token invariants (PRD 051 Phase 1)", () => {
  const css = readFileSync(resolve(process.cwd(), "src/app/library-tokens.css"), "utf8");

  it("scopes all rules under .qf-library without :root or bare body selectors", () => {
    expect(css).not.toMatch(/:root\s*\{/);
    expect(css).not.toMatch(/^\s*body\s*\{/m);
    expect(css).toContain(".qf-library {");
  });

  it("contains zero prototype blue or orange focus leaks", () => {
    expect(css.toLowerCase()).not.toContain("#104aa6");
    expect(css.toLowerCase()).not.toContain("#bd6a24");
  });

  it("specifies Library tokens, tabular-nums, and forced-colors focus support", () => {
    expect(css).toContain("#f7f5eb");
    expect(css).toContain("#fffef8");
    expect(css).toContain("#e9eddf");
    expect(css).toContain("#254f39");
    expect(css).toContain("tabular-nums");
    expect(css).toContain("@media (forced-colors: active)");
  });
});

describe("partitionLibraryMetrics (2-tier 8-metric grouping)", () => {
  it("preserves all 8 cells (4 lead + 4 supporting) for complete profiles", () => {
    const input = (
      [
        "admit_rate",
        "enrolled_share",
        "enrollment",
        "grad_rate_6yr",
        "sat",
        "act",
        "sticker",
        "net_price",
      ] satisfies BandCellKey[]
    ).map(cell);

    const { lead, supporting } = partitionLibraryMetrics(input);
    expect(lead.map((c) => c.key)).toEqual([
      "admit_rate",
      "sticker",
      "net_price",
      "grad_rate_6yr",
    ]);
    expect(supporting.map((c) => c.key)).toEqual([
      "enrolled_share",
      "enrollment",
      "sat",
      "act",
    ]);
    expect(lead.length + supporting.length).toBe(8);
  });

  it("adapts cleanly for sparse profiles without padding empty boxes", () => {
    const input = (["admit_rate", "enrollment", "grad_rate_6yr", "net_price"] satisfies BandCellKey[]).map(cell);
    const { lead, supporting } = partitionLibraryMetrics(input);
    expect(lead.length).toBe(4);
    expect(supporting.length).toBe(0);
  });

  it("never places need_grant adjacent to sticker inside either tier", () => {
    const input = (["admit_rate", "sticker", "need_grant"] satisfies BandCellKey[]).map(cell);
    const { lead } = partitionLibraryMetrics(input);
    expect(adjacent(lead, "sticker", "need_grant")).toBe(false);
  });
});
