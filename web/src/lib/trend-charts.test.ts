import { describe, expect, it } from "vitest";
import {
  formatPctChange,
  pctChangePanel,
  pctChangeTicks,
  sharedBaseYear,
  type ChartLine,
  type ChartPoint,
} from "./trend-charts";

function line(key: ChartLine["key"], values: Record<number, number>, style: ChartLine["style"] = "ink"): ChartLine {
  // One segment per run of consecutive years, as trendSeries() would give.
  const years = Object.keys(values).map(Number).sort((a, b) => a - b);
  const segments: ChartPoint[][] = [];
  for (const y of years) {
    const last = segments.at(-1);
    const p = { yearStart: y, value: values[y] };
    if (last && last.at(-1)!.yearStart === y - 1) last.push(p);
    else segments.push([p]);
  }
  return { key, label: key, style, segments };
}

const pcts = (l: ChartLine) => l.segments.flat().map((p) => Math.round(p.value) || 0);

describe("shared base year", () => {
  it("uses the first year when every line starts together (Bowdoin)", () => {
    const panel = pctChangePanel({
      lines: [
        line("applicants", { 2022: 9_376, 2023: 10_966, 2024: 13_265, 2025: 14_045 }),
        line("admitted", { 2022: 862, 2023: 879, 2024: 946, 2025: 957 }, "accent"),
        line("enrolled", { 2022: 508, 2023: 504, 2024: 507, 2025: 515 }, "dashed"),
      ],
    });
    expect(panel.sharedBaseYear).toBe(2022);
    expect(pcts(panel.lines[0])).toEqual([0, 17, 41, 50]);
    expect(pcts(panel.lines[1])).toEqual([0, 2, 10, 11]);
    expect(pcts(panel.lines[2])).toEqual([0, -1, 0, 1]);
    expect(panel.lines.map((l) => formatPctChange(l.segments.at(-1)!.at(-1)!.value))).toEqual(["+50%", "+11%", "+1%"]);
  });

  it("measures every line from the first year they all have, keeping earlier points (mixed start years)", () => {
    const lines = [
      line("applicants", { 2022: 8_800, 2023: 10_000, 2024: 12_000 }),
      line("enrolled", { 2023: 500, 2024: 520 }, "dashed"),
    ];
    expect(sharedBaseYear(lines)).toBe(2023);
    const panel = pctChangePanel({ lines });
    expect(panel.lines.map((l) => l.baseYear)).toEqual([2023, 2023]);
    // Applicants' 2022 point stays on the chart, read against 2023: −12%.
    expect(pcts(panel.lines[0])).toEqual([-12, 0, 20]);
    expect(pcts(panel.lines[1])).toEqual([0, 4]);
  });

  it("keeps a gap year as a break and does not reset the base after it", () => {
    const panel = pctChangePanel({ lines: [line("applicants", { 2020: 100, 2021: 110, 2023: 150, 2024: 160 })] });
    expect(panel.lines[0].segments.map((s) => s.map((p) => Math.round(p.value)))).toEqual([
      [0, 10],
      [50, 60],
    ]);
  });

  it("falls back to each line's own first year when no year has every line", () => {
    const lines = [
      line("applicants", { 2020: 1_000, 2021: 1_100 }),
      line("enrolled", { 2023: 200, 2024: 210 }, "dashed"),
    ];
    expect(sharedBaseYear(lines)).toBeNull();
    const panel = pctChangePanel({ lines });
    expect(panel.sharedBaseYear).toBeNull();
    expect(panel.lines.map((l) => l.baseYear)).toEqual([2020, 2023]);
    expect(pcts(panel.lines[0])).toEqual([0, 10]);
    expect(pcts(panel.lines[1])).toEqual([0, 5]);
  });

  it("leaves a line with no positive count off the chart and does not let it block the shared base", () => {
    const lines = [
      line("applicants", { 2022: 1_000, 2023: 1_200 }),
      line("enrolled", { 2022: 0, 2023: 0 }, "dashed"),
    ];
    expect(sharedBaseYear(lines)).toBe(2022);
    const panel = pctChangePanel({ lines });
    expect(panel.lines.map((l) => l.key)).toEqual(["applicants"]);
    expect(panel.omitted.map((l) => l.key)).toEqual(["enrolled"]);
  });

  it("skips a zero base year and treats a later zero as a real −100%", () => {
    const lines = [line("applicants", { 2022: 0, 2023: 400, 2024: 0 })];
    const panel = pctChangePanel({ lines });
    expect(panel.sharedBaseYear).toBe(2023);
    expect(pcts(panel.lines[0])).toEqual([-100, 0, -100]);
  });
});

describe("formatPctChange", () => {
  it("signs changes with a true minus and never prints +0% or −0%", () => {
    expect(formatPctChange(49.8)).toBe("+50%");
    expect(formatPctChange(0)).toBe("0%");
    expect(formatPctChange(0.4)).toBe("0%");
    expect(formatPctChange(-0.4)).toBe("0%");
    expect(formatPctChange(-35)).toBe("−35%");
    expect(formatPctChange(220)).toBe("+220%");
  });

  it("switches to a multiple above +995% so the label stays short", () => {
    expect(formatPctChange(995.4)).toBe("+995%");
    expect(formatPctChange(1_100)).toBe("×12");
    expect(formatPctChange(995.6)).toBe("×11");
  });
});

describe("pctChangeTicks", () => {
  const span = (t: number[]) => t[t.length - 1] - t[0];

  it("pads a flat school to at least −10% to +10%", () => {
    const ticks = pctChangeTicks([0, -1, 0.5, 1]);
    expect(ticks[0]).toBeLessThanOrEqual(-10);
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(10);
    expect(span(ticks)).toBeGreaterThanOrEqual(20);
    expect(span(ticks)).toBeLessThanOrEqual(25);
  });

  it("hugs real change, always includes 0 and gives 4 to 6 round ticks", () => {
    expect(pctChangeTicks([0, 17, 41, 49.8, 2, 11, -0.8, 1.4])).toEqual([-20, 0, 20, 40, 60]);
    expect(pctChangeTicks([0, -12, -35])).toEqual([-40, -30, -20, -10, 0]);
    expect(pctChangeTicks([0, 80, 220])).toEqual([0, 50, 100, 150, 200, 250]);
    for (const values of [[0, 3], [0, -7], [0, 1_100], [-60, 40], [0, 99]]) {
      const ticks = pctChangeTicks(values);
      expect(ticks).toContain(0);
      expect(ticks.length).toBeGreaterThanOrEqual(4);
      expect(ticks.length).toBeLessThanOrEqual(6);
      expect(ticks[0]).toBeLessThanOrEqual(Math.min(...values));
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(...values));
    }
  });
});
