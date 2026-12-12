import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ComparisonDossier } from "./ComparisonDossier";
import { MeritProfileCard } from "./MeritProfileCard";
import { MetricBand } from "./MetricBand";
import { NetPriceDetails } from "./NetPriceDetails";
import { OutcomesSection } from "./OutcomesSection";
import { BrowserInspectionDrawer, BrowserResultCard } from "./SchoolBrowser";
import type { BrowserRow } from "@/lib/browser-search";
import { buildFallbackBandCells, buildTrendBandCells } from "@/lib/metric-band";
import { netPriceLong, netPriceShort, type NetPriceControl } from "@/lib/net-price-copy";
import { trendRow } from "@/lib/__fixtures__/trend-row-fixtures";
import type { MeritProfileRow, ScorecardSummary } from "@/lib/types";

const escaped = (text: string) => renderToStaticMarkup(<>{text}</>);
const SCORECARD = { scorecard_data_year: "1999-00", avg_net_price: 21_500 } as unknown as ScorecardSummary;
const ROW = {
  document_id: "d",
  school_id: "example",
  school_name: "Example College",
  canonical_year: "2024-25",
  source_format: "pdf_native",
  archive_url: "https://example.edu/cds.pdf",
  avg_net_price: 21_500,
} as unknown as BrowserRow;

/** The one disclosure inside `html`, checked for its control, wording and lack of a year. */
function expectDisclosure(html: string, long: string) {
  const all = html.match(/<details class="cd-npd">.*?<\/details>/g) ?? [];
  expect(all).toHaveLength(1);
  const [, summary, panel] = all[0]!.match(/<summary[^>]*>(.*?)<\/summary>(.*)<\/details>/)!;
  const spoken = summary.replace(/<span[^>]*aria-hidden="true"[^>]*>.*?<\/span>/g, "").replace(/<[^>]+>/g, "");
  expect(spoken).toContain("About");
  expect(panel).toContain(escaped(long));
  expect(panel).toContain("Source: College Scorecard");
  expect(panel).not.toMatch(/20\d\d/);
  return all[0]!;
}

/** From the start of the surface's own block to the value it shows. */
function between(html: string, start: string, value = "$21,500") {
  const from = html.indexOf(start);
  expect(from).toBeGreaterThanOrEqual(0);
  const to = html.indexOf(value, from);
  expect(to).toBeGreaterThan(from);
  return html.slice(from, to);
}

describe("NetPriceDetails", () => {
  it("is a native disclosure, closed, with the label in its summary", () => {
    const html = renderToStaticMarkup(
      <NetPriceDetails control="private">
        <span>Average net price</span>
      </NetPriceDetails>,
    );
    expectDisclosure(html, netPriceLong("private"));
    expect(html).toMatch(/<summary[^>]*><span>Average net price<\/span>/);
    expect(html).not.toContain(" open");
  });
});

describe("disclosure on each net price surface", () => {
  const long = netPriceLong("public");

  it.each([
    [
      "trend",
      () =>
        buildTrendBandCells({
          schoolName: "Example College",
          schoolId: "x",
          rows: [trendRow("avg_net_price", 2022, 21_500, "scorecard")],
          control: "public",
        }),
    ],
    [
      "fallback",
      () =>
        buildFallbackBandCells({
          schoolName: "Example College",
          schoolId: "x",
          latestFacts: null,
          scorecard: SCORECARD,
          control: "public",
        }),
    ],
  ])("school page metric band cell (%s builder)", (_name, build) => {
    const html = renderToStaticMarkup(<MetricBand cells={build()} ariaLabel="Key figures" />);
    expectDisclosure(between(html, 'data-testid="band-cell-net_price"'), long);
    expect(long).toContain("paying in-state tuition");
  });

  it("federal outcomes tile", () => {
    const html = renderToStaticMarkup(<OutcomesSection scorecard={SCORECARD} control="public" />);
    // The income-bracket block below carries the same sentence without a disclosure.
    expectDisclosure(between(html, "cd-outcomes-band__cell"), long);
  });

  it("merit profile card", () => {
    const profile = { cdsMeritFieldCount: 1, avgNetPrice: 21_500 } as unknown as MeritProfileRow;
    const html = renderToStaticMarkup(
      <MeritProfileCard profile={profile} sourceHref={null} control="public" />,
    );
    expectDisclosure(between(html, "merit-profile-stats"), long);
  });

  it("Browse result card", () => {
    const html = renderToStaticMarkup(<BrowserResultCard row={ROW} onInspect={() => {}} />);
    expectDisclosure(between(html, "<article"), netPriceLong("unknown"));
    const without = renderToStaticMarkup(
      <BrowserResultCard row={{ ...ROW, avg_net_price: null }} onInspect={() => {}} />,
    );
    expect(without).not.toContain("<details");
  });

  it("Browse inspection drawer", () => {
    const html = renderToStaticMarkup(<BrowserInspectionDrawer row={ROW} onClose={() => {}} />);
    expectDisclosure(between(html, "Federal context"), netPriceLong("unknown"));
  });

  it("compare hero stat", () => {
    const html = renderToStaticMarkup(
      <ComparisonDossier
        selectedSchools={["example"]}
        rows={[ROW]}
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
    expectDisclosure(between(html, 'data-testid="comparison-hero-highlights"'), netPriceLong("unknown"));
  });
});

// Each panel follows its own figure's control. Exact text: the public
// and unknown sentences are not interchangeable with the private one.
describe("disclosure panel wording per control", () => {
  const CASES: NetPriceControl[] = ["public", "private", "unknown"];

  const surfaces: [string, string, (control: NetPriceControl) => string][] = [
    [
      "metric band",
      'data-testid="band-cell-net_price"',
      (control) =>
        renderToStaticMarkup(
          <MetricBand
            cells={buildFallbackBandCells({ schoolName: "Example College", schoolId: "x", latestFacts: null, scorecard: SCORECARD, control })}
            ariaLabel="Key figures"
          />,
        ),
    ],
    [
      "outcomes tile",
      "cd-outcomes-band__cell",
      (control) =>
        renderToStaticMarkup(<OutcomesSection scorecard={SCORECARD} control={control} />),
    ],
    [
      "merit profile card",
      "merit-profile-stats",
      (control) =>
        renderToStaticMarkup(
          <MeritProfileCard
            profile={{ cdsMeritFieldCount: 1, avgNetPrice: 21_500 } as unknown as MeritProfileRow}
            sourceHref={null}
            control={control}
           
          />,
        ),
    ],
  ];

  it.each(surfaces)("%s", (_name, start, render) => {
    for (const control of CASES) {
      const html = render(control);
      const figure = between(html, start);
      const panel = figure.match(/<div class="cd-npd__panel"><p>(.*?)<\/p>/)![1];
      expect(panel, control).toBe(escaped(netPriceLong(control)));
      expect(html).toContain(escaped(netPriceShort(control)));
    }
  });
});
