import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({ loadEarlyIndex: vi.fn() }));

vi.mock("@/lib/supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://storage.test/sources" }));
vi.mock("@/lib/early-index-data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/early-index-data")>();
  return { ...actual, loadEarlyIndex: mocks.loadEarlyIndex };
});

import { buildEarlyIndex, type BrowserIndexRow } from "@/lib/early-index-data";
import * as rounds from "@/lib/early-rounds";
import { allBindingEdSchools, dec2026ShortFigure, dec2026StatusLabel, getEarlyRoundSchool } from "@/lib/early-rounds";
import { DATA_LICENSE_LINK_HEADER } from "@/lib/data-license";
import { EARLY_INDEX_2025_26_CSV_FILENAME, EARLY_INDEX_CSV_HEADER } from "@/lib/early-index-csv";
import { GET } from "./early-index.csv/route";
import { GET as GET_2025_26 } from "./early-index-2025-26.csv/route";
import EarlyIndexPage, { metadata } from "./page";

function row(schoolId: string, counts: Partial<BrowserIndexRow> = {}): BrowserIndexRow {
  return {
    school_id: schoolId,
    document_id: `${schoolId}-2025-26`,
    canonical_year: "2025-26",
    year_start: 2025,
    applied: 28230,
    admitted: 1699,
    enrolled_first_year: 1200,
    ed_applicants: 3552,
    ed_admitted: 768,
    data_quality_flag: null,
    archive_url: null,
    ...counts,
  };
}

const PENDING_DEC_2026 = {
  status: "Pending" as const,
  scheduled_or_released: null,
  released_date: null,
  applications: null,
  admitted: null,
  calculated_rate: null,
  published_rate: null,
  footnote: null,
  source_name: null,
  source_type: null,
  source_url: null,
};

const data = buildEarlyIndex(
  allBindingEdSchools().map((school) =>
    school.school_id === "dartmouth" || school.school_id === "brown"
      ? {
          ...school,
          dec_2026: { ...school.dec_2026, ...PENDING_DEC_2026 },
        }
      : school,
  ),
  [
    row("dartmouth"),
    row("northeastern", {
      document_id: "northeastern-2024-25",
      canonical_year: "2024-25",
      year_start: 2024,
      applied: 96000,
      admitted: 5400,
      enrolled_first_year: 2600,
      ed_applicants: 2000,
      ed_admitted: 700,
    }),
    row("duke", { ed_applicants: null, ed_admitted: null }),
    row("bowdoin", { applied: 10000, admitted: 900, enrolled_first_year: 500, ed_applicants: 1000, ed_admitted: 300 }),
    row("rice", { applied: 32477, admitted: 2566, enrolled_first_year: 1263, ed_applicants: 3300, ed_admitted: 640 }),
    row("tufts", { applied: 34000, admitted: 3600, enrolled_first_year: 1650, ed_applicants: 4000, ed_admitted: 900 }),
    row("brown", { applied: 42000, admitted: 2400, enrolled_first_year: 1700, ed_applicants: 5000, ed_admitted: 850 }),
  ],
  [{ document_id: "dartmouth-2025-26", school_id: "dartmouth", school_name: "Dartmouth College",
    canonical_year: "2025-26", participation_status: "published", removed_at: null, data_quality_flag: null,
    source_storage_path: "dartmouth/2025-26/cds.pdf", source_format: "pdf_flat", source_url: null }],
);

beforeEach(() => {
  mocks.loadEarlyIndex.mockResolvedValue(data);
});

describe("/early-index/early-index.csv", () => {
  it("serves the exact header, a BOM and the license Link header", async () => {
    const saved = (["dartmouth", "brown"] as const).map((id) => {
      const school = getEarlyRoundSchool(id)!;
      const dec = school.dec_2026;
      school.dec_2026 = { ...dec, ...PENDING_DEC_2026 };
      return { school, dec };
    });
    try {
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
      expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="quadfile-early-index.csv"');
      expect(res.headers.get("Link")).toBe(DATA_LICENSE_LINK_HEADER);
      const bytes = new Uint8Array(await res.clone().arrayBuffer());
      expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
      const lines = (await res.text()).replace(/^﻿/, "").split("\r\n");
      expect(lines[0]).toBe(
        "school_id,school_name,plan_type,early_index,pp_gap,odds_ratio,ed_rate,non_ed_rate,ed_share_of_admits,ed_share_of_class,ed_share_of_class_basis,qb_in_c21,c21_cohort_status,cds_year,cds_source_url,dec_2025_status,dec_2026_status,announcement_source_url,footnote",
      );
      expect(lines[0].split(",")).toEqual([...EARLY_INDEX_CSV_HEADER]);
      expect(lines.filter(Boolean)).toHaveLength(1 + data.rows.length);
      expect(lines[1].startsWith("northeastern,Northeastern University,")).toBe(true);
      const dartmouth = lines.find((line) => line.startsWith("dartmouth,"))!;
      // No Class of 2030 link beside a "Withheld" Dec 2025 status and "Not yet announced" Class of 2031 status.
      expect(dartmouth).toMatch(
        /,ED I only,5\.73,17\.85,7\.04,0\.2162,0\.0377,0\.4520,0\.6080,estimated,undisclosed,confirmed,2025-26,[^,]*\/sources\/dartmouth\/2025-26\/cds\.pdf,Withheld,Not yet announced,,/,
      );
      const rice = lines.find((line) => line.startsWith("rice,"))!;
      expect(rice).toContain(",ED I+II,");
      expect(rice).toContain(",0.4980,exact,undisclosed,confirmed,2025-26,");
      const tufts = lines.find((line) => line.startsWith("tufts,"))!;
      expect(tufts).toContain(",unverified,2025-26,");
      const brown = lines.find((line) => line.startsWith("brown,"))!;
      expect(brown).toContain(",https://www.brown.edu/news/2025-12-17/early-decision,");
      expect(lines.some((line) => line.startsWith("duke,"))).toBe(false);
    } finally {
      for (const { school, dec } of saved) {
        school.dec_2026 = dec;
      }
    }
  });

  it("answers 503 with no-store when the data read failed", async () => {
    mocks.loadEarlyIndex.mockResolvedValue({ ...data, rows: [], rows2025_26: [], holdouts: [], loadError: true });
    const res = await GET();
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("/early-index/early-index-2025-26.csv", () => {
  it("filters to 2025-26 ranked rows and serves the matching filename", async () => {
    const res = await GET_2025_26();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(`attachment; filename="${EARLY_INDEX_2025_26_CSV_FILENAME}"`);
    const lines = (await res.text()).replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
    expect(lines[0].split(",")).toEqual([...EARLY_INDEX_CSV_HEADER]);
    expect(lines).toHaveLength(1 + data.rows2025_26.length);
    expect(lines.some((line) => line.startsWith("northeastern,"))).toBe(false);
    expect(lines.some((line) => line.startsWith("dartmouth,"))).toBe(true);
    expect(lines.some((line) => line.startsWith("rice,"))).toBe(true);
  });

  it("answers 503 with no-store when the data read failed", async () => {
    mocks.loadEarlyIndex.mockResolvedValue({ ...data, rows: [], rows2025_26: [], holdouts: [], loadError: true });
    const res = await GET_2025_26();
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});

describe("/early-index page", () => {
  it("has a self canonical and a title inside the cap", () => {
    expect(metadata.alternates).toEqual({ canonical: "/early-index" });
    expect(String(metadata.title).length).toBeLessThanOrEqual(65);
    expect(String(metadata.description).length).toBeLessThanOrEqual(155);
  });

  it("renders the ranked table, caveats, EA section and holdouts", async () => {
    const gt = getEarlyRoundSchool("georgia-tech")!;
    const uga = getEarlyRoundSchool("uga")!;
    const savedGt = gt.dec_2026;
    const savedUga = uga.dec_2026;
    gt.dec_2026 = {
      ...savedGt,
      status: "Released",
      scheduled_or_released: "Released Dec 4, 2026",
      released_date: "2026-12-04",
      plan_round: "Early Action 1 (Georgia residents)",
      applications: 9810,
      admitted: 2900,
      calculated_rate: 2900 / 9810,
      published_rate: null,
      footnote: null,
    };
    uga.dec_2026 = {
      ...savedUga,
      status: "Partial",
      scheduled_or_released: "In-state released Nov 20; out-of-state Dec 11, 2026",
      released_date: "2026-11-20",
      plan_round: "Early Action (in-state applicants)",
      applications: 14600,
      admitted: 6600,
      calculated_rate: 6600 / 14600,
      published_rate: null,
      footnote: "Approximate in-state counts from UGA admissions blog.",
    };
    try {
      const markup = renderToStaticMarkup(await EarlyIndexPage());
      expect(markup).toContain("Last verified <time");
      expect(markup).toContain('href="/early-index/early-index.csv"');
      expect(markup).toContain("Quadfile Early Index, CC BY 4.0, https://www.quadfile.org/early-index");
      expect(markup).toContain("recruited athletes, legacies, and QuestBridge");
      expect(markup).not.toContain("SAME ODDS");
      expect(markup).not.toContain("overstates the boost");
      expect(markup.indexOf("Northeastern")).toBeLessThan(markup.indexOf("Dartmouth</a>"));
      expect(markup).toContain('id="school-dartmouth"');
      // Bookmarks survive when a previous ranking becomes a holdout.
      expect(markup.match(/id="school-bates"/g)).toHaveLength(1);
      expect(markup).toContain("5.7×");
      expect(markup).toContain("Latest available");
      expect(markup).toContain("2025–26 only");
      expect(markup).toContain("ED share of class");
      expect(markup).toContain("49.8%");
      expect(markup).toContain("629 of 1,263 exact");
      expect(markup).toContain("Cohort unverified");
      expect(markup).toContain("<details");
      for (const caveat of [
        "Pool composition.",
        "Schools with both ED and EA.",
        "Waitlist admits in C1.",
        "C21 cohort labels.",
        "Alternate-start programs.",
        "Multiples below 1.0×.",
        "Mixed report years and holdouts.",
      ]) {
        expect(markup).toContain(caveat);
      }
      expect(markup).toContain('id="early-action"');
      for (const id of ["harvard", "yale", "mit", "georgia-tech", "uga"]) {
        expect(markup).toContain(`href="/schools/${id}/early-action"`);
      }
      expect(markup).toContain('href="/schools/duke/early-decision"');
      expect(markup).toContain("issues/651");
      // Only the active column carries aria-sort.
      expect(markup.match(/aria-sort=/g)).toHaveLength(1);
      // VOICE.md: at most one em dash.
      expect((markup.match(/—/g) ?? []).length).toBeLessThanOrEqual(1);
      expect(markup).not.toMatch(/bg-white|shadow/);
      // The citation sits below the ranked table; the hero keeps a compact action row.
      expect(markup.indexOf("Cite this table")).toBeGreaterThan(markup.indexOf("<table"));
      expect(markup).toContain('href="#ranked"');
      // The watch explains its count against the page's full list, and scopes residency-only rates.
      expect(markup).toMatch(/We check \d+ colleges every day through December 23/);
      expect(markup).toMatch(/cover all \d+ colleges with early rounds/);
      expect(markup).toContain("29.6%</span> (Georgia residents only)");
      expect(markup).toContain("~45.2%</span> (in-state applicants only, so far)");
    } finally {
      gt.dec_2026 = savedGt;
      uga.dec_2026 = savedUga;
    }
  });

  it("shows an admits-only Class of 2031 release as its admit count, not a bare status (Johns Hopkins)", async () => {
    const jhu = getEarlyRoundSchool("johns-hopkins")!;
    const saved = jhu.dec_2026;
    jhu.dec_2026 = {
      ...saved,
      status: "Released",
      scheduled_or_released: "Released Dec 11, 2026",
      released_date: "2026-12-11",
      admitted: 551,
      applications: null,
      calculated_rate: null,
      published_rate: null,
      source_url: "https://hub.jhu.edu/class-of-2031",
    };
    try {
      expect(dec2026ShortFigure(jhu.dec_2026)).toBe("551 admitted");
      // The status chip and CSV status stay a status.
      expect(dec2026StatusLabel(jhu.dec_2026)).toBe("Released");
      const markup = renderToStaticMarkup(await EarlyIndexPage());
      const announced = markup.slice(markup.indexOf("<h3>Announced</h3>"), markup.indexOf("<h3>Expected</h3>"));
      expect(announced).toContain("Johns Hopkins");
      expect(announced).toContain("551 admitted");
    } finally {
      jhu.dec_2026 = saved;
    }
    // A rate-only release shows its rate.
    expect(dec2026ShortFigure({ ...saved, status: "Released", published_rate: 0.16 })).toBe("16.0%");
  });

  it("keeps WatchStrip compact with upcoming preview first and past-due dates in disclosure", async () => {
    const pinned: Array<[string, string]> = [
      ["emory", "Dec 9, 2026, 6:00 p.m. ET (scheduled)"],
      ["bowdoin", "Dec 11, 2026, 7:00 p.m. ET (scheduled)"],
      ["florida-state-university", "Dec 17, 2026 (scheduled)"],
      ["hamilton", "By Dec 19, 2026 (scheduled)"],
      ["unc", "By Dec 20, 2026 (scheduled)"],
      ["umich", "By Dec 24, 2026 (scheduled)"],
      ["uchicago", "Mid-December 2026 (scheduled)"],
    ];
    const saved = pinned.map(([id]) => {
      const school = getEarlyRoundSchool(id)!;
      return { school, dec: school.dec_2026 };
    });
    for (const [id, scheduled] of pinned) {
      const school = getEarlyRoundSchool(id)!;
      school.dec_2026 = {
        ...school.dec_2026,
        status: "Pending",
        scheduled_or_released: scheduled,
        released_date: null,
      };
    }
    // The live verification date can advance beyond this historical scenario.
    const schedule = rounds.dec2026ScheduleState;
    const scheduleSpy = vi.spyOn(rounds, "dec2026ScheduleState")
      .mockImplementation(round => schedule(round, "2026-12-17T18:00:00Z"));
    try {
      const markup = renderToStaticMarkup(await EarlyIndexPage());
      const expectedSection = markup.slice(
        markup.indexOf("<h3>Expected</h3>"),
        markup.indexOf("<h3>Still waiting</h3>"),
      );
      const detailsStart = expectedSection.indexOf('<details class="ei-watch-more">');
      expect(detailsStart).toBeGreaterThan(-1);
      const previewHtml = expectedSection.slice(0, detailsStart);
      const disclosureHtml = expectedSection.slice(detailsStart);
      expect(previewHtml.match(/<li\b/g)).toHaveLength(4);
      expect(previewHtml).toContain("Florida State");
      expect(previewHtml).toContain("Hamilton");
      expect(previewHtml).not.toContain("Emory");
      expect(previewHtml).not.toContain("Bowdoin");
      expect(disclosureHtml).toMatch(/Show \d+ more \(\d+ total\)/);
      expect(disclosureHtml).toContain("UChicago");
      expect(disclosureHtml).toContain("Emory");
      expect(disclosureHtml).toContain("Bowdoin");
      expect(disclosureHtml).toContain("no public figures yet");

      const stillWaitingSection = markup.slice(markup.indexOf("<h3>Still waiting</h3>"));
      expect(stillWaitingSection).toMatch(/\d+ colleges? won’t release December figures\./);
    } finally {
      scheduleSpy.mockRestore();
      for (const { school, dec } of saved) {
        school.dec_2026 = dec;
      }
    }
  });

  it("says so instead of showing an empty table when the read failed", async () => {
    mocks.loadEarlyIndex.mockResolvedValue({ ...data, rows: [], rows2025_26: [], holdouts: [], loadError: true });
    const markup = renderToStaticMarkup(await EarlyIndexPage());
    expect(markup).toContain("The ranked table and CSV download couldn’t load just now.");
    expect(markup).toContain("every school page and the December watch still work");
    // The CSV route returns 503 on the same failure, so the page must not promise it.
    expect(markup).not.toMatch(/the CSV and every school page still work/);
    expect(markup).not.toContain("<table");
  });
});
