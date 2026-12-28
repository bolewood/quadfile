import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { gain, loss, M, school, year } from "@/lib/__fixtures__/finance-fixture";
import { FinanceChapter } from "./FinanceChapter";
import { financeLead, otherChanges } from "./finance-lead";
import { financeNotes } from "./finance-notes";
import { inOrder, movement, type Finance } from "./finance-model";

const folder = `${process.cwd()}/src/data/finance`;
const read = (slug: string): Finance => JSON.parse(readFileSync(`${folder}/${slug}.json`, "utf8"));
const slugs = readdirSync(folder).map((file) => file.replace(/\.json$/, ""));
const lead = (slug: string, fy = 2024) => {
  const finance = read(slug);
  return financeLead(finance, finance.years.find((y) => y.fy === fy)!)!;
};

describe("opening observation", () => {
  it("finds something specific for every reviewed school and never leads with the common switch", () => {
    const rules = new Map<string, number>();
    let switched = 0;
    for (const slug of slugs) {
      const finance = read(slug);
      const y = finance.years.find(({ fy }) => fy === 2024)!;
      if (y.included!.difference > 0 && y.excluded!.difference < 0) switched++;
      const found = financeLead(finance, y);
      expect(found, slug).not.toBeNull();
      expect(found!.text, slug).toMatch(/\$\d/);
      expect(found!.text, slug).not.toMatch(/undefined|NaN|\$0\b/);
      rules.set(found!.rule, (rules.get(found!.rule) ?? 0) + 1);
    }
    expect(switched).toBe(116);
    expect(Math.max(...rules.values())).toBeLessThan(slugs.length / 2);
  });

  it("keeps a one-time spending caveat with a distribution even when the fund fell despite gains", () => {
    const earlham = lead("earlham-college");
    expect(earlham.rule).toBe("fell-despite-gain");
    expect(earlham.text).toMatch(/\$42\.5 million.*10\.1%.*one-time/);
  });

  it("uses instruction spending when no single revenue line is safe to call the largest", () => {
    expect(lead("bucknell", 2019).text).toContain("$87.8 million on instruction");
    expect(lead("ferrum-college", 2019).text).toContain("$8.2 million on instruction");
  });

  it("weighs other changes by what they do to the year", () => {
    const effect = (slug: string) => {
      const finance = read(slug);
      return otherChanges(movement(finance.years.find((y) => y.fy === 2024)!)!);
    };
    expect(lead("princeton")).toMatchObject({ rule: "other-reverses", at: "finances-endowment" });
    expect(lead("princeton").text).toMatch(/\$21 million.*\$371 million smaller.*\$392 million/);
    expect(lead("georgetown").rule).toBe("other-changes");
    expect(lead("georgetown").text).toMatch(/\$339\.5 million.*\$106\.2 million/);
    expect(effect("harvard").matters).toBe(false);
    expect(lead("harvard").rule).toBe("main-source");
    // Without other changes Arcadia's fund would have risen by about $40,000: not a reversal worth the name.
    expect(effect("arcadia-university").reverses).toBe(false);
    expect(lead("arcadia-university").rule).toBe("fell-despite-gain");
  });

  it("leads with a break, a reported zero and negative revenue where the filing has them", () => {
    expect(lead("hiram-college").text).toMatch(/\$12\.5 million below.*doesn’t say why/);
    expect(lead("the-university-of-the-south").text).toContain("reported no endowment distributions");
    expect(lead("wellesley-college", 2022).text).toMatch(/losses.*negative \$127\.1 million/);
    // A break too small to lead with still rules out any claim about growth.
    expect(lead("lehigh").at).toBe("finances-flow");
  });

  it("takes shares of revenue before losses, and treats no returns as none", () => {
    const small = year(2023, -M, [100 * M, 101 * M, 0, M, 0, 0]);
    small.included!.expenses = small.excluded!.expenses = 50 * M;
    small.included!.difference = 9 * M;
    small.excluded!.difference = 10 * M;
    expect(financeLead(school(small), small)!.text).toMatch(/100\.0% of .*\$60 million in revenue before investment losses/);
    const none = year(2023, 0, [100 * M, 101 * M, 0, M, 0, 0]);
    expect(financeLead(school(none), none)!.text).toMatch(/^With no investment returns reported/);
  });

  it("says nothing about the endowment when its movement is withheld", () => {
    const held = { ...gain, endowment: false };
    expect(financeLead(school(loss, held), held)?.at).not.toBe("finances-endowment");
    const empty = { ...held, included: null, excluded: null };
    expect(financeLead(school(empty), empty)).toBeNull();
  });
});

describe("notes", () => {
  // The page opens on its latest year, so earlier years are checked by dropping later ones.
  const upTo = (finance: Finance, fy: number): Finance => ({ ...finance, years: finance.years.filter((y) => y.fy <= fy) });

  it("numbers notes in reading order, with links both ways and no table left open", () => {
    for (const slug of ["georgetown", "princeton", "harvard", "hiram-college", "the-university-of-the-south", "linfield-university"]) {
      const all = read(slug);
      for (const { fy, source } of all.years) {
        const html = renderToStaticMarkup(createElement(FinanceChapter, { finance: upTo(all, fy) }));
        expect(html.split("<details>")[0]).toContain("reports to IPEDS separately from its Common Data Set");
        if (html.includes('id="finances-peers"') && all.years.find((y) => y.fy === fy)?.peers) expect(html).toContain("omit the stock market comparison");
        const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
        expect(new Set(ids).size, `${slug} ${fy}`).toBe(ids.length);
        for (const [, id] of html.matchAll(/href="#([^"]+)"/g)) expect(ids, `${slug} ${fy}`).toContain(id);
        const notes = ids.filter((id) => id.startsWith("finances-note-"));
        const cited = [...html.matchAll(/href="#(finances-note-[^"]+)" role="doc-noteref"[^>]*>(\d+)</g)];
        for (const [, id, number] of cited) expect(notes.indexOf(id) + 1, id).toBe(Number(number));
        expect([...new Set(cited.map((m) => m[1]))]).toEqual(notes);
        // One link to the year's file, however many exhibits cite it.
        expect(html.split(`href="${source.url}"`)).toHaveLength(2);
        expect(html).toContain("<details><summary>Read the notes and open the federal filing</summary>");
        expect(html.replace(/<details>.*?<\/details>/g, "")).not.toContain("<table");
      }
    }
  });

  it("follows the year, the investment setting and the peer group", () => {
    const finance = read("princeton");
    const years = inOrder(finance);
    const [y2022, y2024] = [2022, 2024].map((fy) => years.find((y) => y.fy === fy)!);
    const note = (y: typeof y2022, key: string, view: "included" | "excluded" = "included") =>
      renderToStaticMarkup(createElement("p", null, financeNotes(finance, y, view, "byBand").find((n) => n.key === key)!.body));
    expect(note(y2022, "revenue")).toContain("losses");
    expect(note(y2024, "revenue")).toContain("gains");
    expect(note(y2022, "source")).toContain(y2022.source.url);
    expect(note(y2024, "previous")).toContain(years.find((y) => y.fy === 2023)!.source.url);
    const thin = { ...y2024, peers: undefined };
    expect(financeNotes(finance, thin, "excluded", "broader").some((n) => n.key === "peers")).toBe(false);
  });
});
