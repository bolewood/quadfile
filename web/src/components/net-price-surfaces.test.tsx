import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ReasonSource } from "./discover/RoundsStep";
import { matcher } from "@/lib/discovery/matchers";
import { renderReasons } from "@/lib/discovery/reasons";
import { composeNextRound } from "@/lib/discovery/round-session";
import { newSession } from "@/lib/discovery/session";
import type { EvidenceBundle, RoundReason } from "@/lib/discovery/types";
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
      schoolName: "Example College",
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
    const cell = buildTrendBandCells({ schoolName: "Example College", schoolId: "x", rows, control }).find((c) => c.key === "net_price")!;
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

  it("shows available prices without singling out the median income bracket", () => {
    const chart = (median_family_income: number | null) => renderToStaticMarkup(
      <NetPriceByIncome
        scorecard={{ ...SCORECARD, median_family_income, net_price_30k_48k: null, net_price_48k_75k: 0 }}
        control={control}
      />,
    );
    const html = chart(55_000);
    expect(html).toBe(chart(null));
    expect(html).not.toMatch(/modal bracket/i);
    expect(html).toContain("$9,000");
    expect(html).not.toContain("$30,001");
    expect(html).toContain("$48,001 – $75,000");
    expect(html).toContain(">$0</span>");
    expect(html).toContain(escaped(netPriceLong(control)));
    expect(html).not.toContain(YEAR);
  });

  it("threads control through the federal outcomes section", () => {
    const html = renderToStaticMarkup(<OutcomesSection scorecard={SCORECARD} control={control} />);
    expect(html).toContain(escaped(netPriceShort(control)));
    expect(html).toContain(escaped(netPriceLong(control)));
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
      expect(line.notes[0]).toContain(netPriceShort(control));
    }
  });
});

describe("earnings heading", () => {
  it("carries no year and claims no dollar basis", () => {
    const scorecard = {
      ...SCORECARD,
      earnings_10yr_p25: 40_000,
      earnings_10yr_median: 55_000,
      earnings_10yr_p75: 70_000,
    } as unknown as ScorecardSummary;
    const html = renderToStaticMarkup(<OutcomesSection scorecard={scorecard} control="public" />);
    const heading = html.match(/<h3[^>]*>(Ten years after enrollment.*?)<\/h3>/)![1];
    expect(heading).toBe("Ten years after enrollment");
  });
});

// Real round output, rendered through the "source & limits" line.
describe("discovery source line", () => {
  const bundle = JSON.parse(
    readFileSync(join(__dirname, "../../public/discovery/evidence-v1.json"), "utf-8"),
  ) as EvidenceBundle;
  const line = (reason: RoundReason) => renderToStaticMarkup(<ReasonSource reason={reason} />);

  it("prints no year for net price reasons and keeps it for the others", () => {
    const school = bundle.schools.find(
      (x) => matcher("cost.need_aid_strength", x) === 1 && matcher("cost.low_debt", x) === 1,
    )!;
    const preference = renderReasons(
      {
        school,
        score: 0,
        distance: null,
        inPreferred: false,
        reasons: [["cost.need_aid_strength", "match:a"], ["cost.low_debt", "match:b"]],
      },
      [],
      new Set(),
      new Set(),
      { "cost.need_aid_strength": 3, "cost.low_debt": 2 },
    );
    const needAid = preference.find((r) => r.kind === "cost.need_aid_strength")!;
    const debt = preference.find((r) => r.kind === "cost.low_debt")!;
    const affordability = composeNextRound(newSession(new Date("2026-01-01")), bundle)
      .schools.flatMap((x) => x.reasons)
      .find((r) => r.kind === "affordability_slot")!;
    for (const reason of [needAid, affordability]) {
      expect(line(reason)).toContain(`scorecard data. ${escaped(reason.limitation)}`);
    }
    expect(debt.data_year).toBeTruthy();
    expect(line(debt)).toContain(`scorecard data, ${debt.data_year}. `);
  });
});
