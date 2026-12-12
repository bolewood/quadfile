import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CPI_NOTE, DOLLAR_TOGGLE, TrendCharts } from "./TrendCharts";
import { TrendPanelGroup } from "./TrendPanelGroup";
import { fullSchool, series } from "@/lib/__fixtures__/trend-row-fixtures";
import {
  admissionsChartData,
  costAidChartData,
  linePaths,
  formatValue,
  niceLinearTicks,
  panelGeometry,
  plotPanel,
  tickStep,
  yearSlots,
  type ChartPanel,
} from "@/lib/trend-charts";
import { CPI_U_BASE_YEAR, toBaseYearDollars } from "@/lib/cpi-u";
import type { SchoolTrendYearRow } from "@/lib/trend-years";

const BANNED = /\byield\b|draw rate|carnegie|extracted|canonical year/i;

function render(rows: SchoolTrendYearRow[], control: "public" | "private" | "unknown" = "private"): string {
  return renderToStaticMarkup(<TrendCharts schoolName="Example College" rows={rows} control={control} />);
}

/** The markup of one panel figure. */
function panelHtml(html: string, id: string): string {
  const start = html.indexOf(`data-testid="trend-panel-${id}"`);
  if (start === -1) throw new Error(`no panel ${id}`);
  return html.slice(start, html.indexOf("</figure>", start));
}

function admissionRows(years: Record<number, [number, number, number]>): SchoolTrendYearRow[] {
  const pick = (i: 0 | 1 | 2) => Object.fromEntries(Object.entries(years).map(([y, v]) => [y, v[i]]));
  const rate = Object.fromEntries(Object.entries(years).map(([y, [a, b]]) => [y, b / a]));
  const share = Object.fromEntries(Object.entries(years).map(([y, [, b, c]]) => [y, c / b]));
  return [
    ...series("applicants", pick(0)),
    ...series("admitted", pick(1)),
    ...series("enrolled", pick(2)),
    ...series("admit_rate", rate),
    ...series("enrolled_share", share),
  ];
}

describe("TrendCharts visibility", () => {
  it("renders nothing with fewer than two gated years", () => {
    expect(render(admissionRows({ 2025: [50_000, 12_000, 3_000] }))).toBe("");
    expect(render([])).toBe("");
  });

  it("shows admissions with two years, and no endowment chart or summary paragraph", () => {
    const html = render(admissionRows({ 2024: [48_000, 12_000, 3_000], 2025: [50_000, 12_500, 3_100] }));
    expect(html).toContain("Admissions over time");
    expect(html).not.toMatch(/endowment/i);
    expect(html).not.toContain("trend-cost-aid");
  });

  it("uses plain labels and none of the banned analytical terms", () => {
    for (const control of ["public", "private"] as const) {
      const html = render(fullSchool(), control);
      expect(html).toContain("Change since Fall 2022");
      expect(html).not.toMatch(BANNED);
    }
  });
});

describe("admissions over time", () => {
  it("breaks every line at a missing year instead of interpolating", () => {
    const rows = admissionRows({
      2022: [40_000, 12_000, 3_600],
      2023: [44_000, 12_100, 3_650],
      2025: [52_000, 12_480, 3_744],
      2026: [55_000, 12_400, 3_700],
    });
    const data = admissionsChartData(rows)!;
    expect(yearSlots(data.counts!)).toEqual([2022, 2023, 2024, 2025, 2026]);
    for (const line of data.counts!.lines) {
      expect(line.segments.map((s) => s.map((p) => p.yearStart))).toEqual([
        [2022, 2023],
        [2025, 2026],
      ]);
    }
    const html = panelHtml(render(rows), "admissions-counts");
    // Three lines, two runs each: six paths, each a single subpath.
    const paths = html.match(/<path d="M[^"]*" data-series=/g) ?? [];
    expect(paths).toHaveLength(6);
    for (const d of paths) expect((d.match(/M/g) ?? []).length).toBe(1);
    // The empty year still has a slot on the axis and in the table.
    expect(html).toContain('<span class="rt-xtick__long">2024</span>');
    expect(render(rows)).toMatch(/Fall 2024<\/th><td class="nums">—/);

    // Reinsertion: put fall 2024 back and each line is one path again.
    const filled = admissionRows({
      2022: [40_000, 12_000, 3_600],
      2023: [44_000, 12_100, 3_650],
      2024: [48_000, 12_200, 3_700],
      2025: [52_000, 12_480, 3_744],
      2026: [55_000, 12_400, 3_700],
    });
    expect(panelHtml(render(filled), "admissions-counts").match(/<path d="M[^"]*" data-series=/g)).toHaveLength(3);
  });

  it("draws one subpath per segment and never joins across a gap (path builder)", () => {
    const segments = [
      [
        { yearStart: 2022, value: 1 },
        { yearStart: 2023, value: 2 },
      ],
      [
        { yearStart: 2025, value: 3 },
        { yearStart: 2026, value: 4 },
      ],
    ];
    const x = (y: number) => y - 2000;
    const paths = linePaths(segments, { x, y: (v) => v });
    expect(paths).toEqual(["M22.0,1.0 L23.0,2.0", "M25.0,3.0 L26.0,4.0"]);
    // A lone point is a dot, not a path.
    expect(linePaths([[{ yearStart: 2024, value: 1 }]], { x, y: (v) => v })).toEqual([]);
  });

  it("charts change since the shared base year with signed end labels and no scale toggle", () => {
    const html = render(fullSchool());
    const card = html.slice(html.indexOf('data-testid="trend-admissions"'), html.indexOf('data-testid="trend-cost-aid"'));
    expect(card).toContain("Change since Fall 2022");
    expect(card).toContain("have changed since Fall 2022, as the school reported in its Common Data Set.");
    expect(card).toContain("Common Data Set, Fall 2022–2025");
    expect(card).toContain("Fall 2022 = 0%");
    // End labels: 40,000 → 52,000 is +30%; 12,400 → 12,480 and 3,720 → 3,744 are both +1%.
    expect(card.match(/class="ac-end ac-end--[a-z]+"[^>]*>([^<]+)</g)?.map((m) => m.split(">").at(-1)!.slice(0, -1))).toEqual([
      "+30%",
      "+1%",
      "+1%",
    ]);
    // Signed y ticks with a true minus sign, and a 0% that is never "+0%".
    expect(card).toContain(">0%</span>");
    expect(card).not.toMatch(/[+−-]0%/);
    // No toggle, no index vocabulary, no width cap on the admissions card.
    expect(card).not.toMatch(/indexed|log scale|index \d|aria-pressed|max-width:560/i);
    expect(card).toContain("Exact admissions data");
    expect(card).toContain("<details");
  });

  it("server-renders the latest year in the actual-counts ledger", () => {
    const html = render(fullSchool());
    const ledger = html.slice(html.indexOf('data-testid="trend-admissions-ledger"'));
    expect(ledger).toContain("Fall 2022 → Fall 2025");
    expect(ledger).toContain("40,000 → 52,000");
    expect(ledger).toContain("12,400 → 12,480");
    expect(ledger).toContain("3,720 → 3,744");
    expect(ledger).toContain("In Fall 2025, 52,000 students applied for 3,744 enrolled seats.");
    expect(ledger).toMatch(/<label for="[^"]+">Inspect year<\/label><select[^>]*disabled/);
    // The ledger is the exact readout: no duplicate readout paragraph under the chart.
    expect(html).not.toContain("trend-panel__readout\" aria-live=\"polite\">Fall 2025: Applicants");
  });
});

describe("cost and aid", () => {
  // IPEDS ends a year before the CDS: 2021-22 to 2024-25 against 2022-23 to 2025-26.
  const rows = [
    ...series("sticker_price_in_state", { 2022: 71_200, 2023: 74_000, 2024: 79_800 }, "ipeds"),
    ...series("sticker_price_out_of_state", { 2022: 52_000, 2023: 54_000, 2024: 56_100 }, "ipeds"),
    ...series("avg_need_grant", { 2022: 48_000, 2023: 50_000, 2024: 52_500, 2025: 55_000 }),
  ];

  it("gives sticker price and the grant separate panels with their own year axes", () => {
    const data = costAidChartData(rows, "public")!;
    expect(yearSlots(data.sticker!)).toEqual([2022, 2023, 2024]);
    expect(yearSlots(data.grant!)).toEqual([2022, 2023, 2024, 2025]);
    const html = render(rows, "public");
    const sticker = panelHtml(html, "cost-sticker");
    const grant = panelHtml(html, "cost-grant");
    expect(sticker).not.toContain("2025–26");
    expect(grant).toContain("2025–26");
    expect(sticker.match(/<svg/g)).toHaveLength(1);
    expect(grant.match(/<svg/g)).toHaveLength(1);
    expect(sticker).toContain("IPEDS, 2022–23 to 2024–25");
    expect(grant).toContain("Common Data Set, 2022–23 to 2025–26");
  });

  it("labels public in-state and out-of-state lines, and one published price for private colleges", () => {
    const publicHtml = panelHtml(render(rows, "public"), "cost-sticker");
    expect(publicHtml).toContain("In-state");
    expect(publicHtml).toContain("Out-of-state");
    const privateHtml = panelHtml(render(rows, "private"), "cost-sticker");
    expect(privateHtml).toContain("Published sticker price");
    expect(privateHtml).not.toMatch(/in-state|out-of-state/i);
  });

  it("names who receives the grant", () => {
    expect(panelHtml(render(rows), "cost-grant")).toContain(
      "Average need-based grant (students receiving need-based aid)",
    );
  });

  it("defaults to amounts as published, with plain toggle labels and the base year", () => {
    const html = render(rows, "public");
    const card = html.slice(html.indexOf('data-testid="trend-cost-aid"'));
    expect(card).toMatch(/aria-pressed="true">As published</);
    expect(card).toMatch(new RegExp(`aria-pressed="false">In ${CPI_U_BASE_YEAR} dollars<`));
    expect(card).toContain("As published each year, not adjusted for inflation.");
    expect(card).not.toMatch(/Nominal|\(CPI-U\)</);
    expect(html).toContain("Exact cost and aid data");
    // The table carries both the nominal and the adjusted figure.
    expect(html).toContain(`Average need-based grant, ${CPI_U_BASE_YEAR} dollars`);
    expect(html).toContain(`$${Math.round(toBaseYearDollars(48_000, 2022)!).toLocaleString("en-US")}`);
  });

  it("adjusts with CPI-U accurately and names the deflator and base year", () => {
    const data = costAidChartData(rows, "private")!;
    const plotted = plotPanel(data.grant!, "cpi");
    const values = plotted.lines[0].segments.flat().map((p) => Math.round(p.value));
    expect(values).toEqual([
      Math.round((48_000 * 321.943) / 292.655),
      Math.round((50_000 * 321.943) / 304.702),
      Math.round((52_500 * 321.943) / 313.689),
      55_000,
    ]);
    expect(values[0]).toBe(52_804);
    const html = renderToStaticMarkup(
      <TrendPanelGroup panels={[data.grant!]} toggle={{ ...DOLLAR_TOGGLE, initial: "cpi" }} />,
    );
    expect(html).toContain(CPI_NOTE);
    expect(CPI_NOTE).toContain("CPI-U");
    expect(CPI_NOTE).toContain(`${CPI_U_BASE_YEAR} dollars`);
    expect(html).toContain(`2022–23: Average need-based grant $48,000 ($52,804 in ${CPI_U_BASE_YEAR} dollars).`);
  });

  it("leaves years with no published CPI-U off the adjusted line, with a note, instead of extrapolating", () => {
    const withFuture = [...rows, ...series("avg_need_grant", { 2026: 57_000 })];
    const data = costAidChartData(withFuture, "private")!;
    const plotted = plotPanel(data.grant!, "cpi");
    expect(plotted.unadjusted).toEqual([2026]);
    expect(plotted.lines[0].segments.flat().map((p) => p.yearStart)).toEqual([2022, 2023, 2024, 2025]);
    const html = renderToStaticMarkup(
      <TrendPanelGroup panels={[data.grant!]} toggle={{ ...DOLLAR_TOGGLE, initial: "cpi" }} />,
    );
    expect(html).toContain("Not adjusted for 2026–27");
    expect(render(withFuture)).toContain("Not yet published");
  });

  it("hides cost and aid when neither panel has two years", () => {
    expect(costAidChartData(series("avg_need_grant", { 2025: 55_000 }), "private")).toBeNull();
  });
});

describe("chart geometry", () => {
  it("starts dollar and rate axes at zero", () => {
    const data = costAidChartData(fullSchool(), "private")!;
    const g = panelGeometry(plotPanel(data.sticker!, "nominal"), yearSlots(data.sticker!));
    expect(g.ticks[0]).toBe(0);
    expect(g.ticks.at(-1)).toBeGreaterThanOrEqual(79_800);
  });

  it("makes round linear ticks", () => {
    expect(niceLinearTicks(0, 0.35)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(niceLinearTicks(0, 79_800)).toEqual([0, 20_000, 40_000, 60_000, 80_000]);
  });

  it("keeps each panel's own years even when another panel has more", () => {
    const panel: ChartPanel = costAidChartData(fullSchool(), "private")!.sticker!;
    expect(yearSlots(panel)).toEqual([2022, 2023, 2024]);
  });
});

describe("edge cases", () => {
  it("measures every line from the same year when they start in different years", () => {
    const rows = [
      ...series("applicants", { 2022: 10_000, 2023: 11_000, 2024: 12_000, 2025: 15_000 }),
      ...series("admitted", { 2023: 1_000, 2024: 1_050, 2025: 1_100 }),
      ...series("enrolled", { 2023: 500, 2024: 505, 2025: 510 }),
    ];
    const html = render(rows);
    expect(html).toContain("Change since Fall 2023");
    expect(html).toContain("Fall 2023 = 0%");
    // Applicants: 15,000 against 11,000 in 2023, not against its own first year.
    expect(html).toContain("+36%");
    expect(html).toContain("11,000 → 15,000");
    expect(html).not.toContain("+50%");
  });

  it("leaves a line with no positive count off the chart but keeps it in the ledger and table", () => {
    const rows = [
      ...series("applicants", { 2024: 10_000, 2025: 12_000 }),
      ...series("admitted", { 2024: 1_000, 2025: 1_100 }),
      ...series("enrolled", { 2024: 0, 2025: 0 }),
    ];
    const html = render(rows);
    const plot = panelHtml(html, "admissions-counts");
    expect(plot).not.toContain('data-series="enrolled"');
    expect(plot).toContain("Enrolled is not charted");
    expect(html).toMatch(/data-series="enrolled".*Not charted/);
  });

  it("draws no invented axis when no year of a dollar panel has a CPI-U average", () => {
    const data = costAidChartData(series("avg_need_grant", { 2026: 57_000, 2027: 59_000 }), "private")!;
    const plotted = plotPanel(data.grant!, "cpi");
    expect(plotted.unadjusted).toEqual([2026, 2027]);
    expect(plotted.lines[0].segments).toEqual([]);
    expect(panelGeometry(plotted, yearSlots(data.grant!)).ticks).toEqual([]);
    const html = renderToStaticMarkup(
      <TrendPanelGroup panels={[data.grant!]} toggle={{ ...DOLLAR_TOGGLE, initial: "cpi" }} />,
    );
    const svg = html.slice(html.indexOf("<svg"), html.indexOf("</svg>"));
    expect(svg).not.toMatch(/\$0|\$1</);
    expect(html).toContain(
      "Not adjusted for 2026–27 and 2027–28: CPI-U for those years is not published yet, so those points are left off.",
    );
  });

  it("keeps a decimal on rate ticks finer than one point", () => {
    const ticks = niceLinearTicks(0, 0.018);
    const step = tickStep(ticks);
    expect(step).toBeLessThan(0.01);
    const labels = ticks.map((t) => formatValue(t, "rate", { axis: true, step }));
    expect(new Set(labels).size).toBe(labels.length);
    expect(formatValue(0.3, "rate", { axis: true, step: 0.1 })).toBe("30%");
  });

  it("charts admission counts only: no shared-axis rate panel (#631)", () => {
    const html = render(fullSchool());
    expect(html).toContain("trend-panel-admissions-counts");
    expect(html).not.toContain("trend-panel-admissions-rates");
    expect(html).not.toContain("Share admitted and share who enrolled");
    expect(admissionsChartData(fullSchool())).not.toHaveProperty("rates");
  });

  it("shows no admissions chart when only rates have two years (the band carries them)", () => {
    const rows = [
      ...series("admit_rate", { 2023: 0.3, 2024: 0.28, 2025: 0.26 }),
      ...series("applicants", { 2025: 50_000 }),
      ...series("admitted", { 2025: 13_000 }),
    ];
    expect(admissionsChartData(rows)).toBeNull();
    expect(render(rows)).not.toContain("trend-admissions");
  });

  it("shows no admissions chart when counts lack two years of their own", () => {
    const rows = [...series("applicants", { 2022: 40_000 }), ...series("admit_rate", { 2024: 0.3 })];
    expect(admissionsChartData(rows)).toBeNull();
  });
});

describe("Admissions card deep link (#622)", () => {
  it("links to the multi-year acceptance-rate page only when given one", () => {
    expect(render(fullSchool())).not.toContain("trend-admissions-deep-link");
    const html = renderToStaticMarkup(
      <TrendCharts
        schoolName="Example College"
        rows={fullSchool()}
        control="private"
        acceptanceRateHref="/schools/example/acceptance-rate"
      />,
    );
    const card = html.slice(html.indexOf('data-testid="trend-admissions"'));
    const link = card.match(/<a[^>]*data-testid="trend-admissions-deep-link"[^>]*>([^<]*)<\/a>/);
    expect(link?.[0]).toContain('href="/schools/example/acceptance-rate"');
    expect(link?.[1]).toBe("Full multi-year acceptance rate →");
    // In the card head, before the chart.
    expect(card.indexOf("trend-admissions-deep-link")).toBeLessThan(card.indexOf("trend-charts__lede"));
  });
});
