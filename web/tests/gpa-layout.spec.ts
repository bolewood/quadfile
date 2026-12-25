import { expect, test } from "@playwright/test";
import { GPA_SCHOOLS, gpaPath } from "../src/lib/gpa-pilot";

test.describe("gpa table fits its column", () => {
  test.skip(({ isMobile }) => isMobile, "desktop and tablet widths only");

  for (const width of [1440, 1024, 768]) {
    for (const schoolId of GPA_SCHOOLS) {
      test(`${schoolId} at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        const response = await page.goto(gpaPath(schoolId));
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

test.describe("gpa table at phone widths", () => {
  for (const width of [390, 320]) {
    for (const schoolId of GPA_SCHOOLS) {
      test(`${schoolId} at ${width}px scrolls inside its frame with no spilling cells`, async ({ page }) => {
        await page.setViewportSize({ width, height: 844 });
        const response = await page.goto(gpaPath(schoolId));
        expect(response?.status()).toBe(200);
        const { overflow, spilling } = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          // Gap-row labels are hidden on phones; the note under the year replaces them.
          spilling: Array.from(document.querySelectorAll(".acc-table th, .acc-table td"))
            .filter((cell) => getComputedStyle(cell).visibility !== "hidden" && cell.scrollWidth > cell.clientWidth + 1)
            .map((cell) => cell.textContent?.trim()),
        }));
        expect(overflow).toBeLessThanOrEqual(0);
        expect(spilling).toEqual([]);
      });
    }
  }
});
