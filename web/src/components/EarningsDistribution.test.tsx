import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ScorecardSummary } from "@/lib/types";
import { EarningsDistribution } from "./EarningsDistribution";

const render = (p25: number, median: number, p75: number) =>
  renderToStaticMarkup(
    createElement(EarningsDistribution, {
      scorecard: { earnings_10yr_p25: p25, earnings_10yr_median: median, earnings_10yr_p75: p75 } as ScorecardSummary,
    }),
  );
const end = "cd-earnings-tick--end";

describe("the earnings scale's P75 label", () => {
  it("is marked for the phone inset only at the far end, on that label alone", () => {
    const html = render(80_000, 130_000, 310_000);
    expect(html.split(end)).toHaveLength(2);
    expect(html.split(end)[1]).toMatch(/^[^/]*P75</);
    expect(html).toContain("$310k");
    expect(html).toContain("$310,000");
  });
  it("leaves ordinary earnings centered and never moves a dot off its value", () => {
    expect(render(35_000, 50_000, 75_000)).not.toContain(end);
    // Dots and labels share the same scale position.
    const left = `left:${((310_000 - 15_000) / (315_000 - 15_000)) * 100}%`;
    expect(render(80_000, 130_000, 310_000).split(left)).toHaveLength(3);
  });
});
