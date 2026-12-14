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
    results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`),
  ).toEqual([]);
}

async function expectNoPageOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test.describe("mobile Browse (375x812) Hybrid experience, WCAG 2.2 AA & compact tray", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test("Welcome fits primary/secondary actions above fold; Explore on my own shows compact summary + Edit search", async ({
    page,
  }) => {
    const res = await page.goto("/browse");
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: /What matters/i })).toBeVisible();
    await expect(page.locator("#dsc-results-heading")).toHaveCount(0);

    const primaryBox = await page.getByRole("button", { name: /Help me get started/ }).boundingBox();
    const secondaryBox = await page.getByRole("button", { name: "Explore on my own" }).boundingBox();
    expect(primaryBox!.y + primaryBox!.height).toBeLessThanOrEqual(812);
    expect(secondaryBox!.y + secondaryBox!.height).toBeLessThanOrEqual(812);
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    await page.getByRole("button", { name: "Explore on my own" }).click();
    await expect(page.locator(".dsc-welcome")).toHaveCount(0);
    await expect(page.locator("#dsc-workbench")).toBeHidden();
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    const firstCardBox = await page.locator(".dsc-card").first().boundingBox();
    expect(firstCardBox!.y).toBeLessThan(812);

    // QuickAdd expands on demand and Clear restores focus cleanly.
    await page.getByRole("button", { name: /Add a college you already have in mind/ }).click();
    const search = page.getByRole("searchbox", { name: "Add a college you already have in mind" });
    await search.fill("Bowdoin");
    const clearBtn = page.getByRole("button", { name: "Clear school search" });
    await expect(clearBtn).toBeVisible();
    await clearBtn.click();
    await expect(search).toHaveValue("");
    await expect(search).toBeFocused();

    // Edit search toggles mobile workbench open.
    await page.getByRole("button", { name: "Edit search" }).click();
    await expect(page.locator("#dsc-workbench")).toBeVisible();
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });

  test("preset lands directly on #1 college with evidence visible (0 and 2 saved) and Table uses in-cell bookmark", async ({
    page,
  }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: /Where can I study nursing without heavy debt/ }).click();

    await expect(page.locator(".dsc-welcome")).toHaveCount(0);
    await expect(page.locator(".dsc-card").first()).toBeVisible();
    const firstCard = await page.locator(".dsc-card").first().boundingBox();
    expect(firstCard!.y).toBeLessThan(620);
    const firstEvidence = await page.locator(".dsc-card").first().locator(".dsc-why__row").first().boundingBox();
    expect(firstEvidence!.y + firstEvidence!.height).toBeLessThanOrEqual(812);
    await expect(page.locator(".dsc-card").first().locator(".dsc-why")).toContainText("How it fits your search");
    await expect(page.locator(".dsc-card").first().locator(".dsc-why")).toContainText("Average net price");
    await expect(page.locator(".dsc-recipe__pill--filter").first()).toBeVisible();
    await expect(page.locator(".dsc-recipe__pill--priority").first()).toBeVisible();

    // Verify again with an existing 2-school shortlist tray present (<= 812 - trayHeight).
    const pins = page.locator(".dsc-card .dsc-pin");
    await pins.nth(0).click();
    await pins.nth(1).click();
    const trayBox = await page.locator(".dsc-tray").boundingBox();
    expect(trayBox!.height).toBeLessThanOrEqual(64);
    const evidenceWithTray = await page.locator(".dsc-card").first().locator(".dsc-why__row").first().boundingBox();
    expect(evidenceWithTray!.y + evidenceWithTray!.height).toBeLessThanOrEqual(812 - trayBox!.height);

    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(page.locator(".dsc-results-table")).toBeVisible();

    const geom = await page.evaluate(() => {
      const wrap = document.querySelector(".dsc-table-wrap")!;
      const rank = document.querySelector(".dsc-results-table .dsc-stick--rank")!;
      const school = document.querySelector(".dsc-results-table .dsc-stick--school")!;
      const saveCol = document.querySelector(".dsc-results-table .dsc-col-save")!;
      const bookmark = document.querySelector(".dsc-results-table .dsc-table-bookmark")!;
      const wrapRect = wrap.getBoundingClientRect();
      const schoolRect = school.getBoundingClientRect();
      const bmRect = bookmark.getBoundingClientRect();
      return {
        rankPosition: getComputedStyle(rank).position,
        saveColDisplay: getComputedStyle(saveCol).display,
        bookmarkDisplay: getComputedStyle(bookmark).display,
        bookmarkWidth: bmRect.width,
        bookmarkHeight: bmRect.height,
        schoolWidth: schoolRect.width,
        wrapClientWidth: wrap.clientWidth,
        wrapScrollWidth: wrap.scrollWidth,
        remainingScrollAreaWidth: wrapRect.right - schoolRect.right,
      };
    });

    expect(geom.rankPosition).toBe("static");
    expect(geom.saveColDisplay).toBe("none");
    expect(geom.bookmarkDisplay).not.toBe("none");
    expect(geom.bookmarkWidth).toBeGreaterThanOrEqual(34);
    expect(geom.bookmarkHeight).toBeGreaterThanOrEqual(34);
    expect(geom.schoolWidth).toBeLessThanOrEqual(156);
    expect(geom.remainingScrollAreaWidth).toBeGreaterThanOrEqual(155);
    expect(geom.wrapScrollWidth).toBeGreaterThan(geom.wrapClientWidth);
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });

  test("Guided setup 3 short steps stay focused without stacking results and transition to Research", async ({
    page,
  }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: /Help me get started/ }).click();
    await expect(page.locator(".dsc-welcome")).toHaveCount(0);
    await expect(page.locator("#dsc-results-heading")).toHaveCount(0);
    await expect(page.getByTestId("dsc-guided-count")).toContainText("1,608 matching colleges");

    const body = page.locator("#dsc-wizard-body");
    await expect(body).toContainText("Step 1 of 3: What do you already know?");
    await body.getByRole("button", { name: /Next: What matters most to you\?/ }).click();
    await expect(body).toContainText("Step 2 of 3: What matters most to you?");
    await expect(body).toContainText("Choose a family income range (optional)");
    await body.getByRole("button", { name: /Next: Anything else you’d like to explore\?/ }).click();
    await expect(body).toContainText("Step 3 of 3: Anything else you’d like to explore?");
    await expect(body).toContainText("Stays strictly in this browser tab.");
    await body.getByLabel("Black students").check();
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    await body.getByRole("button", { name: /See 1,608 matching colleges/ }).click();
    await expect(page.locator("#dsc-wizard-body")).toHaveCount(0);
    await expect(page.locator("#dsc-workbench")).toBeHidden();
    await expect(page.locator(".dsc-card").first()).toBeVisible();
    await expectNoPageOverflow(page);
  });

  test("All search options dialog exposes Must have / What matters most / scholarships link and restores focus", async ({
    page,
  }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: "Explore on my own" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    const trigger = page.locator(".dsc-recipe").getByRole("button", { name: "All search options" });
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "All search options" });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText("Must have");
    await expect(dialog).toContainText("What matters most");

    await dialog.locator("summary", { hasText: /From the school’s own report/ }).click();
    await expect(dialog.getByRole("link", { name: /Browse scholarships/ })).toHaveAttribute("href", "/scholarships");

    await expectCleanAxe(page);
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test("zero results recovery offers live match counts while keeping preferences", async ({ page }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: "Explore on my own" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    await page.locator(".dsc-recipe").getByRole("button", { name: "All search options" }).click();
    const dialog = page.getByRole("dialog", { name: "All search options" });
    await dialog.locator("summary", { hasText: "Mission" }).click();
    await dialog.getByLabel("HBCU").check();
    await dialog.locator("summary", { hasText: "Setting & size" }).click();
    await dialog.getByLabel("Rocky Mountains").check();
    await dialog.getByRole("button", { name: "Done", exact: true }).click();

    await expect(page.locator(".dsc-empty")).toBeVisible();
    await expect(page.locator(".dsc-recovery-btn").first()).toContainText(/Remove “Rocky Mountains”/);
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    await page.locator(".dsc-recovery-btn", { hasText: "Rocky Mountains" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();
    await expect(page.locator(".dsc-empty")).toHaveCount(0);
  });

  test("compact mobile shortlist bar stays <= 64px across 2, 5, and 10 schools and expands safely at 200% zoom", async ({
    page,
  }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: "Explore on my own" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();

    const saveButtons = page.locator(".dsc-card .dsc-pin");
    for (let i = 0; i < 2; i++) await saveButtons.nth(i).click();
    await expect(page.locator(".dsc-tray")).toHaveAttribute("data-expanded", "false");
    const h2 = (await page.locator(".dsc-tray").boundingBox())!.height;
    expect(h2).toBeLessThanOrEqual(64);

    for (let i = 2; i < 5; i++) await saveButtons.nth(i).click();
    const h5 = (await page.locator(".dsc-tray").boundingBox())!.height;
    expect(h5).toBeLessThanOrEqual(64);

    for (let i = 5; i < 10; i++) await saveButtons.nth(i).click();
    const h10 = (await page.locator(".dsc-tray").boundingBox())!.height;
    expect(h10).toBeLessThanOrEqual(64);

    await page.getByRole("button", { name: /Show list/ }).click();
    await expect(page.locator(".dsc-tray")).toHaveAttribute("data-expanded", "true");
    await expect(page.locator(".dsc-tray__list .dsc-pill")).toHaveCount(10);
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    // Simulated 200% text-size zoom inside 375px mobile viewport.
    await page.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await expectNoPageOverflow(page);
    const zoomedTray = await page.locator(".dsc-tray").boundingBox();
    expect(zoomedTray!.height).toBeLessThan(812);
    await expect(page.locator(".dsc-tray__cta")).toBeVisible();
  });

  test("Shortlist Briefing (/browse?schools=...) renders cleanly on mobile with zero overflow", async ({ page }) => {
    const res = await page.goto("/browse?schools=unc,umich,duke");
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("dsc-briefing-main")).toBeVisible();
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);
  });

  test("10-college mobile Shortlist & Compare: compact export menu, 3-item collapse, charts, Cards/Table, reference switch, Details drawer", async ({
    page,
  }) => {
    const tenSlugs = [
      "bowdoin",
      "harvard",
      "yale",
      "mit",
      "duke",
      "emory",
      "unc",
      "umich",
      "brown",
      "cornell",
    ];
    await page.addInitScript(
      ([k, v]) => window.localStorage.setItem(k, v),
      ["quadfile.shortlist.v1", JSON.stringify({ v: 1, keys: tenSlugs, updatedAt: new Date().toISOString() })],
    );
    await page.goto("/browse?view=shortlist");
    await expect(page.getByTestId("dsc-saved-strip")).toBeVisible();
    await expect(page.getByTestId("dsc-shortlist-overview")).toBeVisible();

    // Mobile Share & export menu opens cleanly and Escape returns focus to trigger.
    const shareToggle = page.getByTestId("dsc-share-toggle");
    await expect(shareToggle).toBeVisible();
    await shareToggle.click();
    await expect(shareToggle).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(shareToggle).toHaveAttribute("aria-expanded", "false");
    await expect(shareToggle).toBeFocused();

    // Mobile saved-college strip collapses after 3 entries and expands on toggle.
    const overflowChips = page.locator(".dsc-saved-chip--overflow");
    await expect(overflowChips.first()).toBeHidden();
    const stripToggle = page.getByTestId("dsc-saved-strip-toggle");
    await expect(stripToggle).toHaveText("Show all 10 colleges");
    await stripToggle.click();
    await expect(overflowChips.first()).toBeVisible();
    await expect(stripToggle).toHaveText("Show fewer colleges");

    // Compare dossier at 10 colleges: charts, Cards, Table, reference switching, Details drawer.
    await expect(page.locator(".comparison-metric-card[data-metric-id]").first()).toBeVisible();
    await expect(page.locator(".browser-mobile-results article.cd-card")).toHaveCount(10);
    await expectNoPageOverflow(page);

    const refSelect = page.getByTestId("dsc-reference-select");
    await refSelect.selectOption("harvard");
    await expect(page.getByTestId("comparison-hero-spotlight")).toContainText("Harvard");
    await expect(page.getByTestId("dsc-anchor-note")).toContainText("Harvard");

    await page.getByRole("button", { name: "Table", exact: true }).click();
    const tableWrap = page.locator(".dsc-briefing__cds .browser-table-wrap");
    await expect(tableWrap).toBeVisible();
    const tableScrolls = await tableWrap.evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(tableScrolls).toBe(true);
    await expectNoPageOverflow(page);

    await page.getByTestId("browser-inspect-btn").first().click();
    const drawer = page.getByTestId("browser-inspection-drawer");
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText("Harvard");
    await expectNoPageOverflow(page);
    await expectCleanAxe(page);

    await drawer.getByRole("button", { name: "Close details drawer" }).click();
    await expect(drawer).toHaveCount(0);
  });
});
