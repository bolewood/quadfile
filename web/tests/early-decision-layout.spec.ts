import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { earlyDecisionPath } from "../src/lib/early-decision-pilot";

// PRD 042 serves every school in data/early-rounds, including schools with
// no usable C21 history (they show a note, not a table). The layout check
// covers schools whose CDS history renders the eight-column table.
const SCHOOLS_WITH_TABLE = [
  "dartmouth",
  "barnard",
  "tufts",
  "northeastern",
  "bowdoin",
  "emory",
  "vanderbilt",
  "university-of-richmond",
];

test.describe("early-decision table fits its column", () => {
  test.skip(({ isMobile }) => isMobile, "desktop widths only");

  for (const width of [1440, 1024]) {
    for (const schoolId of SCHOOLS_WITH_TABLE) {
      test(`${schoolId} at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const response = await page.goto(earlyDecisionPath(schoolId));
        expect(response?.status()).toBe(200);
        const sizes = await page.evaluate(() => {
          const scroll = document.querySelector(".acc-table-scroll") as HTMLElement | null;
          const table = document.querySelector(".acc-table") as HTMLElement | null;
          const cells = Array.from(document.querySelectorAll(".acc-table th, .acc-table td"));
          const right = scroll ? scroll.getBoundingClientRect().right : 0;
          return {
            container: scroll?.clientWidth ?? 0,
            table: table?.scrollWidth ?? Infinity,
            scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : Infinity,
            pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            cellsPastEdge: cells.filter((cell) => cell.getBoundingClientRect().right > right + 0.5).length,
            cellsSpilling: cells
              .filter((cell) => cell.scrollWidth > cell.clientWidth + 1)
              .map((cell) => cell.textContent?.trim()),
          };
        });
        expect(sizes.container).toBeGreaterThan(0);
        expect(sizes.table).toBeLessThanOrEqual(sizes.container);
        expect(sizes.scrollOverflow).toBeLessThanOrEqual(0);
        expect(sizes.pageOverflow).toBeLessThanOrEqual(0);
        expect(sizes.cellsPastEdge).toBe(0);
        expect(sizes.cellsSpilling).toEqual([]);
      });
    }
  }
});

test.describe("early-round pages at phone width", () => {
  for (const path of [
    "/schools/dartmouth/early-decision",
    "/schools/colby/early-decision",
    "/schools/harvard/early-action",
    "/schools/georgia-tech/early-action",
  ]) {
    test(`${path} at 390px has no page overflow`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 2, name: /Class of 2031/ })).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("plan-aware routes", () => {
  test("an early-action school never says early decision", async ({ page }) => {
    const response = await page.goto("/schools/harvard/early-action");
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle(/Restrictive Early Action/);
    const text = await page.locator("main, body").first().innerText();
    expect(text).not.toMatch(/early[\s-]+decision/i);
  });

  test("the wrong plan route redirects permanently", async ({ page }) => {
    await page.goto("/schools/harvard/early-decision");
    await expect(page).toHaveURL(/\/schools\/harvard\/early-action$/);
    await page.goto("/schools/dartmouth/early-action");
    await expect(page).toHaveURL(/\/schools\/dartmouth\/early-decision$/);
  });
});

test.describe("early-round pages pass axe", () => {
  // Dartmouth's header takes its dark brand color; Harvard is an early-action page.
  for (const path of ["/schools/dartmouth/early-decision", "/schools/harvard/early-action", "/schools/colby/early-decision"]) {
    test(path, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});
