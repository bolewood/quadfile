// PRD 041 Amendment A §2: the qualifications that always sit next to a metric.
// Each rule has a case where it applies and a case where it does not.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComparisonDossier } from "@/components/ComparisonDossier";
import { MatchListBuilder } from "@/components/MatchListBuilder";
import { MetricBand } from "@/components/MetricBand";
import { NetPriceDetails } from "@/components/NetPriceDetails";
import { PositioningCard } from "@/components/PositioningCard";
import { BrowserInspectionDrawer, BrowserResultCard, browserCsv } from "@/components/SchoolBrowser";
import { buildHubRibbonCells, buildYearPageRibbonBands } from "@/components/SchoolFactRibbon";
import { rowMatchesFilters, sortBrowserRows } from "./browse-schools";
import { series, trendRow } from "./__fixtures__/trend-row-fixtures";
import { sanitizeBrowserRow, type BrowserRow } from "./browser-search";
import { buildSatComparison } from "./comparison-insights";
import { buildFallbackBandCells, buildTrendBandCells } from "./metric-band";
import { netPriceOutOfStateSentence } from "./net-price-copy";
import { outOfStateGap } from "./out-of-state-gap";
import type { SchoolAcademicProfile } from "./positioning";
import type { SchoolYearFacts } from "./school-summary";
import { formatSubmitShare, submitShareCaption } from "./submit-share";
import type { SchoolTrendYearRow } from "./trend-years";
import type { FieldValue, SchoolFactUnifiedRow } from "./types";

// Markup to prose: entities decoded and the inline number spans removed.
const text = (html: string) => html.replaceAll("&#x27;", "'").replace(/<\/?span[^>]*>/g, "");

// ── 3A: the out-of-state gap ────────────────────────────────────────────────

const prices = (inState: Record<number, number>, outOfState: Record<number, number>) => [
  ...series("sticker_price_in_state", inState, "ipeds"),
  ...series("sticker_price_out_of_state", outOfState, "ipeds"),
];
const gapFor = (trendRows: SchoolTrendYearRow[], control: "public" | "private" = "public") =>
  outOfStateGap({ control, school: "Purdue University", trendRows });
const fact = (field_key: string, data_year: number, value_numeric: number) =>
  ({ field_key, data_year, collection_year: `${data_year}-${String(data_year + 1).slice(2)}`, value_numeric }) as SchoolFactUnifiedRow;

describe("out-of-state price gap", () => {
  const PURDUE =
    "Coming from another state? In 2024–25, Purdue University's published cost for living on campus was $18,802 higher for out-of-state students, before financial aid.";

  it("computes the gap from the two prices of the newest shared year", () => {
    const gap = gapFor(prices({ 2023: 20_000, 2024: 26_172 }, { 2023: 30_000, 2024: 44_974 }))!;
    expect(netPriceOutOfStateSentence(gap)).toBe(PURDUE);
  });

  it("never subtracts prices from different years", () => {
    expect(gapFor(prices({ 2023: 26_172 }, { 2024: 44_974 }))).toBeNull();
    // A newer in-state price alone leaves the newest shared year in charge.
    expect(gapFor(prices({ 2023: 20_000, 2024: 26_172 }, { 2023: 30_000 }))).toMatchObject({ year: "2023–24", gap: 10_000 });
  });

  it("says nothing unless out-of-state is higher in that year", () => {
    expect(gapFor(prices({ 2024: 30_000 }, { 2024: 30_000 }))).toBeNull();
    expect(gapFor(prices({ 2024: 30_000 }, { 2024: 29_000 }))).toBeNull();
    // An older, higher gap is not brought back.
    expect(gapFor(prices({ 2023: 20_000, 2024: 30_000 }, { 2023: 40_000, 2024: 30_000 }))).toBeNull();
  });

  it("is for public colleges only", () => {
    expect(gapFor(prices({ 2024: 26_172 }, { 2024: 44_974 }), "private")).toBeNull();
  });

  it("reads the current IPEDS facts when there are no trend rows, same year only", () => {
    const facts = (outYear: number) => [
      fact("total_price_in_state_on_campus", 2024, 26_172),
      fact("total_price_out_of_state_on_campus", outYear, 44_974),
    ];
    const read = (outYear: number) =>
      outOfStateGap({ control: "public", school: "Purdue University", federalFacts: facts(outYear) });
    expect(netPriceOutOfStateSentence(read(2024)!)).toBe(PURDUE);
    expect(read(2023)).toBeNull();
  });

  const facts = (year: number, inState: number, outOfState: number) => [
    fact("total_price_in_state_on_campus", year, inState),
    fact("total_price_out_of_state_on_campus", year, outOfState),
  ];
  const both = (federalFacts: SchoolFactUnifiedRow[]) =>
    outOfStateGap({
      control: "public",
      school: "Purdue University",
      trendRows: prices({ 2023: 20_000 }, { 2023: 30_000 }),
      federalFacts,
    });

  it("takes the newest year across the trend rows and the current facts", () => {
    expect(both(facts(2024, 26_172, 44_974))).toMatchObject({ year: "2024–25", gap: 18_802 });
    expect(both(facts(2022, 26_172, 44_974))).toMatchObject({ year: "2023–24", gap: 10_000 });
  });

  it("prefers the trend values when both cover the newest year", () => {
    expect(both(facts(2023, 26_172, 44_974))).toMatchObject({ year: "2023–24", gap: 10_000 });
  });

  it("never fills a year the trend builder rejected from the current facts", () => {
    const rejected = { ...trendRow("sticker_price_out_of_state", 2024, null, "ipeds"), gate_status: "suppressed" as const };
    const read = (rows: SchoolTrendYearRow[]) =>
      outOfStateGap({ control: "public", school: "Purdue University", trendRows: rows, federalFacts: facts(2024, 26_172, 44_974) });
    expect(read([rejected])).toBeNull();
    // The newest valid year takes over.
    expect(read([rejected, ...prices({ 2023: 20_000 }, { 2023: 30_000 })])).toMatchObject({ year: "2023–24", gap: 10_000 });
  });

  it("applies the builder's quality gate to the current facts", () => {
    // Production hides rejected rows from the public key, so only the fact says so.
    for (const flag of ["suppressed", "missing", "unusable", "not_applicable"]) {
      const [inState, outOfState] = facts(2024, 26_172, 44_974);
      const federalFacts = [inState, { ...outOfState, quality_flag: flag } as SchoolFactUnifiedRow];
      expect(outOfStateGap({ control: "public", school: "Purdue University", federalFacts })).toBeNull();
    }
  });

  const gap = { school: "Purdue University", year: "2024–25", gap: 18_802 };
  const panel = (control: "public" | "private", outOfState: typeof gap | null) =>
    text(
      renderToStaticMarkup(
        <NetPriceDetails control={control} outOfState={outOfState}>
          Net price
        </NetPriceDetails>,
      ),
    );

  it("shows the sentence and names IPEDS in the public panel", () => {
    expect(panel("public", gap)).toContain(PURDUE);
    expect(panel("public", gap)).toContain("Sources: College Scorecard; IPEDS published prices");
  });

  it("shows neither without a gap or at a private college", () => {
    for (const html of [panel("public", null), panel("private", gap)]) {
      expect(html).not.toContain("Coming from another state?");
      expect(html).not.toContain("IPEDS");
    }
  });

  it("reaches the metric band's net price cell", () => {
    const rows = [trendRow("avg_net_price", 2023, 14_000, "scorecard")];
    const html = (outOfState: typeof gap | null) =>
      text(
        renderToStaticMarkup(
          <MetricBand
            cells={buildTrendBandCells({ schoolId: "x", schoolName: "Purdue University", rows, control: "public", outOfState })}
            ariaLabel="Key figures"
          />,
        ),
      );
    expect(html(gap)).toContain(PURDUE);
    expect(html(null)).not.toContain("Coming from another state?");
  });
});

// ── 8A: who the SAT and ACT ranges describe ─────────────────────────────────

const caption = (share: number | null, test: "SAT" | "ACT" = "SAT") =>
  submitShareCaption({ test, school: "Bowdoin College", share, fall: 2025 });
const TAIL = "scores in fall 2025. The published range describes those students.";

describe("submit-share caption", () => {
  it("starts with Only below 50%", () => {
    expect(caption(0.49)).toBe(`Only 49% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
  });

  it("drops Only at 50% and above, judged on the whole percent shown", () => {
    expect(caption(0.5)).toBe(`50% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
    expect(caption(0.496)).toBe(`50% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
  });

  it("reads under 1% below one percent and rounds from one percent up", () => {
    expect(caption(0.006)).toBe(`Under 1% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
    expect(formatSubmitShare(0.012)).toBe("1%");
    expect(formatSubmitShare(0)).toBe("0%");
  });

  it("uses the same template for ACT", () => {
    expect(caption(0.27, "ACT")).toBe(`Only 27% of Bowdoin College's incoming students submitted ACT ${TAIL}`);
  });

  it("has nothing to say at 0% or without a share", () => {
    expect(caption(0)).toBeNull();
    expect(caption(null)).toBeNull();
  });
});

const RANGES = { sat: [1350, 1520], act: [31, 34] } as const;

describe.each(["sat", "act"] as const)("%s cell in the metric band", (test) => {
  const [low, high] = RANGES[test];
  const name = test.toUpperCase();
  const range = [...series(`${test}_25`, { 2025: low }), ...series(`${test}_75`, { 2025: high })];
  const cell = (share: Record<number, number>) =>
    buildTrendBandCells({
      schoolId: "x",
      schoolName: "Bowdoin College",
      control: "private",
      rows: [...range, ...series(`${test}_submit_rate`, share), trendRow("avg_net_price", 2023, 14_000, "scorecard")],
    }).find((c) => c.key === test);

  it("captions the range with the share from the same fall", () => {
    expect(cell({ 2025: 0.35 })!.caption).toBe(`Only 35% of Bowdoin College's incoming students submitted ${name} ${TAIL}`);
  });

  it("shows the range with no share caption, line or change when the share is from another fall", () => {
    const older: Record<number, number> = { 2023: 0.4, 2024: 0.35 };
    for (const share of [older, { ...older, 2026: 0.3 }]) {
      const shown = cell(share)!;
      expect(shown.value).toBe(`${low}–${high}`);
      expect(shown).toMatchObject({ caption: null, sparkline: null, deltaText: null });
    }
  });

  it("shows no range at a 0% share, and keeps it when 0% belongs to another fall", () => {
    expect(cell({ 2025: 0 })).toBeUndefined();
    expect(cell({ 2024: 0 })!.value).toBe(`${low}–${high}`);
  });

  const fallback = (share: number, profileYear: string) =>
    buildFallbackBandCells({
      schoolId: "x",
      schoolName: "Bowdoin College",
      control: "private",
      latestFacts: {
        canonical_year: "2025-26",
        satCompositeP25: 1350,
        satCompositeP75: 1520,
        actCompositeP25: 31,
        actCompositeP75: 34,
      } as SchoolYearFacts,
      positioningSchool: { cdsYear: profileYear, satSubmitRate: share, actSubmitRate: share } as SchoolAcademicProfile,
    }).find((c) => c.key === test);

  it("holds the same rules before the trend table has rows", () => {
    expect(fallback(0.35, "2025-26")!.caption).toBe(
      `Only 35% of Bowdoin College's incoming students submitted ${name} ${TAIL}`,
    );
    expect(fallback(0.35, "2024-25")!.caption).toBeNull();
    expect(fallback(0, "2025-26")).toBeUndefined();
    expect(fallback(0, "2024-25")!.value).toBe(`${low}–${high}`);
  });
});

const profile = (rates: { sat: number; act: number }): SchoolAcademicProfile =>
  ({
    schoolId: "x",
    schoolName: "Bowdoin College",
    cdsYear: "2025-26",
    acceptanceRate: 0.068,
    satSubmitRate: rates.sat,
    actSubmitRate: rates.act,
    satCompositeP25: 1350,
    satCompositeP50: 1450,
    satCompositeP75: 1520,
    actCompositeP25: 31,
    actCompositeP50: 33,
    actCompositeP75: 34,
    dataQualityFlag: null,
  }) as SchoolAcademicProfile;

describe("school page academic profile card", () => {
  const card = (rates: { sat: number; act: number }) =>
    text(renderToStaticMarkup(<PositioningCard school={profile(rates)} sourceHref={null} />));

  it("carries the approved sentence under each range", () => {
    const html = card({ sat: 0.35, act: 0.62 });
    expect(html).toContain(`Only 35% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
    expect(html).toContain(`62% of Bowdoin College's incoming students submitted ACT ${TAIL}`);
  });

  it("keeps the stats line in capitals below 1%", () => {
    expect(card({ sat: 0.006, act: 0.62 })).toContain("SAT SUBMIT UNDER 1%");
  });

  it("shows no range, caption or score for a test with a 0% share", () => {
    const html = card({ sat: 0, act: 0.62 });
    // (The student's own "SAT composite" input stays.)
    expect(html).not.toContain("SAT composite percentile scores");
    expect(html).not.toContain("1,450");
    expect(html).not.toContain("submitted SAT");
    expect(html).toContain("ACT composite percentile scores");
  });
});

const row = (rate: number) =>
  ({
    document_id: "d",
    school_id: "example",
    school_name: "Example College",
    canonical_year: "2025-26",
    sat_submit_rate: rate,
    act_submit_rate: rate,
    sat_composite_p25: 1350,
    sat_composite_p50: 1450,
    sat_composite_p75: 1520,
    act_composite_p25: 31,
    act_composite_p50: 33,
    act_composite_p75: 34,
    archive_url: "https://example.edu/cds.pdf",
    source_format: "pdf_native",
  }) as unknown as BrowserRow;

describe("Browse, Compare and the year page ribbon", () => {
  const card = (rate: number) => renderToStaticMarkup(<BrowserResultCard row={sanitizeBrowserRow(row(rate))} onInspect={() => {}} />);
  const drawer = (rate: number) => renderToStaticMarkup(<BrowserInspectionDrawer row={sanitizeBrowserRow(row(rate))} onClose={() => {}} />);

  it("shows the range when scores were sent and none at 0%", () => {
    expect(card(0.3)).toContain("1350–1520");
    expect(card(0)).not.toContain("1350–1520");
    expect(drawer(0.3)).toContain("31–34");
    expect(drawer(0)).not.toContain("1350–1520");
    expect(drawer(0)).not.toContain("31–34");
  });

  const dossier = (rate: number) =>
    renderToStaticMarkup(
      <ComparisonDossier
        selectedSchools={["example", "other"]}
        rows={[sanitizeBrowserRow(row(rate)), { ...row(0.6), document_id: "e", school_id: "other", school_name: "Other College" }, { ...row(0.7), document_id: "f", school_id: "third", school_name: "Third College" }]}
        missingSchools={[]}
        loading={false}
        copiedLink={false}
        exporting={false}
        onCopyLink={() => {}}
        onExport={() => {}}
        onRemoveSchool={() => {}}
        onClearSelection={() => {}}
      />,
    );

  it("words a share under 1% and drops a 0% school's band in Compare", () => {
    expect(dossier(0.006)).toContain("under 1% sub");
    expect(dossier(0)).not.toContain(">0% sub");
    expect(buildSatComparison([row(0.006), row(0.6)])!.takeaway).toContain("under 1%");
  });

  const ribbon = (share: string) =>
    buildYearPageRibbonBands({
      producer: null,
      values: Object.fromEntries(
        Object.entries({ "C.901": share, "C.905": "1350", "C.907": "1520", "C.908": "660", "C.910": "740" }).map(
          ([id, value]) => [id, { value } as FieldValue],
        ),
      ),
    }).flatMap((band) => band.cells);

  it("hides every SAT range on the year page at 0% only", () => {
    expect(ribbon("0.6%").find((c) => c.key === "sat-composite")!.subCaption).toContain("UNDER 1% SUB");
    expect(ribbon("0.6%").some((c) => c.key === "sat-ebrw")).toBe(true);
    expect(ribbon("0%").filter((c) => c.key.startsWith("sat"))).toEqual([]);
  });
});

// ── 6A: the whole-college line, on Match only ───────────────────────────────

describe("whole-college acceptance line", () => {
  const LINE =
    "Acceptance rates here are for the whole college. At some colleges, programs such as nursing or engineering admit separately and can be more competitive.";

  it("is shown where Match explains the acceptance rate", () => {
    expect(text(renderToStaticMarkup(<MatchListBuilder schools={[]} browseCount={0} />))).toContain(LINE);
  });

  it("appears nowhere else, so no school page carries it", () => {
    const src = fileURLToPath(new URL("..", import.meta.url));
    const holders = (readdirSync(src, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
      .filter((f) => /nursing or engineering|MATCH_WHOLE_COLLEGE_NOTE/.test(readFileSync(join(src, f), "utf8")))
      .map((f) => relative(src, join(src, f)));
    expect(holders).toEqual(["components/MatchListBuilder.tsx"]);
  });
});

// ── Review round 1 ──────────────────────────────────────────────────────────

describe("Browse drops a 0% share's scores before filter, sort and CSV", () => {
  const rows = [0, 0.6].map((rate, i) =>
    sanitizeBrowserRow({ ...row(rate), school_id: `s${i}`, school_name: `School ${i}`, sat_composite_p75: rate ? 1200 : 1520 }),
  );

  it("keeps the row but no score, however the server sends the zero", () => {
    expect([rows[0].sat_composite_p75, rows[0].act_composite_p25, rows[1].sat_composite_p75]).toEqual([null, null, 1200]);
    const fromText = sanitizeBrowserRow({ ...row(0.5), sat_submit_rate: "0.0000" as unknown as number });
    expect(fromText.sat_composite_p25).toBeNull();
  });

  it("does not match a score filter or lead a score sort", () => {
    expect(rows.filter((r) => rowMatchesFilters(r, [{ field: "sat_composite_p75", op: ">=", value: 1000 }]))).toEqual([rows[1]]);
    expect(sortBrowserRows(rows, { field: "sat_composite_p75", direction: "desc" }).map((r) => r.school_id)).toEqual(["s1", "s0"]);
  });

  it("exports no score to CSV", () => {
    const [header, zero, sent] = browserCsv(rows).split("\n").map((line) => line.split(","));
    const at = header.indexOf("sat_composite_p75");
    expect([zero[at], sent[at]]).toEqual(["", "1200"]);
  });
});

describe("Compare takeaway names schools by the share it prints", () => {
  const school = (name: string, rate: number) => ({ ...row(rate), school_id: name, school_name: name });

  it("does not call a 1.2% school under 1%", () => {
    const takeaway = buildSatComparison([school("Alpha", 0.006), school("Beta", 0.012), school("Gamma", 0.9)])!.takeaway;
    expect(takeaway).toContain("under 1% (Alpha)");
    expect(takeaway).not.toContain("Alpha and Beta");
  });

  it("drops a 0% school's band itself", () => {
    const items = buildSatComparison([school("Alpha", 0), school("Beta", 0.5), school("Gamma", 0.9)])!.items;
    expect(items.map((i) => i.p25)).toEqual([null, 1350, 1350]);
  });
});

describe("a fallback range comes from one filing", () => {
  const facts = (p25: number | null, p75: number | null, share: number | null) =>
    ({
      canonical_year: "2025-26",
      satCompositeP25: p25,
      satCompositeP75: p75,
      actCompositeP25: null,
      actCompositeP75: null,
      satSubmitRate: share,
      actSubmitRate: null,
    }) as SchoolYearFacts;
  const older = (share: number) =>
    ({
      cdsYear: "2024-25",
      satCompositeP25: 1000,
      satCompositeP50: 1150,
      satCompositeP75: 1280,
      satSubmitRate: share,
      actSubmitRate: null,
    }) as SchoolAcademicProfile;
  const band = (latestFacts: SchoolYearFacts, positioningSchool: SchoolAcademicProfile) =>
    buildFallbackBandCells({ schoolId: "x", schoolName: "X", control: "private", latestFacts, positioningSchool }).find((c) => c.key === "sat");
  const ribbon = (latestFacts: SchoolYearFacts, positioningSchool: SchoolAcademicProfile) =>
    buildHubRibbonCells({ schoolId: "x", latestFacts, shownFacts: [], positioningSchool }).find((c) => c.key === "hub-sat");

  it("never joins a bound from each fall", () => {
    const partial = facts(1050, null, 0);
    expect(band(partial, older(0.4))).toMatchObject({ value: "1000–1280", sourceLabel: "2024-25 CDS", sourceHref: "/schools/x/2024-25#sec-C" });
    expect(band(partial, older(0.4))!.caption).toContain("40% of X's incoming students submitted SAT scores in fall 2024");
    expect(ribbon(partial, older(0.4))).toMatchObject({ value: "1000–1280", sourceHref: "/schools/x/2024-25#testing" });
    expect(band(partial, older(0))).toBeUndefined();
    expect(ribbon(partial, older(0))).toBeUndefined();
  });

  it("judges a complete range by its own fall's share and takes no other fall's median", () => {
    expect(band(facts(1050, 1300, 0.5), older(0))!.rangeBar!.median).toBeNull();
    expect(ribbon(facts(1050, 1300, 0.5), older(0))).toMatchObject({ value: "1050–1300" });
    expect(band(facts(1050, 1300, 0), older(0.4))).toBeUndefined();
    expect(ribbon(facts(1050, 1300, 0), older(0.4))).toBeUndefined();
    // No share reported for the newer fall: the older share is not borrowed.
    expect(ribbon(facts(1050, 1300, null), older(0.4))!.subCaption).not.toContain("40%");
  });

  it("neutralizes formula-injection prefixes in Compare CSV exports (CWE-1236)", () => {
    const csv = browserCsv([
      {
        ...row(0.5),
        school_name: "=CMD('calc')",
        sub_institutional: "+SUM(1,2)",
        data_quality_flag: "@HYPERLINK",
      },
    ]);
    expect(csv).toContain("'=CMD('calc')");
    expect(csv).toContain("'+SUM(1,2)");
    expect(csv).toContain("'@HYPERLINK");
  });
});
