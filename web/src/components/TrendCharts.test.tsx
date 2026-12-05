import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CPI_NOTE, DOLLAR_TOGGLE, TrendCharts } from "./TrendCharts";
import { TrendPanelGroup } from "./TrendPanelGroup";
import { fullSchool, series } from "@/lib/__fixtures__/trend-row-fixtures";
import {
  admissionsChartData,
  costAidChartData,
  indexLine,
  linePaths,
  logTicks,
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
      expect(html).toContain("Applicants, admitted and enrolled");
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
    const paths = html.match(/ d="M[^"]*"/g) ?? [];
    expect(paths).toHaveLength(6);
    for (const d of paths) expect((d.match(/M/g) ?? []).length).toBe(1);
    // The empty year still has a slot on the axis and in the table.
    expect(html).toContain(">2024</text>");
    expect(render(rows)).toMatch(/Fall 2024<\/th><td class="nums">—/);

    // Reinsertion: put fall 2024 back and each line is one path again.
    const filled = admissionRows({
      2022: [40_000, 12_000, 3_600],
      2023: [44_000, 12_100, 3_650],
      2024: [48_000, 12_200, 3_700],
      2025: [52_000, 12_480, 3_744],
      2026: [55_000, 12_400, 3_700],
    });
    expect(panelHtml(render(filled), "admissions-counts").match(/ d="M[^"]*"/g)).toHaveLength(3);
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

  it("indexes each count line to its own first year and offers a log scale", () => {
    const data = admissionsChartData(fullSchool())!;
    const applicants = data.counts!.lines.find((l) => l.key === "applicants")!;
    const indexed = indexLine(applicants);
    expect(indexed.segments[0].map((p) => Math.round(p.value))).toEqual([100, 110, 120, 130]);
    expect(plotPanel(data.counts!, "indexed").format).toBe("index");
    const log = plotPanel(data.counts!, "log");
    expect(log.scale).toBe("log");
    expect(log.lines[0].segments).toEqual(data.counts!.lines[0].segments);
    expect(logTicks(3_600, 52_000)).toEqual([2_000, 5_000, 10_000, 20_000, 50_000, 100_000]);
  });

  it("renders the indexed view by default with a readout of exact values", () => {
    const html = render(fullSchool());
    expect(html).toContain('aria-pressed="true"');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Indexed</);
    expect(html).toContain("Fall 2025: Applicants 52,000 (index 130); Admitted 12,480");
    expect(html).toContain("Exact admissions data");
    expect(html).toContain("<details");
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

  it("defaults to nominal dollars and names CPI-U and its base year on the toggle", () => {
    const html = render(rows, "public");
    expect(html).toContain("Nominal dollars: each year as published");
    expect(html).toContain(`${CPI_U_BASE_YEAR} dollars (CPI-U)`);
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
    expect(html).toContain("2022–23: Average need-based grant $48,000 ($52,804 adjusted).");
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
  it("leaves zero and negative counts off a log scale, breaking the line there", () => {
    const panel: ChartPanel = {
      id: "p",
      title: "Counts",
      sourceLabel: "",
      axis: "fall",
      format: "count",
      transform: "counts",
      lines: [
        {
          key: "applicants",
          label: "Applicants",
          style: "ink",
          segments: [
            [
              { yearStart: 2022, value: 100 },
              { yearStart: 2023, value: 0 },
              { yearStart: 2024, value: 200 },
              { yearStart: 2025, value: -5 },
              { yearStart: 2026, value: 300 },
            ],
          ],
        },
      ],
    };
    const log = plotPanel(panel, "log");
    expect(log.lines[0].segments.map((s) => s.map((p) => p.yearStart))).toEqual([[2022], [2024], [2026]]);
    const g = panelGeometry(log, yearSlots(panel));
    expect(g.ticks.every((t) => t > 0 && Number.isFinite(t))).toBe(true);
    expect(Number.isFinite(g.y(100))).toBe(true);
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
