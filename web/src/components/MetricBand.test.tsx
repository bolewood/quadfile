import { netPriceShort } from "@/lib/net-price-copy";
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { MetricBand } from "./MetricBand";
import { sparklinePaths } from "./Sparkline";
import {
  BAND_PRIORITY,
  MAX_BAND_CELLS,
  arrangeBandCells,
  buildDirectoryFederalBandCells,
  buildFallbackBandCells,
  buildTrendBandCells,
  cellsTouch,
  schoolControl,
  stickerLabel,
  type BandCellKey,
  type MetricBandCell,
  type SchoolControl,
} from "@/lib/metric-band";
import { pct } from "@/lib/acceptance-rate-copy";
import type { SchoolTrendYearRow } from "@/lib/trend-years";
import { fullSchool, series, trendRow } from "@/lib/__fixtures__/trend-row-fixtures";
import type { SchoolYearFacts } from "@/lib/school-summary";
import { buildHubRibbonCells } from "./SchoolFactRibbon";
import type { ScorecardSummary, SchoolFactUnifiedRow } from "@/lib/types";

function keys(cells: MetricBandCell[]): BandCellKey[] {
  return cells.map((cell) => cell.key);
}

function band(rows: SchoolTrendYearRow[], control: SchoolControl = "private", administrativeUnit = false) {
  return buildTrendBandCells({ schoolName: "Example College", schoolId: "example", rows, control, administrativeUnit });
}

function render(cells: MetricBandCell[]): string {
  return renderToStaticMarkup(<MetricBand cells={cells} ariaLabel="Example key figures" />);
}

function cellByKey(cells: MetricBandCell[], key: BandCellKey): MetricBandCell {
  const found = cells.find((cell) => cell.key === key);
  if (!found) throw new Error(`no ${key} cell`);
  return found;
}

const BANNED = /\byield\b|draw rate|carnegie|extracted|canonical year/i;

// ── Cap and tie-breaker ─────────────────────────────────────────────────────

describe("MetricBand cap and tie-breaker", () => {
  it("keeps eight cells when all nine metrics exist and leaves earnings out", () => {
    const cells = band(fullSchool());
    expect(cells).toHaveLength(MAX_BAND_CELLS);
    expect(keys(cells)).not.toContain("earnings");
    expect(new Set(keys(cells))).toEqual(
      new Set(["admit_rate", "enrolled_share", "sat", "act", "retention", "sticker", "net_price", "need_grant"]),
    );
  });

  it("shows earnings, level only, when one of the first eight is missing", () => {
    const rows = fullSchool().filter((row) => row.metric_key !== "retention_rate");
    const cells = band(rows);
    expect(cells).toHaveLength(8);
    const earnings = cellByKey(cells, "earnings");
    expect(earnings.label).toBe("Median earnings 10 years after entry");
    expect(earnings.sourceLabel).toBe("Scorecard 2022-23");
    expect(earnings.caption).toMatch(/federal aid/);
    expect(earnings.sparkline).toBeNull();
    expect(earnings.deltaText).toBeNull();
  });

  it("drops cells with no value instead of rendering empty placeholders", () => {
    const rows = series("admit_rate", { 2025: 0.5 });
    const html = render(band(rows));
    expect(html.match(/data-band-key=/g)).toHaveLength(1);
    expect(html).not.toMatch(/N\/A|—/);
  });

  it("keeps the SAT and ACT 25th to 75th ranges with their range bars", () => {
    const cells = band(fullSchool());
    const sat = cellByKey(cells, "sat");
    const act = cellByKey(cells, "act");
    expect(sat.label).toBe("SAT 25th–75th");
    expect(sat.value).toBe("1350–1520");
    expect(sat.rangeBar).toMatchObject({ low: 1350, high: 1520, min: 400, max: 1600 });
    expect(act.value).toBe("31–34");
    expect(act.rangeBar).toMatchObject({ low: 31, high: 34, min: 1, max: 36 });
  });

  it("captions each test with its own submit share and never sums SAT and ACT", () => {
    const cells = band(fullSchool());
    expect(cellByKey(cells, "sat").caption).toBe(
      "Only 34% of Example College's incoming students submitted SAT scores in fall 2025. The published range describes those students.",
    );
    expect(cellByKey(cells, "act").caption).toBe(
      "Only 40% of Example College's incoming students submitted ACT scores in fall 2025. The published range describes those students.",
    );
    const html = render(cells);
    expect(html).not.toContain("74%");
    // The sparkline under a test range is the submit share, in points.
    expect(cellByKey(cells, "sat").deltaText).toBe("Share sending: −3 pts since fall 2023");
  });
});

// ── Grant and sticker price never touch ─────────────────────────────────────

describe("need-based grant placement", () => {
  it("never puts the grant beside or above/below sticker price, for every set of present cells", () => {
    const all = BAND_PRIORITY;
    for (let mask = 0; mask < 1 << all.length; mask++) {
      const present = all.filter((_, i) => mask & (1 << i)).map((key) => ({ key }));
      const out = arrangeBandCells(present);
      const chosen = new Set(all.filter((key) => present.some((c) => c.key === key)).slice(0, MAX_BAND_CELLS));
      expect(out.length).toBeLessThanOrEqual(MAX_BAND_CELLS);
      // Every chosen cell survives, except a grant that cannot be placed safely.
      for (const key of chosen) if (key !== "need_grant") expect(out.some((c) => c.key === key)).toBe(true);
      const g = out.findIndex((c) => c.key === "need_grant");
      const s = out.findIndex((c) => c.key === "sticker");
      if (g !== -1 && s !== -1) {
        expect(Math.abs(g - s), `mask ${mask}: ${out.map((c) => c.key).join(",")}`).toBeGreaterThan(1);
        expect(cellsTouch(g, s, out.length), `mask ${mask}`).toBe(false);
      }
      if (present.some((c) => c.key === "need_grant") && chosen.has("need_grant") && g === -1) {
        // Only dropped when there is nowhere safe: three or fewer chosen cells (counted before the drop).
        expect(chosen.size, `mask ${mask}`).toBeLessThanOrEqual(3);
      }
    }
  });

  it("keeps the grant in every four-cell band by moving sticker price too", () => {
    for (const cells of [
      ["admit_rate", "sticker", "net_price", "need_grant"],
      ["admit_rate", "retention", "sticker", "need_grant"],
    ] as BandCellKey[][]) {
      const out = arrangeBandCells(cells.map((key) => ({ key })));
      expect(out.map((c) => c.key)).toHaveLength(4);
      const g = out.findIndex((c) => c.key === "need_grant");
      const s = out.findIndex((c) => c.key === "sticker");
      expect(new Set([g, s])).toEqual(new Set([0, 3]));
      expect(cellsTouch(g, s, 4)).toBe(false);
    }
  });

  it("drops the grant only from bands of three or fewer cells", () => {
    expect(keys(arrangeBandCells(["sticker", "net_price", "need_grant"].map((key) => ({ key: key as BandCellKey }))) as MetricBandCell[])).toEqual([
      "sticker",
      "net_price",
    ]);
  });

  it("puts net price between sticker price and the grant in the full band", () => {
    const order = keys(band(fullSchool()));
    const s = order.indexOf("sticker");
    const n = order.indexOf("net_price");
    const g = order.indexOf("need_grant");
    expect(s).toBeLessThan(n);
    expect(n).toBeLessThan(g);
  });

  it("moves the grant away from sticker price when net price is missing", () => {
    const rows = fullSchool().filter((row) => row.metric_key !== "avg_net_price");
    const order = keys(band(rows));
    expect(order).toContain("need_grant");
    expect(Math.abs(order.indexOf("need_grant") - order.indexOf("sticker"))).toBeGreaterThan(1);
  });

  it("always says who receives the grant", () => {
    const grant = cellByKey(band(fullSchool()), "need_grant");
    expect(grant.label).toContain("for students receiving need-based aid");
    expect(grant.value).toBe("$55,000");
    expect(grant.sourceLabel).toBe("2025-26 CDS");
  });
});

// ── Labels and voice ────────────────────────────────────────────────────────

describe("labels and product voice", () => {
  it("labels sticker price in-state only for public colleges", () => {
    expect(stickerLabel("public")).toBe("In-state sticker price");
    expect(stickerLabel("private")).toBe("Published sticker price");
    expect(stickerLabel("unknown")).toBe("Published sticker price");
    const privateHtml = render(band(fullSchool(), "private"));
    expect(privateHtml).toContain("Published sticker price");
    expect(privateHtml).not.toMatch(/in-state/i);
    expect(privateHtml).not.toMatch(/out-of-state/i);
  });

  it("shows in-state and out-of-state with equal weight for a public college (D3: B)", () => {
    const rows = fullSchool()
      .filter((row) => row.metric_key !== "sticker_price_out_of_state")
      .concat(series("sticker_price_out_of_state", { 2022: 52_000, 2023: 54_000, 2024: 56_100 }, "ipeds"));
    const sticker = cellByKey(band(rows, "public"), "sticker");
    expect(sticker.label).toBe("Sticker price");
    expect(sticker.sourceLabel).toBe("2024-25 IPEDS");
    expect(sticker.caption).toBe("Living on campus, before aid");
    expect(sticker.lines).toEqual([
      expect.objectContaining({ label: "In-state", value: "$79,800", deltaText: "+$8,600 since 2022\u201323" }),
      expect.objectContaining({ label: "Out-of-state", value: "$56,100", deltaText: "+$4,100 since 2022\u201323" }),
    ]);
    expect(sticker.lines!.every((line) => line.sparkline != null)).toBe(true);
    // Both lines render with the same markup, so neither is primary.
    const html = render([sticker]);
    const values = html.match(/<span class="nums cd-ribbon__value">[^<]*<\/span>/g);
    expect(values).toEqual([
      '<span class="nums cd-ribbon__value">$79,800</span>',
      '<span class="nums cd-ribbon__value">$56,100</span>',
    ]);
    expect(html.match(/data-testid="band-spark-sticker"/g)).toHaveLength(2);
    expect(html).toContain("In-state");
    expect(html).toContain("Out-of-state");
  });

  it("labels whichever price a public college has when only one exists", () => {
    const base = fullSchool().filter((row) => !row.metric_key.startsWith("sticker_price"));
    const onlyIn = cellByKey(band([...base, ...series("sticker_price_in_state", { 2024: 30_005 }, "ipeds")], "public"), "sticker");
    expect(onlyIn.label).toBe("In-state sticker price");
    expect(onlyIn.lines).toBeNull();
    const onlyOut = cellByKey(band([...base, ...series("sticker_price_out_of_state", { 2024: 60_505 }, "ipeds")], "public"), "sticker");
    expect(onlyOut.label).toBe("Out-of-state sticker price");
    expect(onlyOut.value).toBe("$60,505");
  });

  it("names the older year on a line when the two prices come from different years", () => {
    const base = fullSchool().filter((row) => !row.metric_key.startsWith("sticker_price"));
    const rows = [
      ...base,
      ...series("sticker_price_in_state", { 2024: 30_005 }, "ipeds"),
      ...series("sticker_price_out_of_state", { 2023: 58_000 }, "ipeds"),
    ];
    const sticker = cellByKey(band(rows, "public"), "sticker");
    expect(sticker.sourceLabel).toBe("2024-25 IPEDS");
    expect(sticker.lines!.map((line) => line.label)).toEqual(["In-state", "Out-of-state (2023\u201324)"]);
  });

  it("keeps the dual sticker cell within eight cells and away from the grant", () => {
    const rows = fullSchool()
      .filter((row) => row.metric_key !== "sticker_price_out_of_state")
      .concat(series("sticker_price_out_of_state", { 2022: 52_000, 2023: 54_000, 2024: 56_100 }, "ipeds"));
    for (const drop of [null, "avg_net_price", "retention_rate", "sat_25"] as const) {
      const cells = band(drop ? rows.filter((row) => row.metric_key !== drop) : rows, "public");
      expect(cells.length).toBeLessThanOrEqual(MAX_BAND_CELLS);
      const g = cells.findIndex((cell) => cell.key === "need_grant");
      const s = cells.findIndex((cell) => cell.key === "sticker");
      expect(cellByKey(cells, "sticker").lines).toHaveLength(2);
      expect(g).toBeGreaterThan(-1);
      expect(cellsTouch(g, s, cells.length)).toBe(false);
    }
  });

  it("shows one published price for a private college even when IPEDS has both", () => {
    const rows = fullSchool()
      .filter((row) => row.metric_key !== "sticker_price_out_of_state")
      .concat(series("sticker_price_out_of_state", { 2022: 52_000, 2023: 54_000, 2024: 56_100 }, "ipeds"));
    for (const control of ["private", "unknown"] as const) {
      const sticker = cellByKey(band(rows, control), "sticker");
      expect(sticker.label).toBe("Published sticker price");
      expect(sticker.lines).toBeNull();
      expect(sticker.value).toBe("$79,800");
      expect(render([sticker])).not.toMatch(/in-state|out-of-state/i);
    }
  });

  it("reads public or private from the IPEDS control label", () => {
    const fact = (field_key: string, value_label: string) => ({ field_key, value_label });
    expect(schoolControl([fact("control", "Public")])).toBe("public");
    expect(schoolControl([fact("control", "Private not-for-profit")])).toBe("private");
    expect(schoolControl([fact("sector", "Public, 4-year or above")])).toBe("public");
    expect(schoolControl([])).toBe("unknown");
    expect(schoolControl(undefined)).toBe("unknown");
  });

  it("uses plain labels and none of the banned analytical terms", () => {
    const cells = band(fullSchool(), "public");
    expect(cellByKey(cells, "admit_rate").label).toBe("Share of applicants admitted");
    expect(cellByKey(cells, "enrolled_share").label).toBe("Share of admitted students who enrolled");
    expect(cellByKey(cells, "retention").label).toBe("First-year students who return");
    const html = render(cells);
    expect(html).not.toMatch(BANNED);
    const rows = fullSchool().filter((row) => row.metric_key !== "retention_rate");
    expect(render(band(rows))).not.toMatch(BANNED);
  });
});

// ── Numbers, changes and lines ──────────────────────────────────────────────

describe("values, changes and sparklines", () => {
  it("formats the admit rate exactly as /acceptance-rate does and states change in points", () => {
    const cells = band(fullSchool());
    const admit = cellByKey(cells, "admit_rate");
    expect(admit.value).toBe(pct(0.24));
    expect(admit.caption).toBe("12,480 of 52,000 applicants");
    expect(admit.deltaText).toBe("−7 pts since fall 2022");
    expect(admit.deltaText).not.toMatch(/%/);
    expect(admit.sourceHref).toBe("/schools/example/2025-26#sec-C");
  });

  it("takes the change from the shown, rounded values", () => {
    const rows = series("admit_rate", { 2022: 0.31049, 2023: 0.3, 2024: 0.27, 2025: 0.23951 });
    // Shown as 31.0% and 24.0%, so the change reads 7 points, not 7.1.
    expect(cellByKey(band(rows), "admit_rate").deltaText).toBe("−7 pts since fall 2022");
  });

  it("needs three passing years for a sparkline", () => {
    const two = band(series("admit_rate", { 2024: 0.3, 2025: 0.28 }));
    expect(two[0].sparkline).toBeNull();
    expect(two[0].deltaText).toBeNull();
    const three = band(series("admit_rate", { 2023: 0.3, 2024: 0.29, 2025: 0.28 }));
    expect(three[0].sparkline?.segments).toHaveLength(1);
    expect(three[0].sparkline?.yearSpan).toBe("2023–24 to 2025–26");
  });

  it("never draws a line or a change for level-only Scorecard figures", () => {
    // Even if the table ever held several releases, net price and earnings stay levels.
    const inWindow = [
      ...series("avg_net_price", { 2022: 19_000, 2023: 20_000, 2024: 21_500 }, "scorecard"),
      ...series("earnings_10yr_median", { 2022: 70_000, 2023: 75_000, 2024: 81_000 }, "scorecard"),
    ];
    const cells = band(inWindow);
    expect(keys(cells)).toEqual(["net_price", "earnings"]);
    for (const cell of cells) {
      expect(cell.sparkline).toBeNull();
      expect(cell.deltaText).toBeNull();
    }
    const html = render(band(inWindow));
    expect(html).not.toContain("band-spark-");
    expect(html).toContain(netPriceShort("private"));
  });

  it("breaks the line at a missing year and never joins the years around it", () => {
    const gapped = band(series("admit_rate", { 2022: 0.31, 2023: 0.3, 2025: 0.26, 2026: 0.24 }))[0];
    expect(gapped.sparkline?.segments.map((s) => s.map((p) => p.x))).toEqual([
      [2022, 2023],
      [2025, 2026],
    ]);
    // Same source on both sides of the gap: the change spans the whole run, like the year span.
    expect(gapped.deltaText).toBe("−7 pts since fall 2022");
    const { paths } = sparklinePaths(gapped.sparkline!.segments, 44, 14);
    expect(paths).toHaveLength(2);
    expect(paths.every((d) => (d.match(/M/g) ?? []).length === 1)).toBe(true);
    const html = render([gapped]);
    expect(html.match(/<path /g)).toHaveLength(2);

    // Reinsertion: fill the missing year and the same data draws one line.
    const filled = band(series("admit_rate", { 2022: 0.31, 2023: 0.3, 2024: 0.28, 2025: 0.26, 2026: 0.24 }))[0];
    expect(filled.sparkline?.segments).toHaveLength(1);
    expect(render([filled]).match(/<path /g)).toHaveLength(1);
  });

  it("draws an interpolated path only if the gap is bridged (guards sparklinePaths itself)", () => {
    const segments = [
      [
        { x: 2022, y: 31 },
        { x: 2023, y: 30 },
      ],
      [
        { x: 2025, y: 26 },
        { x: 2026, y: 24 },
      ],
    ];
    const { paths } = sparklinePaths(segments, 44, 14);
    // x for 2023 and 2025 on a 2022–2026 axis.
    const x2023 = (1.5 + (1 / 4) * 41).toFixed(2);
    const x2025 = (1.5 + (3 / 4) * 41).toFixed(2);
    for (const d of paths) expect(d.includes(x2023) && d.includes(x2025)).toBe(false);
  });

  it("draws one end dot, not two, when the newest run is a single year", () => {
    const cell = band(series("admit_rate", { 2022: 0.31, 2023: 0.3, 2025: 0.26 }))[0];
    const html = render([cell]);
    expect(html.match(/<circle /g)).toHaveLength(1);
    expect(html.match(/<path /g)).toHaveLength(1);
  });

  it("splits retention where the source switches from CDS B22 to IPEDS and says so", () => {
    const rows = [
      ...series("retention_rate", { 2022: 0.9, 2023: 0.91 }),
      ...series("retention_rate", { 2024: 0.93 }, "ipeds"),
    ];
    const cell = band(rows)[0];
    expect(cell.key).toBe("retention");
    expect(cell.sourceLabel).toBe("2024-25 IPEDS");
    expect(cell.sparkline?.segments.map((s) => s.length)).toEqual([2, 1]);
    expect(cell.note).toMatch(/source changes from the school's Common Data Set to federal IPEDS data/);
    // No change across a source switch: the newest run has one year.
    expect(cell.deltaText).toBeNull();
    const html = render([cell]);
    expect(html.match(/<path /g)).toHaveLength(1);
    expect(html).toContain("Line breaks where the source changes");
  });

  it("keeps Scorecard levels from releases before fall 2022", () => {
    const rows = [
      trendRow("avg_net_price", 2020, 18_400, "scorecard"),
      trendRow("earnings_10yr_median", 2020, 66_000, "scorecard"),
    ];
    const cells = band(rows);
    expect(keys(cells)).toEqual(["net_price", "earnings"]);
    expect(cellByKey(cells, "net_price").sourceLabel).toBe("Scorecard");
  });

  it("drops CDS cells for an administrative unit", () => {
    const cells = band(fullSchool(), "private", true);
    expect(keys(cells).sort()).toEqual(["earnings", "net_price", "sticker"].sort());
  });
});

// ── Fallback before the table has rows ──────────────────────────────────────

describe("fallback band", () => {
  const latestFacts: SchoolYearFacts = {
    document_id: "doc-2025",
    school_id: "example",
    ipeds_id: "100001",
    canonical_year: "2025-26",
    sub_institutional: null,
    yearStart: 2025,
    dataQualityFlag: null,
    applied: 52_000,
    admitted: 12_480,
    enrolledFirstYear: 3_744,
    acceptanceRate: null,
    satCompositeP25: 1350,
    satCompositeP75: 1520,
    actCompositeP25: 31,
    actCompositeP75: 34,
    satSubmitRate: null,
    actSubmitRate: null,
    edApplicants: null,
    edAdmitted: null,
    waitListOffered: null,
    waitListAccepted: null,
    waitListAdmitted: null,
  };
  const scorecard = {
    avg_net_price: 21_500,
    retention_rate_ft: 0.97,
    earnings_10yr_median: 81_000,
    scorecard_data_year: "2022-23",
  } as ScorecardSummary;
  const federalFacts = [
    { field_key: "control", value_label: "Private not-for-profit", value_numeric: null, data_year: 2024, collection_year: "2024-25" },
    { field_key: "total_price_in_state_on_campus", value_label: null, value_numeric: 79_800, data_year: 2024, collection_year: "2024-25" },
  ] as SchoolFactUnifiedRow[];

  it("shows the hub's existing gated latest values with no line or change", () => {
    const cells = buildFallbackBandCells({
      schoolName: "Example College",
      schoolId: "example",
      latestFacts,
      scorecard,
      federalFacts,
      control: schoolControl(federalFacts),
    });
    expect(cellByKey(cells, "admit_rate").value).toBe(pct(12_480 / 52_000));
    expect(cellByKey(cells, "admit_rate").sourceLabel).toBe("2025-26 CDS");
    expect(cellByKey(cells, "enrolled_share").value).toBe(pct(3_744 / 12_480));
    expect(cellByKey(cells, "sat").value).toBe("1350–1520");
    expect(cellByKey(cells, "act").value).toBe("31–34");
    expect(cellByKey(cells, "retention").value).toBe("97%");
    expect(cellByKey(cells, "sticker").label).toBe("Published sticker price");
    expect(cellByKey(cells, "sticker").value).toBe("$79,800");
    expect(cellByKey(cells, "net_price").value).toBe("$21,500");
    expect(cells.length).toBeLessThanOrEqual(MAX_BAND_CELLS);
    for (const cell of cells) {
      expect(cell.sparkline).toBeNull();
      expect(cell.deltaText).toBeNull();
    }
    expect(render(cells)).not.toMatch(BANNED);
  });

  it("shows the same values as the old hub ribbon for the metrics both show", () => {
    const inputs = { schoolId: "example", latestFacts, scorecard, federalFacts };
    const band = buildFallbackBandCells({ schoolName: "Example College", ...inputs, control: schoolControl(federalFacts) });
    const ribbon = buildHubRibbonCells({ ...inputs, shownFacts: [latestFacts] });
    const old = (key: string) => ribbon.find((cell) => cell.key === key)?.value;
    expect(cellByKey(band, "admit_rate").value).toBe(old("hub-acceptance"));
    expect(cellByKey(band, "enrolled_share").value).toBe(old("hub-yield"));
    expect(cellByKey(band, "sat").value).toBe(old("hub-sat"));
    expect(cellByKey(band, "act").value).toBe(old("hub-act"));
    expect(cellByKey(band, "retention").value).toBe(old("hub-retention"));
    expect(cellByKey(band, "net_price").value).toBe(old("hub-net-price"));
  });

  it("shows both public sticker prices with equal weight on the fallback path too (D3: B)", () => {
    const publicFacts = [
      { field_key: "control", value_label: "Public", value_numeric: null, data_year: 2024, collection_year: "2024-25" },
      { field_key: "total_price_in_state_on_campus", value_label: null, value_numeric: 30_005, data_year: 2024, collection_year: "2024-25" },
      { field_key: "total_price_out_of_state_on_campus", value_label: null, value_numeric: 60_505, data_year: 2024, collection_year: "2024-25" },
    ] as SchoolFactUnifiedRow[];
    const cells = buildFallbackBandCells({
      schoolName: "Example College",
      schoolId: "example",
      latestFacts,
      scorecard,
      federalFacts: publicFacts,
      control: schoolControl(publicFacts),
    });
    const sticker = cellByKey(cells, "sticker");
    expect(sticker.label).toBe("Sticker price");
    expect(sticker.sourceLabel).toBe("2024-25 IPEDS");
    expect(sticker.lines).toEqual([
      { label: "In-state", value: "$30,005", deltaText: null, sparkline: null },
      { label: "Out-of-state", value: "$60,505", deltaText: null, sparkline: null },
    ]);
    expect(cells.length).toBeLessThanOrEqual(MAX_BAND_CELLS);
    // The private fallback above still shows one published price.
    const privateCells = buildFallbackBandCells({ schoolName: "Example College", schoolId: "example", latestFacts, scorecard, federalFacts, control: "private" });
    expect(cellByKey(privateCells, "sticker").lines).toBeNull();
  });

  it("renders nothing when there is nothing to show", () => {
    const cells = buildFallbackBandCells({ schoolName: "Example College", schoolId: "example", latestFacts: null, control: "unknown" });
    expect(cells).toEqual([]);
    expect(render(cells)).toBe("");
  });
});

describe("admit-rate deep link (#622)", () => {
  const cells = buildFallbackBandCells({
    schoolName: "Example College",
    schoolId: "example",
    latestFacts: { canonical_year: "2025-26", applied: 1000, admitted: 240, enrolledFirstYear: 60 } as SchoolYearFacts,
    control: "private",
  });

  it("names the acceptance-rate page in the admit-rate cell only, without promising a full history", () => {
    const html = renderToStaticMarkup(
      <MetricBand cells={cells} ariaLabel="Example" acceptanceRateHref="/schools/example/acceptance-rate" />,
    );
    expect(html.match(/band-deep-link-/g)).toHaveLength(1);
    const admit = html.slice(html.indexOf('data-testid="band-cell-admit_rate"'), html.indexOf('data-testid="band-cell-enrolled_share"'));
    // Plain text only: the visible label is the accessible name.
    const link = admit.match(/<a[^>]*href="\/schools\/example\/acceptance-rate"[^>]*>([^<]*)<\/a>/);
    expect(link?.[1]).toBe("Acceptance rate by year →");
    // The source label still names the CDS year and still links to the year page.
    expect(admit).toMatch(/href="\/schools\/example\/2025-26#sec-C">2025-26 CDS</);
  });

  it("renders no link without an href", () => {
    expect(renderToStaticMarkup(<MetricBand cells={cells} ariaLabel="Example" />)).not.toContain("band-deep-link-");
  });

  it("renders the Early Decision editorial spotlight only when verified binding ED exists (and omits empty ED boxes otherwise)", () => {
    const withoutEd = renderToStaticMarkup(<MetricBand cells={cells} ariaLabel="Example" />);
    expect(withoutEd).not.toContain('data-testid="early-decision-spotlight"');
    expect(withoutEd).not.toMatch(/No binding ED/i);

    const withEd = renderToStaticMarkup(
      <MetricBand
        cells={cells}
        ariaLabel="Example"
        earlyDecision={{
          fall: 2025,
          academicYear: "2025–26",
          edRateText: "14.9%",
          edCountsText: "296 of 1,985 early decision applicants",
          edAdmitShareText: "31%",
          edAdmitShareDetail: "296 of 957 total offers",
          overallRateText: "6.8%",
          overallCountsText: "957 of 14,045 total applicants",
          planLabel: "Binding Early Decision",
          earlyDecisionHref: "/schools/bowdoin/early-decision",
        }}
      />,
    );
    expect(withEd).toContain('data-testid="early-decision-spotlight"');
    expect(withEd).toContain("Share of admission offers made through ED");
    expect(withEd).toContain("14.9%");
    expect(withEd).toContain("31%");
    expect(withEd).toContain("/schools/bowdoin/early-decision");
    expect(withEd).not.toMatch(BANNED);

    const dedupedEd = renderToStaticMarkup(
      <MetricBand
        cells={cells}
        ariaLabel="Example"
        earlyDecision={{
          fall: 2025,
          academicYear: "2025–26",
          edRateText: "14.9%",
          edCountsText: "296 of 1,985 early decision applicants",
          edAdmitShareText: "31%",
          edAdmitShareDetail: "296 of 957 total offers",
          overallRateText: "6.8%",
          overallCountsText: "957 of 14,045 total applicants",
          planLabel: "Binding Early Decision",
          earlyDecisionHref: "/schools/bowdoin/early-decision",
          hasEdCaution: true,
        }}
      />,
    );
    expect(dedupedEd).toContain("see Keep in mind above");
    expect(dedupedEd).not.toContain("does not tell us whether applying early improves");
  });

  it("renders accessible On this page jump nav only when 2+ destinations exist", () => {
    const withOne = renderToStaticMarkup(
      <MetricBand cells={cells} ariaLabel="Example" sectionLinks={[{ href: "#outcomes", label: "Outcomes" }]} />,
    );
    expect(withOne).not.toContain('data-testid="on-this-page-nav"');

    const withLinks = renderToStaticMarkup(
      <MetricBand
        cells={cells}
        ariaLabel="Example"
        sectionLinks={[
          { href: "#early-decision", label: "Early Decision" },
          { href: "#original-reports", label: "Original reports" },
          { href: "#outcomes", label: "Outcomes" },
        ]}
      />,
    );
    expect(withLinks).toContain('aria-label="On this page"');
    expect(withLinks).toContain('href="#early-decision"');
    expect(withLinks).toContain('href="#original-reports"');
  });

  it("uses Average in-state net price for public colleges and surfaces the out-of-state gap visibly", () => {
    const publicCells = buildTrendBandCells({
      schoolId: "purdue-university",
      schoolName: "Purdue University",
      rows: fullSchool(),
      control: "public",
      outOfState: { school: "Purdue University", gap: 18802, year: "2024–25" },
      scorecard: { avg_net_price: 12119 } as unknown as ScorecardSummary,
    });
    const html = renderToStaticMarkup(<MetricBand cells={publicCells} ariaLabel="Purdue key figures" />);
    expect(html).toContain("Average in-state net price");
    expect(html).toContain("Out-of-state published cost is $18,802 higher (2024–25 IPEDS, before aid)");
  });

  it("builds verified IPEDS + Scorecard baseline cells for directory-only profiles without claiming CDS", () => {
    const federalFacts = [
      {
        field_key: "applicants_total",
        data_year: 2024,
        collection_year: "2024–25",
        value_label: null,
        value_numeric: 1576,
      },
      {
        field_key: "admissions_total",
        data_year: 2024,
        collection_year: "2024–25",
        value_label: null,
        value_numeric: 1325,
      },
      {
        field_key: "total_price_in_state_on_campus",
        data_year: 2024,
        collection_year: "2024–25",
        value_label: null,
        value_numeric: 54470,
      },
    ] as SchoolFactUnifiedRow[];
    const scorecard = {
      avg_net_price: 18420,
      graduation_rate_6yr: 0.65,
      scorecard_data_year: "2022–23",
    } as unknown as ScorecardSummary;

    const dirCells = buildDirectoryFederalBandCells({
      control: "private",
      federalFacts,
      scorecard,
      outOfState: null,
    });
    expect(dirCells.map((c) => c.key)).toEqual(["admit_rate", "grad_rate_6yr", "sticker", "net_price"]);
    expect(dirCells[0]?.value).toBe("84.1%");
    expect(dirCells[0]?.sourceLabel).toBe("2024–25 IPEDS");
    const html = renderToStaticMarkup(
      <MetricBand
        cells={dirCells}
        ariaLabel="Goshen federal baseline"
        eyebrow="Federal baseline figures · IPEDS & College Scorecard"
      />,
    );
    expect(html).toContain("84.1%");
    expect(html).toContain("$54,470");
    expect(html).toContain("Federal baseline figures");
    expect(html).not.toMatch(/Common Data Set|\bCDS\b/);
  });
});
