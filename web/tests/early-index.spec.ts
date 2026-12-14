import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const CSV_HEADER =
  "school_id,school_name,plan_type,early_index,pp_gap,odds_ratio,ed_rate,non_ed_rate,ed_share_of_admits,ed_share_of_class,ed_share_of_class_basis,qb_in_c21,c21_cohort_status,cds_year,cds_source_url,dec_2025_status,dec_2026_status,announcement_source_url,footnote";

test.describe("/early-index", () => {
  for (const width of [1440, 1024, 390]) {
    test(`fits the page at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const response = await page.goto("/early-index");
      expect(response?.status()).toBe(200);
      await expect(page.getByRole("heading", { level: 1, name: "Quadfile Early Index" })).toBeVisible();
      await expect(page.locator(".ei-table tbody tr").first()).toBeVisible();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }

  // The page can fit while the table clips inside its own scroller; check the scroller itself.
  for (const width of [1440, 1024]) {
    test(`ranked table shows every column at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/early-index");
      await expect(page.locator(".ei-table tbody tr").first()).toBeVisible();
      const sizes = await page.evaluate(() => {
        const scroll = document.querySelector(".ei-scroll") as HTMLElement;
        const right = scroll.getBoundingClientRect().right;
        const cells = Array.from(document.querySelectorAll(".ei-table th, .ei-table td"));
        return {
          scrollOverflow: scroll.scrollWidth - scroll.clientWidth,
          cellsPastEdge: cells.filter((cell) => cell.getBoundingClientRect().right > right + 0.5).length,
          hintShown: getComputedStyle(document.querySelector(".acc-table-hint") as HTMLElement).display !== "none",
        };
      });
      expect(sizes.scrollOverflow).toBeLessThanOrEqual(0);
      expect(sizes.cellsPastEdge).toBe(0);
      expect(sizes.hintShown).toBe(false);
    });
  }

  test("shows a swipe hint above the table at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/early-index");
    await expect(page.locator(".acc-table-hint")).toBeVisible();
    await expect(page.locator(".acc-table-hint")).toContainText("Swipe");
    // The first section below the hero sits in the first screen.
    const firstSectionTop = await page.evaluate(() => {
      const target = document.querySelector("#ei-trend-heading") ?? document.querySelector("#dec-2026-watch");
      return target?.getBoundingClientRect().top ?? Infinity;
    });
    expect(firstSectionTop).toBeLessThan(844);
  });

  test("keeps the first section above the fold and the December watch strip compact at desktop width", async ({
    page,
  }) => {
    // Round 2 measured the heading at 821px and the table body at 1,027px on 1440x900,
    // because .ei-sub (display: block) overrode .ei-sub--inline. Expected dates now sit inline.
    // Once the 2019-20 trend chart populates, it becomes the first section above the fold.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/early-index");
    await page.evaluate(() => document.fonts.ready);
    const displays = await page
      .locator("#dec-2026-watch ~ .ei-watch .ei-sub--inline")
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).display));
    expect(displays.length).toBeGreaterThan(0);
    expect(new Set(displays)).toEqual(new Set(["inline"]));
    const box = await page.evaluate(() => {
      const top = (selector: string) => document.querySelector(selector)?.getBoundingClientRect();
      return {
        trendHeading: top("#ei-trend-heading")?.top ?? null,
        trendChart: top('[data-testid="early-index-trend-chart"]')?.top ?? null,
        watch: top("#dec-2026-watch")?.top ?? Infinity,
        heading: top("#ranked")?.top ?? Infinity,
        toolbar: top(".ei-toolbar")?.top ?? Infinity,
        toolbarBottom: top(".ei-toolbar")?.bottom ?? Infinity,
        thead: top(".ei-table thead")?.top ?? Infinity,
      };
    });
    console.log(
      `early-index 1440x900: trendHeading=${box.trendHeading} trendChart=${box.trendChart} watch=${box.watch} heading=${box.heading} toolbarTop=${box.toolbar} toolbarBottom=${box.toolbarBottom} theadTop=${box.thead}`,
    );
    if (box.trendHeading !== null) {
      expect(box.trendHeading).toBeLessThan(900);
      expect(box.trendChart).not.toBeNull();
      expect(box.trendChart as number).toBeLessThan(900);
      expect(box.toolbar - box.watch).toBeLessThan(650);
    } else {
      expect(box.heading).toBeLessThan(900);
      // Top, not bottom: a new Announced entry can add a line to the watch strip.
      expect(box.toolbar).toBeLessThan(900);
    }
  });

  test("numbers the row notes and the caveats", async ({ page }) => {
    await page.goto("/early-index");
    for (const selector of [".ei-notes ol", ".ei-caveats ol"]) {
      const style = await page.locator(selector).evaluate((el) => getComputedStyle(el).listStyleType);
      expect(style, selector).toBe("decimal");
    }
  });

  test("keeps the CSV download and citation below the table", async ({ page }) => {
    await page.goto("/early-index");
    const cite = page.locator(".ei-cite");
    await expect(cite).toContainText("Cite this table");
    await expect(cite.getByRole("button", { name: "Copy citation" })).toBeVisible();
    const order = await page.evaluate(() => {
      const table = document.querySelector(".ei-table") as HTMLElement;
      const citeBox = document.querySelector(".ei-cite") as HTMLElement;
      return table.compareDocumentPosition(citeBox) & Node.DOCUMENT_POSITION_FOLLOWING;
    });
    expect(order).toBeTruthy();
    const links = page.locator('a[href="/early-index/early-index.csv"]');
    expect(await links.count()).toBeGreaterThanOrEqual(2);
    await expect(links.first()).toHaveAttribute("download", "quadfile-early-index.csv");
  });

  test("sorts and filters", async ({ page, isMobile }) => {
    await page.goto("/early-index");
    const firstRank = () => page.locator(".ei-table tbody tr").first().locator(".ei-rank").innerText();
    await expect(page.locator('th[aria-sort="descending"]')).toContainText("Early Index");
    expect(await firstRank()).toBe("1");

    await page.getByRole("button", { name: /^Early Index/ }).click();
    await expect(page.locator('th[aria-sort="ascending"]')).toContainText("Early Index");
    await expect(page.locator("th[aria-sort]")).toHaveCount(1);
    expect(Number(await firstRank())).toBeGreaterThan(1);
    await expect(page.getByRole("status").filter({ hasText: "lowest first" })).toBeVisible();

    await page.getByRole("button", { name: /^School/ }).click();
    await expect(page.locator('th[aria-sort="ascending"]')).toContainText("School");

    const total = await page.locator(".ei-table tbody tr").count();
    await page.getByRole("button", { name: /^Liberal arts colleges/ }).click();
    await expect(page.getByRole("button", { name: /^Liberal arts colleges/ })).toHaveAttribute("aria-pressed", "true");
    const lac = await page.locator(".ei-table tbody tr").count();
    expect(lac).toBeGreaterThan(0);
    expect(lac).toBeLessThan(total);

    await page.getByRole("button", { name: /^All/ }).click();
    await page.getByLabel("Search schools").fill("dartmouth");
    await expect(page.locator(".ei-table tbody tr")).toHaveCount(1);
    await expect(page.locator(".ei-table tbody tr")).toContainText("Dartmouth");

    await page.getByLabel("Search schools").fill("");
    await page.getByRole("button", { name: /^2025–26 only/ }).click();
    await expect(page.getByRole("button", { name: /^2025–26 only/ })).toHaveAttribute("aria-pressed", "true");
    const only2025Count = await page.locator(".ei-table tbody tr").count();
    expect(only2025Count).toBeGreaterThan(0);
    expect(only2025Count).toBeLessThanOrEqual(total);
    await expect(page.locator(".ei-scope-csv")).toHaveAttribute("href", "/early-index/early-index-2025-26.csv");

    await page.getByRole("button", { name: /^Latest available/ }).click();
    await expect(page.locator(".ei-table tbody tr")).toHaveCount(total);

    const firstDetails = page.locator(".ei-table tbody tr .ei-details").first();
    await firstDetails.locator("summary").click();
    await expect(firstDetails).toHaveAttribute("open", "");
    await expect(firstDetails).toContainText("Rate gap");
    await expect(firstDetails).toContainText("Odds ratio");
    await expect(firstDetails).toContainText("C21 cohort");
    if (!isMobile) {
      const openOverflow = await page.evaluate(() => {
        const scroll = document.querySelector(".ei-scroll") as HTMLElement;
        return scroll.scrollWidth - scroll.clientWidth;
      });
      expect(openOverflow).toBeLessThanOrEqual(0);
    }
  });

  test("lists early-action schools and holdouts with their own links", async ({ page }) => {
    await page.goto("/early-index");
    const ea = page.locator("#early-action");
    await expect(ea.locator('a[href="/schools/harvard/early-action"]')).toBeVisible();
    await expect(ea.locator('a[href="/schools/mit/early-action"]')).toBeVisible();
    await expect(page.locator('a[href*="/issues/651"]').first()).toBeVisible();
  });

  test("serves the CSV with its header, BOM and license link", async ({ request }) => {
    const res = await request.get("/early-index/early-index.csv");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers()["content-disposition"]).toContain('filename="quadfile-early-index.csv"');
    expect(res.headers()["link"]).toContain("license");
    const body = await res.body();
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n");
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines.filter(Boolean).length).toBeGreaterThan(20);
  });

  test("serves the 2025-26 CSV with the same header and 2025-26 rows only", async ({ request }) => {
    const res = await request.get("/early-index/early-index-2025-26.csv");
    expect(res.status()).toBe(200);
    expect(res.headers()["content-type"]).toBe("text/csv; charset=utf-8");
    expect(res.headers()["content-disposition"]).toContain('filename="quadfile-early-index-2025-26.csv"');
    const body = await res.body();
    expect([...body.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const lines = body.toString("utf8").replace(/^\uFEFF/, "").split("\r\n").filter(Boolean);
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines.length).toBeGreaterThan(15);
    const cols = lines[0].split(",");
    const yearIdx = cols.indexOf("cds_year");
    expect(yearIdx).toBeGreaterThan(-1);
    for (const rowLine of lines.slice(1)) {
      const cells = rowLine.split(",");
      expect(cells[yearIdx]).toBe("2025-26");
    }
  });

  test("focusing Amherst dot opens a wrapped, high-contrast tooltip clear of its focus ring", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/early-index");
    const amherstDot = page.locator('.eit-dot[data-school="amherst"]');
    await amherstDot.waitFor({ state: "visible" });
    await amherstDot.scrollIntoViewIfNeeded();
    await amherstDot.focus();

    const tip = page.getByTestId("early-index-trend-tooltip");
    await expect(tip).toBeVisible();
    await expect(tip).toContainText("Amherst");

    const geom = await page.evaluate(() => {
      const dotEl = document.querySelector('.eit-dot[data-school="amherst"]')!;
      const tipEl = document.querySelector('[data-testid="early-index-trend-tooltip"]')!;
      const d = dotEl.getBoundingClientRect();
      const t = tipEl.getBoundingClientRect();
      const horizontalClearance = Math.max(t.left - d.right, d.left - t.right);
      const verticalClearance = Math.max(t.top - d.bottom, d.top - t.bottom);
      const sepGap = Math.max(horizontalClearance, verticalClearance);
      return {
        scrollWidth: tipEl.scrollWidth,
        clientWidth: tipEl.clientWidth,
        sepGap,
      };
    });
    expect(geom.scrollWidth).toBeLessThanOrEqual(geom.clientWidth + 1);
    // .eit-dot focus ring extends 5px beyond the r=11 hit circle (2px offset + 3px outline).
    expect(geom.sepGap).toBeGreaterThanOrEqual(6);

    const contrastResults = await new AxeBuilder({ page })
      .include('[data-testid="early-index-trend-tooltip"]')
      .withRules(["color-contrast"])
      .analyze();
    expect(contrastResults.violations).toEqual([]);
  });

  for (const school of ["amherst", "dartmouth"]) {
    test(`inspect ${school} before jumping to its table row`, async ({ page, isMobile }) => {
      await page.goto("/early-index");
      const dot = page.locator(`.eit-dot[data-school="${school}"]`);
      const row = page.locator(`#school-${school}`);
      await dot.evaluate((el) => el.scrollIntoView({ block: "center" }));
      if (isMobile) {
        await dot.tap();
        const tip = page.getByTestId("early-index-trend-tooltip");
        await expect(tip).toContainText(new RegExp(school, "i"));
        await expect(tip).toContainText("2025–26");
        await expect(tip).toContainText("2019–20");
        await expect(row).not.toHaveClass(/ei-row--picked/);
        const show = tip.getByRole("button", { name: "Show in table" });
        await expect(show).toBeVisible();
        if (school === "amherst") await show.tap();
        else await dot.tap();
      } else if (school === "amherst") {
        await dot.focus();
        await dot.press("Enter");
      } else {
        await dot.click();
      }
      await expect(row).toHaveClass(/ei-row--picked/);
      await expect(row.locator("a.ei-school")).toBeFocused();
      await expect(row).toBeInViewport();
    });
  }

  test("has no axe violations", async ({ page }) => {
    await page.goto("/early-index");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
});
