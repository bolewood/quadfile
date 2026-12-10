// Tool definitions live in ./manifest.ts, the one source for hosted MCP,
// OpenAPI and llms.txt. The stdio server in packages/mcp-server/bin proxies
// tools/list and initialize to /api/mcp and bundles a copy only as an offline
// fallback; tools.test.ts and manifest-parity.test.ts compare the two.
export {
  COMPARE_CATEGORIES,
  COMPARE_VIEWS,
  FACT_CATEGORIES,
  MCP_INSTRUCTIONS,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_NAMES,
  MCP_TOOLS,
  type McpToolName,
} from "./manifest";

export const SUPPORTED_PROTOCOL_VERSIONS = [
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
  "2026-07-28",
] as const;

export const DEFAULT_PROTOCOL_VERSION = "2025-03-26";

export function negotiateProtocolVersion(requested: unknown): string {
  if (typeof requested === "string" && (SUPPORTED_PROTOCOL_VERSIONS as readonly string[]).includes(requested)) {
    return requested;
  }
  return DEFAULT_PROTOCOL_VERSION;
}
