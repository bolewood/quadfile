// PRD 046 privacy: no route that takes a shortlist or a JSON-RPC body may
// write the caller's raw input into a log line or an error message. A source
// scan, so a new console.warn(`${schools}`) fails CI before it ships.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FILES = [
  "app/api/compare/route.ts",
  "app/api/shortlist/positioning-bands/route.ts",
  "app/api/mcp/route.ts",
  "lib/mcp/call-tool.ts",
  "lib/mcp/protocol.ts",
  "lib/shortlist/positioning-bands.ts",
];

/** Names that hold caller input in these files. */
const INPUT_NAMES = [
  "request",
  "url",
  "searchParams",
  "params",
  "rawArgs",
  "args",
  "body",
  "rawBody",
  "message",
  "schools",
  "schoolIds",
  "ids",
  "name",
  "toolName",
  "method",
  "fields",
  "categories",
  "rawCategories",
  "view",
  "parsed",
];

const src = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), "utf8");

/** Every console.* call and every `new Error`/`McpToolError`/`CompareRequestError` with its argument text. */
function sinks(source: string): string[] {
  const out: string[] = [];
  const re = /(console\.\w+|new\s+(?:\w*Error))\s*\(/g;
  for (let match = re.exec(source); match; match = re.exec(source)) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      if (source[i] === "(") depth += 1;
      if (source[i] === ")") depth -= 1;
      i += 1;
    }
    out.push(source.slice(match.index, i));
  }
  return out;
}

function interpolatesInput(sink: string): string | null {
  for (const expr of sink.matchAll(/\$\{([^}]*)\}/g)) {
    const root = expr[1].trim().split(/[.?[\s(]/)[0];
    if (INPUT_NAMES.includes(root)) return expr[1];
  }
  // String concatenation of an input name.
  for (const name of INPUT_NAMES) {
    if (new RegExp(`["'\`]\\s*\\+\\s*${name}\\b|\\b${name}\\b\\s*\\+\\s*["'\`]`).test(sink)) return name;
  }
  return null;
}

describe("no raw request input in logs or error messages", () => {
  for (const file of FILES) {
    it(`${file} never interpolates request input into console.* or an error message`, () => {
      const offenders = sinks(src(file))
        .map((sink) => [sink, interpolatesInput(sink)] as const)
        .filter(([, hit]) => hit != null)
        .map(([sink, hit]) => `${hit} in: ${sink.slice(0, 120)}`);
      expect(offenders).toEqual([]);
    });
  }

  it("catches the pattern it is meant to catch", () => {
    expect(interpolatesInput("console.warn(`bad ${schools.join(',')}`)")).toBe("schools.join(',')");
    expect(interpolatesInput("new McpToolError(`Unknown tool: ${name}`)")).toBe("name");
    expect(interpolatesInput('new Error("bad: " + body)')).toBe("body");
    expect(interpolatesInput("console.warn(`mcp failed: ${caught instanceof Error ? caught.name : 1}`)")).toBeNull();
  });
});
