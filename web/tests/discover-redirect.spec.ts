import { expect, test } from "@playwright/test";

// PRD 049 retired the PRD 026 /discover pilot (its flow specs went with it):
// /discover is now a permanent redirect to Schools Discovery on /browse.
test("/discover permanently redirects to /browse", async ({ page, request }) => {
  const response = await request.get("/discover", { maxRedirects: 0 });
  expect(response.status()).toBe(308);
  expect(new URL(response.headers().location, "http://x").pathname).toBe("/browse");

  await page.goto("/discover");
  await expect(page).toHaveURL(/\/browse$/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
});
