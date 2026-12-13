import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

function mobileWcagScan(page: Page) {
  return new AxeBuilder({ page })
    .options({ rules: { "label-content-name-mismatch": { enabled: true } } })
    .withTags(WCAG_TAGS);
}

async function expectCleanAxe(page: Page) {
  const results = await mobileWcagScan(page).analyze();
  expect(
    results.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    ),
  ).toEqual([]);
}

async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("mobile Browse (375x812) meets WCAG 2.2 AA and first-class layout goals", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("initial A-Z load, QuickAdd accessible clear control, and zero page overflow", async ({
    page,
  }) => {
    const res = await page.goto("/browse");
    expect(res?.status()).toBe(200);
    await expect(page.locator(".dsc-card").first()).toBeVisible();
    await expectNoPageOverflow(page);

    const search = page.getByRole("searchbox", {
      name: "Add a school you already have in mind",
    });
    await search.fill("Bowdoin");
    const clearBtn = page.getByRole("button", { name: "Clear school search" });
    await expect(clearBtn).toBeVisible();
    await clearBtn.click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();

    await expectCleanAxe(page);
  });

  test("preset Table view unsticks rank, narrows sticky School <= 145px, leaving >= 195px to scroll", async ({
    page,
  }) => {
    await page.goto("/browse");
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
    await expect(page.locator(".dsc-recipe__pill--filter").first()).toBeVisible();
    await expect(page.locator(".dsc-recipe__pill--priority").first()).toBeVisible();

    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(page.locator(".dsc-results-table")).toBeVisible();

    const geom = await page.evaluate(() => {
      const wrap = document.querySelector(".dsc-table-wrap")!;
      const rank = document.querySelector(".dsc-results-table .dsc-stick--rank")!;
      const school = document.querySelector(".dsc-results-table .dsc-stick--school")!;
      const wrapRect = wrap.getBoundingClientRect();
      const schoolRect = school.getBoundingClientRect();
      return {
        rankPosition: getComputedStyle(rank).position,
        schoolWidth: schoolRect.width,
        wrapClientWidth: wrap.clientWidth,
        wrapScrollWidth: wrap.scrollWidth,
        remainingScrollAreaWidth: wrapRect.right - schoolRect.right,
      };
    });

    expect(geom.rankPosition).toBe("static");
    expect(geom.schoolWidth).toBeLessThanOrEqual(145);
    expect(geom.remainingScrollAreaWidth).toBeGreaterThanOrEqual(195);
    expect(geom.wrapScrollWidth).toBeGreaterThan(geom.wrapClientWidth);
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });

  test("Guided Setup steps 1-3 clarify filtering vs priority ordering cleanly on mobile", async ({
    page,
  }) => {
    await page.goto("/browse");
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    const toggle = page.locator('button[aria-controls="dsc-wizard-body"]');
    await toggle.click();
    const body = page.locator("#dsc-wizard-body");
    await expect(body).toBeVisible();
    await expect(body.locator(".dsc-wizard__rolehint")).toContainText("narrows who qualifies");

    await body.getByLabel("Pell Grant recipients").check();
    await expect(page.locator(".dsc-recipe__pill--priority").first()).toBeVisible();

    await body.getByRole("button", { name: /Next: Cost & campus/ }).click();
    await expect(body.locator(".dsc-wizard__rolehint")).toContainText("set result order");
    await body.getByRole("button", { name: /Next: Selectivity & filters/ }).click();
    await expect(body.locator(".dsc-wizard__rolehint")).toContainText("none change result order");

    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });

  test("Pro Drawer distinguishes Filter vs Priority panels, exposes /scholarships link, and restores focus", async ({
    page,
  }) => {
    await page.goto("/browse");
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    await page.getByRole("button", { name: "All filters (Pro view)" }).click();
    const dialog = page.getByRole("dialog", { name: "All filters (Pro view)" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Narrows eligibility");
    await expect(dialog).toContainText("Sets result order");

    await dialog.locator("summary", { hasText: /From the school’s own report/ }).click();
    await expect(dialog.getByRole("link", { name: /Browse scholarships/ })).toHaveAttribute(
      "href",
      "/scholarships",
    );

    await expectCleanAxe(page);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("button", { name: "All filters (Pro view)" })).toBeFocused();
  });

  test("zero results empty state explains constraints clearly and Reset filters recovers", async ({
    page,
  }) => {
    await page.goto("/browse");
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    await page.getByRole("button", { name: "All filters (Pro view)" }).click();
    const dialog = page.getByRole("dialog", { name: "All filters (Pro view)" });
    await dialog.locator("summary", { hasText: "Mission" }).click();
    await dialog.getByLabel("HBCU").check();
    await dialog.locator("summary", { hasText: "Setting & size" }).click();
    await dialog.getByLabel("Rocky Mountains").check();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();

    await expect(page.locator(".dsc-empty")).toBeVisible();
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    await page.getByRole("button", { name: "Reset filters" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();
  });

  test("Shortlist Briefing (/browse?schools=...) renders cleanly on mobile with zero overflow", async ({
    page,
  }) => {
    const res = await page.goto("/browse?schools=unc,umich,duke");
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("dsc-briefing-main")).toBeVisible();
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });
});
