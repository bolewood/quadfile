import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

const MOBILE_ROUTES = [
  "/schools/bowdoin",
  "/schools/purdue",
  "/schools/auburn-university",
  "/schools/goshen-college",
  "/schools/bowdoin/2025-26",
  "/schools/bowdoin/acceptance-rate",
  "/schools/bowdoin/early-decision",
  "/schools/princeton/gpa",
] as const;

// Where each hub states its acceptance rate in the opening viewport. Auburn is
// the control for the original masthead: outside the Almanac, with a recent C1.
const OPENING_ADMIT_RATE_ROUTES = new Map<string, "almanac" | "masthead">([
  ["/schools/bowdoin", "almanac"],
  ["/schools/purdue", "almanac"],
  ["/schools/auburn-university", "masthead"],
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

      const opening = OPENING_ADMIT_RATE_ROUTES.get(path);
      if (opening) {
        const heading = page.getByRole("heading", { level: 1 });
        const glance = page.locator(".al-glance");
        const masthead = page.getByTestId("masthead-admit-rate");
        // Each hub shows its own opening and never the other one.
        await expect(opening === "almanac" ? masthead : glance).toHaveCount(0);
        const admit = opening === "almanac"
          ? glance.locator("> div").filter({ has: page.getByText("Acceptance rate", { exact: true }) })
          : masthead;
        await expect(admit.getByText(/^\d+(?:\.\d+)?%$/)).toBeVisible();
        await expect(admit.getByText("Acceptance rate", { exact: true })).toBeVisible();
        for (const item of [heading, admit]) {
          await expect(item).toBeInViewport({ ratio: 1 });
          const box = await item.boundingBox();
          expect(box!.y + box!.height).toBeLessThan(812);
        }
      }
    });
  }
});
