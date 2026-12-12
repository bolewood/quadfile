import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OutcomesSection } from "./OutcomesSection";
import { ScorecardVintageNote } from "./ScorecardVintageNote";
import type { ScorecardSummary } from "@/lib/types";

// The stored Scorecard year describes none of its fields (PRD 050).
describe("no stored Scorecard year above net price", () => {
  it("prints none anywhere in a net-price-only outcomes section", () => {
    const scorecard = { scorecard_data_year: "1999-00", avg_net_price: 21_500 } as unknown as ScorecardSummary;
    const html = renderToStaticMarkup(<OutcomesSection scorecard={scorecard} control="public" state="OH" />);
    expect(html).toContain("$21,500");
    expect(html).toContain("COLLEGE SCORECARD.");
    expect(html).not.toContain("1999");
  });

  it("names the source in the note without a vintage", () => {
    const html = renderToStaticMarkup(<ScorecardVintageNote />);
    expect(html).toContain("College Scorecard");
    expect(html).not.toMatch(/vintage|20\d\d/i);
  });
});
