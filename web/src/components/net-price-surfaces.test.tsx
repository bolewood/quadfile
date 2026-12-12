import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { buildHubRibbonCells } from "./SchoolFactRibbon";
import { MeritProfileCard } from "./MeritProfileCard";
import { NetPriceByIncome } from "./NetPriceByIncome";
import { OutcomesSection } from "./OutcomesSection";
import { buildFallbackBandCells, buildTrendBandCells } from "@/lib/metric-band";
import { netPriceLong, netPriceShort } from "@/lib/net-price-copy";
import { makeSchool } from "@/lib/__tests__/discovery-test-school";
import { DEFAULT_FILTERS, DEFAULT_WEIGHTS } from "@/lib/discovery-ranker";
import { whySurfaced } from "@/lib/discovery-ui";
import type { MeritProfileRow, SchoolFactUnifiedRow, ScorecardSummary } from "@/lib/types";
import { trendRow } from "@/lib/__fixtures__/trend-row-fixtures";

// A sentinel year: it must never appear next to a net price.
const YEAR = "1999-00";
const SCORECARD = {
  scorecard_data_year: YEAR,
  avg_net_price: 21_500,
  net_price_0_30k: 9_000,
} as unknown as ScorecardSummary;

const controlFacts = (label: string) =>
  [{ field_key: "control", value_label: label }] as unknown as SchoolFactUnifiedRow[];
const escaped = (text: string) => renderToStaticMarkup(<>{text}</>);

const CONTROLS = [
  ["public", "Public"],
  ["private", "Private not-for-profit"],
] as const;

describe.each(CONTROLS)("net price on a %s school page", (control, label) => {
  it("captions the live hub band from the fallback builder", () => {
    const cell = buildFallbackBandCells({
      schoolId: "x",
      latestFacts: null,
      scorecard: SCORECARD,
      control,
    }).find((c) => c.key === "net_price")!;
    expect(cell.caption).toBe(netPriceShort(control));
    expect(JSON.stringify(cell)).not.toContain(YEAR);
  });

  it("captions the live hub band from the trend builder", () => {
    const rows = [trendRow("avg_net_price", 2022, 21_500, "scorecard", { source_year_label: `Scorecard ${YEAR}` })];
    const cell = buildTrendBandCells({ schoolId: "x", rows, control }).find((c) => c.key === "net_price")!;
    expect(cell.caption).toBe(netPriceShort(control));
    expect(JSON.stringify(cell)).not.toContain(YEAR);
  });

  it("captions the fact ribbon", () => {
    const cell = buildHubRibbonCells({
      schoolId: "x",
      latestFacts: null,
      shownFacts: [],
      scorecard: SCORECARD,
      federalFacts: controlFacts(label),
    }).find((c) => c.key === "hub-net-price")!;
    expect(cell.subCaption).toBe(netPriceShort(control));
    expect(JSON.stringify(cell)).not.toContain(YEAR);
  });

  it("explains the income brackets", () => {
    const html = renderToStaticMarkup(<NetPriceByIncome scorecard={SCORECARD} control={control} state="OH" />);
    expect(html).toContain(escaped(netPriceLong(control, "OH")));
    expect(html).not.toContain(YEAR);
  });

  it("threads control and state through the federal outcomes section", () => {
    const html = renderToStaticMarkup(<OutcomesSection scorecard={SCORECARD} control={control} state="OH" />);
    expect(html).toContain(escaped(netPriceShort(control)));
    expect(html).toContain(escaped(netPriceLong(control, "OH")));
  });

  it("captions the merit profile card", () => {
    const profile = { cdsMeritFieldCount: 1, avgNetPrice: 21_500 } as unknown as MeritProfileRow;
    const html = renderToStaticMarkup(<MeritProfileCard profile={profile} sourceHref={null} control={control} />);
    expect(html).toContain(escaped(netPriceShort(control)));
  });
});

// Surfaces whose rows mix public and private colleges, or that know no control.
describe("net price on other surfaces", () => {
  it("names the population in discovery reason lines, per school", () => {
    for (const [code, control] of [[1, "public"], [2, "private"]] as const) {
      const school = makeSchool(100 + code, { control: code });
      const weights = { ...DEFAULT_WEIGHTS, netPrice: "high" as const };
      const line = whySurfaced(school, weights, DEFAULT_FILTERS, []).find((l) => l.key === "net_price_avg")!;
      expect(line.notes).toContain(netPriceShort(control));
    }
  });
});
