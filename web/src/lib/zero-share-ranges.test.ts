// PRD 041 Amendment A, decision 8A: at a 0% submit share no SAT or ACT range
// is printed, in prose, metadata, images or bundled data. The share is the one
// from the same filing (same fall) as the range.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

const from = vi.hoisted(() => vi.fn());
vi.mock("./supabase", () => ({ supabase: { from }, STORAGE_BASE_URL: "https://example.test/storage" }));

import { buildHubRibbonCells } from "@/components/SchoolFactRibbon";
import { trendRow } from "./__fixtures__/trend-row-fixtures";
import { buildFallbackBandCells } from "./metric-band";
import { testRangeStats } from "./og-test-ranges";
import { fetchSchoolYearFacts } from "./queries";
import { buildYearKeyFacts, yearMetadataDescription, yearMetadataTitle } from "./school-seo";
import { metaFactFragment, yearSummarySentences, type SchoolYearFacts } from "./school-summary";
import { publicTrendsBlock } from "./school-insights";
import type { TrendMetricKey } from "./trend-years";
import type { FieldValue } from "./types";

const facts = (satSubmitRate: number | null, actSubmitRate: number | null): SchoolYearFacts => ({
  document_id: "d",
  school_id: "example",
  ipeds_id: "100001",
  canonical_year: "2025-26",
  sub_institutional: null,
  yearStart: 2025,
  dataQualityFlag: null,
  applied: null,
  admitted: null,
  enrolledFirstYear: null,
  acceptanceRate: null,
  satCompositeP25: 1050,
  satCompositeP75: 1280,
  actCompositeP25: 22,
  actCompositeP75: 28,
  satSubmitRate,
  actSubmitRate,
  edApplicants: null,
  edAdmitted: null,
  waitListOffered: null,
  waitListAccepted: null,
  waitListAdmitted: null,
});

/** Every piece of text built from one year's facts. */
function texts(row: SchoolYearFacts): string {
  return JSON.stringify([
    yearSummarySentences("Example College", row),
    metaFactFragment(row),
    yearMetadataTitle({ schoolName: "Example College", year: "2025-26", facts: row }),
    yearMetadataDescription({ schoolName: "Example College", year: "2025-26", facts: row }),
    buildYearKeyFacts(row),
  ]);
}

describe("summary, metadata and key facts", () => {
  it("print both ranges when scores were sent or no share was reported", () => {
    for (const rate of [0.4, 0.004, null]) {
      const out = texts(facts(rate, rate));
      expect(out).toContain("middle-50% SAT of 1050–1280 and ACT of 22–28");
      expect(out).toContain("SAT 1050–1280");
    }
  });

  it("print no SAT range at a 0% SAT share, and keep ACT", () => {
    const out = texts(facts(0, 0.4));
    expect(out).not.toContain("1050");
    expect(out).toContain("middle-50% ACT of 22–28");
  });

  it("print no ACT range at a 0% ACT share, and keep SAT", () => {
    const out = texts(facts(0.4, 0));
    expect(out).not.toContain("22–28");
    expect(out).toContain("SAT 1050–1280");
  });
});

describe("the year facts read", () => {
  beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));

  it("selects and carries each filing's own shares", async () => {
    const selected: string[] = [];
    from.mockImplementation((table: string) => {
      const data =
        table === "school_browser_rows"
          ? [{ document_id: "d", school_id: "example", canonical_year: "2025-26", sat_submit_rate: "0.0000", act_submit_rate: 0.41 }]
          : [];
      const query: Record<string, unknown> = {};
      query.select = (columns: string) => {
        if (table === "school_browser_rows") selected.push(columns);
        return query;
      };
      for (const method of ["in", "is", "eq", "order", "limit", "range", "gte", "or", "not"]) query[method] = () => query;
      query.maybeSingle = () => Promise.resolve({ data: null, error: null });
      query.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve);
      return query;
    });
    const [row] = await fetchSchoolYearFacts("example");
    expect(row).toMatchObject({ satSubmitRate: 0, actSubmitRate: 0.41 });
    const columns = selected.join(",").split(",").map((c) => c.trim());
    expect(columns).toEqual(expect.arrayContaining(["sat_submit_rate", "act_submit_rate"]));
  });
});

describe("hub cells built from the facts row", () => {
  it("drop a 0% range even with no academic profile to ask", () => {
    const cells = (rate: number) =>
      buildFallbackBandCells({ schoolId: "x", schoolName: "Example College", control: "private", latestFacts: facts(rate, 0.4) }).map(
        (c) => c.key,
      );
    expect(cells(0.4)).toContain("sat");
    expect(cells(0)).not.toContain("sat");
    expect(cells(0)).toContain("act");
  });

  it("do the same in the fact ribbon", () => {
    const keys = (rate: number) =>
      buildHubRibbonCells({ schoolId: "x", latestFacts: facts(rate, 0.4), shownFacts: [] }).map((c) => c.key);
    expect(keys(0.4)).toContain("hub-sat");
    expect(keys(0)).not.toContain("hub-sat");
    expect(keys(0)).toContain("hub-act");
  });
});

describe("year page social card", () => {
  const stats = (share: string) =>
    testRangeStats(
      Object.fromEntries(
        Object.entries({ "C.901": share, "C.902": "41%", "C.905": "1050", "C.907": "1280", "C.914": "22", "C.916": "28" }).map(
          ([id, value]) => [id, { value } as FieldValue],
        ),
      ),
    ).map((s) => `${s.label} ${s.value}`);

  it("drops the SAT line at 0% only", () => {
    expect(stats("0.4%")).toEqual(["SAT Composite 1050-1280", "ACT Composite 22-28"]);
    expect(stats("0%")).toEqual(["ACT Composite 22-28"]);
  });

  it("is what the image draws", () => {
    const image = readFileSync(new URL("../app/schools/[school_id]/[year]/opengraph-image.tsx", import.meta.url), "utf8");
    expect(image).toContain("testRangeStats(values)");
    expect(image).not.toContain("C.905");
  });
});

describe("bundled discovery data", () => {
  it("holds no SAT range for the filings that report a 0% share", () => {
    const dir = fileURLToPath(new URL("../../public/data/discovery/v1", import.meta.url));
    const schools = readdirSync(dir)
      .filter((f) => f.startsWith("schools-"))
      .flatMap((f) => JSON.parse(readFileSync(join(dir, f), "utf8")).schools);
    // 0% in the 2025-26 filing (school_browser_rows, 2026-12-12): Governors State, Bethel, UW-Eau Claire.
    for (const unitid of [145336, 173160, 240268]) {
      const admissions = schools.find((s) => s.unitid === unitid).cds.admissions;
      expect([unitid, admissions.year, admissions.sat25, admissions.sat75]).toEqual([unitid, "2025-26", null, null]);
    }
  });
});

describe("the facts API trends block", () => {
  const point = (metric_key: string, year_start: number, value_numeric: number) =>
    trendRow(metric_key as TrendMetricKey, year_start, value_numeric, "cds");

  it("drops a year's SAT scores when that year's SAT share is 0", () => {
    const block = publicTrendsBlock([
      point("sat_25", 2023, 1100),
      point("sat_submit_rate", 2023, 0.4),
      point("sat_25", 2024, 1150),
      point("sat_submit_rate", 2024, 0),
    ])!;
    const sat = block.metrics.find((m) => m.metric === "sat_25")!;
    expect(sat.segments.flatMap((s) => s.points.map((p) => p.year_start))).toEqual([2023]);
  });
});
