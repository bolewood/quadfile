import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://storage.test/sources" }));

import type { EarlyIndexRow } from "./early-index-data";
import {
  baselinePoint,
  buildEarlyIndexTrend,
  buildEarlyIndexTrendCsv,
  matchesSourceReading,
  trendFacts,
  trendHeadline,
  trendSummaryText,
  median,
  quantile,
  theilSenLog,
  TREND_MIN_PANEL,
  type BaselineCounts,
  type BaselinePlan,
} from "./early-index-trend";
import { computeEarlyIndexMetrics } from "./early-rounds";

function tableRow(schoolId: string, counts: Partial<EarlyIndexRow> = {}): EarlyIndexRow {
  const applied = counts.applied ?? 10_000;
  const admitted = counts.admitted ?? 1_500;
  const edApplicants = counts.edApplicants ?? 1_000;
  const edAdmitted = counts.edAdmitted ?? 400;
  const enrolledFirstYear = counts.enrolledFirstYear === undefined ? 600 : counts.enrolledFirstYear;
  const m = computeEarlyIndexMetrics({ applied, admitted, edApplicants, edAdmitted });
  return {
    rank: 1,
    schoolId,
    name: schoolId,
    officialName: schoolId,
    institutionType: "Liberal arts college",
    planBadge: "ED I+II",
    planType: "ED I+II",
    qbInC21: null,
    c21CohortStatus: "confirmed",
    newPlan: false,
    eaInNonEdPool: false,
    auditNote: null,
    earlyIndex: m.earlyIndex as number,
    ppGap: m.ppGap,
    oddsRatio: m.oddsRatio,
    edRate: m.edRate as number,
    nonEdRate: m.nonEdRate as number,
    edShare: m.edShare as number,
    edShareOfClass:
      enrolledFirstYear == null
        ? null
        : { share: (edAdmitted * 0.95) / enrolledFirstYear, count: Math.round(edAdmitted * 0.95), basis: "estimated" },
    applied,
    admitted,
    enrolledFirstYear,
    edApplicants,
    edAdmitted,
    cdsYear: "2025-26",
    yearPagePath: `/schools/${schoolId}/2025-26`,
    sourceUrl: null,
    sourceLabel: "PDF",
    pagePath: `/schools/${schoolId}/early-decision`,
    dec2025Label: "",
    dec2026: {} as EarlyIndexRow["dec2026"],
    ...counts,
  };
}

function base(schoolId: string, counts: Partial<BaselineCounts> = {}): BaselineCounts {
  return {
    schoolId,
    applied: 8_000,
    admitted: 1_600,
    enrolled: 600,
    edApplicants: 800,
    edAdmitted: 300,
    documentId: `${schoolId}-2019-20`,
    ...counts,
  };
}

describe("median, quantile and Theil–Sen", () => {
  it("takes the middle value, or the mean of the middle two", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });

  it("interpolates quartiles linearly", () => {
    expect(quantile([1, 2, 3, 4, 5], 0.25)).toBe(2);
    expect(quantile([1, 2, 3, 4], 0.75)).toBe(3.25);
  });

  it("recovers an exact log line and ignores one far-out point", () => {
    const pts = [1.2, 1.5, 2, 2.5, 3, 4, 5].map((x) => ({ x, y: 0.1 + 0.2 * Math.log(x) }));
    const clean = theilSenLog(pts);
    expect(clean.slope).toBeCloseTo(0.2, 10);
    expect(clean.intercept).toBeCloseTo(0.1, 10);
    // An 8.8× school far below the line barely moves the fit (least squares would tilt it).
    const outlier = theilSenLog([...pts, { x: 8.8, y: 0.0 }]);
    expect(outlier.slope).toBeCloseTo(0.2, 1);
  });
});

describe("baselinePoint", () => {
  it("computes the 2019-20 point with the table's formulas, always on the 95% estimate", () => {
    const result = baselinePoint(base("a"));
    if (!result.ok) throw new Error(result.reason);
    expect(result.point.earlyIndex).toBeCloseTo(300 / 800 / (1300 / 7200), 10);
    expect(result.point.classShare).toEqual({ share: (300 * 0.95) / 600, count: 285, basis: "estimated" });
  });

  it("names why a school can't join the panel", () => {
    expect(baselinePoint(undefined)).toEqual({ ok: false, reason: "No 2019–20 report on file" });
    expect(baselinePoint(base("a", { applied: null }))).toMatchObject({
      reason: "2019–20 admissions totals not usable",
    });
    expect(baselinePoint(base("a", { enrolled: null }))).toMatchObject({
      reason: "2019–20 first-year enrollment not reported",
    });
    expect(baselinePoint(base("a", { edAdmitted: null }))).toMatchObject({
      reason: "2019–20 early decision counts not usable",
    });
    // More ED admits than total admits: the counts contradict each other.
    expect(baselinePoint(base("a", { edAdmitted: 1_700, edApplicants: 2_000 }))).toMatchObject({
      reason: "2019–20 early decision counts not usable",
    });
  });
});

describe("buildEarlyIndexTrend", () => {
  const ids = Array.from({ length: TREND_MIN_PANEL + 1 }, (_, i) => `school-${i}`);
  const rows = ids.map((id, i) => tableRow(id, { edAdmitted: 300 + i * 20 }));
  const baseline = new Map(ids.map((id, i) => [id, base(id, { edAdmitted: 250 + i * 10 })]));

  it("keeps the panel fixed: a school missing either year is in neither line nor median", () => {
    const partial = new Map(baseline);
    partial.delete("school-0");
    const trend = buildEarlyIndexTrend({
      rows2025_26: [...rows, tableRow("no-enrolled", { enrolledFirstYear: null })],
      baseline: partial,
      plans2019: new Map(),
    });
    expect(trend.panel.map((s) => s.schoolId)).not.toContain("school-0");
    expect(trend.skipped).toEqual([
      { schoolId: "no-enrolled", name: "no-enrolled", reason: "No 2025–26 row in the table" },
      { schoolId: "school-0", name: "school-0", reason: "No 2019–20 report on file" },
    ]);
    expect(trend.summary!.current.x).toBe(median(trend.panel.map((s) => s.current.earlyIndex)));
    expect(trend.summary!.baseline.y).toBe(median(trend.panel.map((s) => s.baseline.classShare.share)));
  });

  it("reads the 2025-26 point from the table row unchanged", () => {
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, plans2019: new Map() });
    const s = trend.panel.find((p) => p.schoolId === "school-3")!;
    const r = rows.find((p) => p.schoolId === "school-3")!;
    expect(s.current.earlyIndex).toBe(r.earlyIndex);
    expect(s.current.classShare).toBe(r.edShareOfClass);
  });

  it("marks a plan change only when both plans are known and differ", () => {
    const plans2019 = new Map<string, BaselinePlan>([
      ["school-1", { schoolId: "school-1", planType: "ED I only" }],
      ["school-2", { schoolId: "school-2", planType: "ED I+II" }],
      ["school-3", { schoolId: "school-3", planType: null }],
    ]);
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, plans2019 });
    const changed = (id: string) => trend.panel.find((s) => s.schoolId === id)!.planChanged;
    expect(changed("school-1")).toBe(true);
    expect(changed("school-2")).toBe(false);
    expect(changed("school-3")).toBe(false);
  });

  it("draws no line or median for a panel too small to summarize", () => {
    const trend = buildEarlyIndexTrend({
      rows2025_26: rows.slice(0, TREND_MIN_PANEL - 1),
      baseline,
      plans2019: new Map(),
    });
    expect(trend.fit).toBeNull();
    expect(trend.summary).toBeNull();
  });
});

describe("headline, summary and CSV", () => {
  const facts = {
    n: 33,
    shareUp: 28,
    multipleUp: 15,
    medianShare: [0.478, 0.546] as [number, number],
    medianMultiple: [2.49, 2.58] as [number, number],
  };

  it("claims a rise only when most colleges and the median rose", () => {
    expect(trendHeadline(facts)).toMatch(/more of the first-year class at 28 of 33/);
    expect(trendHeadline({ ...facts, shareUp: 16 })).toBe("How early decision has shifted since 2019");
    expect(trendHeadline({ ...facts, medianShare: [0.55, 0.5] })).toBe("How early decision has shifted since 2019");
    expect(trendHeadline({ ...facts, shareUp: 3, medianShare: [0.55, 0.5] })).toMatch(
      /less of the first-year class at 30 of 33/,
    );
  });

  it("states the median shift in numbers", () => {
    const text = trendSummaryText(facts);
    expect(text).toContain("47.8%");
    expect(text).toContain("54.6%");
    expect(text).toContain("2.5×");
    expect(text).toContain("2.6×");
  });

  it("writes a CSV whose columns reproduce the page's medians to the decimal", () => {
    const ids = Array.from({ length: 11 }, (_, i) => `s-${i}`);
    const rows = ids.map((id, i) => tableRow(id, { edAdmitted: 280 + i * 17, enrolledFirstYear: 590 + i * 3 }));
    const baseline = new Map(ids.map((id, i) => [id, base(id, { edAdmitted: 240 + i * 13 })]));
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, plans2019: new Map() });
    const csv = buildEarlyIndexTrendCsv(trend, new Map());
    const lines = csv
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n");
    const header = lines[0].split(",");
    const col = (name: string) => lines.slice(1).map((l) => Number(l.split(",")[header.indexOf(name)]));
    const f = trendFacts(trend)!;
    expect(median(col("ed_share_of_class_2025_26")).toFixed(3)).toBe(f.medianShare[1].toFixed(3));
    expect(median(col("ed_share_of_class_2019_20")).toFixed(3)).toBe(f.medianShare[0].toFixed(3));
    expect(median(col("early_index_2025_26")).toFixed(1)).toBe(f.medianMultiple[1].toFixed(1));
  });
});

describe("check against the hand-read source file", () => {
  it("draws a college only when its extracted counts equal the reading from the same file", () => {
    expect(matchesSourceReading(base("a"), base("a"))).toBe(true);
    // Grinnell 2019-20: a margin note ("Yield: 24.9%") read as 24 part-time women.
    expect(matchesSourceReading(base("a", { enrolled: 484 }), base("a", { enrolled: 460 }))).toBe(false);
    expect(matchesSourceReading(base("a"), base("a", { documentId: "other-file" }))).toBe(false);
    expect(matchesSourceReading(base("a"), undefined)).toBe(false);
  });

  it("skips a college whose extraction differs, with a reason", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `s-${i}`);
    const rows = ids.map((id) => tableRow(id));
    const baseline = new Map(ids.map((id) => [id, base(id)]));
    const readings = new Map(ids.map((id) => [id, base(id)]));
    readings.set("s-3", base("s-3", { enrolled: 590 }));
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, sourceReadings: readings, plans2019: new Map() });
    expect(trend.panel.map((s) => s.schoolId)).not.toContain("s-3");
    expect(trend.skipped).toContainEqual(
      expect.objectContaining({ schoolId: "s-3", reason: "2019–20 extraction differs from the source file" }),
    );
  });

  it("says whether a missing 2019-20 point is our extraction or the school's report", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `s-${i}`);
    const rows = ids.map((id) => tableRow(id));
    const baseline = new Map(ids.map((id) => [id, base(id)]));
    baseline.delete("s-1"); // nothing extracted, but the school reported counts
    baseline.delete("s-2"); // nothing extracted, and the report has no early decision counts
    const readings = new Map(ids.map((id) => [id, base(id)]));
    readings.set("s-2", base("s-2", { edApplicants: null, edAdmitted: null }));
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, sourceReadings: readings, plans2019: new Map() });
    const reason = (id: string) => trend.skipped.find((s) => s.schoolId === id)?.reason;
    expect(reason("s-1")).toBe("2019–20 report on file but not yet read correctly");
    expect(reason("s-2")).toBe("2019–20 report gives no early decision counts");
  });

  it("leaves plan_changed blank when a year's plan is unknown", () => {
    const ids = Array.from({ length: 10 }, (_, i) => `s-${i}`);
    const rows = ids.map((id) => tableRow(id));
    const baseline = new Map(ids.map((id) => [id, base(id)]));
    const trend = buildEarlyIndexTrend({ rows2025_26: rows, baseline, plans2019: new Map() });
    const csv = buildEarlyIndexTrendCsv(trend, new Map());
    const lines = csv
      .replace(/^\uFEFF/, "")
      .trim()
      .split("\r\n");
    const col = lines[0].split(",").indexOf("plan_changed");
    expect(lines.slice(1).map((l) => l.split(",")[col])).toEqual(ids.map(() => ""));
  });
});
