import { describe, expect, it } from "vitest";
import { AC_PLOT_HEIGHT, END_LABEL_GAP, buildAdmissionsChange, dodgeLabels } from "./admissions-change";
import type { ChartLine, ChartPoint } from "./trend-charts";

function line(key: ChartLine["key"], values: Record<number, number>, style: ChartLine["style"]): ChartLine {
  const years = Object.keys(values).map(Number).sort((a, b) => a - b);
  const segments: ChartPoint[][] = [];
  for (const y of years) {
    const last = segments.at(-1);
    const p = { yearStart: y, value: values[y] };
    if (last && last.at(-1)!.yearStart === y - 1) last.push(p);
    else segments.push([p]);
  }
  const label = key === "applicants" ? "Applicants" : key === "admitted" ? "Admitted" : "Enrolled";
  return { key, label, style, segments };
}

const bowdoin = [
  line("applicants", { 2022: 9_376, 2023: 10_966, 2024: 13_265, 2025: 14_045 }, "ink"),
  line("admitted", { 2022: 862, 2023: 879, 2024: 946, 2025: 957 }, "accent"),
  line("enrolled", { 2022: 508, 2023: 504, 2024: 507, 2025: 515 }, "dashed"),
];

/** Label centres in px at a plot height. */
const centres = (m: ReturnType<typeof buildAdmissionsChange>, h: number) =>
  m.endLabels.map((l) => (l.y / 100) * h + l.offset);

describe("dodgeLabels", () => {
  it("leaves labels that are already apart where they are", () => {
    expect(dodgeLabels([10, 60, 120], 18, 0, 180)).toEqual([10, 60, 120]);
  });

  it("pushes close labels apart around their mean, keeping order", () => {
    const out = dodgeLabels([100, 104], 18, 0, 180);
    expect(out[1] - out[0]).toBe(18);
    expect((out[0] + out[1]) / 2).toBe(102);
  });

  it("separates identical values and respects the bounds", () => {
    const out = dodgeLabels([178, 178, 178], 18, 0, 176);
    expect(out).toEqual([140, 158, 176]);
    const top = dodgeLabels([0, 0], 18, -6, 176);
    expect(top).toEqual([-6, 12]);
  });
});

describe("buildAdmissionsChange", () => {
  const model = buildAdmissionsChange({ lines: bowdoin });

  it("labels the end of every line, in value order, at least 18px apart at the smallest plot height", () => {
    expect(model.endLabels.map((l) => l.text)).toEqual(["+50%", "+11%", "+1%"]);
    for (const h of [AC_PLOT_HEIGHT.narrow, AC_PLOT_HEIGHT.wide]) {
      const ys = centres(model, h);
      const order = [...model.endLabels.keys()].sort((a, b) => ys[a] - ys[b]);
      // Top to bottom: +50%, +11%, +1%.
      expect(order).toEqual([0, 1, 2]);
      const sorted = [...ys].sort((a, b) => a - b);
      for (let i = 1; i < sorted.length; i++) expect(sorted[i] - sorted[i - 1]).toBeGreaterThanOrEqual(END_LABEL_GAP - 1e-6);
    }
  });

  it("dodges identical end values (0% and 0%) instead of stacking them", () => {
    const flat = buildAdmissionsChange({
      lines: [
        line("applicants", { 2024: 1_000, 2025: 1_000 }, "ink"),
        line("admitted", { 2024: 300, 2025: 300 }, "accent"),
        line("enrolled", { 2024: 100, 2025: 100 }, "dashed"),
      ],
    });
    expect(flat.endLabels.map((l) => l.text)).toEqual(["0%", "0%", "0%"]);
    const ys = centres(flat, AC_PLOT_HEIGHT.narrow);
    expect(ys[1] - ys[0]).toBeGreaterThanOrEqual(END_LABEL_GAP - 1e-6);
    expect(ys[2] - ys[1]).toBeGreaterThanOrEqual(END_LABEL_GAP - 1e-6);
    // A flat school keeps the ±10% minimum span, so the lines sit mid-plot.
    expect(flat.ticks.map((t) => t.text)).toContain("−10%");
    expect(flat.ticks.map((t) => t.text)).toContain("+10%");
  });

  it("draws signed ticks with a stronger 0% rule and a baseline callout", () => {
    expect(model.ticks.map((t) => t.text)).toEqual(["−20%", "0%", "+20%", "+40%", "+60%"]);
    expect(model.ticks.filter((t) => t.zero).map((t) => t.text)).toEqual(["0%"]);
    expect(model.callout.text).toBe("Fall 2022 = 0%");
    expect(model.title).toBe("Change since Fall 2022");
    expect(model.source).toBe("Common Data Set, Fall 2022–2025");
  });

  it("builds a ledger state for every year", () => {
    const latest = model.slots[model.defaultSlot];
    expect(latest.heading).toBe("Fall 2022 → Fall 2025");
    expect(latest.rows.map((r) => [r.name, r.change.text, r.counts])).toEqual([
      ["Applicants", "+50%", "9,376 → 14,045"],
      ["Admitted", "+11%", "862 → 957"],
      ["Enrolled", "+1%", "508 → 515"],
    ]);
    expect(latest.scale).toBe("In Fall 2025, 14,045 students applied for 515 enrolled seats.");
    const base = model.slots[0];
    expect(base.heading).toBe("Fall 2022 (baseline)");
    expect(base.rows.map((r) => r.counts)).toEqual(["9,376", "862", "508"]);
    expect(base.rows.every((r) => r.change.kind === "base")).toBe(true);
  });

  it("marks a missing year as not reported in the ledger", () => {
    const m = buildAdmissionsChange({
      lines: [
        line("applicants", { 2022: 1_000, 2023: 1_100, 2024: 1_200 }, "ink"),
        line("enrolled", { 2022: 100, 2024: 110 }, "dashed"),
      ],
    });
    const y2023 = m.slots.find((s) => s.yearStart === 2023)!;
    expect(y2023.rows[1].counts).toBe("Not reported");
    expect(y2023.scale).toBeNull();
  });

  it("tags labels and ledger rows with their own base year when no year has every line", () => {
    const m = buildAdmissionsChange({
      lines: [
        line("applicants", { 2020: 1_000, 2021: 1_100 }, "ink"),
        line("enrolled", { 2023: 200, 2024: 206 }, "dashed"),
      ],
    });
    expect(m.sharedBaseYear).toBeNull();
    expect(m.title).toBe("Change since first report");
    expect(m.callout.text).toBe("Each line = 0% in its first year");
    expect(m.endLabels.map((l) => [l.text, l.since])).toEqual([
      ["+10%", "since 2020"],
      ["+3%", "since 2023"],
    ]);
    const latest = m.slots[m.defaultSlot];
    expect(latest.rows[1]).toMatchObject({ counts: "200 → 206", note: "since 2023" });
  });

  it("keeps the baseline callout clear of every marker, line and end label", () => {
    // Base-year markers all sit on the 0% rule, so the callout must avoid them.
    expect(model.callout.place).not.toBe("outside");
  });

  it("thins year ticks on long histories but keeps the first and last", () => {
    const years = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [2014 + i, 1_000 + i * 50]));
    const m = buildAdmissionsChange({ lines: [line("applicants", years, "ink")] });
    expect(m.dense).toBe(true);
    expect(m.slots[0].tickThin).toBe(false);
    expect(m.slots.at(-1)!.tickThin).toBe(false);
    expect(m.slots.some((s) => s.tickThin)).toBe(true);
  });
});
