import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api-usage", () => ({
  recordApiUsageEvent: vi.fn().mockResolvedValue(undefined),
}));

import { POST } from "./route";

const MAX_BODY_BYTES = 16 * 1024;
const MCP_URL = "https://www.quadfile.org/api/mcp";

function streamRequest(
  stream: ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
): Request {
  return new Request(MCP_URL, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: stream,
    duplex: "half",
  } as RequestInit);
}

describe("POST /api/mcp body size cap", () => {
  it("returns 413 immediately when Content-Length exceeds 16 KB without reading the stream", async () => {
    let pulled = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull() {
          pulled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const getReaderSpy = vi.spyOn(stream, "getReader");

    const response = await POST(
      streamRequest(stream, { "content-length": String(MAX_BODY_BYTES + 1) }),
    );
    expect(response.status).toBe(413);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(getReaderSpy).not.toHaveBeenCalled();
    expect(pulled).toBe(false);

    const body = (await response.json()) as { error: { code: number; message: string } };
    expect(body.error.code).toBe(-32600);
    expect(body.error.message).toContain("16384");
  });

  it("cancels chunked streams early and returns 413 when streamed bytes exceed 16 KB", async () => {
    let chunksPulled = 0;
    let canceled = false;
    const chunk = new Uint8Array(4096).fill(97); // 4 KB of 'a'
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunksPulled += 1;
        if (chunksPulled <= 10) {
          controller.enqueue(chunk);
        } else {
          controller.close();
        }
      },
      cancel() {
        canceled = true;
      },
    });

    const response = await POST(streamRequest(stream));
    expect(response.status).toBe(413);
    expect(canceled).toBe(true);
    // 4 chunks = 16384 bytes; chunk 5 pushes past 16384 and aborts immediately without pulling all 10 chunks.
    expect(chunksPulled).toBeLessThanOrEqual(5);
  });

  it("enforces the streaming byte cap even when Content-Length lies with a smaller value", async () => {
    const oversized = new Uint8Array(MAX_BODY_BYTES + 512).fill(97);
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(oversized);
        controller.close();
      },
    });

    const response = await POST(streamRequest(stream, { "content-length": "100" }));
    expect(response.status).toBe(413);
  });

  it("counts UTF-8 bytes rather than JS string length for multi-byte characters", async () => {
    // 5,000 4-byte emoji = 10,000 UTF-16 code units, 20,000 UTF-8 bytes (> 16,384).
    const multiByteBody = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "ping",
      params: { note: "🎓".repeat(5000) },
    });
    expect(multiByteBody.length).toBeLessThan(MAX_BODY_BYTES);
    expect(Buffer.byteLength(multiByteBody, "utf8")).toBeGreaterThan(MAX_BODY_BYTES);

    const response = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: multiByteBody,
      }),
    );
    expect(response.status).toBe(413);
  });

  it("accepts a valid JSON-RPC payload at exactly 16 KB and rejects 16 KB + 1 byte", async () => {
    const prefix = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"';
    const suffix = '"}}';
    const baseBytes = Buffer.byteLength(prefix + suffix, "utf8");

    const exactPayload = `${prefix}${"a".repeat(MAX_BODY_BYTES - baseBytes)}${suffix}`;
    expect(Buffer.byteLength(exactPayload, "utf8")).toBe(MAX_BODY_BYTES);

    const okResponse = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: exactPayload,
      }),
    );
    expect(okResponse.status).toBe(200);
    expect(await okResponse.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });

    const overPayload = `${prefix}${"a".repeat(MAX_BODY_BYTES + 1 - baseBytes)}${suffix}`;
    expect(Buffer.byteLength(overPayload, "utf8")).toBe(MAX_BODY_BYTES + 1);

    const overResponse = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: overPayload,
      }),
    );
    expect(overResponse.status).toBe(413);
  });

  it("returns 400 Parse error for invalid JSON under the limit or an empty body", async () => {
    const invalidResponse = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(invalidResponse.status).toBe(400);
    expect((await invalidResponse.json()) as { error: { code: number } }).toMatchObject({
      error: { code: -32700 },
    });

    const emptyResponse = await POST(
      new Request(MCP_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: null,
      }),
    );
    expect(emptyResponse.status).toBe(400);
    expect((await emptyResponse.json()) as { error: { code: number } }).toMatchObject({
      error: { code: -32700 },
    });
  });
});
