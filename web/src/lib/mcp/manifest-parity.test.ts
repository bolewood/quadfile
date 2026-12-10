// PRD 046 §7: one manifest, five surfaces. Fails when hosted tools/list or
// initialize, /openapi.json, /llms.txt or the stdio server's bundled fallback
// drifts from lib/mcp/manifest.ts.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

// /openapi.json imports the data layer; nothing here reads a database.
vi.mock("../supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("../supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));

import {
  API_ENDPOINTS,
  COMPARE_CATEGORIES,
  COMPARE_VIEWS,
  FACT_CATEGORIES,
  MCP_INSTRUCTIONS,
  MCP_SERVER_VERSION,
  MCP_TOOLS,
  MCP_TOOL_NAMES,
  MCP_TOOL_ROUTES,
  NOT_PROVIDED,
} from "./manifest";
import { handleMcpMessage } from "./protocol";
import { COMPARE_VIEWS as VIEW_COLUMNS, COMPARE_VIEW_NAMES } from "../compare/request";
import { LLMS_TXT } from "../llms-txt";

const STDIO_SERVER = fileURLToPath(new URL("../../../../packages/mcp-server/bin/collegedata-mcp.js", import.meta.url));

/** The stdio server with its hosted proxy pointed at a closed port: what users get offline. */
async function stdioFallback(): Promise<{ instructions: string; tools: unknown[] }> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    QUADFILE_BASE_URL: "http://127.0.0.1:9",
    QUADFILE_MCP_MANIFEST_TIMEOUT_MS: "500",
  };
  delete env.QUADFILE_API_BASE;
  delete env.COLLEGEDATA_BASE_URL;
  delete env.COLLEGEDATA_API_BASE;
  const proc = spawn(process.execPath, [STDIO_SERVER], { stdio: ["pipe", "pipe", "pipe"], env });
  proc.stdout.setEncoding("utf8");
  let stdout = "";
  proc.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  try {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })}\n`);
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    const start = Date.now();
    while (stdout.split("\n").filter(Boolean).length < 2) {
      if (Date.now() - start > 5000) throw new Error("stdio server sent no replies");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const [init, list] = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
    return { instructions: init.result.instructions, tools: list.result.tools };
  } finally {
    proc.kill("SIGTERM");
    await Promise.race([once(proc, "exit"), new Promise((resolve) => setTimeout(resolve, 500))]);
  }
}

async function openapi() {
  const { GET } = await import("../../app/openapi.json/route");
  return (await GET()).json();
}

describe("MCP manifest parity", () => {
  it("lists six tools, keeps the five live names, and maps each to a backing route", () => {
    expect(MCP_TOOL_NAMES).toEqual([
      "search_schools",
      "get_school_facts",
      "compare_schools",
      "get_source_documents",
      "get_field_dictionary",
      "get_positioning_bands",
    ]);
    expect(Object.keys(MCP_TOOL_ROUTES).sort()).toEqual([...MCP_TOOL_NAMES].sort());
  });

  it("derives compare views from the request presets, in order", () => {
    expect(COMPARE_VIEWS.map((view) => view.name)).toEqual([...COMPARE_VIEW_NAMES]);
    for (const view of COMPARE_VIEWS) expect(view.columns).toEqual(VIEW_COLUMNS[view.name]);
    const compare = MCP_TOOLS.find((tool) => tool.name === "compare_schools")!;
    expect(compare.inputSchema.properties.view.enum).toEqual([...COMPARE_VIEW_NAMES]);
    for (const view of COMPARE_VIEWS) expect(compare.inputSchema.properties.view.description).toContain(view.description);
  });

  it("serves the manifest from hosted tools/list and initialize", async () => {
    const listed = await handleMcpMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const init = await handleMcpMessage({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    if (listed.kind !== "response" || init.kind !== "response") throw new Error("no response");
    expect(listed.body.result).toEqual({ tools: MCP_TOOLS });
    expect(init.body.result).toMatchObject({
      instructions: MCP_INSTRUCTIONS,
      serverInfo: { version: MCP_SERVER_VERSION },
    });
  });

  it("keeps the stdio bundled fallback identical to the manifest", async () => {
    const fallback = await stdioFallback();
    expect(fallback.instructions).toBe(MCP_INSTRUCTIONS);
    expect(fallback.tools).toEqual(JSON.parse(JSON.stringify(MCP_TOOLS)));
  });

  it("generates /openapi.json views, categories, tool names and paths from the manifest", async () => {
    const spec = await openapi();
    expect(spec.openapi).toBe("3.1.0");
    for (const endpoint of API_ENDPOINTS) expect(Object.keys(spec.paths)).toContain(endpoint.path);
    for (const route of Object.values(MCP_TOOL_ROUTES)) {
      const [method, path] = route.split(" ");
      expect(spec.paths[path]?.[method.toLowerCase()], route).toBeDefined();
    }
    const compareParams = spec.paths["/api/compare"].get.parameters as Array<Record<string, any>>;
    const view = compareParams.find((param) => param.name === "view")!;
    expect(view.schema.enum).toEqual([...COMPARE_VIEW_NAMES]);
    for (const preset of COMPARE_VIEWS) expect(view.description).toContain(preset.description);
    expect(compareParams.find((param) => param.name === "categories")!.description).toContain(COMPARE_CATEGORIES);
    const factsParams = spec.paths["/api/schools/{school_id}/facts"].get.parameters as Array<Record<string, any>>;
    expect(factsParams.find((param) => param.name === "categories")!.schema.description).toContain(FACT_CATEGORIES);
    expect(spec.paths["/api/mcp"].post.description).toContain(MCP_TOOL_NAMES.join(", "));
    const bands = spec.paths["/api/shortlist/positioning-bands"].get;
    expect(bands.parameters.map((param: { name: string }) => param.name)).toEqual(["X-Quadfile-Client", "schools"]);
  });

  it("keeps OpenAPI 3.1 nullable types as type arrays, never the 3.0 nullable keyword", async () => {
    const text = JSON.stringify(await openapi());
    expect(text).not.toContain('"nullable"');
  });

  it("generates /llms.txt tools, views, endpoints and boundaries from the manifest", () => {
    for (const tool of MCP_TOOLS) {
      expect(LLMS_TXT).toContain(`\`${tool.name}\``);
      expect(LLMS_TXT).toContain(MCP_TOOL_ROUTES[tool.name]);
    }
    for (const view of COMPARE_VIEWS) expect(LLMS_TXT).toContain(`- \`${view.name}\`: ${view.description}`);
    for (const endpoint of API_ENDPOINTS) expect(LLMS_TXT).toContain(`- [${endpoint.title}](${endpoint.url}): ${endpoint.description}`);
    for (const item of NOT_PROVIDED) {
      expect(LLMS_TXT).toContain(`- ${item.llms}`);
      expect(MCP_INSTRUCTIONS).toContain(item.mcp);
    }
    expect(LLMS_TXT).toContain("get_positioning_bands");
  });
});
