import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];
const PROFILE_KEY = "cdfyi.matchProfile.v1";

async function compare(page: Page, scores: { sat?: string; act?: string }) {
  if (scores.sat) await page.locator('input[name="sat"]').fill(scores.sat);
  if (scores.act) await page.locator('input[name="act"]').fill(scores.act);
  await page.getByRole("button", { name: "Compare scores" }).click();
  await expect(page.locator(".match-row").first()).toBeVisible();
}

async function totalCount(page: Page): Promise<number> {
  const text = await page.locator(".match-results-count").innerText();
  return Number(text.replace(/[^0-9]/g, ""));
}

/** The element is on screen and starts below the sticky Match bar. */
async function expectClearOfBar(page: Page, target: Locator) {
  await expect(target).toBeInViewport();
  const bar = await page.locator(".match-bar").boundingBox();
  const box = await target.boundingBox();
  expect(bar && box).toBeTruthy();
  expect(box!.y).toBeGreaterThanOrEqual(bar!.y + bar!.height - 1);
}

test("Match keeps scores out of native form submissions while scripts load", async ({ page }) => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  await page.route("**/*", async (route) => {
    if (route.request().resourceType() === "script") await gate;
    await route.continue();
  });
  await page.goto("/match", { waitUntil: "commit" });
  const form = page.locator("form.match-form");
  try {
    await expect(form).toBeVisible();
    await expect(form.locator("input:disabled, select:disabled")).toHaveCount(4);
    await expect(form.locator("button[type=submit]")).toBeDisabled();
    expect(await form.evaluate((el) => [...new FormData(el as HTMLFormElement).keys()])).toEqual([]);
  } finally {
    resume();
  }
  await compare(page, { act: "36" });
  await expect(page).toHaveURL(/\/match$/);
});

test.describe("Match results on desktop", () => {
  test.skip(({ isMobile }) => isMobile, "desktop viewport");
  test.use({ viewport: { width: 1360, height: 900 } });

  test("score field focus rings fit inside the scrolling sidebar", async ({ page }) => {
    await page.goto("/match");
    const panel = page.locator(".match-builder__panel");
    const fields = panel.locator(".match-form input, .match-form select");
    await expect(fields).toHaveCount(4);
    for (const field of await fields.all()) {
      await field.focus();
      const room = await field.evaluate((input) => {
        const panel = input.closest(".match-builder__panel")!;
        const frame = panel.getBoundingClientRect();
        const box = input.getBoundingClientRect();
        const style = getComputedStyle(input);
        const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
        return Math.min(box.left - frame.left, frame.left + panel.clientWidth - box.right) - ring;
      });
      expect(room).toBeGreaterThanOrEqual(0);
    }
  });

  test("a top scorer can regroup by admit rate, page through, and come back", async ({ page }) => {
    await page.goto("/match");
    await compare(page, { act: "36" });
    const total = await totalCount(page);
    expect(total).toBeGreaterThan(50);
    expect(await page.locator(".match-row").count()).toBeLessThanOrEqual(25);

    // Score grouping stays the default; a short nudge points at the grouping control.
    await expect(page.getByRole("radio", { name: "Score position" })).toBeChecked();
    const nudge = page.getByTestId("match-skew-nudge");
    await expect(nudge).toBeVisible();
    await expect(nudge).not.toContainText(/likely|reach|odds of/i);
    await expect(nudge.getByRole("button")).toHaveCount(0);
    await page.getByRole("radio", { name: "Historical admit rate" }).click();
    await expect(page).toHaveURL(/group=admit/);
    await expect(page.getByRole("radio", { name: "Historical admit rate" })).toBeChecked();
    const jump = page.getByRole("navigation", { name: "Admit rate groups" });
    for (const label of ["Under 10%", "10% to <25%", "25% to <50%", "50% to <75%", "75%+", "Not reported"]) {
      await expect(jump).toContainText(label);
    }
    // Page cues are visible on the tiles, not only to screen readers.
    await expect(jump.locator(".match-band-summary__page").first()).toBeVisible();
    expect((await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()).violations).toEqual([]);

    // Deep in page 1, the sidebar filters and the Match bar are still on screen.
    await page.locator(".match-row").nth(19).scrollIntoViewIfNeeded();
    await expect(page.locator('select[name="control"]')).toBeInViewport();
    await expect(page.locator(".match-bar")).toBeInViewport();
    await page.locator(".match-bar").getByRole("button", { name: /Menu/ }).click();
    const menu = page.getByRole("navigation", { name: "Site menu" });
    await expect(menu.getByRole("link", { name: "Browse" })).toBeVisible();
    await expect(menu.getByRole("link", { name: "Methodology" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(page.locator(".match-bar").getByRole("button", { name: /Menu/ })).toBeFocused();

    // Page 2 is a history entry; focus lands on its first group heading, clear of the bar.
    const bottom = page.getByRole("navigation", { name: "Results pages, bottom" });
    await bottom.getByRole("button", { name: /Next/ }).click();
    await expect(page).toHaveURL(/page=2/);
    const firstHeading = page.locator(".match-results-list .match-band-group h3").first();
    await expect(firstHeading).toBeFocused();
    await expectClearOfBar(page, firstHeading);
    await expect(page.locator(".match-results-foot__range")).toContainText("Colleges 26–50");
    await page.goBack();
    await expect(page).not.toHaveURL(/page=2/);
    await expect(page.locator(".match-results-foot__range")).toContainText("Colleges 1–25");
    await page.goForward();
    await expect(page).toHaveURL(/page=2/);

    // Open a school, then Back returns to the same page, grouping and row, at about the same height.
    const row = page.locator(".match-row").nth(3);
    await row.scrollIntoViewIfNeeded();
    const rowId = await row.getAttribute("id");
    const before = (await row.boundingBox())!.y;
    await row.locator(".match-row__name a").click();
    await expect(page).toHaveURL(/\/schools\//);
    await page.goBack();
    await expect(page).toHaveURL(/group=admit.*page=2|page=2.*group=admit/);
    const back = page.locator(`#${rowId}`);
    await expect(back).toBeFocused();
    await expect(back).toBeInViewport();
    expect(Math.abs((await back.boundingBox())!.y - before)).toBeLessThan(80);
  });

  test("filters persist in the URL and CSV and print cover every filtered row", async ({ page }) => {
    await page.goto("/match");
    await compare(page, { sat: "1300" });
    // The sort label and its value have the full width of the filter form.
    const sort = page.locator('select[name="sort"]');
    const control = page.locator('select[name="control"]');
    expect((await sort.boundingBox())!.width).toBeGreaterThan((await control.boundingBox())!.width * 1.5);

    await control.selectOption("public");
    await expect(page).toHaveURL(/type=public/);
    await expect(page.getByTestId("match-active-filters")).toContainText("Public");
    const total = await totalCount(page);

    await page.reload();
    await expect(page.locator('select[name="control"]')).toHaveValue("public");
    await expect(page.locator(".match-row").first()).toBeVisible();
    expect(await totalCount(page)).toBe(total);

    // Full results: print and CSV include every filtered college, not just this page.
    await expect(page.getByTestId("match-export")).toContainText("Full results");
    await expect(page.locator(".match-print tbody tr")).toHaveCount(total);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /Export CSV/ }).click(),
    ]);
    const csv = readFileSync((await download.path())!, "utf8");
    expect(csv.trim().split("\n")).toHaveLength(total + 1);

    // Removing the chip clears the filter.
    await page.getByTestId("match-active-filters").getByRole("button", { name: /Public/ }).click();
    await expect(page).not.toHaveURL(/type=public/);
  });

  test("conflicting ACT figures in our copy are left out and point to the original", async ({ page }) => {
    await page.goto("/match?type=private_nonprofit&region=midwest");
    await compare(page, { act: "36" });
    const printRow = page.locator(".match-print tr", { hasText: "Rose-Hulman" });
    test.skip((await printRow.count()) === 0, "Rose-Hulman is not in this build's Match data");

    const tile = page.getByRole("navigation", { name: "Score range groups" }).getByRole("link", { name: /No comparable/ });
    await tile.click();
    await expectClearOfBar(page, page.locator("#match-band-no-comparable-range-heading"));
    await expect(page.locator("#match-band-no-comparable-range-heading")).toBeFocused();

    let row = page.locator(".match-row", { hasText: "Rose-Hulman" });
    const next = page.getByRole("navigation", { name: "Results pages, bottom" }).getByRole("button", { name: /Next/ });
    while ((await row.count()) === 0 && (await next.isVisible()) && (await next.isEnabled())) {
      await next.click();
      row = page.locator(".match-row", { hasText: "Rose-Hulman" });
    }
    const actFact = row.locator(".match-fact", { hasText: "ACT 25–75" });
    await expect(actFact).toContainText("Range unavailable");
    await expect(actFact.getByTestId("match-check-original")).toHaveAttribute("href", /.+/);
    // Whatever our copy holds, a conflicting ACT range is never shown as a range.
    await expect(actFact.locator("dd")).not.toContainText(/\d+–\d+/);
    await row.locator("summary").click();
    const note = row.getByTestId("match-figure-conflict");
    await expect(note).toContainText("The ACT figures in our copy conflict");
    await expect(note.getByRole("link")).toBeVisible();

    // Print keeps the row but not the conflicting figures.
    const actCell = printRow.locator("td").nth(3);
    await expect(actCell).toContainText("Range unavailable");
    await expect(actCell).not.toContainText(/\d+–\d+/);
  });
});

test.describe("Match results on a phone", () => {
  test.skip(({ isMobile }) => !isMobile, "mobile project only");

  test("the Match bar fits narrow phones with a full shortlist, both scores and two filters", async ({ page }) => {
    await page.goto("/match");
    await page.evaluate((key) => {
      const keys = Array.from({ length: 10 }, (_, i) => `test-school-${i}`);
      window.localStorage.setItem("quadfile.shortlist.v1", JSON.stringify({ v: 1, keys, updatedAt: new Date().toISOString() }));
      window.localStorage.setItem(key, JSON.stringify({ sat: 1230, act: 26, gpaScale: "unknown", savedAt: new Date().toISOString() }));
    }, PROFILE_KEY);
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 740 });
      await page.goto("/match?type=public&region=midwest");
      const bar = page.locator(".match-bar");
      await expect(bar).toBeVisible();
      for (const panel of [null, "Filters", "Menu"] as const) {
        if (panel) await bar.getByRole("button", { name: new RegExp(panel) }).click();
        for (const button of await bar.locator(":scope > .match-bar__btn:visible").all()) {
          const box = (await button.boundingBox())!;
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5);
        }
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(1);
        if (panel) await page.keyboard.press("Escape");
      }
      // Shortlist stays reachable through Menu when its button doesn't fit.
      await bar.getByRole("button", { name: /Menu/ }).click();
      await expect(page.getByRole("navigation", { name: "Site menu" }).getByRole("link", { name: /Shortlist/ })).toBeVisible();
      await page.keyboard.press("Escape");
    }
  });

  test("Done stays fully visible while the filter fields scroll", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto("/match");
    await compare(page, { sat: "1450", act: "24" });
    const filters = page.locator(".match-bar").getByRole("button", { name: /Filters/ });
    await filters.click();
    const done = page.getByRole("button", { name: /^Done/ });
    await expect(done).toBeInViewport({ ratio: 1 });
    const last = page.locator('input[name="onlyShortlist"]');
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(done).toBeInViewport({ ratio: 1 });
    await done.click();
    await expect(filters).toBeFocused();
  });

  test("Done closes the filter panel and returns focus to its button", async ({ page }) => {
    await page.goto("/match");
    await page.evaluate((key) => {
      window.localStorage.setItem(key, JSON.stringify({ sat: 1230, gpaScale: "unknown", savedAt: new Date().toISOString() }));
    }, PROFILE_KEY);
    await page.goto("/match?type=public");
    const filters = page.locator(".match-bar").getByRole("button", { name: /Filters & sorting/ });
    await filters.click();
    const total = await totalCount(page);
    const done = page.getByRole("button", { name: /^Done/ });
    await expect(done).toContainText(String(total));
    await done.click();
    await expect(page.locator('select[name="control"]')).toBeHidden();
    await expect(filters).toBeFocused();
  });

  test("results come first, and the Match bar reaches menu, filters and scores deep in the list", async ({ page }) => {
    await page.goto("/match");
    await page.evaluate((key) => {
      window.localStorage.setItem(key, JSON.stringify({ sat: 1200, gpaScale: "unknown", savedAt: new Date().toISOString() }));
    }, PROFILE_KEY);
    await page.reload();
    await expect(page.getByTestId("match-scores-summary")).toContainText("SAT 1200");
    await expect(page.locator('input[name="sat"]')).toBeHidden();
    await expect(page.locator(".match-row").first()).toBeVisible();

    // Count and grouping come before export and sharing.
    const countBox = (await page.locator(".match-results-count").boundingBox())!;
    const exportBox = (await page.getByTestId("match-export").boundingBox())!;
    expect(countBox.y).toBeLessThan(exportBox.y);
    await expect(page.getByTestId("match-export")).not.toBeInViewport();

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);

    // Card 20: the bar is on screen and opens the filters in one tap.
    await page.locator(".match-row").nth(19).scrollIntoViewIfNeeded();
    const bar = page.locator(".match-bar");
    await expect(bar).toBeInViewport();
    const filters = bar.getByRole("button", { name: /Filters & sorting/ });
    // Locator clicks auto-scroll sticky controls to the viewport center.
    // That page scroll dismisses the open panel before the second tap.
    // Tap the visible control in place and assert the list stays put.
    const startY = await page.evaluate(() => window.scrollY);
    async function tapBarButton(name: RegExp) {
      const button = bar.getByRole("button", { name });
      await expect(button).toBeInViewport();
      const box = (await button.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    await tapBarButton(/Filters & sorting/);
    await expect(page.locator('select[name="control"]')).toBeInViewport();
    await page.keyboard.press("Escape");
    await expect(page.locator('select[name="control"]')).toBeHidden();
    await expect(filters).toBeFocused();

    // Two taps to the real site navigation, including More.
    await tapBarButton(/Menu/);
    const menu = page.getByRole("navigation", { name: "Site menu" });
    await expect(menu.getByRole("link", { name: "Browse" })).toBeInViewport();
    await expect(menu.getByRole("link", { name: "About" })).toBeVisible();
    await tapBarButton(/Menu/);
    await expect(menu).toBeHidden();

    expect(await page.evaluate(() => window.scrollY)).toBe(startY);
    await tapBarButton(/Edit scores/);
    await expect(page.locator('input[name="sat"]')).toBeFocused();
  });
});
