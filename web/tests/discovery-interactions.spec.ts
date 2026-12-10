import { expect, test, type Page } from "@playwright/test";

// PRD 049 /browse interactions the static-markup unit tests cannot see: state
// that lives across clicks, focus after removal, and history navigation.

const summary = (page: Page) => page.getByTestId("dsc-summary");

// On narrow screens the priorities and filters fold behind a toggle.
async function openControls(page: Page) {
  const toggle = page.locator(".dsc-controls__toggle");
  if ((await toggle.isVisible()) && (await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
}

test("table sort reorders the whole matching list and the summary says how", async ({ page }) => {
  await page.goto("/browse");
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const firstRow = page.locator(".dsc-table tbody tr").first().locator("th");
  const azFirst = (await firstRow.locator("a").textContent())?.trim() ?? "";
  await page.locator(".dsc-table thead").getByRole("button", { name: /Net price/ }).click();
  await expect(summary(page)).toContainText("sorted by net price (lowest first)");
  await expect(summary(page)).not.toContainText("A–Z");
  // Row 1 now comes from beyond the first 20 A–Z schools.
  await expect(firstRow.locator("a")).not.toHaveText(azFirst);
  await page.locator(".dsc-table thead").getByRole("button", { name: /Overall 6-yr grad/ }).click();
  await expect(summary(page)).toContainText("sorted by overall graduation rate (highest first)");
});

test("two majors give two degree columns and no duplicate fixed columns", async ({ page }) => {
  await page.goto("/browse");
  await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await openControls(page);
  await page.getByLabel("Search majors").fill("computer sci");
  await page.locator(".dsc-majors").getByLabel("Computer science").check();
  const headers = page.locator(".dsc-table thead th");
  await expect(headers.filter({ hasText: /bachelor’s degrees/ })).toHaveCount(2);
  await expect(headers.filter({ hasText: /overall/i })).toHaveCount(1);
  await expect(headers.filter({ hasText: /net price/i })).toHaveCount(1);
  // Removing a major pill keeps focus on the remaining pill.
  await page.getByRole("button", { name: /^Remove Nursing/ }).click();
  await expect(page.getByRole("button", { name: "Remove Computer science" })).toBeFocused();
});

test("a section the reader opened stays open when its last control is switched off", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openControls(page);
  const section = page.locator("details.dsc-section", { has: page.locator("summary", { hasText: "Setting & size" }) });
  await expect(section).not.toHaveAttribute("open");
  await section.locator("summary").click();
  const city = section.getByLabel("City", { exact: true });
  await city.check();
  await expect(section.locator(".dsc-section__count")).toHaveText(/1 active/);
  await city.uncheck();
  await expect(section).toHaveAttribute("open");
  await expect(city).toBeFocused();
  // A preset remounts the panels, so the sections it switches on start open.
  await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
  for (const title of ["Graduation", "Cost"]) {
    await expect(
      page.locator("details.dsc-section", { has: page.locator("summary", { hasText: new RegExp(`^${title}`) }) }),
    ).toHaveAttribute("open");
  }
});

test("a reversed default sort is named in the summary", async ({ page }) => {
  await page.goto("/browse");
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator(".dsc-table thead").getByRole("button", { name: /^School/ }).click();
  await expect(summary(page)).toContainText("sorted by name (Z–A)");
});

test("the controls toggle reads its counts as a separate phrase", async ({ page, isMobile }) => {
  test.skip(!isMobile, "the toggle shows on narrow screens only");
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  // A colon separates the label from the counts ("filters0" ran together
  // before), and the decorative +/− marker stays out of the name.
  await expect(page.locator(".dsc-controls__toggle")).toHaveAccessibleName(/^Priorities & filters ?: 0 priorities · 0 filters$/);
});

test("removing a briefing row keeps keyboard focus on the table", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich");
  const removes = page.locator(".dsc-briefing__table .dsc-remove");
  await expect(removes).toHaveCount(2);
  await removes.first().click();
  await expect(removes).toHaveCount(1);
  await expect(removes.first()).toBeFocused();
  // The last removal returns to Discovery with focus in the quick-add box.
  await removes.first().click();
  await expect(page.getByRole("searchbox", { name: "Add a school you already have in mind" })).toBeFocused();
});

test("an empty result explains itself and Reset filters recovers", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openControls(page);
  await page.locator("summary", { hasText: "Mission" }).click();
  await page.getByLabel("HBCU").check();
  await page.locator("summary", { hasText: "Setting & size" }).click();
  await page.getByLabel("Rocky Mountains").check();
  await expect(page.locator(".dsc-empty")).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-empty")).toHaveCount(0);
});

test("the shortlist bar appears only with pins, and unpinning keeps focus", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  const pins = page.locator(".dsc-card .dsc-pin");
  await pins.nth(0).click();
  await pins.nth(1).click();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray__list .dsc-pill").first()).toBeFocused();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Add a school you already have in mind" })).toBeFocused();
});

test("personal notes survive Back to Discovery and reopening the briefing", async ({ page }) => {
  await page.goto("/browse");
  await page.locator(".dsc-card .dsc-pin").first().click();
  await page.locator(".dsc-card .dsc-pin").nth(1).click();
  await page.getByRole("button", { name: /Open Shortlist Briefing/ }).click();
  await page.locator("textarea").fill("Prefers a small campus.");
  await page.getByRole("button", { name: /Back to Discovery/ }).click();
  await page.getByRole("button", { name: /Open Shortlist Briefing/ }).click();
  await expect(page.locator("textarea")).toHaveValue("Prefers a small campus.");
});

test("an empty ?schools= opens Discovery, not a stuck placeholder", async ({ page }) => {
  await page.goto("/browse?schools=");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-deeplink-msg")).toBeHidden();
});

test("Back (popstate) from a deep-link briefing loads Discovery before any idle load", async ({ page }) => {
  // Stub the idle load so only the popstate handler can request the data.
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.requestIdleCallback = () => 0;
    w.cancelIdleCallback = () => {};
  });
  await page.goto("/browse?schools=unc,umich");
  await expect(page.getByRole("heading", { level: 1, name: /Your shortlist/ })).toBeVisible();
  await page.evaluate(() => {
    history.replaceState(null, "", "/browse");
    history.pushState(null, "", "/browse?schools=unc,umich");
    history.back();
  });
  await expect(page.locator(".dsc-card").first()).toBeVisible();
});
