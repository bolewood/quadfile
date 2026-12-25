import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { AcceptanceYear } from "@/lib/acceptance-history";
import { AcceptanceGlance } from "./AcceptanceGlance";

function row(overrides: Partial<AcceptanceYear> = {}): AcceptanceYear {
  return {
    year: "2025-26",
    yearStart: 2025,
    documentId: "doc",
    sourceStoragePath: null,
    sourceFormat: null,
    source: "projection",
    applied: 42774,
    admitted: 2710,
    enrolled: 1719,
    rate: 2710 / 42774,
    yieldRate: 1719 / 2710,
    ed: { applied: 5062, admitted: 907, rate: 907 / 5062 },
    edNote: null,
    ...overrides,
  };
}

const render = (schoolId: string, year: AcceptanceYear) =>
  renderToStaticMarkup(<AcceptanceGlance schoolId={schoolId} row={year} />);

/** [label, value] pairs from the definition list. */
const pairs = (html: string) =>
  [...html.matchAll(/<dt>(.*?)<\/dt><dd>(.*?)<\/dd>/g)].map((m) => [m[1], m[2].replace(/<[^>]+>/g, "")]);

describe("AcceptanceGlance", () => {
  it("lists the latest year's figures and links the served early decision page", () => {
    const html = render("brown", row());
    expect(html).toContain("Fall 2025 (Class of 2029) at a glance");
    expect(pairs(html)).toEqual([
      ["Acceptance rate", "6.3%"],
      ["Applicants", "42,774"],
      ["Admitted", "2,710"],
      ["Enrolled", "1,719"],
      ["Yield", "63.4%"],
      ["Early decision rate", "17.9% Early decision by year"],
    ]);
    expect(html).toContain('href="/schools/brown/early-decision"');
    expect(html).not.toContain("not reported or not usable");
  });

  it("prints a dash for a missing count and a zero for a real zero", () => {
    const missing = render("brown", row({ enrolled: null, yieldRate: null }));
    expect(pairs(missing).slice(3, 5)).toEqual([["Enrolled", "—"], ["Yield", "—"]]);
    expect(missing).toContain("— = not reported or not usable.");
    const zero = render("brown", row({ enrolled: 0, yieldRate: 0 }));
    expect(pairs(zero).slice(3, 5)).toEqual([["Enrolled", "0"], ["Yield", "0.0%"]]);
    expect(zero).not.toContain("—");
  });

  it("links only to a served early decision page", () => {
    // One school with no early-round page, one with an early action page.
    for (const id of ["no-such-school", "harvard"]) {
      const html = render(id, row());
      expect(html, id).toContain("17.9%");
      expect(html, id).not.toContain("<a ");
    }
    expect(render("duke", row({ ed: null }))).not.toMatch(/early decision/i);
  });

  it("never labels, ranks or advises", () => {
    expect(render("brown", row())).not.toMatch(/selective|top \d|tier|rank|odds|chance/i);
  });
});
