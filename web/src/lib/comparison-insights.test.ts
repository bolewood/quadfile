import { describe, expect, it } from "vitest";
import type { BrowserRow } from "./browser-search";
import {
  buildMetricComparisons,
  buildSatComparison,
  formatComparisonTitle,
  shortComparisonName,
} from "./comparison-insights";

const mkRow = (overrides: Partial<BrowserRow>): BrowserRow => ({
  document_id: overrides.school_id ?? "doc",
  school_id: overrides.school_id ?? "unc",
  school_name: overrides.school_name ?? "University of North Carolina at Chapel Hill",
  sub_institutional: null,
  canonical_year: "2025-26",
  applied: 76247,
  admitted: 12751,
  enrolled_first_year: 4500,
  acceptance_rate: 0.167,
  yield_rate: 0.42,
  undergrad_enrollment_scorecard: 20000,
  retention_rate: 0.97,
  avg_net_price: 12000,
  pell_rate: 0.22,
  sat_submit_rate: 0.3,
  act_submit_rate: 0.4,
  sat_composite_p25: 1390,
  sat_composite_p50: 1470,
  sat_composite_p75: 1520,
  sat_ebrw_p25: 690,
  sat_ebrw_p50: 730,
  sat_ebrw_p75: 760,
  sat_math_p25: 700,
  sat_math_p50: 740,
  sat_math_p75: 760,
  act_composite_p25: 30,
  act_composite_p50: 32,
  act_composite_p75: 34,
  source_format: "pdf_flat",
  data_quality_flag: null,
  archive_url: "https://api.quadfile.org/storage/v1/object/public/sources/unc/2025-26/cds.pdf",
  federal_baseline_available: true,
  federal_source_mode: "cds_plus_ipeds_baseline",
  ...overrides,
});

describe("shortComparisonName & formatComparisonTitle", () => {
  it("shortens common IPEDS campus strings cleanly", () => {
    expect(shortComparisonName("University of North Carolina at Chapel Hill")).toBe("UNC-Chapel Hill");
    expect(shortComparisonName("University of Michigan-Ann Arbor")).toBe("Michigan");
    expect(shortComparisonName("University of Virginia-Main Campus")).toBe("UVA");
    expect(shortComparisonName("Purdue University-Main Campus")).toBe("Purdue");
  });

  it("formats editorial headlines for 2, 3, and 5 schools", () => {
    const r1 = mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill" });
    const r2 = mkRow({ school_id: "uva", school_name: "University of Virginia-Main Campus" });
    const r3 = mkRow({ school_id: "umich", school_name: "University of Michigan-Ann Arbor" });
    const r4 = mkRow({ school_id: "uc-berkeley", school_name: "University of California-Berkeley" });

    expect(formatComparisonTitle([r1, r2])).toEqual({
      lead: "UNC-Chapel Hill and UVA,",
      emphasis: "side by side",
    });
    expect(formatComparisonTitle([r1, r2, r3])).toEqual({
      lead: "UNC-Chapel Hill, UVA, and Michigan,",
      emphasis: "side by side",
    });
    expect(formatComparisonTitle([r1, r2, r3, r4])).toEqual({
      lead: "UNC-Chapel Hill,",
      emphasis: "compared side by side",
    });
  });
});

describe("buildMetricComparisons", () => {
  it("marks first school as hero, handles missing yield honestly, and writes factual takeaways", () => {
    const rows = [
      mkRow({
        school_id: "unc",
        school_name: "University of North Carolina at Chapel Hill",
        acceptance_rate: 0.1672,
        yield_rate: null,
        retention_rate: 0.97,
        avg_net_price: 11834,
      }),
      mkRow({
        school_id: "uc-berkeley",
        school_name: "University of California-Berkeley",
        acceptance_rate: 0.1145,
        yield_rate: 0.4604,
        retention_rate: 0.97,
        avg_net_price: 16900,
      }),
      mkRow({
        school_id: "uva",
        school_name: "University of Virginia-Main Campus",
        canonical_year: "2024-25",
        acceptance_rate: 0.1681,
        yield_rate: 0.3997,
        retention_rate: 0.96,
        avg_net_price: 19400,
      }),
    ];

    const cards = buildMetricComparisons(rows);
    expect(cards.map((c) => c.id)).toEqual([
      "acceptance_rate",
      "yield_rate",
      "retention_rate",
      "avg_net_price",
    ]);

    const acceptCard = cards[0];
    expect(acceptCard.items[0].isHero).toBe(true);
    expect(acceptCard.items[1].isHero).toBe(false);
    expect(acceptCard.takeaway).toContain("UC Berkeley admits the smallest share (11.5%)");
    expect(acceptCard.takeaway).toContain("UVA is highest (16.8%)");

    const yieldCard = cards[1];
    expect(yieldCard.items[0].formattedValue).toBe("Not reported");
    expect(yieldCard.items[0].barPercent).toBe(0);
    expect(yieldCard.takeaway).toContain("UC Berkeley yields the largest share of admits (46.0%)");
    expect(yieldCard.takeaway).toContain("UVA is lowest (40.0%)");

    const retentionCard = cards[2];
    expect(retentionCard.takeaway).toContain("UNC-Chapel Hill and UC Berkeley retain the highest first-year share (97%)");

    const priceCard = cards[3];
    expect(priceCard.takeaway).toContain("UNC-Chapel Hill has the lowest average net price ($11,834)");
  });
});

describe("buildSatComparison", () => {
  it("computes 800-1600 scale geometry and omits card when fewer than 2 schools report SAT", () => {
    const r1 = mkRow({ school_id: "unc", sat_composite_p25: 1390, sat_composite_p50: 1470, sat_composite_p75: 1520 });
    const r2 = mkRow({ school_id: "uva", school_name: "University of Virginia-Main Campus", sat_composite_p25: 1410, sat_composite_p50: 1480, sat_composite_p75: 1540 });
    const sat = buildSatComparison([r1, r2]);
    expect(sat).not.toBeNull();
    expect(sat?.items[0].leftPercent).toBeCloseTo(((1390 - 800) / 800) * 100, 2);
    expect(sat?.takeaway).toContain("UVA (1540)");

    const single = buildSatComparison([r1, mkRow({ school_id: "x", sat_composite_p25: null, sat_composite_p75: null })]);
    expect(single).toBeNull();
  });
});
