// The installed Supabase SDK and the real fetch, against a loopback server.
// Counts the requests the database would see, which a mocked client cannot.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it } from "vitest";
import { createTimedFetch } from "./supabase-fetch";

type Handler = (req: IncomingMessage, res: ServerResponse, attempt: number) => void;
const cleanups: Array<() => Promise<void>> = [];

async function serve(handler: Handler, timeoutMs: number) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    requests.push(req.method ?? "");
    handler(req, res, requests.length);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  });
  const db = createClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "offline", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createTimedFetch(timeoutMs) },
  });
  return { db, requests };
}

const stall: Handler = () => {};
function ok(res: ServerResponse) {
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end('[{"id":1}]');
}
function unavailable(res: ServerResponse) {
  res.writeHead(503, { "Content-Type": "application/json", "Retry-After": "0" });
  res.end('{"code":"PGRST002","message":"schema cache"}');
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

describe("Supabase reads through timedFetch", () => {
  it("sends a healthy read once", async () => {
    const { db, requests } = await serve((_req, res) => ok(res), 2_000);
    const { data, error } = await db.from("t").select("*");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    expect(requests).toHaveLength(1);
  });

  it("sends a stalled read once and reports the timeout as an error, never as no rows", async () => {
    const { db, requests } = await serve(stall, 150);
    const started = performance.now();
    const { data, error, status } = await db.from("t").select("*");
    // The SDK's first retry would wait a second.
    expect(performance.now() - started).toBeLessThan(900);
    expect(requests).toHaveLength(1);
    expect(data).toBeNull();
    expect(status).toBe(0);
    expect(error?.message).toMatch(/^TimeoutError: /);
    // queries.ts repeats a read whose message matches this; a stall must not.
    expect(error?.message).not.toMatch(/statement timeout|canceling statement/i);
  });

  it("sends a read whose body stalls once", async () => {
    const { db, requests } = await serve((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.write("[");
    }, 150);
    const { data, error } = await db.from("t").select("*");
    expect(error).not.toBeNull();
    expect(data).toBeNull();
    expect(requests).toHaveLength(1);
  });

  it("rejects a stalled read under throwOnError", async () => {
    const { db, requests } = await serve(stall, 150);
    await expect(db.from("t").select("*").throwOnError()).rejects.toMatchObject({
      name: "TimeoutError",
      cause: expect.objectContaining({ name: "TimeoutError" }),
    });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["an abort", () => { const c = new AbortController(); setTimeout(() => c.abort(), 100); return c.signal; }, /^AbortError: /],
    ["a deadline", () => AbortSignal.timeout(100), /^TimeoutError: /],
    ["a custom reason", () => { const c = new AbortController(); setTimeout(() => c.abort("superseded"), 100); return c.signal; }, /superseded/],
  ])("stops at once on %s from the caller", async (_label, signal, message) => {
    const { db, requests } = await serve(stall, 5_000);
    const started = performance.now();
    const { data, error } = await db.from("t").select("*").abortSignal(signal());
    expect(performance.now() - started).toBeLessThan(900);
    expect(data).toBeNull();
    expect(error?.message).toMatch(message);
    expect(requests).toHaveLength(1);
  });

  it("still recovers from a 503", async () => {
    const { db, requests } = await serve((_req, res, n) => (n === 1 ? unavailable(res) : ok(res)), 2_000);
    const { data, error } = await db.from("t").select("*");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    expect(requests).toHaveLength(2);
  });

  it("still recovers from a dropped connection", async () => {
    const { db, requests } = await serve((req, res, n) => (n === 1 ? req.socket.destroy() : ok(res)), 2_000);
    const { data, error } = await db.from("t").select("*");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    expect(requests).toHaveLength(2);
  });

  it("reports a lasting 503 after the SDK's own retries", async () => {
    const { db, requests } = await serve((_req, res) => unavailable(res), 2_000);
    const { data, error, status } = await db.from("t").select("*");
    expect(data).toBeNull();
    expect(status).toBe(503);
    expect(error?.code).toBe("PGRST002");
    expect(requests).toHaveLength(4);
  });

  it("stops retrying when a retry stalls", async () => {
    const { db, requests } = await serve((_req, res, n) => { if (n === 1) unavailable(res); }, 150);
    const { error } = await db.from("t").select("*");
    expect(error?.message).toMatch(/^TimeoutError: /);
    expect(requests).toHaveLength(2);
  });
});
