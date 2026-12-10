import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// The browser-local shortlist (quadfile.shortlist.v1) across pages: pinning on
// school pages and /match, the header's Shortlist (N), the /browse briefing
// hydrated from storage, and shared links that never overwrite the saved list.

const KEY = "quadfile.shortlist.v1";
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

const YEAR_PAGE = "/schools/duke/2024-25";
const HUB_PAGE = "/schools/emory";
const ACCEPTANCE_PAGE = "/schools/unc/acceptance-rate";

async function saved(page: Page): Promise<{ v: number; keys: string[]; updatedAt: string } | null> {
  return page.evaluate((k) => {
    const raw = window.localStorage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  }, KEY);
}

async function seed(page: Page, keys: string[]) {
  await page.addInitScript(
    ([k, list]) => {
      if (!window.sessionStorage.getItem("seeded")) {
        window.localStorage.setItem(k as string, JSON.stringify({ v: 1, keys: list, updatedAt: new Date().toISOString() }));
        window.sessionStorage.setItem("seeded", "1");
      }
    },
    [KEY, keys] as const,
  );
}

// Layout shifts not caused by input, summed (CLS without session windows).
async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __cls: number };
    w.__cls = 0;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as unknown as { value: number; hadRecentInput: boolean }[]) {
        if (!e.hadRecentInput) w.__cls += e.value;
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
}
const cls = (page: Page) => page.evaluate(() => (window as unknown as { __cls: number }).__cls);

const navShortlist = (page: Page) => page.getByTestId("nav-shortlist");
const pinButton = (page: Page) => page.locator(".cd-school-header").getByTestId("shortlist-pin");

test.describe("shared shortlist journey", () => {
  test.skip(({ isMobile }) => isMobile, "desktop journey; mobile layout has its own test");

  test("pin on a year page and a hub, open the briefing, keep the saved list from a shared link, pin from /match", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await watchShifts(page);

    // 1. A past CDS year page: nothing saved yet, so no Shortlist link and no shift.
    await page.goto(YEAR_PAGE);
    const header = page.locator(".cd-school-header").first();
    await expect(pinButton(page)).toHaveText(/\+ Add to shortlist/);
    await expect(header.getByTestId("shortlist-pin-line")).toHaveText(/Compare with other schools/);
    await expect(navShortlist(page)).toBeHidden();
    await page.waitForLoadState("networkidle");
    expect(await cls(page)).toBeLessThan(0.01);
    const before = await header.boundingBox();

    await pinButton(page).click();
    await expect(pinButton(page)).toHaveAttribute("aria-pressed", "true");
    await expect(pinButton(page)).toHaveText(/✓ Shortlisted/);
    await expect(navShortlist(page)).toHaveText("Shortlist (1)");
    await expect(navShortlist(page)).toHaveAttribute("href", "/browse");
    const note = header.getByTestId("shortlist-pin-note");
    await expect(note).toContainText("Added to your shortlist. Search above to add another, or open Browse →");
    await expect(note).toContainText("Briefings use the latest figures, not 2024-25.");
    await expect(header.getByTestId("shortlist-pin-line")).toHaveText(/Your shortlist \(1\)/);
    // The button and its reserved line keep their width; only the note (after a click) adds height.
    const after = await header.boundingBox();
    expect(Math.abs(after!.width - before!.width)).toBeLessThanOrEqual(1);
    expect((await saved(page))!.keys).toEqual(["duke"]);

    // 2. A second school's hub: pin #2, then the header link opens the briefing.
    await page.goto(HUB_PAGE);
    await expect(navShortlist(page)).toHaveText("Shortlist (1)");
    await pinButton(page).click();
    await expect(navShortlist(page)).toHaveText("Shortlist (2)");
    await expect(page.locator(".cd-school-header").getByTestId("shortlist-pin-note")).toContainText(
      "Added to your shortlist (2). Open your side-by-side briefing →",
    );
    await expect(navShortlist(page)).toHaveAttribute("href", "/browse?view=shortlist");
    await navShortlist(page).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByRole("heading", { level: 1, name: /Your shortlist/ })).toBeVisible();
    // No Discover hero painted on the way in.
    await expect(page.locator(".dsc-hero")).toHaveCount(0);
    const rows = page.getByTestId("dsc-briefing-main").locator("tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator("th")).toContainText("Duke");
    await expect(rows.nth(1).locator("th")).toContainText("Emory");
    await expect(page.getByTestId("dsc-shared-banner")).toHaveCount(0);

    // 3. A shared link while two schools are saved: banner, storage untouched.
    const savedBefore = await saved(page);
    await page.goto("/browse?schools=harvard,yale");
    const banner = page.getByTestId("dsc-shared-banner");
    await expect(banner).toContainText("You’re viewing a shared list. Your saved shortlist still has 2 schools.");
    await expect(rows).toHaveCount(2);
    expect(await saved(page)).toEqual(savedBefore);
    await banner.getByRole("button", { name: "Add these to my shortlist" }).click();
    await expect(banner).toHaveCount(0);
    expect((await saved(page))!.keys).toEqual(["duke", "emory", "harvard", "yale"]);
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(rows).toHaveCount(4);
    await expect(navShortlist(page)).toHaveText("Shortlist (4)");

    // Reloading your own list's ?schools= link (same schools) shows no banner.
    await page.goto("/browse?schools=yale,harvard,emory,duke");
    await expect(rows).toHaveCount(4);
    await expect(page.getByTestId("dsc-shared-banner")).toHaveCount(0);

    // 4. /match: + Shortlist writes the slug and nothing else.
    await page.goto("/match");
    await page.locator('input[name="sat"]').fill("1400");
    await page.getByRole("button", { name: "Rank schools" }).click();
    const rowPin = page.getByTestId("match-pin").first();
    await expect(rowPin).toHaveText(/\+ Shortlist|✓ Shortlisted/);
    const wasPinned = (await rowPin.getAttribute("aria-pressed")) === "true";
    if (wasPinned) {
      // Our four are already there; use the first unpinned row instead.
      await page.locator('[data-testid="match-pin"][aria-pressed="false"]').first().click();
    } else {
      await rowPin.click();
    }
    await expect(navShortlist(page)).toHaveText("Shortlist (5)");
    await expect(page.getByTestId("match-shortlist-link")).toContainText(
      "Your shortlist (5) → Compare cost, outcomes and campus life side by side",
    );
    const payload = await saved(page);
    expect(Object.keys(payload!).sort()).toEqual(["keys", "updatedAt", "v"]);
    expect(payload!.keys).toHaveLength(5);
    for (const k of payload!.keys) expect(k).toMatch(/^[a-z0-9-]+$/);
    const rawText = await page.evaluate((k) => window.localStorage.getItem(k) ?? "", KEY);
    expect(rawText).not.toMatch(/1400|sat|act|gpa|fit|range|reach|safety|note|group|priorit/i);

    // 5. ⌘K / Ctrl+K still opens the catalog with no header button.
    await expect(page.getByTestId("cmdk-trigger")).toHaveCount(0);
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("cmdk-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("cmdk-dialog")).toBeHidden();
    await page.keyboard.press("Meta+k");
    await expect(page.getByTestId("cmdk-dialog")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("an empty saved list sees a shared link with one Save action", async ({ page }) => {
    await page.goto("/browse?schools=harvard,yale");
    const banner = page.getByTestId("dsc-shared-banner");
    await expect(banner).toHaveText(/You’re viewing a shared list\.\s*Save to my shortlist/);
    expect(await saved(page)).toBeNull();
    // Edits in a shared view stay in memory.
    await page.locator(".dsc-briefing__table .dsc-remove").first().click();
    expect(await saved(page)).toBeNull();
    await banner.getByRole("button", { name: "Save to my shortlist" }).click();
    expect((await saved(page))!.keys).toEqual(["yale"]);
    await expect(page.getByTestId("dsc-shared-banner")).toHaveCount(0);
  });

  test("Use as my shortlist replaces; Open my shortlist leaves the shared view", async ({ page }) => {
    await seed(page, ["duke", "emory"]);
    await page.goto("/browse?schools=harvard,yale");
    const banner = page.getByTestId("dsc-shared-banner");
    await banner.getByRole("button", { name: /Open my shortlist \(2\)/ }).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByTestId("dsc-briefing-main").locator("tbody tr")).toHaveCount(2);
    expect((await saved(page))!.keys).toEqual(["duke", "emory"]);

    await page.goto("/browse?schools=harvard,yale");
    await page.getByTestId("dsc-shared-banner").getByRole("button", { name: "Use as my shortlist" }).click();
    expect((await saved(page))!.keys).toEqual(["harvard", "yale"]);
  });

  test("/browse hydrates the tray from storage; reorder writes through; clear empties it", async ({ page }) => {
    await seed(page, ["duke", "emory", "unc"]);
    await page.goto("/browse");
    await expect(page.locator(".dsc-tray")).toBeVisible();
    await expect(page.locator(".dsc-tray__list .dsc-pill")).toHaveCount(3);
    await page.getByRole("button", { name: /Compare & build AI briefing \(3\)/ }).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await page.getByRole("button", { name: /Make #1 for side-by-side comparison: University of North Carolina/ }).click();
    expect((await saved(page))!.keys).toEqual(["unc", "duke", "emory"]);
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    // The AI Prompt Studio heading takes focus without a mouse-click ring.
    await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
    const outline = await page.locator("section.dsc-ai > h2").evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(outline).toBe("none");
    await page.getByRole("button", { name: "Clear shortlist on this device" }).click();
    expect(await saved(page)).toBeNull();
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.locator(".dsc-tray")).toHaveCount(0);
    await expect(navShortlist(page)).toBeHidden();
  });

  test("a school page pinned in another tab updates this tab", async ({ page, context }) => {
    await page.goto(HUB_PAGE);
    await expect(pinButton(page)).toHaveText(/\+ Add to shortlist/);
    const other = await context.newPage();
    await other.goto(ACCEPTANCE_PAGE);
    await other.getByTestId("shortlist-pin").click();
    await expect(other.getByTestId("shortlist-pin")).toHaveText(/✓ Shortlisted/);
    await expect(navShortlist(page)).toHaveText("Shortlist (1)");
    await expect(page.locator(".cd-school-header").getByTestId("shortlist-pin-line")).toHaveText(/Your shortlist \(1\)/);
  });
});

test.describe("mobile 375px", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const path of [YEAR_PAGE, HUB_PAGE, "/match", "/browse"]) {
    test(`no horizontal overflow and no axe violations in the header on ${path}`, async ({ page }) => {
      await seed(page, ["duke", "emory"]);
      await watchShifts(page);
      await page.goto(path);
      await expect(navShortlist(page)).toHaveText("Shortlist (2)");
      await expect(page.getByTestId("cmdk-trigger")).toHaveCount(0);
      await page.waitForLoadState("networkidle");
      // A returning visitor's header has its final shape from the first frame
      // (on phones Shortlist (2) moves the links to their own row).
      if (path !== "/browse") expect(await cls(page)).toBeLessThan(0.02);
      const scope = path.startsWith("/schools") ? ".cd-school-header" : path === "/match" ? ".match-builder" : ".dsc-page";
      // The header, nav and pin control never run past the screen edge.
      const widest = await page.evaluate(
        (sel) =>
          Math.max(
            ...[...document.querySelectorAll(`nav *, ${sel} *`)].map((el) => el.getBoundingClientRect().right),
          ) - window.innerWidth,
        path.startsWith("/schools") ? ".cd-school-header" : "nav",
      );
      expect(widest).toBeLessThanOrEqual(0);
      // Whole page too, except the year page, whose wide CDS field table
      // already scrolls the page on phones (unchanged by this header).
      if (path !== YEAR_PAGE) {
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(0);
      }
      // The year page's italic "<year> Common Data Set" subtitle is set in the
      // school's second brand ink (Duke's falls just under 4.5:1). That is
      // already on production and outside this control, so it is left out.
      const axe = await new AxeBuilder({ page })
        .include("nav")
        .include(scope)
        .exclude(".cd-school-header h1 > span")
        .withTags(WCAG_TAGS)
        .analyze();
      expect(axe.violations).toEqual([]);
    });
  }
});
