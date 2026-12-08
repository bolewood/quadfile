import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({ loadEarlyIndex: vi.fn() }));

vi.mock("@/lib/supabase", () => ({ supabase: {}, STORAGE_BASE_URL: "https://storage.test/sources" }));
vi.mock("@/lib/early-index-data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/early-index-data")>();
  return { ...actual, loadEarlyIndex: mocks.loadEarlyIndex };
});

import { buildEarlyIndex, type BrowserIndexRow } from "@/lib/early-index-data";
import { allBindingEdSchools, dec2026ShortFigure, dec2026StatusLabel, getEarlyRoundSchool } from "@/lib/early-rounds";
import { DATA_LICENSE_LINK_HEADER } from "@/lib/data-license";
import { EARLY_INDEX_CSV_HEADER } from "@/lib/early-index-csv";
import { GET } from "./early-index.csv/route";
import EarlyIndexPage, { metadata } from "./page";

function row(schoolId: string, counts: Partial<BrowserIndexRow> = {}): BrowserIndexRow {
  return {
    school_id: schoolId,
    document_id: `${schoolId}-2025-26`,
    canonical_year: "2025-26",
    year_start: 2025,
    applied: 28230,
    admitted: 1699,
    ed_applicants: 3552,
    ed_admitted: 768,
    data_quality_flag: null,
    archive_url: null,
    ...counts,
  };
}

const data = buildEarlyIndex(
  allBindingEdSchools(),
  [
    row("dartmouth"),
    row("northeastern", { applied: 96000, admitted: 5400, ed_applicants: 2000, ed_admitted: 700 }),
    row("duke", { ed_applicants: null, ed_admitted: null }),
    row("bowdoin", { applied: 10000, admitted: 900, ed_applicants: 1000, ed_admitted: 300 }),
  ],
  [{ document_id: "dartmouth-2025-26", source_storage_path: "dartmouth/2025-26/cds.pdf", source_format: "pdf_flat", source_url: null }],
);

beforeEach(() => {
  mocks.loadEarlyIndex.mockResolvedValue(data);
});

describe("/early-index/early-index.csv", () => {
  it("serves the exact header, a BOM and the license Link header", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="quadfile-early-index.csv"');
    expect(res.headers.get("Link")).toBe(DATA_LICENSE_LINK_HEADER);
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = (await res.text()).replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe(
      "school_id,school_name,early_index,ed_rate,non_ed_rate,ed_share_of_admits,cds_year,cds_source_url,dec_2025_status,dec_2026_status,announcement_source_url,footnote",
    );
    expect(lines[0].split(",")).toEqual([...EARLY_INDEX_CSV_HEADER]);
    expect(lines.filter(Boolean)).toHaveLength(1 + data.rows.length);
    expect(lines[1].startsWith("northeastern,Northeastern University,")).toBe(true);
    const dartmouth = lines.find((line) => line.startsWith("dartmouth,"))!;
    expect(dartmouth).toMatch(/,5\.73,0\.2162,0\.0377,0\.4520,2025-26,[^,]*\/sources\/dartmouth\/2025-26\/cds\.pdf,Withheld,/);
    expect(lines.some((line) => line.startsWith("duke,"))).toBe(false);
    // No Class of 2030 link beside a "Not yet announced" Class of 2031 status.
    expect(dartmouth).toMatch(/,Withheld,Not yet announced,,/);
  });

  it("answers 503 with no-store when the data read failed", async () => {
    mocks.loadEarlyIndex.mockResolvedValue({ ...data, rows: [], loadError: true });
    const res = await GET();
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
    const markup = renderToStaticMarkup(await EarlyIndexPage());
    expect(markup).toContain("Last verified <time");
    expect(markup).toContain('href="/early-index/early-index.csv"');
    expect(markup).toContain("Quadfile Early Index, CC BY 4.0, https://www.quadfile.org/early-index");
    expect(markup.indexOf("Northeastern")).toBeLessThan(markup.indexOf("Dartmouth</a>"));
    expect(markup).toContain('id="school-dartmouth"');
    expect(markup).toContain("5.7×");
    for (const caveat of ["Pool composition.", "Schools with both ED and EA.", "Mixed report years.", "Held out, not guessed."]) {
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

  it("says so instead of showing an empty table when the read failed", async () => {
    mocks.loadEarlyIndex.mockResolvedValue({ ...data, rows: [], holdouts: [], loadError: true });
    const markup = renderToStaticMarkup(await EarlyIndexPage());
    expect(markup).toContain("The ranked table and CSV download couldn’t load just now.");
    expect(markup).toContain("every school page and the December watch still work");
    // The CSV route returns 503 on the same failure, so the page must not promise it.
    expect(markup).not.toMatch(/the CSV and every school page still work/);
    expect(markup).not.toContain("<table");
  });
});
