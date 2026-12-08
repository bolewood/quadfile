import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://storage.test/sources" }));

import { buildEarlyIndex, type BrowserIndexRow } from "./early-index-data";
import { computeEarlyIndexMetrics, formatEarlyIndex, getEarlyRoundSchool, type EarlyRoundSchool } from "./early-rounds";

function school(id: string, patch: Partial<EarlyRoundSchool> = {}): EarlyRoundSchool {
  const base = getEarlyRoundSchool(id);
  if (!base) throw new Error(`no record for ${id}`);
  return { ...base, ...patch, index_audit: { ...base.index_audit, ...(patch.index_audit ?? {}) } };
}

function row(schoolId: string, year: string | null, counts: Partial<BrowserIndexRow> = {}): BrowserIndexRow {
  return {
    school_id: schoolId,
    document_id: `${schoolId}-${year}`,
    canonical_year: year,
    year_start: year && /^\d{4}-\d{2}$/.test(year) ? Number(year.slice(0, 4)) : null,
    applied: 28230,
    admitted: 1699,
    ed_applicants: 3552,
    ed_admitted: 768,
    data_quality_flag: null,
    archive_url: null,
    ...counts,
  };
}

describe("computeEarlyIndexMetrics", () => {
  it("divides the ED rate by the rate for everyone else", () => {
    const m = computeEarlyIndexMetrics({ applied: 28230, admitted: 1699, edApplicants: 3552, edAdmitted: 768 });
    expect(m.edRate).toBeCloseTo(768 / 3552, 10);
    expect(m.nonEdRate).toBeCloseTo(931 / 24678, 10);
    expect(m.edShare).toBeCloseTo(768 / 1699, 10);
    expect(m.earlyIndex).toBeCloseTo(768 / 3552 / (931 / 24678), 10);
    expect(formatEarlyIndex(m.earlyIndex)).toBe("5.7×");
  });

  it("returns nulls, never a guess, for missing or inconsistent counts", () => {
    const empty = { earlyIndex: null, edRate: null, nonEdRate: null, edShare: null };
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: null, edAdmitted: 50 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 0, edAdmitted: 0 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 50, edAdmitted: 60 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 200, edAdmitted: 150 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 100, admitted: 90, edApplicants: 100, edAdmitted: 50 })).toEqual(empty);
    // Every admit came through ED: the non-ED rate is 0, so no ratio.
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 50, edApplicants: 100, edAdmitted: 50 }).earlyIndex).toBeNull();
  });
});

describe("buildEarlyIndex", () => {
  it("ranks schools by Early Index, highest first", () => {
    const data = buildEarlyIndex(
      [school("dartmouth"), school("bowdoin")],
      [row("dartmouth", "2025-26"), row("bowdoin", "2025-26", { applied: 10000, admitted: 900, ed_applicants: 1000, ed_admitted: 500 })],
      [],
    );
    expect(data.rows.map((r) => [r.rank, r.schoolId])).toEqual([
      [1, "bowdoin"],
      [2, "dartmouth"],
    ]);
    expect(data.holdouts).toEqual([]);
  });

  it("puts a real year ahead of an unknown one (#651) and falls back past an unverified label", () => {
    const data = buildEarlyIndex(
      [school("dartmouth")],
      [row("dartmouth", "unknown", { ed_admitted: 10 }), row("dartmouth", "2026-27", { ed_admitted: 20 }), row("dartmouth", "2025-26")],
      [],
    );
    expect(data.rows[0].cdsYear).toBe("2025-26");
  });

  it("ranks a 2026-27 row once the school's year is verified", () => {
    const data = buildEarlyIndex(
      [school("dartmouth", { index_audit: { verified_date: "2026-12-08" } as EarlyRoundSchool["index_audit"] })],
      [row("dartmouth", "2026-27"), row("dartmouth", "2025-26", { ed_admitted: 10 })],
      [],
    );
    expect(data.rows[0].cdsYear).toBe("2026-27");
  });

  it("holds a school out instead of ranking an older year when the newest counts are missing", () => {
    const data = buildEarlyIndex(
      [school("duke")],
      [row("duke", "2025-26", { ed_applicants: null, ed_admitted: null }), row("duke", "2024-25")],
      [],
    );
    expect(data.rows).toEqual([]);
    expect(data.holdouts.map((h) => [h.schoolId, h.reason])).toEqual([["duke", "Missing early decision counts"]]);
  });

  it("names the hold-out reason for unreadable files, missing reports and new plans", () => {
    const data = buildEarlyIndex(
      [school("smith-college"), school("colby"), school("umich"), school("florida-state-university")],
      [
        row("smith-college", "2025-26", { data_quality_flag: "low_coverage" }),
        row("florida-state-university", "2025-26", { data_quality_flag: "low_coverage" }),
        row("umich", "2025-26", { ed_applicants: null, ed_admitted: null }),
      ],
      [],
    );
    expect(Object.fromEntries(data.holdouts.map((h) => [h.schoolId, h.reason]))).toEqual({
      "smith-college": "Report couldn't be read",
      colby: "No Common Data Set on file",
      umich: "New early decision plan",
      "florida-state-university": "New early decision plan",
    });
  });

  it("never ranks an early-action-only school", () => {
    const data = buildEarlyIndex([school("harvard")], [row("harvard", "2025-26")], []);
    expect(data.rows).toEqual([]);
    expect(data.holdouts).toEqual([]);
  });
});
