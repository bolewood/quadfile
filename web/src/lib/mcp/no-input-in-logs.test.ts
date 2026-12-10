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

/** Index just past the string or template literal starting at `start` (handles escapes and nested ${}). */
function skipLiteral(source: string, start: number): number {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === quote) return i + 1;
    if (quote === "`" && ch === "$" && source[i + 1] === "{") {
      let depth = 1;
      i += 2;
      while (i < source.length && depth > 0) {
        if (source[i] === "`" || source[i] === '"' || source[i] === "'") {
          i = skipLiteral(source, i);
          continue;
        }
        if (source[i] === "{") depth += 1;
        if (source[i] === "}") depth -= 1;
        i += 1;
      }
      continue;
    }
    i += 1;
  }
  return i;
}

/**
 * Every console.* call and every `new Error`/`McpToolError`/`CompareRequestError`
 * with its full argument text. Parentheses inside string and template literals
 * do not count, so `console.warn("a)", input)` still captures `input`.
 */
function sinks(source: string): string[] {
  const out: string[] = [];
  const re = /(console\.\w+|new\s+(?:\w*Error))\s*\(/g;
  for (let match = re.exec(source); match; match = re.exec(source)) {
    let depth = 1;
    let i = re.lastIndex;
    while (i < source.length && depth > 0) {
      const ch = source[i];
      if (ch === '"' || ch === "'" || ch === "`") {
        i = skipLiteral(source, i);
        continue;
      }
      if (ch === "(") depth += 1;
      if (ch === ")") depth -= 1;
      i += 1;
    }
    out.push(source.slice(match.index, i));
  }
  return out;
}

/** The call's code with every string and template literal removed. */
function codeOnly(sink: string): string {
  let out = "";
  for (let i = 0; i < sink.length; ) {
    const ch = sink[i];
    if (ch === '"' || ch === "'" || ch === "`") {
      i = skipLiteral(sink, i);
      out += '""';
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

function interpolatesInput(sink: string): string | null {
  for (const expr of sink.matchAll(/\$\{([^}]*)\}/g)) {
    const root = expr[1].trim().split(/[.?[\s(]/)[0];
    if (INPUT_NAMES.includes(root)) return expr[1];
  }
  // An input passed as its own argument (console.warn("bad", schools)) or
  // concatenated ("bad: " + body): any bare use outside a literal, not a
  // property of something else (error.message is fine).
  const args = codeOnly(sink).replace(/^[^(]*\(/, "");
  for (const name of INPUT_NAMES) {
    if (new RegExp(`(^|[^.\\w$])${name}\\b`).test(args)) return name;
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
    expect(interpolatesInput('console.warn("bad request", schools)')).toBe("schools");
    expect(interpolatesInput("console.error('x', { body })")).toBe("body");
    expect(interpolatesInput('new McpToolError(error.message)')).toBeNull();
    expect(interpolatesInput('console.warn("the word schools in text")')).toBeNull();
  });

  it("captures the whole call when a literal holds a parenthesis", () => {
    const [sink] = sinks('console.warn("closing ) inside a string", schools); const after = 1;');
    expect(sink).toBe('console.warn("closing ) inside a string", schools)');
    expect(interpolatesInput(sink)).toBe("schools");
    const [template] = sinks("console.warn(`a ) ${'b)'} c`, args)");
    expect(interpolatesInput(template)).toBe("args");
  });
});
