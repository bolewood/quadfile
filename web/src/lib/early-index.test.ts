import { describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://storage.test/sources" }));

import history from "../data/cds-history.json";
import { buildEarlyIndex, type BrowserIndexRow } from "./early-index-data";
import { earlyIndexNoteId, earlyIndexRowNotes } from "./early-index-notes";
import {
  computeEarlyIndexMetrics,
  computeEdShareOfClass,
  formatEarlyIndex,
  getEarlyRoundSchool,
  type EarlyRoundSchool,
} from "./early-rounds";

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
    expect(m.ppGap).toBeCloseTo((768 / 3552 - 931 / 24678) * 100, 10);
    expect(m.oddsRatio).toBeCloseTo((768 / (3552 - 768)) / (931 / (24678 - 931)), 10);
    expect(formatEarlyIndex(m.earlyIndex)).toBe("5.7×");
  });

  it("returns nulls, never a guess, for missing or inconsistent counts", () => {
    const empty = { earlyIndex: null, ppGap: null, oddsRatio: null, edRate: null, nonEdRate: null, edShare: null };
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: null, edAdmitted: 50 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 0, edAdmitted: 0 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 50, edAdmitted: 60 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 100, edApplicants: 200, edAdmitted: 150 })).toEqual(empty);
    expect(computeEarlyIndexMetrics({ applied: 100, admitted: 90, edApplicants: 100, edAdmitted: 50 })).toEqual(empty);
    // Every admit came through ED: the non-ED rate is 0, so no ratio.
    expect(computeEarlyIndexMetrics({ applied: 1000, admitted: 50, edApplicants: 100, edAdmitted: 50 }).earlyIndex).toBeNull();
  });

  it("uses exact C21 ED-enrolled count when verified and otherwise estimates at 0.95 yield", () => {
    const rice = getEarlyRoundSchool("rice")!;
    expect(
      computeEdShareOfClass({
        cdsYear: "2025-26",
        applied: 36791,
        admitted: 2948,
        enrolledFirstYear: 1263,
        edAdmitted: 647,
        exactEdEnrolled: rice.index_audit.c21_ed_enrolled,
      }),
    ).toEqual({ share: 629 / 1263, count: 629, basis: "exact" });

    expect(
      computeEdShareOfClass({
        cdsYear: "2025-26",
        applied: 10426,
        admitted: 1048,
        enrolledFirstYear: 702,
        edAdmitted: 476,
        exactEdEnrolled: null,
      }),
    ).toEqual({ share: (476 * 0.95) / 702, count: Math.round(476 * 0.95), basis: "estimated" });

    // Implausible enrolledFirstYear > admitted (Barnard 7,020 typo) is rejected.
    expect(
      computeEdShareOfClass({
        cdsYear: "2025-26",
        applied: 10426,
        admitted: 1048,
        enrolledFirstYear: 7020,
        edAdmitted: 476,
        exactEdEnrolled: null,
      }),
    ).toBeNull();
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
      [school("dartmouth", { index_audit: { verified_date: null } as EarlyRoundSchool["index_audit"] })],
      [row("dartmouth", "unknown", { ed_admitted: 10 }), row("dartmouth", "2026-27", { ed_admitted: 20 }), row("dartmouth", "2025-26")],
      [],
    );
    expect(data.rows[0].cdsYear).toBe("2025-26");
  });

  it("ranks a 2026-27 row once that year's file is verified", () => {
    const data = buildEarlyIndex(
      [
        school("dartmouth", {
          index_audit: { verified_date: "2026-12-08", verified_cds_year: "2026-27" } as EarlyRoundSchool["index_audit"],
        }),
      ],
      [row("dartmouth", "2026-27"), row("dartmouth", "2025-26", { ed_admitted: 10 })],
      [],
    );
    expect(data.rows[0].cdsYear).toBe("2026-27");
  });

  it("holds out an unverified 2026-27 row at a school audited against its 2025-26 file", () => {
    // The real store: Dartmouth's 2026-12-08 audit read its 2025-26 report, not a future one.
    const dartmouth = school("dartmouth");
    expect(dartmouth.index_audit.verified_date).toBe("2026-12-08");
    expect(dartmouth.index_audit.verified_cds_year).toBe("2025-26");
    const data = buildEarlyIndex(
      [dartmouth],
      [row("dartmouth", "2026-27", { ed_admitted: 20 }), row("dartmouth", "2025-26")],
      [],
    );
    expect(data.rows[0].cdsYear).toBe("2025-26");
    const onlyFuture = buildEarlyIndex([dartmouth], [row("dartmouth", "2026-27")], []);
    expect(onlyFuture.rows).toEqual([]);
    expect(onlyFuture.holdouts.map((h) => h.reason)).toEqual(["Year unverified"]);
  });

  it("states each new plan's own first class, Michigan's from its audit note", () => {
    const data = buildEarlyIndex(
      [school("umich"), school("uf"), school("usc")],
      [row("umich", "2025-26", { ed_applicants: null, ed_admitted: null })],
      [],
    );
    const detail = Object.fromEntries(data.holdouts.map((h) => [h.schoolId, h.detail]));
    expect(detail.umich).toBe(
      "Michigan's binding Early Decision began with applicants for fall 2026, so no Common Data Set year reports it yet.",
    );
    expect(detail.uf).toContain("fall 2027");
    expect(detail.usc).toContain("fall 2027");
    for (const text of Object.values(detail)) expect(text).not.toMatch(/this cycle/);
  });

  it("applies the 2026-12-08 source-file audit: verified 2026-27 files rank, Middlebury ranks with its September-only note", () => {
    const data = buildEarlyIndex(
      [school("carnegie-mellon"), school("lafayette-college"), school("harvey-mudd"), school("middlebury-college")],
      [
        row("carnegie-mellon", "2026-27", { applied: 33083, admitted: 4071, ed_applicants: 2422, ed_admitted: 559 }),
        row("lafayette-college", "2026-27", { applied: 10909, admitted: 3542, ed_applicants: 1140, ed_admitted: 323 }),
        row("harvey-mudd", "2026-27", { applied: 4971, admitted: 654, ed_applicants: 616, ed_admitted: 110 }),
        // Middlebury 2025-26 PDF: C1 and C21 admits both exclude February admits.
        row("middlebury-college", "2025-26", { applied: 11831, admitted: 1511, ed_applicants: 1179, ed_admitted: 460 }),
      ],
      [],
    );
    expect(Object.fromEntries(data.rows.map((r) => [r.schoolId, [r.cdsYear, r.earlyIndex.toFixed(2)]]))).toEqual({
      "carnegie-mellon": ["2026-27", "2.01"],
      "lafayette-college": ["2026-27", "0.86"],
      "harvey-mudd": ["2026-27", "1.43"], // (110/616) ÷ (544/4,355) = 1.4296; the audit summary rounded to 1.44,
      "middlebury-college": ["2025-26", "3.95"], // (460/1,179) ÷ (1,051/10,652)
    });
    expect(data.holdouts).toEqual([]);
    const middlebury = data.rows.find((r) => r.schoolId === "middlebury-college");
    expect(middlebury?.auditNote).toMatch(/^September admits only: both overall \(C1\) and Early Decision \(C21\) admit counts exclude February admits/);
  });

  it("does not move a September-only qualification onto a different report", () => {
    const id = "middlebury-college";
    const prior = buildEarlyIndex([school(id)], [row(id, "2024-25")], []);
    expect(prior.rows[0].auditNote).toBeNull();
  });

  it("holds out a school whose audit record names a reason, before reading its rows", () => {
    const held = {
      ...school("middlebury-college"),
      index_audit: { ...school("middlebury-college").index_audit, holdout_reason: "Admit counts are being checked against the original file." },
    };
    const data = buildEarlyIndex([held], [row("middlebury-college", "2025-26")], []);
    expect(data.rows).toEqual([]);
    expect(data.holdouts.map((h) => [h.schoolId, h.reason, h.detail])).toEqual([
      ["middlebury-college", "Held for a source check", "Admit counts are being checked against the original file."],
    ]);
  });

  it("carries audit notes onto ranked rows and numbers them in rank order", () => {
    const data = buildEarlyIndex(
      [school("northeastern"), school("dartmouth"), school("tufts")],
      [
        row("northeastern", "2025-26", { applied: 105256, admitted: 5920, ed_applicants: 5404, ed_admitted: 1910 }),
        row("dartmouth", "2025-26"),
        row("tufts", "2025-26", { applied: 33415, admitted: 3613, ed_applicants: 3344, ed_admitted: 1071 }),
      ],
      [],
    );
    const notes = earlyIndexRowNotes(data.rows);
    expect(notes.map((n) => [n.number, n.schoolId])).toEqual([
      [1, "northeastern"],
      [2, "tufts"],
    ]);
    expect(notes[0].note).toMatch(/N\.U\.in or spring-start/);
    expect(data.rows.find((r) => r.schoolId === "dartmouth")?.auditNote).toBeNull();
    expect(earlyIndexNoteId("tufts")).toBe("note-tufts");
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

  it("names the Common Data Set year a holdout is about, and keeps ranking caveats out of holdout reasons", () => {
    const data = buildEarlyIndex(
      [school("duke"), school("uchicago")],
      [
        row("duke", "2025-26", { ed_applicants: null, ed_admitted: null }),
        row("uchicago", "2025-26", { ed_applicants: null, ed_admitted: null }),
      ],
      [],
    );
    const detail = Object.fromEntries(data.holdouts.map((h) => [h.schoolId, h.detail]));
    // Duke's page shows fall 2024 figures beside this line, so the line names 2025–26.
    expect(detail.duke).toBe("Its 2025–26 Common Data Set doesn’t give usable early decision applicant and admit counts.");
    // UChicago's audit note is a ranking caveat about its EA pool, not why it is held out.
    expect(detail.uchicago).toBe(
      "Its 2025–26 Common Data Set doesn’t give usable early decision applicant and admit counts.",
    );
    expect(detail.uchicago).not.toMatch(/Early Action/);
  });

  it("names the year when counts don't add up or the file can't be read", () => {
    const data = buildEarlyIndex(
      [school("duke"), school("smith-college")],
      [
        row("duke", "2025-26", { ed_applicants: 50, ed_admitted: 60 }),
        row("smith-college", "2024-25", { data_quality_flag: "low_coverage" }),
      ],
      [],
    );
    const detail = Object.fromEntries(data.holdouts.map((h) => [h.schoolId, h.detail]));
    expect(detail.duke).toMatch(/^Its 2025–26 Common Data Set lists early decision counts larger/);
    expect(detail["smith-college"]).toBe("Its 2024–25 Common Data Set could not be read reliably.");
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

  it("builds a clean 2025-26-only subset alongside Latest available", () => {
    const data = buildEarlyIndex(
      [school("carnegie-mellon"), school("northeastern"), school("rice")],
      [
        row("carnegie-mellon", "2026-27", { applied: 33083, admitted: 4071, ed_applicants: 2422, ed_admitted: 559 }),
        row("carnegie-mellon", "2025-26", { applied: 33707, admitted: 3826, ed_applicants: 2299, ed_admitted: 461 }),
        row("northeastern", "2024-25", { applied: 98425, admitted: 5133, ed_applicants: 3466, ed_admitted: 1492 }),
        row("rice", "2025-26", { applied: 36791, admitted: 2948, enrolled_first_year: 1263, ed_applicants: 5748, ed_admitted: 647 }),
      ],
      [],
    );
    expect(data.rows.map((r) => [r.schoolId, r.cdsYear])).toEqual([
      ["northeastern", "2024-25"],
      ["carnegie-mellon", "2026-27"],
      ["rice", "2025-26"],
    ]);
    expect(data.rows2025_26.map((r) => [r.rank, r.schoolId, r.cdsYear])).toEqual([
      [1, "carnegie-mellon", "2025-26"],
      [2, "rice", "2025-26"],
    ]);
    expect(data.rows2025_26.find((r) => r.schoolId === "rice")?.edShareOfClass).toEqual({
      share: 629 / 1263,
      count: 629,
      basis: "exact",
    });
  });
});

it("carries source-reviewed C21 holds to both Index panels even with stale browser counts", () => {
  const reports = Object.entries(history.bates).filter(([, f]) => ["2024-25", "2025-26"].includes(f.year));
  const docs = reports.map(([document_id, filing]) => ({
    document_id, school_id: "bates", school_name: "Bates College", canonical_year: filing.year,
    participation_status: "published", removed_at: null, data_quality_flag: null, source_format: "pdf",
    source_storage_path: "originals/" + filing.pdf + ".pdf", source_url: null,
  }));
  const browser = docs.map(d => row("bates", d.canonical_year, { document_id: d.document_id }));
  const index = buildEarlyIndex([school("bates")], [...browser, row("bates", "2023-24")], docs);
  expect(index.rows).toEqual([]);
  expect(index.rows2025_26).toEqual([]);
  expect(index.holdouts[0].detail).toContain("fall 2024");
});
