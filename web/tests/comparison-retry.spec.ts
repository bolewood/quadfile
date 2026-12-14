import { expect, test } from "@playwright/test";

test("a failed comparison can retry and a removed school stays removed on refresh failure", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("quadfile.shortlist.v1", JSON.stringify({
    v: 1, keys: ["university-of-notre-dame", "brown", "yale"], updatedAt: new Date().toISOString(),
  })));
  let fail = true;
  await page.route("**/api/browse/schools?*", route => fail
    ? route.fulfill({ status: 504, json: {error: "timeout"} })
    : route.continue());
  await page.goto("/browse?view=shortlist");
  const retry = page.getByRole("button", {name: "Retry comparison"});
  await expect(retry).toBeVisible();
  if (process.env.CAPTURE_RETRY) await retry.locator("..").screenshot({path: process.env.CAPTURE_RETRY});
  fail = false;
  await retry.click();
  const rows = page.locator(".browser-results-region tbody tr");
  await expect(rows).toHaveCount(3);
  fail = true;
  await page.getByRole("button", {name: /remove .*yale.* from comparison/i}).click();
  await expect(retry).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(page.locator(".browser-results-region")).not.toContainText("Yale");
  await expect(page.getByText(/previously loaded colleges/)).toBeVisible();
  fail = false;
  await retry.click();
  await expect(retry).toHaveCount(0);
  await expect(rows).toHaveCount(2);
});
