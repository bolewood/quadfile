import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

const MOBILE_ROUTES = [
  "/schools/bowdoin",
  "/schools/purdue",
  "/schools/goshen-college",
  "/schools/bowdoin/2025-26",
  "/schools/bowdoin/acceptance-rate",
  "/schools/bowdoin/early-decision",
  "/schools/princeton/gpa",
] as const;

const OPENING_ADMIT_RATE_ROUTES = new Set<string>([
  "/schools/bowdoin",
  "/schools/purdue",
]);

function mobileWcagScan(page: Page) {
  return new AxeBuilder({ page })
    .options({ rules: { "label-content-name-mismatch": { enabled: true } } })
    .withTags(WCAG_TAGS);
}

test.describe("mobile school profiles meet WCAG 2.2 AA and opening-viewport goals", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const path of MOBILE_ROUTES) {
    test(`375x812 mobile audit: ${path}`, async ({ page }) => {
      const response = await page.goto(path);
      expect(response?.status()).toBe(200);

      const results = await mobileWcagScan(page).analyze();
      expect(
        results.violations.map(
          (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([]);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      if (OPENING_ADMIT_RATE_ROUTES.has(path)) {
        const boxes = await page.evaluate(() => {
          const h1 = document.querySelector("h1")?.getBoundingClientRect();
          const admit = document
            .querySelector('[data-testid="masthead-admit-rate"]')
            ?.getBoundingClientRect();
          return {
            h1Bottom: h1?.bottom ?? Infinity,
            admitBottom: admit?.bottom ?? Infinity,
          };
        });
        expect(boxes.h1Bottom).toBeLessThan(812);
        expect(boxes.admitBottom).toBeLessThan(812);
      }
    });
  }
});
