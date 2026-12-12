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
import { BrowserInspectionDrawer, BrowserResultCard } from "@/components/SchoolBrowser";
import { buildYearPageRibbonBands } from "@/components/SchoolFactRibbon";
import { series, trendRow } from "./__fixtures__/trend-row-fixtures";
import type { BrowserRow } from "./browser-search";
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

  it("lets the trend rows alone decide when they hold a same-year pair", () => {
    const newerFacts = [
      fact("total_price_in_state_on_campus", 2024, 26_172),
      fact("total_price_out_of_state_on_campus", 2024, 44_974),
    ];
    const read = outOfStateGap({
      control: "public",
      school: "Purdue University",
      trendRows: prices({ 2023: 20_000 }, { 2023: 30_000 }),
      federalFacts: newerFacts,
    });
    expect(read).toMatchObject({ year: "2023–24", gap: 10_000 });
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
    expect(caption(0.006)).toBe(`Only under 1% of Bowdoin College's incoming students submitted SAT ${TAIL}`);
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
  const card = (rate: number) => renderToStaticMarkup(<BrowserResultCard row={row(rate)} onInspect={() => {}} />);
  const drawer = (rate: number) => renderToStaticMarkup(<BrowserInspectionDrawer row={row(rate)} onClose={() => {}} />);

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
        rows={[row(rate), { ...row(0.6), document_id: "e", school_id: "other", school_name: "Other College" }, { ...row(0.7), document_id: "f", school_id: "third", school_name: "Third College" }]}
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
