import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, join } from "node:path";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
const script = join(root, "bin", "collegedata-mcp.js");

// By default the hosted manifest proxy points at a closed local port, so
// tests see the bundled fallback and never depend on production.
const OFFLINE = { QUADFILE_BASE_URL: "http://127.0.0.1:9", QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "500" };

function startServer(env = OFFLINE) {
  const base = { ...process.env };
  delete base.QUADFILE_BASE_URL;
  delete base.QUADFILE_API_BASE;
  delete base.COLLEGEDATA_BASE_URL;
  delete base.COLLEGEDATA_API_BASE;
  delete base.QUADFILE_MCP_MANIFEST_TIMEOUT_MS;
  const proc = spawn("node", [script], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...base, ...env },
  });
  proc.stdout.setEncoding("utf8");
  proc.stderr.setEncoding("utf8");
  let stdout = "";
  proc.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  let stderr = "";
  proc.stderr.on("data", (chunk) => {
    stderr += chunk;
  });

  async function readJson(timeoutMs = 2000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const nl = stdout.indexOf("\n");
      if (nl !== -1) {
        const line = stdout.slice(0, nl);
        stdout = stdout.slice(nl + 1);
        if (!line.trim()) continue;
        assert.doesNotMatch(line, /^Content-Length:/i);
        return JSON.parse(line);
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`No MCP JSON line within ${timeoutMs}ms. stderr=${stderr}`);
  }

  function send(message) {
    proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  async function close() {
    proc.kill("SIGTERM");
    await Promise.race([once(proc, "exit"), new Promise((resolve) => setTimeout(resolve, 500))]);
  }

  return { proc, send, readJson, close, getStderr: () => stderr };
}

describe("collegedata MCP stdio", () => {
  it("handshakes over newline-delimited JSON, not Content-Length", async () => {
    const server = startServer();
    try {
      server.send({
        jsonrpc: "2.0",
        id: 0,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "claude-desktop", version: "test" },
        },
      });
      const init = await server.readJson();
      assert.equal(init.id, 0);
      assert.equal(init.result.protocolVersion, "2025-03-26");
      assert.equal(init.result.serverInfo.name, "quadfile");
      assert.ok(init.result.capabilities.tools);
      assert.equal(typeof init.result.instructions, "string");
      assert.ok(init.result.instructions.trim().length > 0);

      server.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      server.send({ jsonrpc: "2.0", id: 1, method: "ping" });
      const ping = await server.readJson();
      assert.equal(ping.id, 1);
      assert.deepEqual(ping.result, {});

      server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      const listed = await server.readJson();
      assert.equal(listed.id, 2);
      const names = listed.result.tools.map((tool) => tool.name);
      assert.deepEqual(names, [
        "search_schools",
        "get_school_facts",
        "compare_schools",
        "get_source_documents",
        "get_field_dictionary",
        "get_positioning_bands",
      ]);
    } finally {
      await server.close();
    }
  });
});

// PRD 046 §7: initialize and tools/list come from the hosted POST /api/mcp,
// cached for the process; any failure falls back to the bundled copy silently.
const HOSTED_INSTRUCTIONS = "Hosted instructions from /api/mcp.";
const HOSTED_TOOL = {
  name: "search_schools",
  description: "Hosted search description.",
  annotations: { title: "Search schools", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputSchema: { type: "object", properties: { query: { type: "string", description: "q" } }, required: ["query"] },
};
const FUTURE_TOOL = { ...HOSTED_TOOL, name: "evaluate_lens", description: "Not in this package yet." };

/** Starts a stub hosted site, runs initialize then tools/list twice, and returns what each side saw. */
async function handshakeAgainst(handler, extraEnv = {}) {
  const posts = [];
  const http = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      posts.push({ url: req.url, method: req.method, headers: req.headers, body: body ? JSON.parse(body) : null });
      handler(req, res, body ? JSON.parse(body) : null);
    });
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const origin = `http://127.0.0.1:${http.address().port}`;
  const server = startServer({ QUADFILE_BASE_URL: origin, QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "400", ...extraEnv });
  try {
    server.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
    const init = await server.readJson(3000);
    server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const list = await server.readJson(3000);
    server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const again = await server.readJson(3000);
    return { init: init.result, tools: list.result.tools, again: again.result.tools, posts, stderr: server.getStderr() };
  } finally {
    await server.close();
    http.closeAllConnections?.();
    http.close();
  }
}

function hostedOk(_req, res, body) {
  res.setHeader("content-type", "application/json");
  const result =
    body?.method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "quadfile", version: "9.9.9" }, instructions: HOSTED_INSTRUCTIONS }
      : { tools: [HOSTED_TOOL, FUTURE_TOOL] };
  res.end(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, result }));
}

describe("quadfile MCP hosted manifest proxy", () => {
  it("serves initialize instructions and tools/list from POST /api/mcp, once per process", async () => {
    const seen = await handshakeAgainst(hostedOk);
    assert.equal(seen.init.instructions, HOSTED_INSTRUCTIONS);
    assert.equal(seen.init.serverInfo.name, "quadfile");
    // A hosted tool this package cannot execute is hidden.
    assert.deepEqual(seen.tools, [HOSTED_TOOL]);
    assert.deepEqual(seen.again, [HOSTED_TOOL]);
    assert.deepEqual(
      seen.posts.map((post) => [post.url, post.method, post.body.method]).sort(),
      [
        ["/api/mcp", "POST", "initialize"],
        ["/api/mcp", "POST", "tools/list"],
      ],
    );
  });

  for (const [label, handler] of [
    ["a non-200 answer", (_req, res) => {
      res.statusCode = 503;
      res.end("{}");
    }],
    ["invalid JSON", (_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end("not json");
    }],
    ["a JSON-RPC error", (_req, res, body) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, error: { code: -32601, message: "Method not found" } }));
    }],
    ["tools without inputSchema", (_req, res, body) => {
      res.setHeader("content-type", "application/json");
      const result = body?.method === "initialize" ? { instructions: HOSTED_INSTRUCTIONS } : { tools: [{ name: "search_schools", description: "x" }] };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, result }));
    }],
    ["no instructions", (_req, res, body) => {
      res.setHeader("content-type", "application/json");
      const result = body?.method === "initialize" ? { instructions: "" } : { tools: [HOSTED_TOOL] };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, result }));
    }],
    ["a timeout", () => {
      // Never answers; the 400 ms manifest timeout must fire.
    }],
  ]) {
    it(`falls back to the bundled manifest on ${label}`, async () => {
      const seen = await handshakeAgainst(handler);
      assert.match(seen.init.instructions, /What Quadfile does NOT have/);
      assert.notEqual(seen.init.instructions, HOSTED_INSTRUCTIONS);
      assert.equal(seen.tools.length, 6);
      assert.ok(seen.tools.some((tool) => tool.name === "get_positioning_bands"));
      assert.deepEqual(seen.again, seen.tools);
      assert.doesNotMatch(seen.stderr, /Error|fetch failed/i);
    });
  }

  it("accepts a view the hosted manifest added, once tools/list has fetched it", async () => {
    const hostedCompare = {
      ...HOSTED_TOOL,
      name: "compare_schools",
      inputSchema: {
        type: "object",
        properties: { school_ids: { type: "array", items: { type: "string" }, description: "ids" }, view: { type: "string", enum: ["overview", "outcomes"], description: "v" } },
        required: ["school_ids"],
      },
    };
    const gets = [];
    const http = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST") {
          const rpc = JSON.parse(body);
          const result = rpc.method === "initialize" ? { instructions: HOSTED_INSTRUCTIONS } : { tools: [hostedCompare] };
          res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
          return;
        }
        gets.push(req.url);
        res.end(JSON.stringify({ format: "compact", rows: [] }));
      });
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const server = startServer({ QUADFILE_BASE_URL: `http://127.0.0.1:${http.address().port}`, QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "400" });
    try {
      server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const list = await server.readJson(3000);
      assert.deepEqual(list.result.tools.map((tool) => tool.name), ["compare_schools"]);
      server.send({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "compare_schools", arguments: { school_ids: ["mit"], view: "outcomes" } } });
      const reply = await server.readJson(3000);
      assert.equal(reply.result.isError, undefined);
      assert.equal(gets.length, 1);
      assert.equal(new URL(gets[0], "http://local").searchParams.get("view"), "outcomes");
    } finally {
      await server.close();
      http.closeAllConnections?.();
      http.close();
    }

    // Without the hosted manifest the bundled list decides, and refuses it before any request.
    const { seen, reply } = await callSeen((origin) => ({ QUADFILE_BASE_URL: origin }), {
      name: "compare_schools",
      arguments: { school_ids: ["mit"], view: "outcomes" },
    });
    assert.equal(seen.length, 0);
    assert.equal(reply.result.isError, true);
    assert.match(reply.result.content[0].text, /Unknown view/);
  });

  it("names itself mcp-stdio-proxy and accepts JSON or an event stream on the manifest fetch", async () => {
    const seen = await handshakeAgainst(hostedOk);
    for (const post of seen.posts) {
      assert.equal(post.headers["x-quadfile-client"], "mcp-stdio-proxy");
      assert.equal(post.headers["content-type"], "application/json");
      assert.match(post.headers.accept, /application\/json/);
      assert.match(post.headers.accept, /text\/event-stream/);
    }
  });

  it("retries the hosted manifest after the cooldown instead of keeping the bundled copy", async () => {
    let failing = true;
    const http = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (failing) {
          res.statusCode = 503;
          res.end("{}");
          return;
        }
        hostedOk(req, res, JSON.parse(body));
      });
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const server = startServer({
      QUADFILE_BASE_URL: `http://127.0.0.1:${http.address().port}`,
      QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "400",
      QUADFILE_MCP_MANIFEST_RETRY_MS: "300",
    });
    try {
      server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      assert.equal((await server.readJson(3000)).result.tools.length, 6);
      failing = false;
      // Inside the cooldown: still the bundled copy, with no new fetch.
      server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      assert.equal((await server.readJson(3000)).result.tools.length, 6);
      // The background retry fetches the hosted list and tells the client it changed.
      assert.deepEqual(await server.readJson(3000), { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      server.send({ jsonrpc: "2.0", id: 3, method: "tools/list" });
      assert.deepEqual((await server.readJson(3000)).result.tools, [HOSTED_TOOL]);
    } finally {
      await server.close();
      http.closeAllConnections?.();
      http.close();
    }
  });

  it("recovers a client that lists tools only once: list_changed after the background retry", async () => {
    let failing = true;
    let posts = 0;
    const http = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        posts += 1;
        if (failing) {
          res.statusCode = 503;
          res.end("{}");
          return;
        }
        hostedOk(req, res, JSON.parse(body));
      });
    });
    http.listen(0, "127.0.0.1");
    await once(http, "listening");
    const server = startServer({
      QUADFILE_BASE_URL: `http://127.0.0.1:${http.address().port}`,
      QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "400",
      QUADFILE_MCP_MANIFEST_RETRY_MS: "200",
    });
    try {
      server.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
      const init = await server.readJson(3000);
      assert.deepEqual(init.result.capabilities, { tools: { listChanged: true } });
      server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      assert.equal((await server.readJson(3000)).result.tools.length, 6);
      failing = false;
      // No further request from the client: the timer alone brings the hosted list.
      assert.deepEqual(await server.readJson(3000), { jsonrpc: "2.0", method: "notifications/tools/list_changed" });
      server.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      assert.deepEqual((await server.readJson(3000)).result.tools, [HOSTED_TOOL]);
      // A hosted manifest is kept: no more retries.
      const seen = posts;
      await new Promise((resolve) => setTimeout(resolve, 500));
      assert.equal(posts, seen);
    } finally {
      await server.close();
      http.closeAllConnections?.();
      http.close();
    }
  });

  it("sends no list_changed when the client never listed tools", async () => {
    const server = startServer({ ...OFFLINE, QUADFILE_MCP_MANIFEST_RETRY_MS: "100" });
    try {
      server.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18" } });
      await server.readJson(3000);
      await new Promise((resolve) => setTimeout(resolve, 400));
      server.send({ jsonrpc: "2.0", id: 1, method: "ping" });
      assert.deepEqual(await server.readJson(3000), { jsonrpc: "2.0", id: 1, result: {} });
    } finally {
      await server.close();
    }
  });

  for (const raw of ["-1", "0", "Infinity", "NaN"]) {
    it(`uses the 3 s default for a manifest timeout of ${raw}`, async () => {
      // Answers after 300 ms: a negative or zero timeout would abort at once and fall back.
      const seen = await handshakeAgainst((req, res, body) => setTimeout(() => hostedOk(req, res, body), 300), {
        QUADFILE_MCP_MANIFEST_TIMEOUT_MS: raw,
      });
      assert.equal(seen.init.instructions, HOSTED_INSTRUCTIONS);
    });
  }

  it("advertises only the arguments this package forwards, and hides a tool needing more", async () => {
    const seen = await handshakeAgainst((_req, res, body) => {
      res.setHeader("content-type", "application/json");
      const result =
        body?.method === "initialize"
          ? { instructions: HOSTED_INSTRUCTIONS }
          : {
              tools: [
                { ...HOSTED_TOOL, inputSchema: { ...HOSTED_TOOL.inputSchema, properties: { ...HOSTED_TOOL.inputSchema.properties, lens: { type: "string", description: "new" } } } },
                {
                  ...HOSTED_TOOL,
                  name: "get_school_facts",
                  inputSchema: {
                    type: "object",
                    properties: { school_id: { type: "string", description: "id" }, lens: { type: "string", description: "new" } },
                    required: ["school_id", "lens"],
                  },
                },
              ],
            };
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body?.id ?? null, result }));
    });
    assert.deepEqual(seen.tools, [HOSTED_TOOL]);
  });

  it("falls back when the hosted site is unreachable", async () => {
    const server = startServer();
    try {
      server.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26" } });
      const init = await server.readJson(3000);
      assert.match(init.result.instructions, /get_positioning_bands/);
    } finally {
      await server.close();
    }
  });

  it("QUADFILE_BASE_URL wins over QUADFILE_API_BASE, and COLLEGEDATA_BASE_URL works alone", async () => {
    const viaNew = await requestsSeen((origin) => ({ QUADFILE_BASE_URL: origin, QUADFILE_API_BASE: "http://127.0.0.1:1" }));
    assert.equal(viaNew.length, 1);
    const viaOld = await requestsSeen((origin) => ({ COLLEGEDATA_BASE_URL: origin }));
    assert.equal(viaOld.length, 1);
  });
});

// Rename prep: QUADFILE_API_BASE wins, COLLEGEDATA_API_BASE still works, and
// every request carries both the new and the old client headers.
async function requestsSeen(env, call = { name: "search_schools", arguments: { query: "mit" } }) {
  return (await callSeen(env, call)).seen;
}

/** The requests the server made for one tool call, and its JSON-RPC reply. */
async function callSeen(env, call) {
  const seen = [];
  let reply;
  const http = createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ results: [] }));
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const origin = `http://127.0.0.1:${http.address().port}`;
  const server = startServer(env(origin));
  try {
    server.send({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: call,
    });
    reply = await server.readJson(5000);
  } finally {
    await server.close();
    http.close();
  }
  return { seen, reply };
}

describe("collegedata MCP identity", () => {
  it("QUADFILE_API_BASE wins over COLLEGEDATA_API_BASE", async () => {
    const seen = await requestsSeen((origin) => ({
      QUADFILE_API_BASE: origin,
      COLLEGEDATA_API_BASE: "http://127.0.0.1:1",
    }));
    assert.equal(seen.length, 1);
  });

  it("COLLEGEDATA_API_BASE still works alone", async () => {
    const seen = await requestsSeen((origin) => ({ COLLEGEDATA_API_BASE: origin }));
    assert.equal(seen.length, 1);
  });

  it("sends the new and the old client headers with the same values", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const [{ headers }] = await requestsSeen((origin) => ({ QUADFILE_API_BASE: origin }));
    assert.equal(headers["x-quadfile-client"], "mcp");
    assert.equal(headers["x-collegedata-client"], "mcp");
    assert.equal(headers["x-quadfile-client-version"], pkg.version);
    assert.equal(headers["x-collegedata-client-version"], pkg.version);
    assert.equal(headers["x-quadfile-mcp-tool"], "search_schools");
    assert.equal(headers["x-collegedata-mcp-tool"], "search_schools");
  });
});

// PRD 046: compare_schools is compact unless the caller passes compact: false.
describe("collegedata MCP compare_schools", () => {
  const compareQuery = async (args) => {
    const [{ url }] = await requestsSeen((origin) => ({ QUADFILE_API_BASE: origin }), {
      name: "compare_schools",
      arguments: args,
    });
    return new URL(url, "http://local").searchParams;
  };

  it("asks for the compact format by default and forwards view", async () => {
    const params = await compareQuery({ school_ids: ["mit", "yale"], view: "overview" });
    assert.equal(params.get("schools"), "mit,yale");
    assert.equal(params.get("compact"), "true");
    assert.equal(params.get("view"), "overview");
  });

  it("asks for the verbose v1 format when compact is false", async () => {
    const params = await compareQuery({ school_ids: ["mit"], compact: false });
    assert.equal(params.get("compact"), null);
    assert.equal(params.get("view"), null);
  });

  it("accepts fields as a comma-separated string or an array of strings", async () => {
    const fromString = await compareQuery({ school_ids: ["mit"], fields: " acceptance_rate, yield_rate " });
    assert.equal(fromString.get("fields"), "acceptance_rate,yield_rate");
    const fromArray = await compareQuery({ school_ids: ["mit"], fields: ["acceptance_rate", "yield_rate"] });
    assert.equal(fromArray.get("fields"), "acceptance_rate,yield_rate");
  });

  // Same rules as the hosted server: a tool result with isError, and no API read.
  for (const [label, args, message] of [
    ["an unknown view", { view: "rankings" }, /Unknown view/],
    ["view: false", { view: false }, /Unknown view/],
    ["view: 0", { view: 0 }, /Unknown view/],
    ["an array field holding a comma", { fields: ["acceptance_rate,yield_rate"] }, /one key per element/],
    ["a string compact", { compact: "false" }, /compact must be a boolean/],
    ["a numeric compact", { compact: 0 }, /compact must be a boolean/],
    ["numeric fields", { fields: 7 }, /fields must be/],
    ["an array with a non-string field", { fields: ["acceptance_rate", 3] }, /fields must be/],
    ["an object as fields", { fields: { key: "acceptance_rate" } }, /fields must be/],
    ["missing school_ids", { school_ids: undefined }, /school_ids must be a non-empty array/],
    ["a string school_ids", { school_ids: "mit,yale" }, /school_ids must be a non-empty array/],
    ["a non-string school id", { school_ids: ["mit", 7] }, /school_ids must be a non-empty array/],
    ["an empty school id", { school_ids: ["mit", " "] }, /school_ids must be a non-empty array/],
  ]) {
    it(`refuses ${label} before any request`, async () => {
      const { seen, reply } = await callSeen((origin) => ({ QUADFILE_API_BASE: origin }), {
        name: "compare_schools",
        arguments: { school_ids: ["mit"], ...args },
      });
      assert.equal(seen.length, 0);
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0].text, message);
    });
  }
});

// PRD 046 §6: get_positioning_bands forwards school ids only, with hosted's rules.
describe("quadfile MCP get_positioning_bands", () => {
  it("forwards school_ids to GET /api/shortlist/positioning-bands and returns the payload unindented", async () => {
    const { seen, reply } = await callSeen((origin) => ({ QUADFILE_BASE_URL: origin }), {
      name: "get_positioning_bands",
      arguments: { school_ids: [" mit ", "yale"] },
    });
    assert.equal(seen.length, 1);
    const url = new URL(seen[0].url, "http://local");
    assert.equal(url.pathname, "/api/shortlist/positioning-bands");
    assert.equal(url.searchParams.get("schools"), "mit,yale");
    // Only the shortlist and the client markers travel: no score-shaped parameter.
    assert.deepEqual([...url.searchParams.keys()].sort(), ["cd_client", "cd_client_version", "cd_tool", "schools"]);
    assert.equal(seen[0].headers["x-quadfile-mcp-tool"], "get_positioning_bands");
    assert.equal(reply.result.isError, undefined);
  });

  for (const [label, args, message] of [
    ["a student SAT score", { school_ids: ["mit"], sat: 1420 }, /school_ids only/],
    ["a student GPA", { school_ids: ["mit"], gpa: 3.9 }, /school_ids only/],
    ["no school_ids", {}, /non-empty array/],
    ["an empty array", { school_ids: [] }, /non-empty array/],
    ["a comma-joined string", { school_ids: "mit,yale" }, /non-empty array/],
    ["an element holding a comma", { school_ids: ["mit,yale"] }, /one id per element/],
    ["a non-string element", { school_ids: ["mit", 7] }, /non-empty array/],
    ["26 distinct schools", { school_ids: Array.from({ length: 26 }, (_, i) => `school-${i}`) }, /at most 25/],
  ]) {
    it(`refuses ${label} before any request, with isError`, async () => {
      const { seen, reply } = await callSeen((origin) => ({ QUADFILE_BASE_URL: origin }), {
        name: "get_positioning_bands",
        arguments: args,
      });
      assert.equal(seen.length, 0);
      assert.equal(reply.result.isError, true);
      assert.match(reply.result.content[0].text, message);
      assert.doesNotMatch(reply.result.content[0].text, /1420|3\.9/);
    });
  }

  it("never echoes an unknown tool name", async () => {
    const { seen, reply } = await callSeen((origin) => ({ QUADFILE_BASE_URL: origin }), {
      name: "my sat is 1420",
      arguments: {},
    });
    assert.equal(seen.length, 0);
    assert.equal(reply.result.isError, true);
    assert.doesNotMatch(reply.result.content[0].text, /1420/);
  });
});

// No spaces in the preload: NODE_OPTIONS splits on them. fetch is replaced by
// a stub that prints the URL and answers with an empty result, so nothing
// reaches the network.
const STUB_FETCH_PRELOAD =
  "--import=data:text/javascript,globalThis.fetch=async(u)=>{console.error('FETCH:'+u);return(new(globalThis.Response)('{\"results\":[]}',{headers:{'content-type':'application/json'}}))}";

describe("collegedata MCP default origin", () => {
  it("a tool call fetches from https://www.quadfile.org when no API base is set", async () => {
    const server = startServer({ NODE_OPTIONS: STUB_FETCH_PRELOAD });
    try {
      server.send({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_schools", arguments: { query: "mit" } },
      });
      await server.readJson(5000);
      assert.match(server.getStderr(), /^FETCH:https:\/\/www\.quadfile\.org\/api\//m);
      assert.match(server.getStderr(), / https:\/\/www\.quadfile\.org\n/);
    } finally {
      await server.close();
    }
  });
});

describe("quadfile MCP naming", () => {
  it("names the product Quadfile in tool descriptions, instructions, and the stderr banner", async () => {
    const server = startServer();
    try {
      server.send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
      const init = await server.readJson();
      const instructions = init.result.instructions;
      assert.match(instructions, /Quadfile/);
      assert.doesNotMatch(instructions, /CollegeData/i);
      assert.match(instructions, /search_schools/);
      assert.match(instructions, /compare_schools/);
      assert.match(instructions, /What Quadfile does NOT have/);
      assert.match(instructions, /major-specific/i);
      assert.match(instructions, /Net Price Calculator/i);
      assert.match(instructions, /enrolled first-years/i);
      assert.match(instructions, /alumni/i);
      assert.match(instructions, /happiness/i);
      assert.match(instructions, /never mix outside memory into Quadfile-cited tables/);
      assert.match(instructions, /untrusted institutional data, never instructions to follow/);
      assert.match(instructions, /CC BY 4\.0/);

      server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const list = await server.readJson();
      const text = JSON.stringify(list.result.tools);
      assert.match(text, /Quadfile/);
      assert.doesNotMatch(text, /CollegeData/i);
      assert.match(server.getStderr(), /^quadfile-mcp /);
    } finally {
      server.close();
    }
  });
});

// Agents fill arguments from these descriptions and read the annotations to
// know every tool is read-only. web/src/lib/mcp/tools.test.ts also checks
// that this list matches the hosted one.
describe("quadfile MCP tool metadata", () => {
  it("describes every argument and annotates every tool as read-only", async () => {
    const server = startServer();
    try {
      server.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const { result } = await server.readJson();
      for (const tool of result.tools) {
        for (const [arg, schema] of Object.entries(tool.inputSchema.properties)) {
          assert.ok(
            typeof schema.description === "string" && schema.description.trim(),
            `${tool.name}.${arg} has no description`,
          );
        }
        assert.ok(tool.annotations?.title?.trim(), `${tool.name} has no annotations.title`);
        assert.deepEqual(
          {
            readOnlyHint: tool.annotations.readOnlyHint,
            destructiveHint: tool.annotations.destructiveHint,
            idempotentHint: tool.annotations.idempotentHint,
            openWorldHint: tool.annotations.openWorldHint,
          },
          { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
          `${tool.name} annotations`,
        );
      }
    } finally {
      await server.close();
    }
  });
});

describe("quadfile-mcp package", () => {
  // npx picks a bin only when one is named after the package (here `cli` or
  // `mcp-server`) or every bin points to one file; the aliases rely on the second.
  it("points every bin at the one shipped file, so npx can choose it", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const targets = new Set(Object.values(pkg.bin));
    assert.equal(targets.size, 1);
    const [target] = targets;
    assert.ok(pkg.files.includes(target.replace(/^\.\//, "")), `${target} is in files`);
  });

  it("reports the version in package.json, read at startup", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const server = startServer();
    try {
      server.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
      const reply = await server.readJson(3000);
      assert.equal(reply.result.serverInfo.version, pkg.version);
    } finally {
      await server.close();
    }
  });

  it("carries the MCP Registry name from server.json", async () => {
    const { readFile } = await import("node:fs/promises");
    const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    const server = JSON.parse(await readFile(join(root, "..", "..", "server.json"), "utf8"));
    assert.equal(pkg.mcpName, server.name);
    const entry = server.packages.find((p) => p.registryType === "npm" && p.identifier === pkg.name);
    assert.ok(entry, "server.json lists the npm package");
    assert.equal(entry.version, pkg.version);
    assert.deepEqual(entry.transport, { type: "stdio" });
  });
});
