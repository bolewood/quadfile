import { afterEach, describe, expect, it, vi } from "vitest";
import { createTimedFetch } from "./supabase-fetch";

describe("createTimedFetch", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("merges a caller AbortSignal with the timeout signal", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const caller = new AbortController();
    caller.abort();
    const timedFetch = createTimedFetch(5_000);
    await timedFetch("https://example.test/rest", { signal: caller.signal });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.signal?.aborted).toBe(true);
  });

  const hang = (_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init!.signal!;
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
    });

  it("sends a hung read once more, one at a time, then reports the timeout", async () => {
    let open = 0;
    let most = 0;
    const fetchMock = vi.fn((input: unknown, init?: RequestInit) => {
      most = Math.max(most, ++open);
      return hang(input, init).finally(() => { open--; });
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(createTimedFetch(40, 20)("https://example.test/rest")).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(most).toBe(1);
  });

  it.each(["POST", "PATCH", "PUT", "DELETE", "post"])("never repeats a %s", async (method) => {
    const fetchMock = vi.fn(hang);
    vi.stubGlobal("fetch", fetchMock);
    const timedFetch = createTimedFetch(20, 20);
    await expect(timedFetch("https://example.test/rest", { method })).rejects.toMatchObject({ name: "TimeoutError" });
    await expect(timedFetch(new Request("https://example.test/rest", { method }))).rejects.toMatchObject({ name: "TimeoutError" });
    fetchMock.mockResolvedValue(new Response("", { status: 503 }));
    expect((await timedFetch("https://example.test/rest", { method })).status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("stops when the signal on a Request aborts", async () => {
    const fetchMock = vi.fn(hang);
    vi.stubGlobal("fetch", fetchMock);
    const caller = new AbortController();
    const pending = createTimedFetch(5_000)(new Request("https://example.test/rest", { signal: caller.signal }));
    caller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not repeat an abort it did not cause", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new DOMException("gone", "AbortError"));
    vi.stubGlobal("fetch", fetchMock);
    await expect(createTimedFetch(5_000)("https://example.test/rest")).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops at once when the caller aborts during the pause", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const caller = new AbortController();
    const started = performance.now();
    const pending = createTimedFetch(5_000)("https://example.test/rest", { signal: caller.signal });
    setTimeout(() => caller.abort(), 20);
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(performance.now() - started).toBeLessThan(700);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each(["60", "Mon, 21 Dec 2026 23:59:00 GMT", "1.5", "-1", "soon"])(
    "returns the 503 without a repeat when Retry-After is %s",
    async (value) => {
      const fetchMock = vi.fn().mockResolvedValue(new Response("busy", { status: 503, headers: { "Retry-After": value } }));
      vi.stubGlobal("fetch", fetchMock);
      const response = await createTimedFetch(4_000)("https://example.test/rest");
      expect(response.status).toBe(503);
      expect(await response.text()).toBe("busy");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it("waits out a short Retry-After", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response("", { status: 503, headers: { "Retry-After": "2" } }))
      .mockResolvedValue(new Response("ok"));
    vi.stubGlobal("fetch", fetchMock);
    const pending = createTimedFetch(4_000)("https://example.test/rest");
    await vi.advanceTimersByTimeAsync(1_900);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(await (await pending).text()).toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not start a follow-up once the whole budget is spent", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const fetchMock = vi.fn(async () => {
      now = 9_000; // the event loop was blocked past the deadline
      throw new DOMException("late", "TimeoutError");
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(createTimedFetch(4_000)("https://example.test/rest")).rejects.toMatchObject({ name: "TimeoutError" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
