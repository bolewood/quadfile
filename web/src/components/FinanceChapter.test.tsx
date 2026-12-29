import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { gain, heldRatios, loss, M, school, year } from "@/lib/__fixtures__/finance-fixture";
import { FinanceChapter, type Finance } from "./FinanceChapter";
import { amount, balanced, compact, financeCsv, layout, movement, openingGap, percent, words } from "./finance-model";

const render = (finance: Finance) => renderToStaticMarkup(createElement(FinanceChapter, { finance }));
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

describe("finance arithmetic", () => {
  it("rounds only for display and never shows a negative zero", () => {
    expect([words(1_737_433_000), words(107 * M), words(-373_474), compact(999_960_000)]).toEqual([
      "$1.74 billion", "$107 million", "−$373,474", "$1.00B",
    ]);
    expect(percent(-0.0001)).toBe("0.0%");
    expect(percent(-0.0493)).toBe("−4.9%");
  });

  it("draws a loss on the right at its absolute width, with labels that never overlap", () => {
    const plan = layout(loss.included!);
    const drawn = plan.right.find((p) => p.flow.codes[0] === "F2D10")!;
    expect(drawn.flow.value).toBe(-5 * M);
    expect(drawn.size).toBeCloseTo((5 / 75) * plan.ribbons);
    for (const side of [plan.left, plan.right]) {
      expect(side.reduce((s, p) => s + p.size, 0)).toBeCloseTo(plan.ribbons);
      side.slice(1).forEach((p, i) => expect(p.label - side[i].label).toBeGreaterThanOrEqual(44));
      side.forEach((p) => expect(p.label > 0 && p.label < plan.height).toBe(true));
    }
  });

  it("refuses to draw sides that differ by a dollar", () => {
    const off = { ...gain.included!, width: gain.included!.width + 1 };
    expect(balanced(gain.included!)).toBe(true);
    expect(balanced(off)).toBe(false);
    const html = render(school({ ...gain, included: off }));
    expect(html).not.toContain("fin-ribbon");
    expect(html).toContain('id="finances-endowment"');
  });

  it("keeps held amounts out of every calculation", () => {
    const held = { ...gain, items: { ...gain.items, F2H03C: { ...gain.items.F2H03C, value: 5 * M, reason: "Direction unconfirmed" } } };
    expect(amount(held, "F2H03C")).toBeNull();
    expect(movement(held)).toBeNull();
    expect(openingGap(school(loss, gain), gain)?.gap).toBe(0);
  });
});

describe("finance chapter", () => {
  const html = render(school(gain, loss));

  it("server-renders the latest year with its period, federal source and exact amounts", () => {
    expect(html).toMatch(/<section[^>]*id="finances"/);
    for (const s of ["June 2023", "IPEDS", "separately from its Common Data Set", "$80,000,000", "https://example.org/F2023.zip"])
      expect(html).toContain(s);
    // The filing gives a month and year, never a day.
    expect(text(html)).not.toMatch(/June 30/);
    expect(html).not.toContain("<h1");
  });

  it("gives every control a name and state, and every table a dated caption with scoped headers", () => {
    const buttons = html.match(/<button[^>]*>/g)!;
    const stateless = buttons.filter((b) => !b.includes("aria-pressed"));
    expect(stateless).toHaveLength(1); // the CSV download
    expect(html).toMatch(/aria-label="Fiscal 2022, Example College total revenue \$55 million"/);
    for (const caption of html.match(/<caption>.*?<\/caption>/g)!) expect(caption).toMatch(/Example College.*2023/);
    expect(html).not.toMatch(/<th>/);
  });

  it("names a loss as a reduction of revenue and dates its story", () => {
    const only = text(render(school(loss)));
    expect(only).toContain("Reduces revenue");
    expect(only).toContain("negative $6 million is a separate measure from the negative $5 million");
    expect(only).not.toContain("(revenue reduction)");
    expect(only).toMatch(/Including investment losses.*expenses exceeded revenue by \$15 million/);
    expect(only).toMatch(/Losses on the right reduce revenue/);
  });

  it("withholds growth across a break and states the gap", () => {
    const broken = { ...gain, items: { ...gain.items, F2H01: { ...gain.items.F2H01, value: 110 * M } } };
    const data = school(loss, broken);
    data.series.endowment[0].gap = -10 * M;
    const out = text(render(data));
    expect(out).toContain("$10 million below the previous year’s closing balance");
    expect(out).toContain("left out the growth comparison");
  });

  it("honors a withheld transition even with equal balances and consecutive fiscal labels", () => {
    const data = school(loss, gain);
    data.series.endowment[0] = { from: 2022, to: 2023, gap: null, reason: "Fiscal periods are not consecutive" };
    expect(text(render(data))).toContain("Fiscal periods are not consecutive");
    expect(financeCsv(data, gain, "included")).not.toMatch(/Continuous|Previous year/);
    expect(render(school({ ...gain, begin: "", end: "" }))).not.toContain("undefined");
  });

  it("explains each held exhibit without taking down the others", () => {
    const out = render(school({
      ...gain, included: null, excluded: null, bridge: false, endowment: false,
      reasons: { diagram: "Why no diagram.", bridge: "Why no bridge.", endowment: "Why no movement." },
    }));
    for (const s of ["Why no diagram.", "Why no bridge.", "Why no movement.", "$500,000,000", "$130 million"]) expect(out).toContain(s);
    expect(out).not.toMatch(/NaN|undefined|Infinity/);
    expect(out).not.toContain("Investment returns in the diagram");
    expect(render(school())).toBe("");
  });

  it("keeps the totals and lawful ratios when their exhibits are held, with no dead links", () => {
    const html = render(school({
      ...gain, included: null, excluded: null, endowment: false,
      items: { ...gain.items, F2H03A: { label: "Gifts", value: null, flag: "J", raw: "3", reason: "Imputed" } },
      reasons: { diagram: "Held.", endowment: "Held too." },
    }));
    expect(text(html)).toContain("Total revenue including investment returns was $80 million.");
    expect(html).toContain("10.0%"); // 12 of 120
    expect(html).toContain("4.2%"); // 5 of 120
    const none = render(school({ ...gain, endowment: false, items: Object.fromEntries(Object.entries(gain.items).filter(([k]) => !k.startsWith("F2H"))) }));
    expect(none).not.toContain("finances-endowment");
    for (const page of [html, none])
      for (const [, id] of page.matchAll(/href="#([^"]+)"/g)) expect(page).toContain(`id="${id}"`);
  });

  it("shows a held ratio as held, even when both of its amounts are on file", () => {
    const held = { ...gain, endowment: false, ratios: heldRatios("Components do not reconcile"), reasons: { endowment: "F2H03D does not equal its components" } };
    const html = render(school(held));
    expect(text(html)).toContain("Investment return estimate Unavailable Components do not reconcile");
    expect(html).toContain("$12,000,000"); // the filed amount stays in the table
    expect(html).not.toMatch(/10\.0%|4\.2%/); // 12 and 5 of 120
    const rows = financeCsv(school(held), held, "included").split("\r\n").filter((l) => l.includes("(ratio)"));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toMatch(/Withheld,.*F2H01,,,,Components do not reconcile/);
  });
});

describe("several fiscal years", () => {
  const reason = "Not collected on the FY2021 form";
  const absent = Object.fromEntries(["F2H03A", "F2H03B", "F2H03C", "F2H03D"].map((code) =>
    [code, { label: "Line " + code, value: null, flag: "", raw: "", unsupported: true, reason }]));
  const old = {
    ...year(2021, M, [90 * M, 100 * M, 0, 0, 0, 0]), endowment: false, reasons: { endowment: reason }, ratios: heldRatios(reason),
  };
  old.items = { ...old.items, ...absent };
  const three = (...years: Finance["years"]): Finance => ({
    ...school(...years),
    series: { endowment: [{ from: 2021, to: 2022, gap: 0 }, { from: 2022, to: 2023, gap: 0 }] },
  });

  it("keeps an older close on the chart and calls its components not collected", () => {
    expect(render(three(old, loss, gain))).toMatch(/Close only.*2021.*Closed at \$100\.0M/);
    const out = text(render(three(old)));
    expect(out).toContain("endowment ended fiscal 2021 at $100 million");
    expect(out).toContain("Line F2H03A Not collected on the FY2021 form · F2H03A Unavailable");
    expect(out).not.toMatch(/Withheld|NaN|undefined/);
    const rows = financeCsv(three(old, loss, gain), old, "included").split("\r\n");
    expect(rows.filter((r) => r.includes(",Not collected,"))).toHaveLength(4);
    expect(rows.find((r) => r.includes(",F2H03A,"))).toContain(",Not collected,Line F2H03A,F2H03A,,,," + reason);
    expect(rows.find((r) => r.includes(",F2H02,"))).toContain(String(100 * M));
  });

  it("marks a skipped year and a break on the year control", () => {
    const skipped = three(old, gain);
    skipped.series.endowment = [{ from: 2021, to: 2023, gap: null, reason: "Fiscal periods are not consecutive" }];
    expect(render(skipped)).toMatch(/aria-label="Fiscal 2023, Example College endowment[^"]*Fiscal 2022 isn’t shown\."/);
    expect(text(render(skipped))).toContain("No 2022");
    expect(financeCsv(skipped, gain, "included")).toMatch(/Withheld,Opening endowment minus previous close,,,,,Fiscal periods are not consecutive/);
    const broken = three(old, { ...loss, items: { ...loss.items, F2H01: { ...loss.items.F2H01, value: 95 * M } } }, gain);
    broken.series.endowment[0].gap = -5 * M;
    expect(render(broken)).toMatch(/aria-label="Fiscal 2022, [^"]*Opened \$5 million below the fiscal 2021 close\."/);
    expect(render(three(old, loss, gain))).not.toContain("data-apart");
  });

  it("keeps a withdrawn close out of the next year's page and export", () => {
    const secret = 123_456_789;
    const pulled = { ...loss, items: { ...loss.items, F2H02: { label: "Close", value: secret, flag: "R", raw: "", reason: "Withdrawn" } } };
    const data = school(pulled, gain);
    data.series.endowment[0].gap = gain.items.F2H01.value! - secret;
    for (const y of [pulled, gain]) expect(financeCsv(data, y, "included")).not.toContain(String(secret));
    expect(financeCsv(data, gain, "included")).not.toContain("Continuous");
    expect(render(data)).not.toMatch(/123,456,789|\$123\.5|data-apart/);
  });

  it("states a contradictory release label and every dictionary on the page and in the CSV", () => {
    const note = "The dictionary is titled 'Final' but lists this file as 'Provisional'.";
    const part = { ...gain.source.flags, dictionary: "https://example.org/flags_dict.zip", dictionarySha256: "d".repeat(64) };
    const noted = { ...gain, source: { ...gain.source, statusNote: note, flags: part } };
    expect(text(render(school(noted)))).toContain("The dictionary is titled &#x27;Final&#x27;");
    expect(render(school(noted))).toContain('href="https://example.org/flags_dict.zip"');
    const [head, first] = financeCsv(school(noted), noted, "included").split("\r\n");
    expect(head).toMatch(/release_note,flags_dictionary_url/);
    expect(first).toContain(`${note},https://example.org/flags_dict.zip,${"d".repeat(64)}`);
    expect(render(school(gain))).not.toContain("The dictionary is titled");
  });
});

describe("finance CSV", () => {
  const parse = (csv: string) => {
    const [head, ...rows] = csv.trimEnd().split("\r\n").map((l) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].replace(/^"|"$/g, "")));
    return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
  };
  const first = { ...loss, source: { ...loss.source, sha256: "b".repeat(64), record: 9, status: "Older release" } };

  it("cites the previous filing, period, flag and digest for the previous close", () => {
    const rows = parse(financeCsv(school(first, gain), gain, "included"));
    expect(rows.find((r) => r.label.startsWith("Previous year"))).toMatchObject({
      fiscal_year: "2022", period_end: "2022-06", field: "F2H02", value: String(120 * M), flag: "R", basis: "Reported",
      source_member: "f2022.csv", source_record: "9", source_sha256: "b".repeat(64), release_status: "Older release",
    });
    const current = rows.filter((r) => !r.label.startsWith("Previous year"));
    expect(new Set(current.map((r) => r.source_member))).toEqual(new Set(["f2023.csv"]));
  });

  it("names the view on every row and never calls residual, generated or withheld amounts reported", () => {
    const held = {
      ...gain, included: null, excluded: null, reasons: { diagram: "Lines missing", position: "Held" },
      items: { ...gain.items, F2A06: { ...gain.items.F2A06, flag: "G" }, F2A03A: { label: "Debt", value: null, flag: "J", raw: "12", reason: "Imputed, not used" } },
    };
    const rows = parse(financeCsv(school(held), held, "excluded"));
    expect(new Set(rows.map((r) => r.selected_view))).toEqual(new Set(["Excluding investment returns"]));
    const at = (field: string) => rows.find((r) => r.field === field);
    expect(at("F2H03D")).toMatchObject({ basis: "Calculated residual", flag: "R" });
    expect(at("F2A06")).toMatchObject({ basis: "Calculated by NCES", flag: "G" });
    expect(at("F2A03A")).toMatchObject({ basis: "Withheld", value: "", flag: "J", raw_value: "12", note: "Imputed, not used" });
    expect(rows.find((r) => r.exhibit === "diagram")).toMatchObject({ basis: "Withheld", note: "Lines missing" });
    expect(rows.find((r) => r.exhibit === "position")?.note).toBe("Held");
  });

  it("identifies the reporter, both signed formulas and the unchanged bridge", () => {
    for (const view of ["included", "excluded"] as const) {
      const rows = parse(financeCsv(school(loss), loss, view));
      expect(rows.some((r) => /^[=+@-]/.test(r.field))).toBe(false);
      expect(rows.every((r) => r.FORM_F === "2" && r.PRCH_F === "-2" && r.flags_record === "8")).toBe(true);
      expect(rows.filter((r) => r.basis === "Calculated").every((r) => r.field)).toBe(true);
      expect(rows.find((r) => r.label === "Expenses above revenue")?.field)
        .toBe(view === "included" ? "F2D16 - F2E131" : "F2D16 - F2D10 - F2E131");
      expect(rows.find((r) => r.field === "F2B01 - F2B02")?.value).toBe(String(-15 * M));
    }
  });

  it("exports the same signed flows as the diagram", () => {
    for (const view of ["included", "excluded"] as const) {
      const rows = parse(financeCsv(school(loss), loss, view)).filter((r) => r.exhibit.startsWith("Revenue"));
      const flows = [...loss[view]!.left, ...loss[view]!.right];
      expect(rows.slice(0, flows.length).map((r) => Number(r.value))).toEqual(flows.map((f) => f.value));
    }
  });
});
