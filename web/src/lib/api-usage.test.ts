import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/mcp/protocol", () => ({
  isNotification: (message: { id?: unknown; method?: unknown }) => message.id == null && typeof message.method === "string",
  handleMcpMessage: async (message: { id?: unknown }) => ({
    kind: "response",
    status: 200,
    body: { jsonrpc: "2.0", id: message.id ?? null, result: {} },
  }),
}));

import {
  buildApiUsageEvent,
  clientFamily,
  routeKindFromPath,
  userAgentFamily,
} from "./api-usage";

describe("api usage attribution", () => {
  it("classifies first-party MCP calls from headers and query markers", () => {
    const request = new Request(
      "https://www.collegedata.fyi/api/schools/mit/facts?cd_client=mcp&cd_tool=get_school_facts&cd_client_version=0.1.0",
      {
        headers: {
          "user-agent": "node",
          "x-vercel-ip-country": "US",
        },
      },
    );

    expect(buildApiUsageEvent(request)).toMatchObject({
      route_kind: "school_facts",
      client_family: "mcp",
      client_name: "mcp",
      client_tool: "get_school_facts",
      client_version: "0.1.0",
      user_agent_family: "node_fetch",
      country: "US",
      school_id: "mit",
    });
  });

  it("reads the old x-collegedata-* headers when no new header is sent", () => {
    const request = new Request("https://www.collegedata.fyi/api/schools/mit/facts", {
      headers: {
        "x-collegedata-client": "mcp",
        "x-collegedata-client-version": "0.2.0",
        "x-collegedata-mcp-tool": "get_school_facts",
      },
    });
    expect(buildApiUsageEvent(request)).toMatchObject({
      client_family: "mcp",
      client_name: "mcp",
      client_version: "0.2.0",
      client_tool: "get_school_facts",
    });
  });

  it("prefers the new x-quadfile-* headers over the old ones", () => {
    const request = new Request("https://www.collegedata.fyi/api/schools/mit/facts", {
      headers: {
        "x-quadfile-client": "cli",
        "x-quadfile-client-version": "0.3.0",
        "x-quadfile-cli-command": "facts",
        "x-collegedata-client": "mcp",
        "x-collegedata-client-version": "0.2.0",
        "x-collegedata-mcp-tool": "get_school_facts",
      },
    });
    expect(buildApiUsageEvent(request)).toMatchObject({
      client_family: "cli",
      client_name: "cli",
      client_version: "0.3.0",
      client_tool: "facts",
    });
  });

  it("accepts qf_* query params, new before cd_*", () => {
    const onlyNew = new Request(
      "https://www.collegedata.fyi/api/schools/mit/facts?qf_client=cli&qf_client_version=0.3.0&qf_command=facts",
    );
    expect(buildApiUsageEvent(onlyNew)).toMatchObject({
      client_name: "cli",
      client_version: "0.3.0",
      client_tool: "facts",
    });
    const both = new Request(
      "https://www.collegedata.fyi/api/schools/mit/facts?cd_client=mcp&qf_client=cli&cd_client_version=0.2.0&qf_client_version=0.3.0",
    );
    expect(buildApiUsageEvent(both)).toMatchObject({ client_name: "cli", client_version: "0.3.0" });
  });

  it("reads the new MCP tool header and the qf_tool param", () => {
    const header = new Request("https://www.collegedata.fyi/api/schools/mit/facts", {
      headers: { "x-quadfile-mcp-tool": "get_school_facts", "x-collegedata-mcp-tool": "old_tool" },
    });
    expect(buildApiUsageEvent(header).client_tool).toBe("get_school_facts");
    const query = new Request("https://www.collegedata.fyi/api/schools/mit/facts?qf_tool=get_school_facts&cd_tool=old_tool");
    expect(buildApiUsageEvent(query).client_tool).toBe("get_school_facts");
  });

  it("falls back to the old param when the new one is empty", () => {
    const request = new Request(
      "https://www.collegedata.fyi/api/schools/mit/facts?qf_client=&cd_client=mcp&qf_tool=%20&cd_tool=get_school_facts",
    );
    expect(buildApiUsageEvent(request)).toMatchObject({ client_name: "mcp", client_tool: "get_school_facts" });
  });

  it("keeps search queries out of logged events", () => {
    const request = new Request("https://www.collegedata.fyi/api/schools/search?q=stanford");
    expect(buildApiUsageEvent(request)).toMatchObject({
      route_path: "/api/schools/search",
      route_kind: "schools_search",
      school_id: null,
    });
    expect(JSON.stringify(buildApiUsageEvent(request))).not.toContain("stanford");
  });

  it("records compare school counts without storing the full query string", () => {
    const request = new Request("https://www.collegedata.fyi/api/compare?schools=mit,yale,stanford");
    expect(buildApiUsageEvent(request)).toMatchObject({
      route_kind: "compare",
      school_count: 3,
      school_id: null,
    });
  });

  it("classifies common clients conservatively", () => {
    expect(clientFamily("my-app", "node")).toBe("integration");
    expect(clientFamily(null, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15")).toBe("browser");
    expect(clientFamily(null, "Mozilla/5.0")).toBe("script");
    expect(clientFamily(null, "Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/124.0")).toBe("script");
    expect(clientFamily(null, "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)")).toBe(
      "declared_bot",
    );
    expect(clientFamily(null, "Mozilla/5.0 (Linux; Android 10) GoogleOther")).toBe("declared_bot");
    expect(clientFamily(null, "curl/8.0")).toBe("script");
    expect(clientFamily(null, "ClaudeBot")).toBe("ai_crawler");
    expect(clientFamily(null, "Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)")).toBe("ai_crawler");
    expect(clientFamily(null, "Mozilla/5.0 (compatible; ChatGPT-User/1.0; +https://openai.com/bot)")).toBe("ai_user");
    expect(clientFamily(null, "Claude-User (claude-code/2.1; +https://support.anthropic.com/)")).toBe("ai_user");
    expect(userAgentFamily("python-requests/2.32")).toBe("python");
  });

  it("records positioning-bands as a coarse event: a count, never the shortlist", () => {
    const request = new Request(
      "https://www.quadfile.org/api/shortlist/positioning-bands?schools=mit,yale,howard-university&cd_client=mcp&cd_tool=get_positioning_bands",
      { headers: { "x-vercel-ip-country": "US" } },
    );
    const event = buildApiUsageEvent(request);
    expect(event).toMatchObject({
      route_kind: "positioning_bands",
      client_family: "mcp",
      client_tool: "get_positioning_bands",
      country: "US",
      school_id: null,
      school_count: 3,
    });
    const text = JSON.stringify(event);
    for (const id of ["mit", "yale", "howard-university"]) expect(text).not.toContain(id);
  });

  it("never logs the compare school list or view text outside the allowlisted fields", () => {
    const request = new Request(
      "https://www.quadfile.org/api/compare?schools=mit,yale&view=admissions&fields=acceptance_rate&compact=true",
    );
    const event = buildApiUsageEvent(request);
    expect(Object.keys(event).sort()).toEqual(
      [
        "client_family",
        "client_name",
        "client_tool",
        "client_version",
        "country",
        "http_method",
        "referer_host",
        "request_source",
        "route_kind",
        "route_path",
        "school_count",
        "school_id",
        "user_agent_family",
      ].sort(),
    );
    expect(event.route_path).toBe("/api/compare");
    expect(event.school_count).toBe(2);
    expect(JSON.stringify(event)).not.toMatch(/mit|yale|acceptance_rate/);
  });

  it("normalizes public API route kinds", () => {
    expect(routeKindFromPath("/api/shortlist/positioning-bands")).toBe("positioning_bands");
    expect(routeKindFromPath("/api/schools/search")).toBe("schools_search");
    expect(routeKindFromPath("/api/mcp")).toBe("mcp");
    expect(routeKindFromPath("/api/schools/mit/sources")).toBe("school_sources");
    expect(routeKindFromPath("/api/facts/mit")).toBe("legacy_school_facts");
  });
});

describe("MCP usage events stay coarse", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("logs the tool name and country only: no school ids, arguments or body", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const posted: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        posted.push(String(init?.body ?? ""));
        return new Response(null, { status: 201 });
      }),
    );
    const { POST } = await import("@/app/api/mcp/route");
    const body = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "get_positioning_bands", arguments: { school_ids: ["mit", "howard-university"] } },
    });
    const response = await POST(
      new Request("https://www.quadfile.org/api/mcp", {
        method: "POST",
        body,
        headers: { "content-type": "application/json", "x-vercel-ip-country": "US" },
      }),
    );
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    const event = JSON.parse(posted[0]);
    expect(event).toMatchObject({
      route_kind: "mcp",
      client_family: "mcp",
      client_tool: "get_positioning_bands",
      country: "US",
      school_id: null,
      school_count: 2,
    });
    expect(posted[0]).not.toMatch(/howard|"mit"|school_ids|arguments/);
  });

  it("logs a fixed marker, not the caller's text, for an unknown tool", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const posted: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        posted.push(String(init?.body ?? ""));
        return new Response(null, { status: 201 });
      }),
    );
    const { POST } = await import("@/app/api/mcp/route");
    await POST(
      new Request("https://www.quadfile.org/api/mcp", {
        method: "POST",
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "my sat is 1420" } }),
      }),
    );
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(JSON.parse(posted[0]).client_tool).toBe("unknown_tool");
    expect(posted[0]).not.toContain("1420");
  });

  async function postMcp(message: unknown, headers: Record<string, string> = {}) {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://db.example.invalid");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
    const posted: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { body?: unknown }) => {
        posted.push(String(init?.body ?? ""));
        return new Response(null, { status: 201 });
      }),
    );
    const { POST } = await import("@/app/api/mcp/route");
    const response = await POST(
      new Request("https://www.quadfile.org/api/mcp", { method: "POST", body: JSON.stringify(message), headers }),
    );
    return { response, posted };
  }

  it("records compare_schools with an allowlisted view, and plain compare_schools otherwise", async () => {
    for (const [args, expected] of [
      [{ school_ids: ["mit"], view: "admissions" }, "compare_schools:admissions"],
      [{ school_ids: ["mit"] }, "compare_schools"],
      [{ school_ids: ["mit"], view: "my sat 1420" }, "compare_schools"],
    ] as const) {
      const { posted } = await postMcp({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "compare_schools", arguments: args } });
      await vi.waitFor(() => expect(posted).toHaveLength(1));
      expect(JSON.parse(posted[0]).client_tool).toBe(expected);
      expect(posted[0]).not.toContain("1420");
      vi.unstubAllGlobals();
    }
  });

  it("labels the stdio package's manifest fetches mcp-stdio-proxy, and any other header value mcp-http", async () => {
    const stdio = await postMcp({ jsonrpc: "2.0", id: 4, method: "tools/list" }, { "X-Quadfile-Client": "mcp-stdio-proxy" });
    await vi.waitFor(() => expect(stdio.posted).toHaveLength(1));
    expect(JSON.parse(stdio.posted[0])).toMatchObject({ client_name: "mcp-stdio-proxy", client_tool: "tools/list" });
    vi.unstubAllGlobals();

    const other = await postMcp({ jsonrpc: "2.0", id: 5, method: "tools/list" }, { "X-Quadfile-Client": "my-gpa-3.9" });
    await vi.waitFor(() => expect(other.posted).toHaveLength(1));
    expect(JSON.parse(other.posted[0]).client_name).toBe("mcp-http");
    expect(other.posted[0]).not.toContain("3.9");
  });

  it("does not record JSON-RPC notifications such as notifications/initialized", async () => {
    const { response, posted } = await postMcp({ jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posted).toEqual([]);
  });
});
