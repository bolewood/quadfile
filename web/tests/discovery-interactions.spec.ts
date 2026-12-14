import { expect, test, type Page } from "@playwright/test";

// PRD 049 + Phase 4B Hybrid /browse interactions:
// 3-state flow (Welcome -> Guided setup -> Live Research workbench), focus restoration,
// live recovery suggestions, missing-data reporting period, Browser Back search restoration,
// and full Shortlist Briefing / AI Prompt Studio preservation.

const summary = (page: Page) => page.getByTestId("dsc-summary");
const proDialog = (page: Page) => page.getByRole("dialog", { name: "All search options" });
const briefingRows = (page: Page) => page.getByTestId("dsc-briefing-main").locator("tbody tr");

async function enterResearch(page: Page) {
  await page.goto("/browse");
  await expect(page.getByRole("heading", { level: 1, name: /What matters/i })).toBeVisible();
  await page.getByRole("button", { name: "Explore on my own" }).click();
  await expect(page.locator(".dsc-card").first()).toBeVisible();
}

async function openPro(page: Page) {
  await page.locator(".dsc-recipe").getByRole("button", { name: "All search options" }).click();
  await expect(proDialog(page)).toBeVisible();
}

async function closePro(page: Page) {
  await proDialog(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(proDialog(page)).toHaveCount(0);
}

test("table sort reorders the whole matching list and the summary says how", async ({ page }) => {
  await enterResearch(page);
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const firstRow = page.locator(".dsc-table tbody tr").first().locator("th");
  const azFirst = (await firstRow.locator("a").textContent())?.trim() ?? "";
  await page.locator(".dsc-table thead").getByRole("button", { name: /Average net price/ }).click();
  await expect(summary(page)).toContainText("sorted by net price (lowest first)");
  await expect(summary(page)).not.toContainText("A–Z");
  await expect(firstRow.locator("a")).not.toHaveText(azFirst);
  await page.locator(".dsc-table thead").getByRole("button", { name: /Overall 6-yr grad/ }).click();
  await expect(summary(page)).toContainText("sorted by overall graduation rate (highest first)");
});

test("two majors give two degree columns and no duplicate fixed columns", async ({ page }) => {
  await page.goto("/browse");
  await page.getByRole("button", { name: /Where can I study nursing without heavy debt/ }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await openPro(page);
  await proDialog(page).getByLabel("Intended major").fill("computer sci");
  await proDialog(page).locator(".dsc-majors").getByLabel("Computer science").check();
  const headers = page.locator(".dsc-table thead th");
  await expect(headers.filter({ hasText: /bachelor’s degrees/ })).toHaveCount(2);
  await expect(headers.filter({ hasText: /overall/i })).toHaveCount(1);
  await expect(headers.filter({ hasText: /net price/i })).toHaveCount(1);
  await proDialog(page).getByRole("button", { name: /^Remove Nursing/ }).click();
  await expect(proDialog(page).getByRole("button", { name: "Remove Computer science" })).toBeFocused();
});

test("a section the reader opened stays open when its last control is switched off", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  const section = proDialog(page).locator("details.dsc-section", { has: page.locator("summary", { hasText: "Setting & size" }) });
  await expect(section).not.toHaveAttribute("open");
  await section.locator("summary").click();
  const city = section.getByLabel("City", { exact: true });
  await city.check();
  await expect(section.locator(".dsc-section__count")).toHaveText(/1 active/);
  await city.uncheck();
  await expect(section).toHaveAttribute("open");
  await expect(city).toBeFocused();
  await closePro(page);
  await page.getByRole("button", { name: "Example searches" }).click();
  await page.getByRole("button", { name: /Where can I study nursing without heavy debt/ }).click();
  await openPro(page);
  for (const title of ["Graduation", "Cost"]) {
    await expect(
      proDialog(page).locator("details.dsc-section", { has: page.locator("summary", { hasText: new RegExp(`^${title}`) }) }),
    ).toHaveAttribute("open");
  }
});

test("a reversed default sort is named in the summary", async ({ page }) => {
  await enterResearch(page);
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator(".dsc-table thead").getByRole("button", { name: /^School/ }).click();
  await expect(summary(page)).toContainText("sorted by name (Z–A)");
});

test("All search options drawer is a modal dialog that Esc closes, returning focus to its button", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  await expect(proDialog(page)).toContainText("Intended major");
  await expect(proDialog(page)).toContainText("What matters most");
  await page.keyboard.press("Escape");
  await expect(proDialog(page)).toHaveCount(0);
  await expect(page.locator(".dsc-recipe").getByRole("button", { name: "All search options" })).toBeFocused();
});

test("a custom admit-rate range survives closing and reopening All search options", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  await proDialog(page).getByRole("group", { name: "Admit rate" }).getByRole("radio", { name: "Custom" }).check();
  await proDialog(page).getByLabel("Lowest admit %").fill("30");
  await proDialog(page).getByLabel("Highest admit %").fill("60");
  await closePro(page);
  await expect(page.locator(".dsc-recipe__groups")).toContainText("Admit rate 30–60%");
  await openPro(page);
  await expect(proDialog(page).getByLabel("Lowest admit %")).toHaveValue("30");
  await expect(proDialog(page).getByLabel("Highest admit %")).toHaveValue("60");
});

test("guided setup 3 short steps update live count, contextualize family income, and transition directly to results", async ({
  page,
}) => {
  await page.goto("/browse");
  await page.getByRole("button", { name: /Help me get started/ }).click();
  await expect(page.locator(".dsc-welcome")).toHaveCount(0);
  await expect(page.locator("#dsc-results-heading")).toHaveCount(0);

  const body = page.locator("#dsc-wizard-body");
  await expect(body.getByRole("button", { name: /What do you already know\?/ })).toHaveAttribute("aria-current", "step");
  await expect(body.getByRole("group", { name: /Major depth/ })).toHaveCount(0);

  await body.getByLabel("Intended major").fill("nurs");
  await body.locator(".dsc-majors").getByLabel("Nursing (BSN)").check();
  const depth = body.getByRole("group", { name: /Major depth/ });
  await expect(depth).toBeVisible();
  await depth.getByRole("radio", { name: "Very important" }).check();

  // Next advances focus to the new step's visible heading.
  await body.getByRole("button", { name: /Next: What matters most to you\?/ }).click();
  await expect(body.getByRole("heading", { level: 2, name: "Step 2 of 3: What matters most to you?" })).toBeFocused();
  // Family income starts folded as an optional link until needed.
  await expect(body.getByRole("group", { name: /Family income range/ })).toHaveCount(0);
  await body.getByRole("group", { name: "Lower net price" }).getByRole("radio", { name: "Very important" }).check();
  await expect(body.getByRole("group", { name: /Family income range/ })).toBeVisible();

  await body.getByRole("button", { name: /Next: Anything else you’d like to explore\?/ }).click();
  await expect(body).toContainText("Stays strictly in this browser tab.");
  await expect(body.getByRole("group", { name: "Graduation rate for these groups" })).toHaveCount(0);
  await body.getByLabel("Pell Grant recipients").check();
  await expect(body.getByRole("group", { name: "Graduation rate for these groups" })).toBeVisible();
  await body.getByLabel("Jewish campus life").check();

  await body.getByRole("button", { name: /See .* matching colleges/ }).click();
  await expect(page.locator("#dsc-wizard-body")).toHaveCount(0);
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-recipe__groups")).toContainText("Nursing (BSN)");
  await expect(page.locator(".dsc-recipe__groups")).toContainText("Jewish campus life");
});

test("an example question opens Research directly, and removing a pill keeps focus in Your search", async ({ page }) => {
  await page.goto("/browse");
  await page.getByRole("button", { name: /Where can I study nursing without heavy debt/ }).click();
  await expect(page.locator(".dsc-welcome")).toHaveCount(0);
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  const pills = page.locator(".dsc-recipe__pill");
  await expect(pills.first()).toHaveText(/Nursing \(BSN\)/);
  await expect(page.locator(".dsc-recipe__groups")).toContainText("Lower net price ($0–48k): Very important");

  const before = await pills.count();
  await pills.nth(1).click();
  await expect(pills).toHaveCount(before - 1);
  await expect(pills.nth(1)).toBeFocused();

  await page.locator(".dsc-recipe").getByRole("button", { name: "Start over" }).click();
  await expect(pills).toHaveCount(0);
  await expect(summary(page)).toContainText("in A–Z order");
});

test("live editing a requirement in desktop ResearchWorkbench updates count immediately", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "desktop workbench inline check");
  await page.setViewportSize({ width: 1280, height: 800 });
  await enterResearch(page);
  const initialCount = await summary(page).textContent();
  await page.locator("#dsc-workbench").getByRole("button", { name: "New England" }).click();
  await expect(summary(page)).not.toHaveText(initialCount!);
  await expect(page.locator(".dsc-recipe__groups")).toContainText("New England");
});

test("missing data explains reporting period without internal 'window' jargon", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  await proDialog(page).getByLabel("Intended major").fill("mechanical");
  await proDialog(page).locator(".dsc-majors").getByLabel("Mechanical engineering").check();
  await proDialog(page).locator("summary", { hasText: "Setting & size" }).click();
  await proDialog(page).getByLabel("New England").check();
  await proDialog(page).getByLabel("Small (under 3,000)").check();
  await proDialog(page).getByLabel("Black students").check();
  await closePro(page);

  const olin = page.locator(".dsc-card", { hasText: "Franklin W Olin College" });
  await expect(olin).toBeVisible();
  await expect(olin).toContainText("Missing or suppressed data for some of what you prioritized");
  await expect(olin).toContainText("Fewer than 30 students in the reporting period");
  await expect(olin).not.toContainText("in the window");
});

test("navigating to a school profile and pressing Back restores configured search in tab memory only", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  await proDialog(page).getByLabel("Intended major").fill("mechanical");
  await proDialog(page).locator(".dsc-majors").getByLabel("Mechanical engineering").check();
  await proDialog(page).locator("summary", { hasText: "Setting & size" }).click();
  await proDialog(page).getByLabel("New England").check();
  await closePro(page);

  await expect(page.locator(".dsc-recipe__groups")).toContainText("Mechanical engineering");
  await expect(page.locator(".dsc-recipe__groups")).toContainText("New England");
  const topSchoolName = (await page.locator(".dsc-card__name a").first().textContent())?.trim() ?? "";
  expect(topSchoolName).toBeTruthy();

  await page.locator(".dsc-card__name a").first().click();
  await expect(page).toHaveURL(/\/schools\/.+/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/browse$/);
  await expect(page.locator(".dsc-welcome")).toHaveCount(0);
  await expect(page.locator(".dsc-recipe__groups")).toContainText("Mechanical engineering");
  await expect(page.locator(".dsc-recipe__groups")).toContainText("New England");
  await expect(page.locator(".dsc-card__name a").first()).toHaveText(topSchoolName);

  // Confirm no search criteria leaked to localStorage or sessionStorage.
  const storageDump = await page.evaluate(() =>
    JSON.stringify({ ls: { ...window.localStorage }, ss: { ...window.sessionStorage } }),
  );
  expect(storageDump).not.toMatch(/mechanical|New England/i);
});

test("Back from deep down results list restores scroll position, criteria, view mode, shown count, and shortlist", async ({
  page,
}) => {
  await enterResearch(page);
  await page.locator(".dsc-card .dsc-pin").nth(0).click();
  await page.locator(".dsc-card .dsc-pin").nth(1).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await expect(page.locator(".dsc-results-table")).toBeVisible();

  await page.getByRole("button", { name: "Show more (50 of" }).click();
  await expect(page.locator(".dsc-results-table tbody tr")).toHaveCount(50);

  const row35 = page.locator(".dsc-results-table tbody tr").nth(34);
  const schoolName = (await row35.locator("th a").textContent())?.trim() ?? "";
  expect(schoolName).toBeTruthy();
  await row35.locator("th a").scrollIntoViewIfNeeded();
  const scrollBefore = await page.evaluate(() => Math.round(window.scrollY));
  expect(scrollBefore).toBeGreaterThan(700);

  await row35.locator("th a").click();
  await expect(page).toHaveURL(/\/schools\/.+/);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/browse$/);
  await expect(page.locator(".dsc-results-table")).toBeVisible();
  await expect(page.locator(".dsc-results-table tbody tr")).toHaveCount(50);
  await expect(page.locator(".dsc-tray")).toContainText("Saved (2)");
  await expect
    .poll(async () => page.evaluate(() => Math.abs(window.scrollY)))
    .toBeGreaterThan(400);
  await expect(page.locator(".dsc-results-table tbody tr").nth(34).locator("th a")).toHaveText(schoolName);
  await expect(page.locator(".dsc-results-table tbody tr").nth(34).locator("th a")).toBeInViewport();
});

test("+ Save updates saved state and compact tray opens briefing cleanly", async ({ page }) => {
  await enterResearch(page);
  const first = page.locator(".dsc-card .dsc-pin").first();
  await expect(first).toHaveClass(/dsc-pin--invite/);
  await expect(first).toHaveText(/\+ Save/);
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first).toHaveText(/✓ Saved/);
  await expect(page.locator(".dsc-tray")).toBeVisible();
  await expect(page.locator(".dsc-tray")).toHaveAttribute("data-expanded", "false");
  await expect(page.getByRole("button", { name: /Compare.*\(1\)/ })).toBeVisible();
});

test("removing a briefing row keeps keyboard focus on the table", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich");
  const removes = page.locator(".dsc-briefing__table .dsc-remove");
  await expect(removes).toHaveCount(2);
  await removes.first().click();
  await expect(removes).toHaveCount(1);
  await expect(removes.first()).toBeFocused();
  await removes.first().click();
  await expect(page.getByRole("searchbox", { name: "Add a college you already have in mind" })).toBeFocused();
});

test("Make #1 reorders the briefing, the URL, the comparison anchor and the prompt", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich,duke,emory");
  const rows = briefingRows(page);
  await expect(rows).toHaveCount(4);
  await expect(page.getByTestId("dsc-anchor-note")).toContainText("#1 (University of North Carolina at Chapel Hill)");
  const dossierTitle = page.getByTestId("comparison-dossier").getByRole("heading", { level: 2 }).first();
  await expect(dossierTitle).not.toHaveText("Loading comparison…", { timeout: 20_000 });

  await page.getByRole("button", { name: /Make #1.*Duke University/ }).click();
  await expect(rows.first().locator("th")).toContainText("Duke University");
  await expect(page).toHaveURL(/\?schools=duke,unc,umich,emory$/);
  await expect(page.getByTestId("dsc-anchor-note")).toContainText("#1 (Duke University)");
  await expect(page.getByRole("button", { name: "Move Duke University down" })).toBeFocused();
  await expect(page.locator(".dsc-actions__status").first()).toContainText("Side-by-side comparisons now anchor on Duke University");
  await expect(page.getByTestId("browser-selected-schools-bar").locator(".cd-chip").first()).toContainText(/Duke/);

  await page.getByTestId("dsc-reference-select").selectOption("umich");
  await expect(page.getByTestId("dsc-anchor-note")).toContainText("#1 (University of Michigan-Ann Arbor)");
  await expect(page).toHaveURL(/\?schools=umich,duke,unc,emory$/);
  await page.getByRole("button", { name: /Make #1.*Duke University/ }).click();
  await expect(page).toHaveURL(/\?schools=duke,umich,unc,emory$/);
  await page.getByRole("button", { name: "Move Emory University up" }).click();
  await expect(page).toHaveURL(/\?schools=duke,umich,emory,unc$/);
  await expect(page.getByRole("button", { name: "Move Emory University up" })).toBeFocused();

  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await page.getByText("Preview prompt before copying").click();
  const preview = page.getByTestId("dsc-prompt-preview");
  await expect(preview).toContainText("School #1 (Duke University) is the family's anchor school");
  const text = (await preview.textContent()) ?? "";
  const order = ["Duke University", "University of Michigan-Ann Arbor", "Emory University", "University of North Carolina at Chapel Hill"].map((n) =>
    text.indexOf(`\t${n}\t`),
  );
  expect(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1]))).toBe(true);
});

test("the AI Prompt Studio switches styles and asks for the Hillel research now", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich");
  const cta = page.getByRole("button", { name: /Build custom AI prompt/ });
  const studio = page.locator("section.dsc-ai");
  await expect(cta).toHaveAttribute("aria-expanded", "false");
  await expect(studio).toBeHidden();
  await cta.click();
  await expect(cta).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("region", { name: "AI Prompt Studio" })).toBeVisible();
  await expect(studio.getByRole("radio", { name: /Visual decision deck & charts/ })).toBeChecked();
  await expect(studio.getByRole("radio", { name: "Average", exact: true })).toBeChecked();
  await expect(studio).toContainText("turn on Artifacts and web search in Claude");
  await studio.getByText("Preview prompt before copying").click();
  const preview = page.getByTestId("dsc-prompt-preview");
  await expect(preview).toContainText("What to make: a visual decision deck");
  await expect(preview).toContainText("`net_price_avg` (the average across incomes: Students with federal aid, after grants (in-state only at public colleges))");
  await expect(preview).not.toContainText("Hillel");
  await studio.getByRole("radio", { name: "$48–75k" }).check();
  await expect(preview).toContainText("`net_price_48_75k` (the family's selected income range)");
  await studio.getByRole("radio", { name: "Average", exact: true }).check();

  await studio.getByLabel("Jewish campus life").check();
  await expect(page.getByTestId("dsc-research-jewish_life")).toContainText("Hillel College Guide");
  await expect(preview).toContainText("DO THE RESEARCH NOW");
  await expect(preview).toContainText("Outside research (Hillel / web: verify directly)");
  await expect(preview).toContainText("Only if you have no web search tool");

  await studio.getByRole("radio", { name: /Interview me first/ }).check();
  await expect(preview).toContainText("interview the family first");
  await studio.getByRole("radio", { name: /Expand & stress-test my list/ }).check();
  await expect(preview).toContainText("5 to 8 additional colleges");

  await studio.getByLabel(/Personal notes/).fill("Loves sports analytics.");
  await expect(preview).toContainText("> Loves sports analytics.");
  await expect(studio.getByRole("link", { name: /Open Claude/ })).toHaveAttribute("target", "_blank");
});

test("desktop: guided setup switches sit cleanly in their columns, labels above", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "desktop layout check");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/browse");
  await page.getByRole("button", { name: /Help me get started/ }).click();
  const body = page.locator("#dsc-wizard-body");
  await body.getByRole("button", { name: /Next: What matters most to you\?/ }).click();

  await body.getByRole("button", { name: /Choose a family income range/ }).click();
  const income = body.getByRole("group", { name: /Family income range/ }).locator(".dsc-seg");
  await expect(income).toHaveClass(/dsc-seg--wrap/);
  const pills = await income.evaluate((el) => ({
    outerBorder: getComputedStyle(el).borderTopWidth,
    fits: el.scrollWidth <= el.clientWidth,
    borders: [...el.querySelectorAll(".dsc-seg__opt span")].map((s) => getComputedStyle(s).borderTopWidth),
  }));
  expect(pills.outerBorder).toBe("0px");
  expect(pills.fits).toBe(true);
  expect(pills.borders).toEqual(["1px", "1px", "1px", "1px", "1px"]);

  const selective = body.getByRole("group", { name: "Very selective colleges in your top 20" });
  const tops = await selective.locator(".dsc-seg__opt").evaluateAll((opts) => opts.map((o) => Math.round(o.getBoundingClientRect().top)));
  expect(tops).toHaveLength(3);
  expect(new Set(tops).size).toBe(1);
});

test("phones: the briefing tables become one card per school with no sideways scroll", async ({ page }, info) => {
  test.skip(info.project.name === "chromium", "phone layout check");
  await page.goto("/browse?schools=unc,umich,duke,emory");
  await expect(briefingRows(page)).toHaveCount(4);
  const cards = await page.locator(".dsc-briefing__fed tbody tr").evaluateAll((rows) =>
    rows.map((r) => ({ width: Math.round(r.getBoundingClientRect().width), height: Math.round(r.getBoundingClientRect().height) })),
  );
  expect(cards).toHaveLength(8);
  const wrapWidth = await page.getByTestId("dsc-briefing-main").evaluate((el) => el.clientWidth);
  for (const c of cards) {
    expect(Math.abs(c.width - wrapWidth)).toBeLessThanOrEqual(1);
    expect(c.height).toBeLessThan(420);
  }
  for (const id of ["dsc-briefing-main", "dsc-briefing-snapshot"]) {
    expect(await page.getByTestId(id).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  }
  await expect(page.locator(".dsc-briefing__fed .dsc-scrollcue")).toHaveCount(0);
  const label = await page
    .getByTestId("dsc-briefing-main")
    .locator('td[data-label="Average net price"]')
    .first()
    .evaluate((el) => getComputedStyle(el, "::before").content);
  expect(label).toBe('"Average net price"');
  const btn = await page.locator(".dsc-order__btn").first().boundingBox();
  expect(btn!.width).toBeGreaterThanOrEqual(40);
  await page.getByRole("button", { name: /Make #1.*Duke University/ }).click();
  await expect(briefingRows(page).first().locator("th")).toContainText("Duke University");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("desktop: the default briefing table fits its column with compact rows", async ({ page }, info) => {
  test.skip(info.project.name !== "chromium", "desktop layout check");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/browse?schools=unc,umich,duke,emory");
  await expect(briefingRows(page)).toHaveCount(4);
  const m = await page.getByTestId("dsc-briefing-main").evaluate((el) => ({
    scroll: el.scrollWidth,
    client: el.clientWidth,
    rows: [...el.querySelectorAll("tbody tr")].map((r) => r.getBoundingClientRect().height),
  }));
  expect(m.scroll).toBeLessThanOrEqual(m.client);
  for (const h of m.rows) expect(h).toBeLessThanOrEqual(72);
  await expect(page.locator(".dsc-briefing__fed .dsc-scrollcue")).toHaveCount(0);
  const edges = await page.evaluate(() => {
    const logo = document.querySelector("nav .cd-nav-row")!.getBoundingClientRect();
    const main = document.querySelector(".dsc-briefing")!.getBoundingClientRect();
    return { navLeft: logo.left, navRight: logo.right, left: main.left, right: main.right };
  });
  expect(Math.abs(edges.left - (edges.navLeft + 24))).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.right - (edges.navRight - 24))).toBeLessThanOrEqual(1);
});

test("one column: no permanent sidebar, results as wide as the page", async ({ page }) => {
  await enterResearch(page);
  await expect(page.locator(".dsc-controls, .dsc-layout")).toHaveCount(0);
  const m = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    return { studio: box(".dsc-studio"), results: box(".dsc-results") };
  });
  expect(m.results.width).toBeGreaterThan(m.studio.width * 0.95);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("the shortlist bar starts collapsed, expands to unpin with focus restoration", async ({ page }) => {
  await enterResearch(page);
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  const pins = page.locator(".dsc-card .dsc-pin");
  await pins.nth(0).click();
  await pins.nth(1).click();
  await expect(page.locator(".dsc-tray")).toHaveAttribute("data-expanded", "false");
  await page.getByRole("button", { name: /Show list/ }).click();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray__list .dsc-pill").first()).toBeFocused();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Add a college you already have in mind" })).toBeFocused();
});

test("personal notes survive Back to Browse and reopening the briefing", async ({ page }) => {
  await enterResearch(page);
  await page.locator(".dsc-card .dsc-pin").first().click();
  await page.locator(".dsc-card .dsc-pin").nth(1).click();
  await page.getByRole("button", { name: /Compare.*\(2\)/ }).click();
  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await page.locator("textarea").fill("Prefers a small campus.");
  await page.getByRole("button", { name: /Back to Browse/ }).click();
  await page.getByRole("button", { name: /Compare.*\(2\)/ }).click();
  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await expect(page.locator("textarea")).toHaveValue("Prefers a small campus.");
});

test("an empty result offers live single-requirement recovery counts and Reset clears requirements", async ({ page }) => {
  await enterResearch(page);
  await openPro(page);
  await proDialog(page).locator("summary", { hasText: "Mission" }).click();
  await proDialog(page).getByLabel("HBCU").check();
  await proDialog(page).locator("summary", { hasText: "Setting & size" }).click();
  await proDialog(page).getByLabel("Rocky Mountains").check();
  await closePro(page);

  await expect(page.locator(".dsc-empty")).toBeVisible();
  await expect(page.locator(".dsc-recovery-btn").first()).toContainText(/Remove “Rocky Mountains”.*colleges/);
  await page.getByRole("button", { name: /Clear all requirements/ }).click();
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-empty")).toHaveCount(0);
});

test("an empty ?schools= opens Discovery, not a stuck placeholder", async ({ page }) => {
  await page.goto("/browse?schools=");
  await expect(page.getByRole("heading", { level: 1, name: /What matters/i })).toBeVisible();
  await expect(page.locator(".dsc-deeplink-msg")).toBeHidden();
});

test("Back (popstate) from a deep-link briefing loads Discovery before any idle load", async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.requestIdleCallback = () => 0;
    w.cancelIdleCallback = () => {};
  });
  await page.goto("/browse?schools=unc,umich");
  await expect(page.getByRole("heading", { level: 1, name: /side by side/ })).toBeVisible();
  await page.evaluate(() => {
    history.replaceState(null, "", "/browse");
    history.pushState(null, "", "/browse?schools=unc,umich");
    history.back();
  });
  await expect(page.getByRole("heading", { level: 1, name: /What matters/i })).toBeVisible();
});
