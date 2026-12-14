import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"];

// label-content-name-mismatch (WCAG 2.5.3) is experimental and off by
// default. `.options()` replaces every option set before it, so it must come
// before `.withTags()`.
function wcagScan(page: Page) {
  return new AxeBuilder({ page })
    .options({ rules: { "label-content-name-mismatch": { enabled: true } } })
    .withTags(WCAG_TAGS);
}

test("reconstructed CDS tables have no automated WCAG violations", async ({ page }) => {
  await page.goto("/schools/bowdoin/2024-25");
  await expect(
    page.getByRole("table", { name: /B1 undergraduate enrollment/i }),
  ).toBeVisible();

  const results = await new AxeBuilder({ page })
    .include(".cd-reconstructed")
    .withTags(WCAG_TAGS)
    .analyze();

  expect(results.violations).toEqual([]);
});

test.describe("whole pages have no automated WCAG violations", () => {
  test.skip(({ isMobile }) => isMobile, "desktop viewport scan");
  test.use({ viewport: { width: 1280, height: 900 } });

  test("home page", async ({ page }) => {
    await page.goto("/");
    // The ⌘K catalog has no header button; its shortcut still opens it.
    await expect(page.getByTestId("cmdk-trigger")).toHaveCount(0);
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
    await page.keyboard.press("Control+k");
    await expect(page.getByTestId("cmdk-dialog")).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  // Two schools with different header inks; the share popover opens inside
  // the inked header, so scan it open as well. Colorado College (bucket photo)
  // and Goshen College (directory-only, local photo) carry a campus photo and
  // its credit links on the inked header.
  for (const slug of ["university-of-wisconsin-madison", "bowdoin", "colorado-college", "goshen-college"]) {
    test(`school page: ${slug}`, async ({ page }) => {
      await page.goto(`/schools/${slug}`);
      const header = page.locator(".cd-school-header").first();
      await expect(header).toBeVisible();
      expect((await wcagScan(page).analyze()).violations).toEqual([]);

      await header.getByRole("button", { expanded: false }).first().click();
      await expect(header.getByRole("group", { name: "Share options" })).toBeVisible();
      const open = await wcagScan(page).include(".cd-school-header").analyze();
      expect(open.violations).toEqual([]);
    });
  }

  // Wait on markup that predates the fixes, so a regression fails in axe
  // rather than on a locator.
  test("coverage dashboard", async ({ page }) => {
    await page.goto("/coverage");
    await expect(page.locator('[aria-label="Coverage table"] [role="row"]').nth(1)).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("browse discovery", async ({ page }) => {
    await page.goto("/browse");
    await expect(page.getByRole("heading", { level: 1, name: /What matters/i })).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "Explore on my own" }).click();
    await expect(page.locator(".dsc-card").first()).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("browse discovery table and shortlist bar", async ({ page }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: /Where can I study nursing without heavy debt/ }).click();
    await page.locator(".dsc-card .dsc-pin").first().click();
    await page.getByRole("button", { name: "Table", exact: true }).click();
    await expect(page.locator(".dsc-table").first()).toBeVisible();
    await expect(page.locator(".dsc-tray")).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("browse guided setup steps and All search options drawer", async ({ page }) => {
    await page.goto("/browse");
    await page.getByRole("button", { name: /Help me get started/ }).click();
    const body = page.locator("#dsc-wizard-body");
    await expect(body).toBeVisible();
    await body.getByLabel("Intended major").fill("nurs");
    await body.locator(".dsc-majors").getByLabel("Nursing (BSN)").check();
    await expect(body.getByRole("group", { name: /Major depth/ })).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
    await body.getByRole("button", { name: /Next: What matters most to you\?/ }).click();
    expect((await wcagScan(page).include("#dsc-wizard-body").analyze()).violations).toEqual([]);
    await body.getByRole("button", { name: /Next: Anything else you’d like to explore\?/ }).click();
    await body.getByLabel("Black students").check();
    expect((await wcagScan(page).include("#dsc-wizard-body").analyze()).violations).toEqual([]);
    await page.getByRole("button", { name: "All search options" }).first().click();
    await expect(page.getByRole("dialog", { name: "All search options" })).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("browse shortlist briefing with reordering and the AI Prompt Studio open", async ({ page }) => {
    await page.goto("/browse?schools=unc,umich,duke");
    await expect(page.getByTestId("dsc-briefing-main").locator("tbody tr")).toHaveCount(3);
    await expect(page.locator(".browser-row").first()).toBeVisible();
    await page.getByRole("button", { name: /Make #1.*Duke University/ }).click();
    await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
    await page.getByRole("region", { name: "AI Prompt Studio" }).getByLabel("Jewish campus life").check();
    await page.getByText("Preview prompt before copying").click();
    await expect(page.locator(".browser-table-wrap")).toHaveCSS("opacity", "1");
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("browse shortlist briefing", async ({ page }) => {
    // A ?schools= link with nothing saved is a shared list (with its banner).
    await page.goto("/browse?schools=unc,umich");
    await expect(page.getByRole("heading", { level: 1, name: "A shared list, side by side" })).toBeVisible();
    await expect(page.locator(".dsc-briefing__table tbody tr").first()).toBeVisible();
    await expect(page.getByTestId("comparison-dossier")).toBeVisible();
    await expect(page.locator(".browser-row").first()).toBeVisible();
    await expect(page.locator(".browser-table-wrap")).toHaveCSS("opacity", "1");
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("school year page", async ({ page }) => {
    await page.goto("/schools/bowdoin/2024-25");
    await expect(page.locator(".cd-fields__gutter-sub").first()).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });

  test("match builder empty, ranked, shared banner, shortlist filter, and clear scores", async ({ page }) => {
    // Two full ranked lists are audited, including every school on the shared link.
    test.setTimeout(120_000);
    await page.goto("/match");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    await page.locator('input[name="sat"]').fill("1420");
    await page.getByRole("button", { name: "Compare scores" }).click();
    const sharedCode = (await page.locator(".match-code").innerText()).trim();
    expect(sharedCode.length).toBeGreaterThan(2);
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    // Pin two schools, filter to saved shortlist, then reset.
    const pins = page.locator('[data-testid="match-pin"]');
    await page.locator('[data-testid="match-pin"][aria-pressed="false"]').first().click();
    await page.locator('[data-testid="match-pin"][aria-pressed="false"]').first().click();
    await page.getByLabel(/Only my saved shortlist \(2\)/).check();
    await expect(pins).toHaveCount(2);
    await page.getByLabel(/Only my saved shortlist/).uncheck();

    // Opening another ?code= preserves the visitor's own saved scores in localStorage.
    await page.evaluate(() => {
      window.localStorage.setItem(
        "cdfyi.matchProfile.v1",
        JSON.stringify({ sat: 1250, gpaScale: "unknown", savedAt: new Date().toISOString() }),
      );
    });
    await page.goto(`/match?code=${encodeURIComponent(sharedCode)}`);
    await expect(page.getByTestId("match-shared-banner")).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
    const storedAfterVisit = await page.evaluate(() =>
      JSON.parse(window.localStorage.getItem("cdfyi.matchProfile.v1") || "{}"),
    );
    expect(storedAfterVisit.sat).toBe(1250);

    // Replace with shared scores, then Undo restores 1250.
    await page.getByRole("button", { name: "Replace my saved scores" }).click();
    await expect(page.getByTestId("match-undo-banner")).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator('input[name="sat"]')).toHaveValue("1250");

    // Clear scores empties localStorage and form input.
    await page.getByRole("button", { name: "Clear scores" }).click();
    await expect(page.locator('input[name="sat"]')).toHaveValue("");
    const storedAfterClear = await page.evaluate(() => window.localStorage.getItem("cdfyi.matchProfile.v1"));
    expect(storedAfterClear).toBeNull();
  });

  test("comparison headers stay readable while school data loads", async ({ page }) => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await page.route("**/api/browse/schools?*", async (route) => {
      await hold;
      await route.continue();
    });
    try {
      await page.goto("/browse?schools=unc,umich", { waitUntil: "domcontentloaded" });
      await expect(page.locator(".browser-results-region")).toHaveAttribute("aria-busy", "true");
      await expect(page.locator(".browser-table thead")).toBeVisible();
      expect((await wcagScan(page).include(".browser-table").analyze()).violations).toEqual([]);
    } finally {
      release();
    }
    await expect(page.locator(".browser-results-region")).toHaveAttribute("aria-busy", "false");
    await expect(page.locator(".browser-row").first()).toBeVisible();
  });

  test("Phase 5B states: direct empty shortlist, 1-school shortlist, Match scoped handoff, and graduated separated-signal Match", async ({ page }) => {
    await page.goto("/browse?view=shortlist");
    await expect(page.getByTestId("dsc-empty-shortlist")).toBeVisible();
    await expect(page.getByTestId("dsc-empty-shortlist").getByRole("link", { name: "Compare scores in Match" })).toHaveCount(0);
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    await page.evaluate(() => {
      window.localStorage.setItem(
        "quadfile.shortlist.v1",
        JSON.stringify({ v: 1, keys: ["bowdoin"], updatedAt: new Date().toISOString() }),
      );
      window.localStorage.setItem(
        "cdfyi.matchProfile.v1",
        JSON.stringify({ sat: 1420, gpa: 3.85, gpaScale: "unweighted_4", savedAt: new Date().toISOString() }),
      );
    });
    await page.goto("/browse?view=shortlist");
    await expect(page.getByTestId("dsc-single-readiness")).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    await page.goto("/match?scope=shortlist");
    await expect(page.getByTestId("match-shortlist-scope-banner")).toBeVisible();
    await expect(page.locator(".match-band-summary")).toContainText("Above the middle 50%");
    await expect(page.locator(".match-band-summary")).toContainText("Within the middle 50%");
    await expect(page.locator(".match-builder__results").getByText(/Strong academic fit|Above typical range|High reach/)).toHaveCount(0);
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    // Saved scores load as a compact summary; editing reopens the form.
    await expect(page.getByTestId("match-scores-summary")).toContainText("SAT 1420");
    await page.getByTestId("match-scores-summary").getByRole("button", { name: "Edit scores" }).click();
    await expect(page.locator('input[name="sat"]')).toBeFocused();
    await page.locator('input[name="act"]').fill("35");
    await page.getByRole("button", { name: "Compare scores" }).click();
    await expect(page.getByTestId("match-scores-summary")).toContainText("ACT 35");
    await expect(page.getByTestId("match-dual-exam-note")).toBeVisible();
    await expect(page.getByTestId("match-gpa-note")).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);
  });
});

// The rate trend chart: sparse early decision with a gap (Boston College),
// paired early decision (Bowdoin), an early-action page and a GPA page.
// Scanned at the default width and again after choosing a year, so the
// guide, active marks and readout are checked too.
test.describe("rate trend charts have no automated WCAG violations", () => {
  for (const path of [
    "/schools/boston-college/acceptance-rate",
    "/schools/bowdoin/acceptance-rate",
    "/schools/georgia-tech/early-action",
    "/schools/princeton/gpa",
  ]) {
    test(path, async ({ page }) => {
      await page.goto(path);
      const chart = page.getByTestId("rate-trend-chart");
      await expect(chart).toBeVisible();
      expect((await wcagScan(page).analyze()).violations).toEqual([]);

      const select = chart.getByLabel("Fall entering class");
      await expect(select).toBeEnabled();
      const first = await select.locator("option").last().getAttribute("value");
      await select.selectOption(first!);
      const chosen = await wcagScan(page).include('[data-testid="rate-trend-chart"]').analyze();
      expect(chosen.violations).toEqual([]);
    });
  }
});

test.describe("early decision stacked chart has no automated WCAG violations", () => {
  test("/schools/bowdoin/early-decision", async ({ page }) => {
    await page.goto("/schools/bowdoin/early-decision");
    const chart = page.getByTestId("early-decision-chart");
    await expect(chart).toBeVisible();
    expect((await wcagScan(page).analyze()).violations).toEqual([]);

    const firstCol = chart.locator(".ed-col-btn").first();
    await expect(firstCol).toBeVisible();
    await firstCol.click();
    await expect(firstCol).toHaveAttribute("aria-pressed", "true");
    const chosen = await wcagScan(page)
      .include('[data-testid="early-decision-chart"]')
      .analyze();
    expect(chosen.violations).toEqual([]);
  });
});

test.describe("Phase 6 & Phase 7 Library pages have no WCAG violations or horizontal overflow", () => {
  for (const path of [
    "/scholarships",
    "/early-index",
    "/methodology",
    "/methodology/positioning",
    "/recipes",
    "/recipes/endowment-draw-rate",
    "/recipes/waitlist-odds",
    "/schools",
    "/about",
    "/about/common-data-set",
    "/privacy",
    "/feedback",
    "/coverage",
    "/api",
  ]) {
    test(path, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflowPx = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflowPx).toBeLessThanOrEqual(0);
      expect((await wcagScan(page).analyze()).violations).toEqual([]);
    });
  }
});
