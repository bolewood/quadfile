import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MCP_TOOLS } from "./tools";

const STDIO_SERVER = fileURLToPath(
  new URL("../../../../packages/mcp-server/bin/collegedata-mcp.js", import.meta.url),
);

type ToolDefinition = {
  name: string;
  description?: string;
  annotations?: Record<string, unknown>;
  inputSchema: { properties: Record<string, { description?: unknown }> };
};

// Agents choose a tool and fill its arguments from these fields, so every
// argument needs a description and every tool needs read-only annotations.
function toolListProblems(tools: readonly ToolDefinition[]): string[] {
  const problems: string[] = [];
  for (const tool of tools) {
    if (typeof tool.description !== "string" || !tool.description.trim()) {
      problems.push(`${tool.name}: no tool description`);
    }
    for (const [arg, schema] of Object.entries(tool.inputSchema.properties)) {
      if (typeof schema.description !== "string" || !schema.description.trim()) {
        problems.push(`${tool.name}.${arg}: no description`);
      }
    }
    const a = tool.annotations;
    if (!a) {
      problems.push(`${tool.name}: no annotations`);
      continue;
    }
    if (typeof a.title !== "string" || !a.title.trim()) problems.push(`${tool.name}: no annotations.title`);
    const expected = {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    };
    for (const [hint, value] of Object.entries(expected)) {
      if (a[hint] !== value) problems.push(`${tool.name}: annotations.${hint} should be ${value}`);
    }
  }
  return problems;
}

async function stdioToolList(): Promise<ToolDefinition[]> {
  const env = { ...process.env };
  delete env.QUADFILE_API_BASE;
  delete env.COLLEGEDATA_API_BASE;
  const proc = spawn(process.execPath, [STDIO_SERVER], { stdio: ["pipe", "pipe", "pipe"], env });
  proc.stdout.setEncoding("utf8");
  let stdout = "";
  proc.stdout.on("data", (chunk: string) => {
    stdout += chunk;
  });
  try {
    proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\n`);
    const start = Date.now();
    while (!stdout.includes("\n")) {
      if (Date.now() - start > 5000) throw new Error("stdio server sent no tools/list reply");
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return JSON.parse(stdout.slice(0, stdout.indexOf("\n"))).result.tools;
  } finally {
    proc.kill("SIGTERM");
    await Promise.race([once(proc, "exit"), new Promise((resolve) => setTimeout(resolve, 500))]);
  }
}

describe("MCP tool definitions", () => {
  it("describe every argument and annotate every tool (hosted list)", () => {
    expect(toolListProblems(MCP_TOOLS)).toEqual([]);
  });

  it("describe every argument and annotate every tool (stdio list)", async () => {
    expect(toolListProblems(await stdioToolList())).toEqual([]);
  });

  it("match between the hosted list and the stdio server", async () => {
    expect(await stdioToolList()).toEqual(JSON.parse(JSON.stringify(MCP_TOOLS)));
  });
});
