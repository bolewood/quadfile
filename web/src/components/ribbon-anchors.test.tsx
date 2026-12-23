// The year page's ribbon links land on the figure they cite, in the same
// report, or are plain text.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { Withheld } from "@/lib/source-check-cells";
import type { FieldValue } from "@/lib/types";
import { FieldsView } from "./FieldsView";
import { KeyStats } from "./KeyStats";

const C1 = { "C.101": "4000", "C.102": "6000", "C.104": "300", "C.105": "400", "C.107": "250", "C.108": "254" };
const SCORES = { "C.901": "72%", "C.905": "1480", "C.907": "1570" };
const RETENTION = { "B.2203": "98%" };
const COUNTS = { applied: 10000, admitted: 700, enrolled: 504 };
const ALL_C1 = ["acceptance-rate", "yield-rate", "applications", "admitted", "enrolled"];

function render(
  values: Record<string, string | Partial<FieldValue>>,
  { schemaVersion = "2025-26", c1 = COUNTS as { [K in keyof typeof COUNTS]: number | null }, held = [] as string[], anchorScope = "" } = {},
) {
  const shared = {
    values: Object.fromEntries(
      Object.entries(values).map(([id, v]) => [id, (typeof v === "string" ? { value: v } : v) as FieldValue]),
    ),
    schemaVersion,
    withheld: { stages: new Map(), cells: new Map(held.map((id) => [id, "held"])) } as unknown as Withheld,
    anchorScope,
  };
  const ribbon = renderToStaticMarkup(<KeyStats {...shared} producer={null} c1={c1} />);
  const tables = renderToStaticMarkup(<FieldsView {...shared} />);
  const links = [...ribbon.matchAll(/<a [^>]*href="#([^"]+)"/g)].map((m) => m[1]);
  const ids = [...tables.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  for (const link of links) expect(ids.filter((id) => id === link), link).toHaveLength(1);
  return {
    ribbon,
    links,
    ids,
    /** The ribbon cells whose citation is a link. */
    linked: ribbon
      .split('data-testid="ribbon-cell-')
      .slice(1)
      .filter((cell) => cell.split("cd-ribbon__value-row")[0].includes("<a "))
      .map((cell) => cell.split('"')[0]),
    /** The subsection holding an id. */
    home: (id: string) => ids.slice(0, ids.indexOf(id) + 1).findLast((x) => x.startsWith("sub-")),
  };
}

describe("year page ribbon links", () => {
  const LATER = { "C.116": "10000", "C.117": "700", "C.118": "504" };
  const MIDDLE = { "C.117": { value: "10000", labelSchema: "2024-25" }, "C.118": "700", "C.119": "504" };
  it.each([["2022-23", LATER], ["2023-24", MIDDLE], ["2024-25", MIDDLE], ["2025-26", LATER], ["2026-27", LATER]] as const)(
    "reach the tables without word tags (%s)",
    (schemaVersion, totals) => {
      const page = render({ ...totals, ...SCORES, ...RETENTION }, { schemaVersion });
      expect(page.linked).toEqual([...ALL_C1, "retention-rate", "sat-composite"]);
      expect(page.home("sec-c1")).toBe(page.home("table-c1-admissions"));
      expect(page.home("testing")).toBe(page.home("table-c9-percentiles"));
    },
  );

  it.each<[string, Record<string, string>, Parameters<typeof render>[1], string[]]>([
    ["every total matches", C1, {}, ALL_C1],
    ["no C1 rows", { "C.201": "Yes" }, {}, []],
    ["residency rows only", { "C.119": "5000" }, {}, []],
    ["enrolled only", { "C.107": "250", "C.108": "254" }, {}, ["enrolled"]],
    ["one sex only", { "C.107": "250" }, {}, []],
    ["full-time and part-time rows only", { "C.110": "250", "C.111": "254" }, {}, []],
    ["printed zeros", { "C.116": "0", "C.117": "0", "C.118": "0" }, {}, []],
    ["admitted differs", C1, { c1: { ...COUNTS, admitted: 710 } }, ["applications", "enrolled"]],
    ["applied total held, parts shown", C1, { held: ["C.116"] }, ["yield-rate", "admitted", "enrolled"]],
    ["2024-25 enrolled total", { "C.109": "240", "C.111": "264", "C.119": "504" }, { schemaVersion: "2024-25" }, ["enrolled"]],
  ])("link C1 cells only to matching totals: %s", (_name, values, options, linked) => {
    const page = render(values, options);
    expect(page.linked).toEqual(linked);
    expect(page.ribbon).toContain("§C1");
  });

  const tenth = (value: string) => ({ value, value_type: "Whole Number or Round to Nearest Tenth" });
  it.each<[string, Parameters<typeof render>[0], string, string[]]>([
    ["bare fraction", { "B.2201": "825", "B.2202": "780", "B.2203": "0.945" }, "94.5%", []],
    ["bare 1", { "B.2203": "1" }, "100%", []],
    ["impossible rate beside usable counts", { "B.2201": "825", "B.2202": "780", "B.2203": "945" }, "94.5%", []],
    ["percent", { "B.2203": "94.5" }, "94.5%", ["retention-rate"]],
    ["percent sign", { "B.2203": "94.5%" }, "94.5%", ["retention-rate"]],
    ["table rounds 90.35 up", { "B.2203": tenth("90.35") }, "90.3%", []],
    ["table rounds 66.85 up", { "B.2203": tenth("66.85") }, "66.8%", []],
    ["both round alike", { "B.2203": tenth("90.38") }, "90.4%", ["retention-rate"]],
    ["rounds to a whole number", { "B.2203": tenth("94.96") }, "95.0%", ["retention-rate"]],
    ["rate not provided, counts given", { "B.2201": "825", "B.2202": "780", "B.2203": "Not provided" }, "94.5%", ["retention-rate"]],
    ["approximate rate beside counts", { "B.2201": "825", "B.2202": "780", "B.2203": "Approx. 80%" }, "94.5%", []],
    ["two rates in one answer", { "B.2203": "94.5% or 80%" }, "94.5%", []],
    ["~ rate beside counts", { "B.2201": "825", "B.2202": "780", "B.2203": "~90%" }, "94.5%", []],
    ["counts only", { "B.2201": "825", "B.2202": "780" }, "94.5%", ["retention-rate"]],
  ])("link retention unless the table prints another rate: %s", (_name, values, shown, linked) => {
    const page = render(values, { c1: { applied: null, admitted: null, enrolled: null } });
    expect(page.ribbon).toContain(`>${shown}</span>`);
    expect(page.linked).toEqual(linked);
    expect(page.links).toHaveLength(linked.length * 2); // the cell and its band header
  });

  it("keep the SAT link when the ribbon rounds a half point", () => {
    const page = render({ "C.905": "1200", "C.907": "1357.5" });
    expect(page.ribbon).toContain("1200–1358");
    expect(page.linked).toContain("sat-composite");
  });

  it("send #testing to the scores, not C8 or stray C9 rows", () => {
    const page = render({ "C.801": "Yes", "C.9B01": { value: "5", subsection: "Extra" }, ...SCORES });
    expect(page.home("C.9B01")).toBe("sub-c-extra");
    expect(page.home("testing")).toBe("sub-c-first-time-first-year-profile");
    // Without C9 rows the older anchor stays on C8.
    expect(render({ "C.801": "Yes" }).home("testing")).toBe("sub-c-entrance-exams");
    // Only section C can own it; render() checks the link has one target.
    const stray = render({ "B.99999": { value: "1", subsection: "Entrance Exams" }, ...SCORES });
    expect(stray.home("testing")).toBe("sub-c-first-time-first-year-profile");
  });

  it("keep the tagged anchors, once each", () => {
    const tagged = (value: string, word_tag: string) => ({ value, word_tag });
    const { ids } = render({
      "C.101": tagged("4000", "c1_men"), "C.201": tagged("Yes", "c2_policy"),
      "C.701": tagged("Important", "c7_rigor"), "C.905": tagged("1480", "c9_sat"),
    });
    for (const id of ["sec-c1", "sec-c2", "waitlist", "sec-c7", "sec-c9", "testing"])
      expect(ids.filter((x) => x === id), id).toHaveLength(1);
  });

  it("fall back to a C1 tag for #sec-c1 only when no C1 table or field owns it", () => {
    const total = { value: "10000", word_tag: "c1_total" };
    const c10 = { value: "91", word_tag: "c10_top_tenth" };
    const options = { schemaVersion: "2026-27" };
    const alone = render({ "C.1T01": total, "C.1001": c10 }, options);
    expect(alone.home("sec-c1")).toBe("sub-c-applications");
    expect(alone.links).toEqual([]);
    expect(render({ "C.1001": c10 }, options).ids).not.toContain("sec-c1");
    // A stray tagged subsection loses to the table, with one anchor.
    const both = render({ "C.1T01": { ...total, subsection: "Extra" }, ...C1 });
    expect(both.home("C.1T01")).toBe("sub-c-extra");
    expect(both.ids.filter((id) => id === "sec-c1")).toHaveLength(1);
    expect(both.home("sec-c1")).toBe(both.home("table-c1-admissions"));
  });

  it("name in the band header only what the band shows", () => {
    const none = { applied: null, admitted: null, enrolled: null };
    expect(render(C1).ribbon).toContain('<a href="#sec-c1" class="mono cd-ribbon__band-link">§C1 →</a>');
    expect(render(RETENTION, { c1: none }).ribbon).toContain('<a href="#sec-b22" class="mono cd-ribbon__band-link">§B22 →</a>');
    expect(render({ ...C1, ...RETENTION }).ribbon).toContain('<span class="mono cd-ribbon__band-link">§C1 · §B22</span>');
  });

  it("stay inside their own report when a year has several", () => {
    const values = { ...C1, ...SCORES, ...RETENTION };
    const [one, two] = ["report-1-", "report-2-"].map((anchorScope) => render(values, { anchorScope }));
    const page = [...one.ids, ...two.ids];
    for (const link of [...one.links, ...two.links]) expect(page.filter((id) => id === link), link).toHaveLength(1);
    // Unscoped deep links still work.
    expect(page).toEqual(expect.arrayContaining(["sec-C", "sec-c1", "sec-b22", "testing"]));
  });
});
