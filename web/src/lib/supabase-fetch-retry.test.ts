// The installed Supabase SDK and the real fetch, against a loopback server.
// Counts the requests the database would see, which a mocked client cannot.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createTimedFetch } from "./supabase-fetch";

type Handler = (req: IncomingMessage, res: ServerResponse, attempt: number) => void;
const cleanups: Array<() => Promise<void>> = [];

async function listen(handler: Handler) {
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
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

async function serve(handler: Handler, timeoutMs: number, followupMs = 1_500) {
  const { url, requests } = await listen(handler);
  const db = createClient(url, "offline", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: createTimedFetch(timeoutMs, followupMs) },
  }).schema("public");
  db.retry = false;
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
  vi.unstubAllEnvs();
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

  it("recovers when only the first attempt stalls", async () => {
    const { db, requests } = await serve((_req, res, n) => { if (n > 1) ok(res); }, 150);
    const { data, error } = await db.from("t").select("*");
    expect(error).toBeNull();
    expect(data).toEqual([{ id: 1 }]);
    expect(requests).toEqual(["GET", "GET"]);
  });

  it("reports a lasting stall as an error after two requests, never as no rows", async () => {
    const { db, requests } = await serve(stall, 150, 100);
    const started = performance.now();
    const { data, error, status } = await db.from("t").select("*");
    expect(performance.now() - started).toBeLessThan(900);
    expect(requests).toHaveLength(2);
    expect(data).toBeNull();
    expect(status).toBe(0);
    expect(error?.message).toMatch(/^TimeoutError: /);
    // queries.ts repeats a read whose message matches this; a stall must not.
    expect(error?.message).not.toMatch(/statement timeout|canceling statement/i);
  });

  it("reports a body that stalls after its headers, without a repeat", async () => {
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
    const { db, requests } = await serve(stall, 150, 100);
    await expect(db.from("t").select("*").throwOnError()).rejects.toMatchObject({ name: "TimeoutError" });
    expect(requests).toHaveLength(2);
  });

  it("sends a stalled write and a stalled POST rpc once", async () => {
    const { db, requests } = await serve(stall, 150, 100);
    expect((await db.from("t").insert({ id: 1 })).error).not.toBeNull();
    expect((await db.rpc("f")).error).not.toBeNull();
    expect(requests).toEqual(["POST", "POST"]);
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

  it("reports a lasting 503 after two requests", async () => {
    const { db, requests } = await serve((_req, res) => unavailable(res), 2_000);
    const { data, error, status } = await db.from("t").select("*");
    expect(data).toBeNull();
    expect(status).toBe(503);
    expect(error?.code).toBe("PGRST002");
    expect(requests).toHaveLength(2);
  });

  it("reports a lasting connection loss after two requests", async () => {
    const { db, requests } = await serve((req) => req.socket.destroy(), 2_000);
    const { data, error } = await db.from("t").select("*");
    expect(data).toBeNull();
    expect(error?.message).toMatch(/^TypeError: /);
    expect(requests).toHaveLength(2);
  });

  it("stops when the follow-up to a 503 stalls", async () => {
    const { db, requests } = await serve((_req, res, n) => { if (n === 1) unavailable(res); }, 150, 100);
    const { error } = await db.from("t").select("*");
    expect(error?.message).toMatch(/^TimeoutError: /);
    expect(requests).toHaveLength(2);
  });
});

describe("the site's own clients", () => {
  it.each([
    ["supabase", async () => (await import("./supabase")).supabase],
    ["friendlyApiSupabase", async () => (await import("./supabase-friendly-api")).friendlyApiSupabase],
  ])("%s sends a failing read and rpc read twice, not eight times", async (_name, load) => {
    const { url, requests } = await listen((_req, res) => unavailable(res));
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", url);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "offline");
    const client = (await load()) as unknown as {
      from: (t: string) => { select: (c: string) => PromiseLike<{ status: number }> };
      rpc: (f: string, args: object, options: object) => PromiseLike<{ status: number }>;
    };
    expect((await client.from("t").select("*")).status).toBe(503);
    expect(requests).toHaveLength(2);
    expect((await client.rpc("f", {}, { get: true })).status).toBe(503);
    expect(requests).toHaveLength(4);
  });
});
