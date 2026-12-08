import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

const CSV_HEADER =
  "school_id,school_name,early_index,ed_rate,non_ed_rate,ed_share_of_admits,cds_year,cds_source_url,dec_2025_status,dec_2026_status,announcement_source_url,footnote";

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

  test("sorts and filters", async ({ page }) => {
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
    const lines = body.toString("utf8").replace(/^﻿/, "").split("\r\n");
    expect(lines[0]).toBe(CSV_HEADER);
    expect(lines.filter(Boolean).length).toBeGreaterThan(20);
  });

  test("has no axe violations", async ({ page }) => {
    await page.goto("/early-index");
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });
});
