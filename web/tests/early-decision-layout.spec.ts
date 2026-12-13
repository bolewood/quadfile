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
      // Measure after stylesheets and fonts settle; an early read once saw an unstyled table.
      await page.waitForLoadState("load");
      await page.evaluate(() => document.fonts.ready);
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

const INK_B_ED_PATH = "/schools/emory/early-decision";

test.describe("early-round pages pass axe", () => {
  // Every header is inked in the school's brand color. Dartmouth, Harvard and Colby
  // resolve to data-accent="paper"; Georgia Tech and the ink-b ED school below use
  // data-accent="ink-b", where the stamp once fell to 2.26:1.
  for (const path of [
    "/schools/dartmouth/early-decision",
    "/schools/harvard/early-action",
    "/schools/colby/early-decision",
    "/schools/georgia-tech/early-action",
    INK_B_ED_PATH,
  ]) {
    test(path, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});

test("the axe list covers dark headers of both accents", async ({ page }) => {
  for (const [path, accent] of [
    ["/schools/dartmouth/early-decision", "paper"],
    ["/schools/georgia-tech/early-action", "ink-b"],
    [INK_B_ED_PATH, "ink-b"],
  ]) {
    await page.goto(path);
    await expect(page.locator(".cd-school-header"), path).toHaveAttribute("data-accent", accent);
  }
});

test.describe("early-decision Option B stacked volume chart", () => {
  test("supports click and ArrowLeft selection without dropping focus or overflowing", async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 900 });
    const response = await page.goto("/schools/williams-college/early-decision");
    expect(response?.status()).toBe(200);

    const chart = page.getByTestId("early-decision-chart");
    await expect(chart).toBeVisible();
    const readout = page.getByTestId("ed-readout");
    const buttons = chart.locator(".ed-col-btn");
    const count = await buttons.count();
    expect(count).toBeGreaterThanOrEqual(3);

    const lastText = await readout.innerText();
    expect(lastText).toContain("§C21");

    await buttons.nth(count - 1).click();
    await expect(buttons.nth(count - 1)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(buttons.nth(count - 2)).toBeFocused();
    const prevText = await readout.innerText();
    expect(prevText).not.toBe(lastText);

    await page.setViewportSize({ width: 390, height: 844 });
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    const mobileHeight = await chart.evaluate((el) => el.getBoundingClientRect().height);
    expect(mobileHeight).toBeLessThan(480);
  });

  for (const path of ["/schools/williams-college/early-decision", "/schools/emory/early-decision"]) {
    test(`${path} passes axe with stacked ED chart`, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);
      await expect(page.getByTestId("early-decision-chart")).toBeVisible();
      const results = await new AxeBuilder({ page }).analyze();
      expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
    });
  }
});
