import { expect, test, type Page } from "@playwright/test";

// PRD 049 /browse interactions the static-markup unit tests cannot see: state
// that lives across clicks, focus after removal, and history navigation.

const summary = (page: Page) => page.getByTestId("dsc-summary");
const proDialog = (page: Page) => page.getByRole("dialog", { name: "All filters (Pro view)" });
// The briefing's main figures table (a second, snapshot table follows it).
const briefingRows = (page: Page) => page.getByTestId("dsc-briefing-main").locator("tbody tr");

// Every control at once lives in the "All filters (Pro view)" drawer.
async function openPro(page: Page) {
  await page.getByRole("button", { name: "All filters (Pro view)" }).click();
  await expect(proDialog(page)).toBeVisible();
}

async function closePro(page: Page) {
  await proDialog(page).getByRole("button", { name: "Done", exact: true }).click();
  await expect(proDialog(page)).toHaveCount(0);
}

// The guided setup starts folded on every screen.
async function openWizard(page: Page) {
  const toggle = page.locator(".dsc-wizard__headbtns").getByRole("button", { name: /guided setup/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.click();
  await expect(page.locator("#dsc-wizard-body")).toBeVisible();
}

test("table sort reorders the whole matching list and the summary says how", async ({ page }) => {
  await page.goto("/browse");
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  const firstRow = page.locator(".dsc-table tbody tr").first().locator("th");
  const azFirst = (await firstRow.locator("a").textContent())?.trim() ?? "";
  await page.locator(".dsc-table thead").getByRole("button", { name: /Net price/ }).click();
  await expect(summary(page)).toContainText("sorted by net price (lowest first)");
  await expect(summary(page)).not.toContainText("A–Z");
  // Row 1 now comes from beyond the first 20 A–Z schools.
  await expect(firstRow.locator("a")).not.toHaveText(azFirst);
  await page.locator(".dsc-table thead").getByRole("button", { name: /Overall 6-yr grad/ }).click();
  await expect(summary(page)).toContainText("sorted by overall graduation rate (highest first)");
});

test("two majors give two degree columns and no duplicate fixed columns", async ({ page }) => {
  await page.goto("/browse");
  await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await openPro(page);
  await proDialog(page).getByLabel("Intended major").fill("computer sci");
  await proDialog(page).locator(".dsc-majors").getByLabel("Computer science").check();
  const headers = page.locator(".dsc-table thead th");
  await expect(headers.filter({ hasText: /bachelor’s degrees/ })).toHaveCount(2);
  await expect(headers.filter({ hasText: /overall/i })).toHaveCount(1);
  await expect(headers.filter({ hasText: /net price/i })).toHaveCount(1);
  // Removing a major pill keeps focus on the remaining pill.
  await proDialog(page).getByRole("button", { name: /^Remove Nursing/ }).click();
  await expect(proDialog(page).getByRole("button", { name: "Remove Computer science" })).toBeFocused();
});

test("a section the reader opened stays open when its last control is switched off", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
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
  // A preset remounts the panels, so the sections it switches on start open.
  await closePro(page);
  await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
  await openPro(page);
  for (const title of ["Graduation", "Cost"]) {
    await expect(
      proDialog(page).locator("details.dsc-section", { has: page.locator("summary", { hasText: new RegExp(`^${title}`) }) }),
    ).toHaveAttribute("open");
  }
});

test("a reversed default sort is named in the summary", async ({ page }) => {
  await page.goto("/browse");
  await expect(summary(page)).toContainText("in A–Z order");
  await page.getByRole("button", { name: "Table", exact: true }).click();
  await page.locator(".dsc-table thead").getByRole("button", { name: /^School/ }).click();
  await expect(summary(page)).toContainText("sorted by name (Z–A)");
});

test("the Pro drawer is a modal dialog that Esc closes, returning focus to its button", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openPro(page);
  await expect(proDialog(page)).toContainText("Intended major");
  await expect(proDialog(page)).toContainText("Priorities");
  await page.keyboard.press("Escape");
  await expect(proDialog(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "All filters (Pro view)" })).toBeFocused();
});

test("with the guided setup open behind the Pro drawer, the page keeps its place and no id repeats", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openWizard(page);
  const before = await page.locator(".dsc-results").evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  await openPro(page);
  // The guided setup stays mounted (and open) behind the drawer.
  await expect(page.locator("#dsc-wizard-body")).toBeAttached();
  const after = await page.locator(".dsc-results").evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  expect(after).toBe(before);
  const dupes = await page.evaluate(() => {
    const seen = new Map<string, number>();
    for (const el of document.querySelectorAll("[id]")) seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
    return [...seen].filter(([, n]) => n > 1).map(([id]) => id);
  });
  expect(dupes).toEqual([]);
  await closePro(page);
  await expect(page.locator("#dsc-wizard-body")).toBeVisible();
});

test("a custom admit-rate range survives closing and reopening the Pro drawer", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openPro(page);
  await proDialog(page).getByRole("group", { name: "Admit rate" }).getByRole("radio", { name: "Custom" }).check();
  await proDialog(page).getByLabel("Lowest admit %").fill("30");
  await proDialog(page).getByLabel("Highest admit %").fill("60");
  await closePro(page);
  await expect(page.locator(".dsc-recipe__list")).toContainText("Admit rate 30–60%");
  await openPro(page);
  await expect(proDialog(page).getByLabel("Lowest admit %")).toHaveValue("30");
  await expect(proDialog(page).getByLabel("Highest admit %")).toHaveValue("60");
});

test("guided setup: major depth appears beside the major, group weights beside the groups, and steps advance", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openWizard(page);
  const body = page.locator("#dsc-wizard-body");
  await expect(body.getByRole("button", { name: /Major & community/ })).toHaveAttribute("aria-current", "step");
  await expect(body.getByRole("group", { name: /Major depth/ })).toHaveCount(0);
  await body.getByLabel("Intended major").fill("nurs");
  await body.locator(".dsc-majors").getByLabel("Nursing (BSN)").check();
  const depth = body.getByRole("group", { name: /Major depth/ });
  await expect(depth).toBeVisible();
  // Same step, same column as the major: no hunting for it elsewhere.
  await expect(body.locator(".dsc-wizard__col").first().getByRole("group", { name: /Major depth/ })).toBeVisible();
  await depth.getByRole("radio", { name: "High" }).check();
  await expect(page.locator(".dsc-recipe__list")).toContainText("Major depth: High");

  await expect(body.getByRole("group", { name: "Graduation rate for these groups" })).toHaveCount(0);
  await body.getByLabel("Pell Grant recipients").check();
  await expect(body.getByRole("group", { name: "Graduation rate for these groups" })).toBeVisible();
  await expect(page.locator(".dsc-recipe__list")).toContainText("Graduation for these groups: Nice");

  await body.getByLabel("Jewish campus life").check();
  await expect(page.locator(".dsc-recipe__list")).toContainText("AI research: Jewish campus life");

  await body.getByRole("button", { name: /Next: Cost & campus/ }).click();
  await expect(body.getByRole("button", { name: /Cost & campus/ }).first()).toHaveAttribute("aria-current", "step");
  // Next moves focus to the new step's visible heading.
  await expect(body.getByRole("heading", { level: 3, name: "Step 2 of 3: Cost & campus" })).toBeFocused();
  // A step button clicked directly keeps focus on itself.
  const stepOne = body.getByRole("button", { name: /Major & community/ });
  await stepOne.click();
  await expect(stepOne).toBeFocused();
  await expect(stepOne).toHaveAttribute("aria-current", "step");
  await body.getByRole("button", { name: /Next: Cost & campus/ }).click();
  await expect(body.getByRole("group", { name: "Family income" })).toBeVisible();
  await body.getByRole("button", { name: /Next: Selectivity & filters/ }).click();
  await expect(body.getByRole("group", { name: "Very selective schools" })).toBeVisible();
  await body.getByRole("button", { name: /Done, view results/ }).click();
  await expect(page.locator("#dsc-wizard-body")).toBeHidden();
});

test("a starter goal fills the Active recipe, and removing a pill keeps focus in the strip", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await page.getByRole("button", { name: /An affordable nursing degree/ }).click();
  await expect(page.getByRole("button", { name: /An affordable nursing degree/ })).toHaveAttribute("aria-pressed", "true");
  const pills = page.locator(".dsc-recipe__pill");
  await expect(pills.first()).toHaveText(/Nursing \(BSN\)/);
  await expect(page.locator(".dsc-recipe__list")).toContainText("Lower net price ($0–48k): High");
  await expect(page.locator(".dsc-recipe__list")).toContainText("Balanced selectivity");
  await expect(page.getByTestId("dsc-recipe-count")).toHaveText(/^Showing 20 of [\d,]+ matching colleges, narrowed from [\d,]+$/);
  // The guided setup folds away once a goal is applied.
  await expect(page.locator("#dsc-wizard-body")).toBeHidden();
  const before = await pills.count();
  await pills.nth(1).click();
  await expect(pills).toHaveCount(before - 1);
  await expect(pills.nth(1)).toBeFocused();
  // Start blank clears everything.
  await page.locator(".dsc-recipe").getByRole("button", { name: "Start blank" }).click();
  await expect(pills).toHaveCount(0);
  await expect(summary(page)).toContainText("in A–Z order");
});

test("+ Add to shortlist invites the first pick, then the shortlist bar offers the briefing", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.getByTestId("dsc-invite")).toContainText("Add 3–10 colleges you like");
  const first = page.locator(".dsc-card .dsc-pin").first();
  await expect(first).toHaveClass(/dsc-pin--invite/);
  await expect(first).toHaveText(/\+ Add to shortlist/);
  await first.click();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(first).toHaveText(/✓ Shortlisted/);
  await expect(page.getByTestId("dsc-invite")).toHaveCount(0);
  await expect(page.locator(".dsc-tray")).toBeVisible();
  await expect(page.getByRole("button", { name: /Compare & build AI briefing \(1\)/ })).toBeVisible();
});

test("removing a briefing row keeps keyboard focus on the table", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich");
  const removes = page.locator(".dsc-briefing__table .dsc-remove");
  await expect(removes).toHaveCount(2);
  await removes.first().click();
  await expect(removes).toHaveCount(1);
  await expect(removes.first()).toBeFocused();
  // The last removal returns to Discovery with focus in the quick-add box.
  await removes.first().click();
  await expect(page.getByRole("searchbox", { name: "Add a school you already have in mind" })).toBeFocused();
});

test("Make #1 reorders the briefing, the URL, the comparison anchor and the prompt", async ({ page }) => {
  await page.goto("/browse?schools=unc,umich,duke,emory");
  const rows = briefingRows(page);
  await expect(rows).toHaveCount(4);
  await expect(page.getByTestId("dsc-anchor-note")).toContainText("#1 (University of North Carolina at Chapel Hill)");
  // The comparison has loaded (rows on desktop, cards on phones).
  const dossierTitle = page.getByTestId("comparison-dossier").getByRole("heading", { level: 2 }).first();
  await expect(dossierTitle).not.toHaveText("Loading comparison…", { timeout: 20_000 });

  await page.getByRole("button", { name: /Make #1 for side-by-side comparison: Duke University/ }).click();
  await expect(rows.first().locator("th")).toContainText("Duke University");
  await expect(page).toHaveURL(/\?schools=duke,unc,umich,emory$/);
  await expect(page.getByTestId("dsc-anchor-note")).toContainText("#1 (Duke University)");
  // Focus stays on the moved row (Make #1 is gone at #1, so its ↓ takes focus).
  await expect(page.getByRole("button", { name: "Move Duke University down" })).toBeFocused();
  await expect(page.locator(".dsc-actions__status").first()).toContainText("Side-by-side comparisons now anchor on Duke University");
  // The comparison's school strip follows the new order.
  await expect(page.getByTestId("browser-selected-schools-bar").locator(".cd-chip").first()).toContainText(/Duke/);

  await page.getByRole("button", { name: "Move Emory University up" }).click();
  await expect(page).toHaveURL(/\?schools=duke,unc,emory,umich$/);
  await expect(page.getByRole("button", { name: "Move Emory University up" })).toBeFocused();

  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await page.getByText("Preview prompt before copying").click();
  const preview = page.getByTestId("dsc-prompt-preview");
  await expect(preview).toContainText("School #1 (Duke University) is the family's anchor school");
  const text = (await preview.textContent()) ?? "";
  const order = ["Duke University", "University of North Carolina at Chapel Hill", "Emory University", "University of Michigan-Ann Arbor"].map((n) =>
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
  // No income range is ordering the list, so charts use the all-aided average.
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
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openWizard(page);
  const body = page.locator("#dsc-wizard-body");
  await body.getByRole("button", { name: /Next: Cost & campus/ }).click();

  // Step 2: five income ranges wrap as separate pills, with no hollow outer box.
  const income = body.getByRole("group", { name: "Family income" }).locator(".dsc-seg");
  await expect(income).toHaveClass(/dsc-seg--wrap/);
  const pills = await income.evaluate((el) => ({
    outerBorder: getComputedStyle(el).borderTopWidth,
    fits: el.scrollWidth <= el.clientWidth,
    borders: [...el.querySelectorAll(".dsc-seg__opt span")].map((s) => getComputedStyle(s).borderTopWidth),
  }));
  expect(pills.outerBorder).toBe("0px");
  expect(pills.fits).toBe(true);
  expect(pills.borders).toEqual(["1px", "1px", "1px", "1px", "1px"]);

  // Every Off / Nice / High label sits above its switch.
  const stacked = await body.locator(".dsc-rows .dsc-fieldset").evaluateAll((sets) =>
    sets.map((f) => {
      const legend = f.querySelector("legend")!.getBoundingClientRect();
      const segEl = f.querySelector(".dsc-seg")!;
      const seg = segEl.getBoundingClientRect();
      const full = segEl.classList.contains("dsc-seg--wrap") || Math.abs(seg.width - f.getBoundingClientRect().width) <= 1;
      return seg.top >= legend.bottom - 1 && full;
    }),
  );
  // Labels above, and every Off / Nice / High switch as wide as its column.
  expect(stacked.length).toBeGreaterThanOrEqual(8);
  expect(stacked.every(Boolean)).toBe(true);

  // Step 3: the three selectivity choices fill one row, no cell alone on a second row.
  await body.getByRole("button", { name: /Next: Selectivity & filters/ }).click();
  const selective = body.getByRole("group", { name: "Very selective schools" });
  const tops = await selective.locator(".dsc-seg__opt").evaluateAll((opts) => opts.map((o) => Math.round(o.getBoundingClientRect().top)));
  expect(tops).toHaveLength(3);
  expect(new Set(tops).size).toBe(1);
  const widths = await selective.locator(".dsc-seg").evaluate((el) => [el.getBoundingClientRect().width, el.parentElement!.getBoundingClientRect().width]);
  expect(Math.abs(widths[0] - widths[1])).toBeLessThanOrEqual(1);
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
  // Each figure is labelled in the card.
  const label = await page
    .getByTestId("dsc-briefing-main")
    .locator('td[data-label="Net price"]')
    .first()
    .evaluate((el) => getComputedStyle(el, "::before").content);
  expect(label).toBe('"Net price"');
  // The reorder buttons keep their thumb size, and Make #1 still works.
  const btn = await page.locator(".dsc-order__btn").first().boundingBox();
  expect(btn!.width).toBeGreaterThanOrEqual(40);
  await page.getByRole("button", { name: /Make #1 for side-by-side comparison: Duke University/ }).click();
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
  // No scroll cue when nothing is hidden.
  await expect(page.locator(".dsc-briefing__fed .dsc-scrollcue")).toHaveCount(0);
  // The page column lines up with the site header.
  const edges = await page.evaluate(() => {
    const logo = document.querySelector("nav .cd-nav-row")!.getBoundingClientRect();
    const main = document.querySelector(".dsc-briefing")!.getBoundingClientRect();
    return { navLeft: logo.left, navRight: logo.right, left: main.left, right: main.right };
  });
  expect(Math.abs(edges.left - (edges.navLeft + 24))).toBeLessThanOrEqual(1);
  expect(Math.abs(edges.right - (edges.navRight - 24))).toBeLessThanOrEqual(1);
});

test("one column: no sidebar, results as wide as the page", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-controls, .dsc-layout")).toHaveCount(0);
  const m = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    return { studio: box(".dsc-studio"), wizard: box(".dsc-wizard-wrap"), results: box(".dsc-results") };
  });
  expect(m.results.width).toBeGreaterThan(m.studio.width * 0.95);
  expect(m.wizard.bottom).toBeLessThanOrEqual(m.results.top);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
});

test("the shortlist bar appears only with pins, and unpinning keeps focus", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  const pins = page.locator(".dsc-card .dsc-pin");
  await pins.nth(0).click();
  await pins.nth(1).click();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray__list .dsc-pill").first()).toBeFocused();
  await page.locator(".dsc-tray__list .dsc-pill").first().click();
  await expect(page.locator(".dsc-tray")).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Add a school you already have in mind" })).toBeFocused();
});

test("personal notes survive Back to Discovery and reopening the briefing", async ({ page }) => {
  await page.goto("/browse");
  await page.locator(".dsc-card .dsc-pin").first().click();
  await page.locator(".dsc-card .dsc-pin").nth(1).click();
  await page.getByRole("button", { name: /Compare & build AI briefing/ }).click();
  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await page.locator("textarea").fill("Prefers a small campus.");
  await page.getByRole("button", { name: /Back to Discovery/ }).click();
  await page.getByRole("button", { name: /Compare & build AI briefing/ }).click();
  await page.getByRole("button", { name: /Build custom AI prompt/ }).click();
  await expect(page.locator("textarea")).toHaveValue("Prefers a small campus.");
});

test("an empty result explains itself and Reset filters recovers", async ({ page }) => {
  await page.goto("/browse");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await openPro(page);
  await proDialog(page).locator("summary", { hasText: "Mission" }).click();
  await proDialog(page).getByLabel("HBCU").check();
  await proDialog(page).locator("summary", { hasText: "Setting & size" }).click();
  await proDialog(page).getByLabel("Rocky Mountains").check();
  await closePro(page);
  await expect(page.locator(".dsc-empty")).toBeVisible();
  await page.getByRole("button", { name: "Reset filters" }).click();
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-empty")).toHaveCount(0);
});

test("an empty ?schools= opens Discovery, not a stuck placeholder", async ({ page }) => {
  await page.goto("/browse?schools=");
  await expect(page.locator(".dsc-card").first()).toBeVisible();
  await expect(page.locator(".dsc-deeplink-msg")).toBeHidden();
});

test("Back (popstate) from a deep-link briefing loads Discovery before any idle load", async ({ page }) => {
  // Stub the idle load so only the popstate handler can request the data.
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
  await expect(page.locator(".dsc-card").first()).toBeVisible();
});
