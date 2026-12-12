import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { netPriceControlFromIpeds, netPriceLong, netPricePopulation, netPriceShort } from "./net-price-copy";

const TAIL = "Students from other states usually pay more; the college's net price calculator gives a personal estimate.";
const PRIVATE_LONG =
  "Average for first-time, full-time students who received federal aid, after grants and scholarships. The college's net price calculator gives a personal estimate.";

describe("net price copy", () => {
  it("pins the short wording", () => {
    expect(netPriceShort("public")).toBe("In-state students with federal aid, after grants");
    expect(netPriceShort("private")).toBe("Students with federal aid, after grants");
    expect(netPriceShort("unknown")).toBe("Students with federal aid, after grants (in-state only at public colleges)");
  });

  it("pins the long public wording with the state known", () => {
    expect(netPriceLong("public", "OH")).toBe(
      `Average for first-time, full-time Ohio residents who received federal aid, after grants and scholarships. ${TAIL}`,
    );
    expect(netPriceLong("public", "dc")).toContain("District of Columbia residents");
  });

  it("falls back to in-state students when the state is unknown", () => {
    const expected = `Average for first-time, full-time in-state students who received federal aid, after grants and scholarships. ${TAIL}`;
    expect(netPriceLong("public")).toBe(expected);
    expect(netPriceLong("public", null)).toBe(expected);
    expect(netPriceLong("public", "ZZ")).toBe(expected);
  });

  it("pins the long private and unknown wording, ignoring any state", () => {
    expect(netPriceLong("private", "OH")).toBe(PRIVATE_LONG);
    expect(netPriceLong("unknown", "OH")).toBe(`${PRIVATE_LONG} At public colleges this covers in-state students only.`);
  });

  it("pins the noun phrases", () => {
    expect(netPricePopulation("public")).toBe("in-state students with federal aid");
    expect(netPricePopulation("private")).toBe("students with federal aid");
    expect(netPricePopulation("unknown")).toBe("students with federal aid (in-state only at public colleges)");
  });

  it("maps IPEDS control codes and never guesses", () => {
    expect([1, 2, 3].map(netPriceControlFromIpeds)).toEqual(["public", "private", "private"]);
    expect([null, undefined, 0, -3, 4].map(netPriceControlFromIpeds)).toEqual(Array(5).fill("unknown"));
  });
});

// Reinsertion guard: no surface may hand-write the population or put a year on a net price.
describe("net price wording stays in the module", () => {
  const src = fileURLToPath(new URL("..", import.meta.url));
  const files = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    .map((f) => join(src, f))
    .filter((f) => !/net-price-copy\.ts$|-recipe-data\.ts$/.test(f));
  const hits = (pattern: RegExp) =>
    files.filter((f) => pattern.test(readFileSync(f, "utf8"))).map((f) => relative(src, f));

  it("has no hand-written 'after grants'", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(hits(/after grants/i)).toEqual([]);
  });

  it("has no net price label that carries a year", () => {
    expect(hits(/net price \(\$\{[^}]*(year|vintage)/i)).toEqual([]);
  });

  it("words net price on the recipe surfaces from the module", () => {
    for (const path of [
      "app/recipes/acceptance-vs-yield/page.tsx",
      "components/YieldDebtBurdenChart.tsx",
      "components/AlignmentGapExamplesTable.tsx",
    ]) {
      const source = readFileSync(join(src, path), "utf8");
      expect(files).toContain(join(src, path));
      expect(source, path).toMatch(/netPrice(Long|Short|Population)\("/);
      expect(source, path).not.toMatch(/Title\s+IV/);
    }
  });

  // Markdown cannot import the module, so it carries the sentence verbatim.
  it("keeps the recipe doc's copy of the long wording exact", () => {
    const doc = readFileSync(join(src, "../../docs/recipes/acceptance-vs-yield.md"), "utf8");
    expect(doc).toContain(netPriceLong("unknown"));
  });

  it("has no 'all aided' population claim", () => {
    expect(hits(/all[- ]aided/i)).toEqual([]);
  });
});

// The pages are async server components, so pin that each passes the control on.
describe("school pages pass the college's control to the net price surfaces", () => {
  const page = (path: string) => readFileSync(new URL(`../app/schools/[school_id]/${path}`, import.meta.url), "utf8");

  it("hub, directory-only hub and merit card", () => {
    const hub = page("page.tsx");
    expect(hub).toMatch(/control=\{control\}\s+state=\{coverage\?\.state\}/);
    expect(hub).toMatch(/control=\{schoolControl\(federalFacts\)\}\s+state=\{coverage\.state\}/);
    expect(hub).toMatch(/<MeritProfileCard[^>]*control=\{control\}/);
  });

  it("year page", () => {
    const year = page("[year]/page.tsx");
    expect(year).toContain("netPriceControl={schoolControl(school.federalFacts)}");
    expect(year).toMatch(/<OutcomesBand[^>]*control=\{netPriceControl\}/);
  });
});
