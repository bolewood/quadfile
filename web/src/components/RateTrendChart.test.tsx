import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GpaChart } from "./GpaChart";
import { RateTrendChart } from "./RateTrendChart";
import type { GpaTableRow } from "./GpaTable";
import type { GpaHistory, GpaYear } from "@/lib/c11-gpa";
import { buildRateTrend, fitTicks, formatTick, formatTrendValue, zeroTicks, type TrendSlotInput } from "@/lib/rate-trend";

const slots = (from: number, to: number, gaps: number[] = []): TrendSlotInput[] =>
  Array.from({ length: to - from + 1 }, (_, i) => ({
    yearStart: from + i,
    gap: gaps.includes(from + i) ? { hasReport: true } : null,
  }));

describe("rate trend ticks", () => {
  it("distinguishes a rare admission from zero", () => {
    expect(formatTrendValue(0, "pct")).toBe("0.0%");
    expect(formatTrendValue(1 / 3000, "pct")).toBe("<0.1%");
  });
  it("starts rates at 0% and stops at a round ceiling at or above the highest value", () => {
    expect(zeroTicks(0.334)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
    expect(zeroTicks(0.95)).toEqual([0, 0.5, 1]);
    expect(zeroTicks(0.21)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(zeroTicks(0)).toEqual([0, 0.005, 0.01]);
  });

  it("never prints a rounded-off or repeated tick for selective schools", () => {
    const ticks = zeroTicks(0.09);
    const step = ticks[1] - ticks[0];
    const text = ticks.map((t) => formatTick(t, step, "pct"));
    expect(text).toEqual(["0%", "5%", "10%"]);
    expect(new Set(text).size).toBe(text.length);
    const small = zeroTicks(0.009);
    expect(small.map((t) => formatTick(t, small[1] - small[0], "pct"))).toEqual(["0.0%", "0.5%", "1.0%"]);
  });

  it("hugs GPA averages with a 0.05 or 0.1 step, not from zero, and runs past 4.0 for weighted scales", () => {
    expect(fitTicks(3.72, 3.91)).toEqual([3.7, 3.8, 3.9, 4]);
    expect(fitTicks(3.84, 3.9)).toEqual([3.8, 3.85, 3.9, 3.95]);
    const weighted = fitTicks(4.05, 4.22);
    expect(weighted[0]).toBeGreaterThan(4);
    expect(weighted[weighted.length - 1]).toBeGreaterThanOrEqual(4.22);
    expect(weighted.map((t) => formatTick(t, 0.05, "gpa"))).toEqual(["4.05", "4.10", "4.15", "4.20", "4.25"]);
  });
});

describe("buildRateTrend", () => {
  it("joins only adjacent years: a missing year or a missing point breaks the line", () => {
    const model = buildRateTrend({
      slots: slots(2016, 2024, [2019]),
      series: [
        {
          key: "overall",
          name: "Overall",
          marker: "circle",
          tone: "ink",
          points: [2016, 2017, 2018, 2020, 2021, 2023, 2024].map((y) => ({ yearStart: y, value: 0.2 })),
        },
        { key: "ed", name: "Early decision", marker: "diamond", tone: "accent", points: [{ yearStart: 2020, value: 0.4 }, { yearStart: 2022, value: 0.42 }] },
      ],
      format: "pct",
      domain: "zero",
    });
    expect(model.series[0].paths).toHaveLength(3); // 2016–18, 2020–21, 2023–24
    expect(model.series[1].paths).toHaveLength(0);
    expect(model.markers.filter((m) => m.series === 1)).toHaveLength(2);
    expect(model.slots.find((s) => s.yearStart === 2019)?.readout.parts).toEqual(["Report on file; counts not usable"]);
    expect(model.slots.find((s) => s.yearStart === 2021)?.readout.parts[1]).toBe("Early decision: no usable figure");
  });

  it("gives every visible label room at phone and desktop widths", () => {
    const values = [0.31, 0.3, 0.32, 0.29, 0.31, 0.3, 0.28, 0.27, 0.29, 0.26, 0.25, 0.27, 0.24, 0.23, 0.25];
    const model = buildRateTrend({
      slots: slots(2010, 2024),
      series: [
        { key: "overall", name: "Overall", marker: "circle", tone: "ink", points: values.map((v, i) => ({ yearStart: 2010 + i, value: v })) },
        { key: "ed", name: "Early decision", marker: "diamond", tone: "accent", points: values.map((v, i) => ({ yearStart: 2010 + i, value: v + 0.05 })) },
      ],
      format: "pct",
      domain: "zero",
    });
    expect(model.dense).toBe(true);
    const narrow = model.labels.filter((l) => l.priority < 3 && !l.thinNarrow);
    // The latest year of both series always survives.
    expect(narrow.filter((l) => l.yearStart === 2024)).toHaveLength(2);
    // Two visible labels on the same side never share or neighbour a column at 236px with 15 slots.
    for (const a of narrow) {
      for (const b of narrow) {
        if (a === b || a.place !== b.place) continue;
        const dx = Math.abs(a.x - b.x) * 2.36;
        const dy = Math.abs(a.y - b.y) * 1.8;
        expect(dx >= 40 || dy >= 16, `${a.yearStart}/${b.yearStart}`).toBe(true);
      }
    }
  });
});

describe("labels and markers at phone widths", () => {
  // Lafayette College: in fall 2026 overall (32.5%) crossed above early decision (28.3%),
  // and the 2025 ED diamond (38.0%) sits just up and to the left of the 2026 overall label.
  const overall = [0.294, 0.315, 0.356, 0.407, 0.336, 0.315, 0.314, 0.312, 0.325];
  const ed: [number, number][] = [[2018, 0.516], [2019, 0.508], [2023, 0.436], [2024, 0.424], [2025, 0.38], [2026, 0.283]];
  const model = buildRateTrend({
    slots: slots(2018, 2026),
    series: [
      { key: "overall", name: "Overall", marker: "circle", tone: "ink", points: overall.map((v, i) => ({ yearStart: 2018 + i, value: v })) },
      { key: "ed", name: "Early decision", marker: "diamond", tone: "accent", points: ed.map(([y, v]) => ({ yearStart: y, value: v })) },
    ],
    format: "pct",
    domain: "zero",
  });

  it("centres the latest label over its point instead of letting it cover the previous year's diamond", () => {
    const latest = model.labels.find((l) => l.series === 0 && l.yearStart === 2026)!;
    expect(latest.edge).toBe("end");
    expect(latest.centreNarrow).toBe(true);
    expect(latest.thinNarrow).toBe(false);
  });

  it("keeps every visible label at 236px clear of every other series' marker", () => {
    const w = 236;
    const h = 180;
    for (const l of model.labels.filter((x) => x.priority < 3 && !x.thinNarrow)) {
      const width = l.text.length * 7.5 + 4;
      const cx = (l.x / 100) * w;
      const edge = l.centreNarrow ? null : l.edge;
      const left = l.place === "side" ? cx + 8 : edge === "start" ? cx - 8 : edge === "end" ? cx + 8 - width : cx - width / 2;
      const cy = (l.y / 100) * h;
      const top = l.place === "above" ? cy - 22 : l.place === "below" ? cy + 6 : cy - 8;
      for (const m of model.markers) {
        if (m.series === l.series && m.yearStart === l.yearStart) continue;
        const mx = (m.x / 100) * w;
        const my = (m.y / 100) * h;
        const hit = left < mx + 5 && mx - 5 < left + width && top < my + 5 && my - 5 < top + 16;
        expect(hit, `${l.text} (${l.yearStart}) covers ${m.yearStart}`).toBe(false);
      }
    }
  });
});

function gpaYear(start: number, average: number | null, gpa4 = 20): GpaYear {
  return {
    year: `${start}-${String((start + 1) % 100).padStart(2, "0")}`,
    yearStart: start,
    documentId: `doc-${start}`,
    sourceStoragePath: null,
    sourceFormat: null,
    bands: { percents: { gpa4 } } as GpaYear["bands"],
    average,
    submittedPct: null,
  };
}

describe("GpaChart", () => {
  it("draws averages on an axis that hugs the data, including weighted averages above 4.0", () => {
    const years = [gpaYear(2024, 4.21), gpaYear(2023, 4.18), gpaYear(2022, 4.1), gpaYear(2021, 4.08)];
    const history: GpaHistory = { years, gaps: [], excluded: [] };
    const rows: GpaTableRow[] = years.map((row) => ({ kind: "year", row }));
    const html = renderToStaticMarkup(<GpaChart schoolName="Example" history={history} rows={rows} />);
    expect(html).toContain("Average high school GPA of enrolled first-years who reported one");
    const ticks = [...html.matchAll(/class="rt-ytick"[^>]*>([^<]+)</g)].map((m) => m[1]);
    expect(ticks[0]).not.toBe("0.00");
    expect(Number(ticks[0])).toBeGreaterThan(4);
    expect(Number(ticks[ticks.length - 1])).toBeGreaterThanOrEqual(4.21);
    expect(html).toContain("Average GPA 4.21");
    expect(html).not.toContain("rt-chart__legend");
  });

  it("draws the share at 4.0 from zero when averages are too few", () => {
    const years = [2021, 2022, 2023, 2024].map((y, i) => gpaYear(y, null, 20 + i));
    const history: GpaHistory = { years, gaps: [], excluded: [] };
    const rows: GpaTableRow[] = years.map((row) => ({ kind: "year", row }));
    const html = renderToStaticMarkup(<GpaChart schoolName="Example" history={history} rows={rows} />);
    expect(html).toContain("Share of enrolled first-years who reported a 4.0 GPA");
    expect(html).toMatch(/class="rt-ytick"[^>]*>0%</);
    expect(html).toContain("Share at 4.0 23.0%");
  });
});

describe("RateTrendChart", () => {
  it("shows a legend for a single series only when a year is missing, and never a hyphen", () => {
    const html = renderToStaticMarkup(
      <RateTrendChart
        dek="Dek."
        slots={slots(2020, 2024, [2022])}
        series={[{ key: "gpa", name: "Average GPA", marker: "circle", tone: "ink", points: [2020, 2021, 2023, 2024].map((y) => ({ yearStart: y, value: 3.8 })) }]}
        format="gpa"
        domain="fit"
        ariaLabel="Label."
      />,
    );
    expect(html).toContain("rt-chart__legend");
    expect(html).toContain("No usable figures");
    expect(html).toContain("no usable");
    expect(html).not.toMatch(/[—–]/);
    // The select lists every year, newest first, and starts disabled until the page is interactive.
    expect(html).toMatch(/<select[^>]*disabled/);
    expect(html.indexOf(">Fall 2024<")).toBeLessThan(html.indexOf(">Fall 2020<"));
  });
});
