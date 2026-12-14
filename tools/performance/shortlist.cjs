// Fresh profile, fixed public fixture. Never write traces, URLs or browser storage.
const { chromium } = require("playwright");
const keys = ["university-of-notre-dame", "brown", "yale"];
(async () => {
  const browser = await chromium.launch();
  const result = { ok: false, stage: "navigation", assets: 0 };
  try {
    const page = await browser.newPage({ serviceWorkers: "block" });
    await page.addInitScript(keys => localStorage.setItem("quadfile.shortlist.v1",
      JSON.stringify({ v: 1, keys, updatedAt: new Date().toISOString() })), keys);
    await page.route("**/*", route => {
      const req = route.request();
      const url = new URL(req.url());
      return req.method() === "GET" && url.origin === "https://www.quadfile.org" &&
        !url.pathname.endsWith("/script.js") && !req.headers()["next-router-prefetch"]
        ? route.continue() : route.abort();
    });
    const start = Date.now();
    page.on("domcontentloaded", () => { result.dom_ms = Date.now() - start; });
    page.on("requestfinished", req => {
      if (["stylesheet", "script", "font"].includes(req.resourceType())) {
        result.assets++;
        result.last_asset_ms = Date.now() - start;
      }
    });
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/browse/schools") {
        result.stage = "comparison";
        result.api_start_ms = Date.now() - start;
      }
    });
    page.on("response", res => {
      if (new URL(res.url()).pathname === "/api/browse/schools") {
        result.api_ms = Date.now() - start - result.api_start_ms;
        result.status = res.status();
      }
    });
    await page.goto("https://www.quadfile.org/browse?view=shortlist", {waitUntil:"commit", timeout:10000});
    result.html_ms = Date.now() - start;
    result.stage = "before_comparison";
    await page.waitForFunction(() => {
      const rows = [...document.querySelectorAll(".browser-results-region tbody tr")];
      return document.querySelector("button") && (document.body.innerText.includes("Couldn't load") ||
        ["Notre Dame", "Brown", "Yale"].every(name => rows.some(r => r.offsetHeight && r.innerText.includes(name))));
    }, null, {timeout:25000});
    result.ok = result.status === 200 && !(await page.locator("body").innerText()).includes("Couldn't load");
    if (result.ok) result.stage = "rendered";
  } finally {
    await browser.close();
    console.log(JSON.stringify(result));
  }
})().catch(() => { process.exitCode = 1; });
