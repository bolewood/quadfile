import { after, NextResponse } from "next/server";
import { recordApiUsageEvent } from "@/lib/api-usage";
import { COMPARE_VIEW_NAMES } from "@/lib/compare/request";
import { handleMcpMessage, isNotification, type JsonRpcMessage } from "@/lib/mcp/protocol";
import { clientIp, rateLimitToolCall } from "@/lib/mcp/rate-limit";
import {
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  MCP_TOOL_NAMES,
} from "@/lib/mcp/tools";
import { SITE_ORIGIN } from "@/lib/site";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MAX_BODY_BYTES = 16 * 1024;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, MCP-Protocol-Version, Mcp-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-ID, Authorization",
  "Access-Control-Expose-Headers": "MCP-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(body: unknown, init?: ResponseInit): Response {
  return withCors(NextResponse.json(body, init));
}

export async function OPTIONS() {
  return withCors(
    new Response(null, {
      status: 204,
      headers: { Allow: "GET, POST, OPTIONS" },
    }),
  );
}

export async function GET(request: Request) {
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("text/event-stream") && !accept.includes("application/json")) {
    return withCors(
      new Response(JSON.stringify({ error: "sse_not_supported", message: "POST JSON-RPC to this URL." }), {
        status: 405,
        headers: {
          Allow: "GET, POST, OPTIONS",
          "Content-Type": "application/json",
        },
      }),
    );
  }
  return json({
    name: MCP_SERVER_NAME,
    version: MCP_SERVER_VERSION,
    transport: "streamable-http",
    auth: "none",
    endpoint: `${SITE_ORIGIN}/api/mcp`,
    tools: MCP_TOOL_NAMES,
    docs: `${SITE_ORIGIN}/api`,
  });
}

export async function DELETE() {
  return withCors(
    new Response(null, {
      status: 405,
      headers: { Allow: "GET, POST, OPTIONS" },
    }),
  );
}

const LOGGED_METHODS = new Set([
  "initialize",
  "notifications/initialized",
  "server/discover",
  "ping",
  "tools/list",
  "tools/call",
  "resources/list",
  "prompts/list",
]);

const COMPARE_VIEWS: ReadonlySet<string> = new Set(COMPARE_VIEW_NAMES);

/**
 * Caller text never reaches the usage table: a known tool or method name,
 * else a fixed marker. compare_schools adds an allowlisted view
 * (compare_schools:admissions), so view use is measurable without a column.
 */
function loggedTool(method: string, toolName: string | null, args: unknown): string {
  if (method === "tools/call") {
    if (!toolName || !(MCP_TOOL_NAMES as readonly string[]).includes(toolName)) return "unknown_tool";
    if (toolName === "compare_schools") {
      const view = args && typeof args === "object" ? (args as { view?: unknown }).view : undefined;
      if (typeof view === "string" && COMPARE_VIEWS.has(view)) return `compare_schools:${view}`;
    }
    return toolName;
  }
  return LOGGED_METHODS.has(method) ? method : "other_method";
}

/** The stdio package's manifest fetches identify themselves; any other header value counts as hosted. */
const STDIO_PROXY_CLIENT = "mcp-stdio-proxy";

function loggedClientName(request: Request): "mcp-http" | typeof STDIO_PROXY_CLIENT {
  const header = request.headers.get("x-quadfile-client");
  return header?.trim().toLowerCase() === STDIO_PROXY_CLIENT ? STDIO_PROXY_CLIENT : "mcp-http";
}

/**
 * Keeps the usage write alive past the response on serverless (Next after()).
 * Outside a request scope (unit tests, scripts) after() throws, so the write
 * runs at once instead.
 */
function runAfterResponse(task: () => Promise<void>): void {
  const guarded = () => task().catch(() => {});
  try {
    after(guarded);
  } catch {
    void guarded();
  }
}

/** Shortlist tools log how many schools were asked for (capped like the tools), never which. */
const SHORTLIST_TOOLS = new Set(["compare_schools", "get_positioning_bands"]);

function loggedSchoolCount(toolName: string | null, args: unknown): number | null {
  if (!toolName || !SHORTLIST_TOOLS.has(toolName)) return null;
  const ids = args && typeof args === "object" ? (args as { school_ids?: unknown }).school_ids : undefined;
  return Array.isArray(ids) ? Math.min(ids.length, 25) : null;
}

async function recordMcpUsage(
  request: Request,
  method: string,
  toolName: string | null,
  args: unknown,
  schoolCount: number | null,
) {
  const country = request.headers.get("x-vercel-ip-country");
  await recordApiUsageEvent({
    request_source: "friendly_api",
    route_path: "/api/mcp",
    route_kind: "mcp",
    http_method: "POST",
    client_family: "mcp",
    client_name: loggedClientName(request),
    client_version: MCP_SERVER_VERSION,
    client_tool: loggedTool(method, toolName, args),
    user_agent_family: "ai_agent",
    referer_host: null,
    country: country && country.trim() ? country.trim().slice(0, 8) : null,
    school_id: null,
    school_count: schoolCount,
  });
}

function payloadTooLarge(): Response {
  return json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: `Payload Too Large. Maximum request body size is ${MAX_BODY_BYTES} bytes.`,
      },
    },
    { status: 413 },
  );
}

type BodyReadResult =
  | { ok: true; text: string }
  | { ok: false; kind: "too_large" | "read_error" };

async function readBodyWithByteLimit(
  request: Request,
  maxBytes: number,
): Promise<BodyReadResult> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const trimmed = contentLength.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      return { ok: false, kind: "too_large" };
    }
  }

  if (!request.body) {
    return { ok: true, text: "" };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, kind: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, kind: "read_error" };
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, text: new TextDecoder().decode(combined) };
}

export async function POST(request: Request) {
  const rawBody = await readBodyWithByteLimit(request, MAX_BODY_BYTES);
  if (!rawBody.ok) {
    if (rawBody.kind === "too_large") {
      return payloadTooLarge();
    }
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 },
    );
  }

  let message: JsonRpcMessage;
  try {
    message = JSON.parse(rawBody.text) as JsonRpcMessage;
  } catch {
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
      { status: 400 },
    );
  }

  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return json(
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } },
      { status: 400 },
    );
  }

  if (isNotification(message)) {
    return withCors(new Response(null, { status: 202 }));
  }

  if (message.method === "tools/call") {
    const limited = rateLimitToolCall(clientIp(request.headers));
    if (!limited.ok) {
      return json(
        {
          jsonrpc: "2.0",
          id: message.id ?? null,
          error: {
            code: -32000,
            message: `Rate limit exceeded. Retry after ${limited.retryAfterSec} seconds.`,
          },
        },
        {
          status: 429,
          headers: { "Retry-After": String(limited.retryAfterSec) },
        },
      );
    }
  }

  const toolName =
    message.method === "tools/call" && typeof message.params?.name === "string"
      ? message.params.name
      : null;
  if (typeof message.method === "string") {
    const method = message.method;
    const args = message.params?.arguments;
    runAfterResponse(() => recordMcpUsage(request, method, toolName, args, loggedSchoolCount(toolName, args)));
  }

  const handled = await handleMcpMessage(message);
  if (handled.kind === "empty") {
    return withCors(new Response(null, { status: 202 }));
  }
  return json(handled.body, { status: handled.status });
}
