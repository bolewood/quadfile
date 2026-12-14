import { expect, test } from "@playwright/test";

test("school page renders separated positioning signals and persists profile locally", async ({ page }) => {
  await page.goto("/schools/bowdoin");
  await expect(page.getByText("§ Academic profile")).toBeVisible();
  await expect(page.getByText("SAT composite").first()).toBeVisible();
  await expect(page.getByText("Middle 50% of score submitters").first()).toBeVisible();
  await expect(
    page
      .getByText(/\d+% of Bowdoin College's incoming students submitted SAT scores in fall \d{4}\. The published range describes those students\./)
      .first(),
  ).toBeVisible();

  await page.getByRole("spinbutton", { name: "GPA (reference only)" }).fill("3.85");
  await page.getByRole("spinbutton", { name: "SAT composite" }).fill("1500");
  await page.getByRole("button", { name: "Show my position" }).click();

  const signals = page.getByTestId("positioning-separated-signals");
  await expect(signals).toBeVisible();
  await expect(signals).toContainText("Within the middle 50%");
  await expect(signals).toContainText("Published score range");
  await expect(signals).toContainText("Historical overall admit rate");
  await expect(page.getByText(/TIER ·|TIER SUPPRESSED|Strong fit|Long shot/i)).toHaveCount(0);

  await page.goto("/schools/mit");
  await expect(page.getByText(/Your entered GPA 3\.85/)).toBeVisible();
});
