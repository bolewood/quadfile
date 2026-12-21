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
// A hub whose header carries a campus photo from the campus-photos bucket.
const QUAD_HUB_PAGE = "/schools/colorado-college";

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
    // The past-year line is in the server HTML, so the click below adds nothing.
    await expect(header.getByTestId("shortlist-pin-year")).toHaveText("Briefings use latest figures, not 2024-25");
    await page.waitForLoadState("networkidle");
    expect(await cls(page)).toBeLessThan(0.01);
    const before = await header.boundingBox();
    const h1Before = await page.locator("h1").first().boundingBox();

    await pinButton(page).click();
    await expect(pinButton(page)).toHaveAttribute("aria-pressed", "true");
    await expect(pinButton(page)).toHaveText(/✓ Shortlisted/);
    await expect(navShortlist(page)).toHaveText("Shortlist (1)");
    await expect(navShortlist(page)).toHaveAttribute("href", "/browse");
    // One link, its text changed in place: no second link, no new line.
    const line = header.getByTestId("shortlist-pin-line");
    await expect(line).toHaveText("Added · Your shortlist (1) →");
    await expect(line).toHaveAttribute("href", "/browse");
    await expect(header.locator(".cd-shortlist-pin a")).toHaveCount(1);
    await expect(header.getByTestId("shortlist-pin-note")).toHaveText("Added Duke University to your shortlist (1).");
    // The header and the title keep their exact size and place.
    const after = await header.boundingBox();
    const h1After = await page.locator("h1").first().boundingBox();
    expect(Math.abs(after!.width - before!.width)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(after!.height - before!.height)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(h1After!.y - h1Before!.y)).toBeLessThanOrEqual(0.5);
    expect((await saved(page))!.keys).toEqual(["duke"]);

    // 2. A second school's hub: pin #2, then the header link opens the briefing.
    await page.goto(HUB_PAGE);
    await expect(navShortlist(page)).toHaveText("Shortlist (1)");
    await pinButton(page).click();
    await expect(navShortlist(page)).toHaveText("Shortlist (2)");
    await expect(page.locator(".cd-school-header").getByTestId("shortlist-pin-line")).toHaveText(
      "Added · Your shortlist (2) →",
    );
    await expect(navShortlist(page)).toHaveAttribute("href", "/browse?view=shortlist");
    await navShortlist(page).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByRole("heading", { level: 1, name: /Your shortlist/ })).toBeVisible();
    // Your own briefing is the Shortlist page in the header, not Browse.
    await expect(navShortlist(page)).toHaveAttribute("aria-current", "page");
    await expect(page.locator("nav").getByRole("link", { name: "Browse", exact: true })).not.toHaveAttribute(
      "aria-current",
      "page",
    );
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
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("A shared list, side by side");
    await expect(page.locator(".dsc-briefing__caption").first()).toContainText("Figures in the list’s order.");
    await expect(navShortlist(page)).not.toHaveAttribute("aria-current", "page");
    await expect(rows).toHaveCount(2);
    expect(await saved(page)).toEqual(savedBefore);
    await banner.getByRole("button", { name: "Add these to my shortlist" }).click();
    await expect(banner).toHaveCount(0);
    expect((await saved(page))!.keys).toEqual(["duke", "emory", "harvard", "yale"]);
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(rows).toHaveCount(4);
    await expect(navShortlist(page)).toHaveText("Shortlist (4)");
    // The banner's button is gone: focus moves to the heading, and one line says what changed.
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your shortlist, side by side");
    await expect(page.getByTestId("dsc-adopted-status")).toHaveText("Added to your shortlist (now 4 schools). Undo");

    // Reloading your own list's ?schools= link (same schools) shows no banner.
    await page.goto("/browse?schools=yale,harvard,emory,duke");
    await expect(rows).toHaveCount(4);
    await expect(page.getByTestId("dsc-shared-banner")).toHaveCount(0);

    // 4. /match: + Shortlist writes the slug and nothing else.
    await page.goto("/match");
    await page.locator('input[name="sat"]').fill("1400");
    await page.getByRole("button", { name: "Compare scores" }).click();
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

  test("Replace my N with these replaces, and Undo restores; Open my shortlist leaves the shared view", async ({ page }) => {
    await seed(page, ["duke", "emory"]);
    await page.goto("/browse?schools=harvard,yale");
    const banner = page.getByTestId("dsc-shared-banner");
    await banner.getByRole("button", { name: /Open my shortlist \(2\)/ }).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByTestId("dsc-briefing-main").locator("tbody tr")).toHaveCount(2);
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    expect((await saved(page))!.keys).toEqual(["duke", "emory"]);

    await page.goto("/browse?schools=harvard,yale");
    await page.getByTestId("dsc-shared-banner").getByRole("button", { name: "Replace my 2 with these" }).click();
    expect((await saved(page))!.keys).toEqual(["harvard", "yale"]);
    const status = page.getByTestId("dsc-adopted-status");
    await expect(status).toHaveText("Replaced your 2 saved schools with these 2. Undo");
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused();
    await status.getByRole("button", { name: "Undo" }).click();
    expect((await saved(page))!.keys).toEqual(["duke", "emory"]);
    await expect(page.getByTestId("dsc-shared-banner")).toBeVisible();
    await expect(page).toHaveURL(/\/browse\?schools=harvard,yale$/);
  });

  test("Open my shortlist with one saved school returns to Discover and focuses the quick-add box", async ({ page }) => {
    await seed(page, ["duke"]);
    await page.goto("/browse?schools=harvard,yale");
    await page.getByTestId("dsc-shared-banner").getByRole("button", { name: /Open my shortlist \(1\)/ }).click();
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.getByPlaceholder("Name, city or state")).toBeFocused();
  });

  test("cold ?view=shortlist: the briefing with a saved list, Discover without one, never a flash", async ({ page }) => {
    // Record whether the Discover hero was ever visible during load.
    await page.addInitScript(() => {
      const w = window as unknown as { __heroSeen: boolean };
      w.__heroSeen = false;
      const check = () => {
        const hero = document.querySelector(".dsc-hero");
        if (hero && hero.getBoundingClientRect().height > 0 && getComputedStyle(hero).display !== "none") w.__heroSeen = true;
      };
      new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });
      requestAnimationFrame(function loop() {
        check();
        if (document.readyState !== "complete") requestAnimationFrame(loop);
      });
    });
    await seed(page, ["duke", "emory"]);
    await page.goto("/browse?view=shortlist");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your shortlist, side by side");
    await expect(page.getByTestId("dsc-briefing-main").locator("tbody tr")).toHaveCount(2);
    expect(await page.evaluate(() => (window as unknown as { __heroSeen: boolean }).__heroSeen)).toBe(false);
  });

  test("cold ?view=shortlist with nothing saved (or an expired entry) shows empty Shortlist onboarding without hero flash (P5-Q1 B)", async ({ page }) => {
    await page.addInitScript(() => {
      const w = window as unknown as { __heroSeen: boolean };
      w.__heroSeen = false;
      const check = () => {
        const hero = document.querySelector(".dsc-hero");
        if (hero && hero.getBoundingClientRect().height > 0 && getComputedStyle(hero).display !== "none") w.__heroSeen = true;
      };
      new MutationObserver(check).observe(document, { subtree: true, childList: true, attributes: true });
      requestAnimationFrame(function loop() {
        check();
        if (document.readyState !== "complete") requestAnimationFrame(loop);
      });
    });
    await page.addInitScript((k) => {
      if (!window.sessionStorage.getItem("seeded")) {
        window.localStorage.setItem(k, JSON.stringify({ v: 1, keys: ["duke"], updatedAt: "2020-01-01T00:00:00Z" }));
        window.sessionStorage.setItem("seeded", "1");
      }
    }, KEY);
    await page.goto("/browse?view=shortlist");
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Start your college shortlist");
    await expect(page.getByTestId("dsc-empty-shortlist")).toBeVisible();
    await expect(page.getByPlaceholder("Name, city or state")).toBeVisible();
    await expect(page.getByTestId("dsc-empty-shortlist")).toContainText("Saved only in this browser");
    await expect(navShortlist(page)).toBeHidden();
    expect(await page.evaluate(() => (window as unknown as { __heroSeen: boolean }).__heroSeen)).toBe(false);
  });

  test("briefing print styles flatten sortable CDS headers for page breaks", async ({ page }) => {
    await seed(page, ["harvard", "princeton", "yale", "upenn", "duke"]);
    await page.goto("/browse?view=shortlist");
    const table = page.locator(".dsc-briefing__cds .browser-table");
    await expect(table.locator("tbody tr")).toHaveCount(5);
    const sorters = table.locator("thead button.cd-th-sort");
    await expect(sorters.first()).toBeVisible();
    const labels = await sorters.allTextContents();

    // Chromium can paint a button on page one and omit it from later copies
    // of the header. Check the print layout separately from the screen UI.
    await page.emulateMedia({ media: "print" });
    for (const [index, label] of labels.entries()) {
      const sorter = sorters.nth(index);
      await expect(sorter).toHaveCSS("display", "contents");
      await expect(sorter.locator("span").first()).toBeVisible();
      await expect(sorter).toHaveText(label);
    }
  });

  test("Compare scores in Match handoff scopes to shortlist while preserving existing scores", async ({ page }) => {
    await seed(page, ["duke", "emory"]);
    await page.addInitScript(() => {
      window.localStorage.setItem(
        "cdfyi.matchProfile.v1",
        JSON.stringify({ sat: 1420, gpa: 3.85, gpaScale: "unweighted_4", savedAt: new Date().toISOString() }),
      );
    });
    await page.goto("/browse?view=shortlist");
    await page.getByTestId("dsc-briefing-nav").getByRole("link", { name: /Compare scores in Match/ }).click();
    await expect(page).toHaveURL(/\/match\?scope=shortlist$/);
    await expect(page.getByTestId("match-shortlist-scope-banner")).toContainText("Scoped to your 2 saved colleges");
    await expect(page.locator('input[name="sat"]')).toHaveValue("1420");
    await expect(page.locator('[data-testid="match-pin"]')).toHaveCount(2);
    await page.getByRole("button", { name: "Show all colleges" }).click();
    await expect(page).toHaveURL(/\/match$/);
    expect(await page.locator('[data-testid="match-pin"]').count()).toBeGreaterThan(2);
  });

  test("Shortlist (N) from /browse fires its click handlers and adds no duplicate history", async ({ page }) => {
    await seed(page, ["duke", "emory"]);
    await page.addInitScript(() => {
      const w = window as unknown as { __events: string[]; va?: unknown };
      w.__events = [];
      // Capture Vercel Analytics custom events.
      w.va = (_kind: string, payload: { name: string }) => w.__events.push(payload?.name);
    });
    await page.goto("/browse");
    await expect(page.locator(".dsc-tray")).toBeVisible();
    const len0 = await page.evaluate(() => history.length);
    await navShortlist(page).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your shortlist, side by side");
    const len1 = await page.evaluate(() => history.length);
    expect(len1).toBe(len0 + 1);
    // Clicking it again on your own briefing changes nothing.
    await navShortlist(page).click();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => history.length)).toBe(len1);
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    const events = await page.evaluate(() => (window as unknown as { __events: string[] }).__events);
    expect(events.filter((e) => e === "shortlist_open")).toHaveLength(2);
    expect(events.filter((e) => e === "nav_link_clicked")).toHaveLength(2);
    // Back returns to Discover in one step.
    await page.goBack();
    await expect(page).toHaveURL(/\/browse$/);
    await expect(page.locator(".dsc-tray")).toBeVisible();
  });

  test("a full shortlist (25): the school page and /match say so, and stay accessible", async ({ page }) => {
    const filler = Array.from({ length: 25 }, (_, i) => `filler-school-${i + 1}`);
    await seed(page, filler);
    await page.goto(HUB_PAGE);
    const btn = pinButton(page);
    await expect(btn).toHaveAttribute("aria-disabled", "true");
    await expect(page.locator(".cd-school-header").getByTestId("shortlist-pin-line")).toHaveText("Shortlist full (25) →");
    // aria-disabled (not disabled) keeps it focusable and clickable so it can
    // explain itself; Playwright treats aria-disabled as not enabled.
    await btn.click({ force: true });
    await expect(page.locator(".cd-school-header").getByTestId("shortlist-pin-note")).toHaveText(
      "Your shortlist is full at 25 schools. Remove one in Browse to add another.",
    );
    expect((await saved(page))!.keys).toHaveLength(25);
    const axeHub = await new AxeBuilder({ page }).include(".cd-shortlist-pin").withTags(WCAG_TAGS).analyze();
    expect(axeHub.violations).toEqual([]);

    await page.goto("/match");
    await page.locator('input[name="sat"]').fill("1400");
    await page.getByRole("button", { name: "Compare scores" }).click();
    const rowPin = page.locator('[data-testid="match-pin"][aria-pressed="false"]').first();
    await expect(rowPin).toHaveAttribute("aria-disabled", "true");
    await rowPin.click({ force: true });
    await expect(page.getByTestId("match-full-note")).toHaveText(
      "Your shortlist is full at 25 schools. Remove one in Browse to add another.",
    );
    expect((await saved(page))!.keys).toHaveLength(25);
    const axeMatch = await new AxeBuilder({ page })
      .include(".match-shortlist-link")
      .include('[data-testid="match-pin"]')
      .withTags(WCAG_TAGS)
      .analyze();
    expect(axeMatch.violations).toEqual([]);
  });

  test("/browse hydrates the tray from storage; reorder writes through; clear empties it", async ({ page }) => {
    await seed(page, ["duke", "emory", "unc"]);
    await page.goto("/browse");
    await expect(page.locator(".dsc-tray")).toBeVisible();
    await expect(page.locator(".dsc-tray")).toHaveAttribute("data-expanded", "false");
    await page.getByRole("button", { name: /Show list/ }).click();
    await expect(page.locator(".dsc-tray__list .dsc-pill")).toHaveCount(3);
    await page.getByRole("button", { name: /Compare.*\(3\)/ }).click();
    await expect(page).toHaveURL(/\/browse\?view=shortlist$/);
    await page.getByRole("button", { name: /Make #1.*University of North Carolina/ }).click();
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

// The acceptance-rate pin control is a row under the lead. Its link line
// says "Compare with other schools →" in the server HTML and "Your shortlist
// (2) →" after hydration; at every phone width both must take the same lines.
for (const width of [320, 390, 414, 430]) {
  test.describe(`acceptance-rate at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 } });
    test("a returning visitor's pin row does not shift, and the header passes axe", async ({ page }) => {
      await seed(page, ["duke", "emory"]);
      await watchShifts(page);
      await page.goto(ACCEPTANCE_PAGE);
      await expect(page.getByTestId("shortlist-pin-line")).toHaveText("Your shortlist (2) →");
      await page.waitForLoadState("networkidle");
      expect(await cls(page)).toBeLessThan(0.001);
      const axe = await new AxeBuilder({ page }).include("nav").include(".cd-shortlist-pin").withTags(WCAG_TAGS).analyze();
      expect(axe.violations).toEqual([]);
    });
  });
}

test.describe("hub with a campus photo", () => {
  test.skip(({ isMobile }) => isMobile, "desktop layout; the 375px loop below covers phones");
  test.use({ viewport: { width: 1440, height: 900 } });

  test("pinning moves neither the title, the photo nor the key figures", async ({ page }) => {
    await watchShifts(page);
    await page.goto(QUAD_HUB_PAGE);
    const header = page.locator(".cd-school-header--with-quad");
    const photo = header.locator(".cd-school-quad img");
    await expect(photo).toBeVisible();
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(960);
    await page.waitForLoadState("networkidle");
    expect(await cls(page)).toBeLessThan(0.01);
    // Colorado College now leads with the Almanac summary. The full band
    // stays in the additional figures disclosure and must also remain stable.
    const summary = page.locator(".al-glance");
    const rate = summary.locator('a[href="#admissions-trends"]');
    await expect(summary.getByText("Acceptance rate", { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(rate).toHaveText(/^\d+(?:\.\d+)?%$/);
    await expect(rate).toBeInViewport({ ratio: 1 });
    const boxes = () =>
      Promise.all([
        page.locator("h1").first().boundingBox(),
        header.locator(".cd-school-quad").boundingBox(),
        summary.boundingBox(),
        page.getByTestId("metric-band").boundingBox(),
        header.boundingBox(),
      ]);
    const before = await boxes();
    await pinButton(page).click();
    await expect(pinButton(page)).toHaveAttribute("aria-pressed", "true");
    await expect(header.getByTestId("shortlist-pin-line")).toHaveText("Added · Your shortlist (1) →");
    const after = await boxes();
    for (let i = 0; i < before.length; i++) {
      expect(Math.abs(after[i]!.y - before[i]!.y)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(after[i]!.height - before[i]!.height)).toBeLessThanOrEqual(0.5);
    }
    // Title, photo and + Add to shortlist clear the fold at 1440x900, and the
    // full Almanac summary fits above it.
    expect(before[0]!.y + before[0]!.height).toBeLessThanOrEqual(900);
    expect(before[1]!.y + before[1]!.height).toBeLessThanOrEqual(900);
    const pin = await pinButton(page).boundingBox();
    expect(pin!.y + pin!.height).toBeLessThanOrEqual(900);
    expect(before[2]!.y + before[2]!.height).toBeLessThan(900);
  });

  test("UNC keeps the shortlist action and start of key figures above the fold", async ({ page }) => {
    await page.goto("/schools/unc");
    const header = page.locator("header.cd-school-header");
    await expect(header.locator(".cd-school-quad img")).toBeVisible();
    await expect(header.locator(".cd-shortlist-pin")).toBeVisible();
    await expect(pinButton(page)).toBeInViewport({ ratio: 1 });
    // The Almanac opens with a summary. The full metric band follows the chapters.
    const admission = page.locator(".al-glance > div").filter({
      has: page.getByText("Acceptance rate", { exact: true }),
    });
    await expect(admission.getByRole("link", { name: /^\d+(\.\d+)?%$/ })).toBeInViewport({ ratio: 1 });
    await expect(admission.getByText("Acceptance rate", { exact: true })).toBeInViewport({ ratio: 1 });
    const pin = await pinButton(page).boundingBox();
    expect(pin!.y + pin!.height).toBeLessThanOrEqual(900);
    const figure = await admission.boundingBox();
    expect(figure!.y + figure!.height).toBeLessThanOrEqual(900);
  });
});

test.describe("mobile 375px", () => {
  test.use({ viewport: { width: 375, height: 812 } });

  for (const path of [YEAR_PAGE, HUB_PAGE, QUAD_HUB_PAGE, "/match", "/browse"]) {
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
