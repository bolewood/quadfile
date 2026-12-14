import { netPriceShort } from "@/lib/net-price-copy";
import { describe, expect, it } from "vitest";
import type { BrowserRow } from "./browser-search";
import {
  buildHeroHighlights,
  buildMetricComparisons,
  buildMixedYearsNote,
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
  scorecard_data_year: "2022-23",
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
  it("shortens IPEDS and CDS campus strings cleanly, including comma UC forms", () => {
    expect(shortComparisonName("University of North Carolina at Chapel Hill")).toBe("UNC-Chapel Hill");
    expect(shortComparisonName("University of Michigan-Ann Arbor")).toBe("Michigan");
    expect(shortComparisonName("University of Michigan")).toBe("Michigan");
    expect(shortComparisonName("University of Virginia-Main Campus")).toBe("UVA");
    expect(shortComparisonName("University of Virginia")).toBe("UVA");
    expect(shortComparisonName("University of California-Berkeley")).toBe("UC Berkeley");
    expect(shortComparisonName("University of California, Berkeley")).toBe("UC Berkeley");
    expect(shortComparisonName("University of California, San Diego")).toBe("UC San Diego");
    expect(shortComparisonName("Georgia Institute of Technology")).toBe("Georgia Tech");
    expect(shortComparisonName("Purdue University-Main Campus")).toBe("Purdue");
  });

  it("formats editorial headlines for 2, 3, and 5 schools", () => {
    const r1 = mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill" });
    const r2 = mkRow({ school_id: "uva", school_name: "University of Virginia" });
    const r3 = mkRow({ school_id: "umich", school_name: "University of Michigan" });
    const r4 = mkRow({ school_id: "uc-berkeley", school_name: "University of California, Berkeley" });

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

describe("buildMixedYearsNote", () => {
  it("returns null when all CDS schools share the same year", () => {
    const rows = [
      mkRow({ school_id: "unc", canonical_year: "2025-26" }),
      mkRow({ school_id: "umich", canonical_year: "2025-26" }),
    ];
    expect(buildMixedYearsNote(rows)).toBeNull();
  });

  it("names a single older-year school clearly", () => {
    const rows = [
      mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill", canonical_year: "2025-26" }),
      mkRow({ school_id: "umich", school_name: "University of Michigan", canonical_year: "2025-26" }),
      mkRow({ school_id: "uva", school_name: "University of Virginia", canonical_year: "2024-25" }),
    ];
    const note = buildMixedYearsNote(rows);
    expect(note).toContain("University of Virginia's newest file on record is 2024-25");
    expect(note).toContain("2025-26");
  });

  it("groups multiple older-year schools cleanly", () => {
    const rows = [
      mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill", canonical_year: "2025-26" }),
      mkRow({ school_id: "uva", school_name: "University of Virginia", canonical_year: "2024-25" }),
      mkRow({ school_id: "umich", school_name: "University of Michigan", canonical_year: "2024-25" }),
    ];
    const note = buildMixedYearsNote(rows);
    expect(note).toContain("UVA and Michigan");
    expect(note).toContain("2024-25");
  });
});

describe("buildHeroHighlights", () => {
  it("returns up to three concrete headline figures with no year and the covered population on net price", () => {
    const hero = mkRow({
      acceptance_rate: 0.1672,
      retention_rate: 0.9661,
      avg_net_price: 11655,
      scorecard_data_year: "2022-23",
    });
    expect(buildHeroHighlights(hero)).toEqual([
      { sectionCode: "§C1", label: "Acceptance rate", value: "16.7%" },
      { sectionCode: "§B22", label: "First-year retention", value: "97%" },
      { sectionCode: "Scorecard", label: "Average net price", value: "$11,655", note: netPriceShort("unknown"), detail: { control: "unknown" } },
    ]);
  });

  it("falls back to yield / SAT / enrollment when primary stats are null", () => {
    const hero = mkRow({
      acceptance_rate: null,
      retention_rate: 0.97,
      avg_net_price: null,
      yield_rate: 0.45,
      sat_composite_p25: 1400,
      sat_composite_p75: 1530,
    });
    expect(buildHeroHighlights(hero).map((h) => h.label)).toEqual([
      "First-year retention",
      "Yield rate",
      "SAT 25th–75th",
    ]);
  });
});

describe("buildMetricComparisons", () => {
  it("uses narrow-spread summary for tight retention rates instead of ranking", () => {
    const rows = [
      mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill", retention_rate: 0.9661 }),
      mkRow({ school_id: "umich", school_name: "University of Michigan", retention_rate: 0.9747 }),
      mkRow({ school_id: "uva", school_name: "University of Virginia", canonical_year: "2024-25", retention_rate: 0.9755 }),
      mkRow({ school_id: "uc-berkeley", school_name: "University of California, Berkeley", retention_rate: 0.9679 }),
      mkRow({ school_id: "georgia-tech", school_name: "Georgia Institute of Technology", retention_rate: 0.9808 }),
    ];

    const cards = buildMetricComparisons(rows);
    const retentionCard = cards.find((c) => c.id === "retention_rate")!;
    expect(retentionCard.takeaway).toBe("All five are within 97%–98%.");
    // Stale CDS year flagged on CDS cards
    expect(retentionCard.items.find((i) => i.schoolId === "uva")?.isStaleYear).toBe(true);
    expect(retentionCard.items.find((i) => i.schoolId === "unc")?.isStaleYear).toBe(false);
  });

  it("ranks retention when spread exceeds 2 percentage points", () => {
    const rows = [
      mkRow({ school_id: "unc", school_name: "University of North Carolina at Chapel Hill", retention_rate: 0.97 }),
      mkRow({ school_id: "other", school_name: "State College", retention_rate: 0.84 }),
    ];
    const retentionCard = buildMetricComparisons(rows).find((c) => c.id === "retention_rate")!;
    expect(retentionCard.takeaway).toContain("UNC-Chapel Hill retains the highest first-year share (97%)");
    expect(retentionCard.takeaway).toContain("State College is lowest (84%)");
  });

  it("labels net price with the covered population and stamps no year on federal rows", () => {
    const rows = [
      mkRow({
        school_id: "unc",
        school_name: "University of North Carolina at Chapel Hill",
        canonical_year: "2025-26",
        scorecard_data_year: "2022-23",
        avg_net_price: 11655,
      }),
      mkRow({
        school_id: "uva",
        school_name: "University of Virginia",
        canonical_year: "2024-25",
        scorecard_data_year: "2022-23",
        avg_net_price: 21565,
      }),
    ];

    const priceCard = buildMetricComparisons(rows).find((c) => c.id === "avg_net_price")!;
    expect(priceCard.subtitle).toBe(`College Scorecard · ${netPriceShort("unknown")}`);
    // No Scorecard year and no CDS year (never 2025-26 / 2024-25) on a federal row
    expect(priceCard.items.every((i) => i.yearLabel === null)).toBe(true);
    expect(priceCard.items.every((i) => i.isStaleYear === false)).toBe(true);
    expect(priceCard.takeaway).toContain("UNC-Chapel Hill has the lowest average net price ($11,655)");
  });

  it("shows no per-row year even when the stored Scorecard years differ", () => {
    const rows = [
      mkRow({ school_id: "unc", canonical_year: "2025-26", scorecard_data_year: "2022-23", avg_net_price: 11655 }),
      mkRow({ school_id: "uva", canonical_year: "2024-25", scorecard_data_year: "2021-22", avg_net_price: 21565 }),
    ];
    const priceCard = buildMetricComparisons(rows).find((c) => c.id === "avg_net_price")!;
    expect(priceCard.subtitle).toBe(`College Scorecard · ${netPriceShort("unknown")}`);
    expect(priceCard.items.map((i) => i.yearLabel)).toEqual([null, null]);
  });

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
        school_name: "University of California, Berkeley",
        acceptance_rate: 0.1145,
        yield_rate: 0.4604,
        retention_rate: 0.97,
        avg_net_price: 16900,
      }),
      mkRow({
        school_id: "uva",
        school_name: "University of Virginia",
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
    expect(retentionCard.takeaway).toBe("All three are within 96%–97%.");

    const priceCard = cards[3];
    expect(priceCard.takeaway).toContain("UNC-Chapel Hill has the lowest average net price ($11,834)");
  });
});

describe("buildSatComparison", () => {
  it("highlights submit-rate spread when score bands are closely clustered", () => {
    const rows = [
      mkRow({
        school_id: "unc",
        school_name: "University of North Carolina at Chapel Hill",
        sat_composite_p25: 1400,
        sat_composite_p50: 1470,
        sat_composite_p75: 1530,
        sat_submit_rate: 0.28,
      }),
      mkRow({
        school_id: "umich",
        school_name: "University of Michigan",
        sat_composite_p25: 1370,
        sat_composite_p50: 1470,
        sat_composite_p75: 1530,
        sat_submit_rate: 0.55,
      }),
      mkRow({
        school_id: "uva",
        school_name: "University of Virginia",
        sat_composite_p25: 1410,
        sat_composite_p50: 1470,
        sat_composite_p75: 1520,
        sat_submit_rate: 0.456,
      }),
      mkRow({
        school_id: "uc-berkeley",
        school_name: "University of California, Berkeley",
        sat_composite_p25: null,
        sat_composite_p50: null,
        sat_composite_p75: null,
        sat_submit_rate: null,
        test_policy: "test_blind",
        test_policy_source: {
          field: "C.802",
          year: "2024-25",
          value: "Not considered for admission, even if submitted",
        },
      }),
      mkRow({
        school_id: "georgia-tech",
        school_name: "Georgia Institute of Technology",
        sat_composite_p25: 1370,
        sat_composite_p50: 1460,
        sat_composite_p75: 1530,
        sat_submit_rate: 0.78,
      }),
    ];

    const sat = buildSatComparison(rows);
    expect(sat).not.toBeNull();
    expect(sat?.takeaway).toBe(
      "Score bands are close (1370–1530), but the share submitting SATs ranges from 28% (UNC-Chapel Hill) to 78% (Georgia Tech).",
    );
    const berkeley = sat?.items.find((i) => i.schoolId === "uc-berkeley");
    expect(berkeley?.testPolicy).toBe("test_blind");
    expect(berkeley?.testPolicySource?.field).toBe("C.802");
  });

  it("ranks score bands when bands differ materially and omits card when fewer than 2 report SAT", () => {
    const r1 = mkRow({
      school_id: "unc",
      sat_composite_p25: 1300,
      sat_composite_p50: 1380,
      sat_composite_p75: 1450,
      sat_submit_rate: 0.4,
    });
    const r2 = mkRow({
      school_id: "uva",
      school_name: "University of Virginia",
      sat_composite_p25: 1410,
      sat_composite_p50: 1480,
      sat_composite_p75: 1540,
      sat_submit_rate: 0.45,
    });
    const sat = buildSatComparison([r1, r2]);
    expect(sat).not.toBeNull();
    expect(sat?.items[0].leftPercent).toBeCloseTo(((1300 - 800) / 800) * 100, 2);
    expect(sat?.takeaway).toContain("Highest 75th percentile: UVA (1540)");
    expect(sat?.takeaway).toContain("lowest 25th percentile: UNC-Chapel Hill (1300)");

    const single = buildSatComparison([
      r1,
      mkRow({ school_id: "x", sat_composite_p25: null, sat_composite_p75: null }),
    ]);
    expect(single).toBeNull();
  });
});
