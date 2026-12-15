// Preload in a dedicated local Next process and run as a separate CLI.
// Only endpoint names, timing-independent content hashes and counts leave memory.
const fs = require("node:fs");
const { createHash } = require("node:crypto");
const log = process.env.QUADFILE_COST_LOG;
if (!log) throw new Error("Set QUADFILE_COST_LOG to a private local filename");

if (require.main !== module) {
  require("node:diagnostics_channel").channel("undici:request:create").subscribe(({ request }) => {
    const endpoint = /^\/rest\/v1\/([a-z0-9_]+)(?:[/?]|$)/.exec(request.path);
    if (endpoint) fs.appendFileSync(log, endpoint[1] + "\n", { mode: 0o600 });
  });
} else {
  const urls = [
    "/", "/browse", "/match", "/schools/yale/acceptance-rate", "/schools/yale",
    "/schools/brown/2025-26", "/schools/duke",
    "/api/browse/schools?schools=brown%2Cuniversity-of-notre-dame%2Cyale",
    "/schools/harvard/gpa", "/schools/harvard/acceptance-rate",
  ];
  const entries = () => fs.readFileSync(log, "utf8").split("\n").filter(Boolean);
  (async () => {
    fs.appendFileSync(log, "", { mode: 0o600 });
    const port = Number(process.argv[2]);
    for (const path of urls) {
      for (const pass of ["first", "repeat"]) {
        const start = entries().length;
        const res = await fetch(`http://127.0.0.1:${port}${path}`, {
          redirect: "error", signal: AbortSignal.timeout(90000),
        });
        if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
        const body = await res.text();
        const content = body.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
          .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        if (!content || body.includes("NEXT_HTTP_ERROR_FALLBACK;404")) throw new Error(path);
        await new Promise(resolve => setTimeout(resolve, 400));
        const calls = entries().slice(start);
        const tables = {};
        for (const table of calls) tables[table] = (tables[table] || 0) + 1;
        console.log(JSON.stringify({ path, pass, calls: calls.length, tables,
          textHash: createHash("sha256").update(content).digest("hex") }));
        if (calls.length > 300) throw new Error("Unexpected request volume");
      }
    }
  })().catch(err => { console.error(err.message); process.exitCode = 1; });
}
