import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

test.describe("Header More menu popover", () => {
  test("opens, dismisses on outside click, nav click, submenu navigation, Escape, and Tab out; zero axe violations", async ({
    page,
  }) => {
    await page.goto("/schools/georgia-tech/early-action");
    await page.evaluate(() => document.fonts.ready);

    const trigger = page.getByRole("button", { name: "More", exact: true });
    const menuId = await trigger.getAttribute("aria-controls");
    expect(menuId).toBeTruthy();
    const panel = page.locator(`[id="${menuId}"]`);

    // Initially closed
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();

    // Closed-state axe scan
    const closedAxe = await new AxeBuilder({ page }).include("nav").withTags(WCAG_TAGS).analyze();
    expect(closedAxe.violations).toEqual([]);

    // Opens below the More button and fits inside the viewport
    await trigger.click();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("link", { name: "Early Index" })).toBeVisible();
    // API moved into More (first item); the header has no ⌘K INDEX button.
    await expect(panel.getByRole("link", { name: "API", exact: true })).toBeVisible();
    await expect(page.locator(".cd-nav-links a.nav-link", { hasText: /^API$/ })).toHaveCount(0);
    await expect(page.getByTestId("cmdk-trigger")).toHaveCount(0);

    const [triggerBox, panelBox, vp] = await Promise.all([
      trigger.boundingBox(),
      panel.boundingBox(),
      Promise.resolve(page.viewportSize()!),
    ]);
    expect(triggerBox).not.toBeNull();
    expect(panelBox).not.toBeNull();
    expect(panelBox!.y).toBeGreaterThanOrEqual(triggerBox!.y + triggerBox!.height - 1);
    expect(panelBox!.x).toBeGreaterThanOrEqual(0);
    expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(vp.width);
    expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(vp.height);

    // Open-state axe scan
    const openAxe = await new AxeBuilder({ page }).include("nav").withTags(WCAG_TAGS).analyze();
    expect(openAxe.violations).toEqual([]);

    // Clicking outside on the page body closes the popover (light dismiss)
    await page.locator("h1").click();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();

    // Re-open More and click primary Browse link -> navigates cleanly without getting stuck
    await trigger.click();
    await expect(panel).toBeVisible();
    await page.locator(".cd-nav-links a.nav-link", { hasText: "Browse" }).click();
    // Primary Browse opens the /browse Discovery studio.
    await expect(page).toHaveURL(/\/browse$/);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();

    // Re-open More and click Early Index inside the menu -> destination loads with More closed
    await trigger.click();
    await expect(panel).toBeVisible();
    await panel.getByRole("link", { name: "Early Index" }).click();
    await expect(page).toHaveURL(/\/early-index$/);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();

    // Pressing Escape closes More and returns focus to the trigger
    await trigger.click();
    await expect(panel).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();
    await expect(trigger).toBeFocused();

    // Tabbing past the last item (GitHub) closes More when focus leaves the control
    await trigger.click();
    await expect(panel).toBeVisible();
    await panel.getByRole("link", { name: /GitHub/ }).focus();
    await page.keyboard.press("Tab");
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    await expect(panel).toBeHidden();
  });
});
