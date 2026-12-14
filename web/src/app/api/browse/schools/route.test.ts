import { afterEach, expect, it, vi } from "vitest";
import { GET } from "./route";
import { loadBrowserRowsForSchools } from "@/lib/browse-schools-server";

vi.mock("@/lib/browse-schools-server", () => ({ loadBrowserRowsForSchools: vi.fn() }));
const load = vi.mocked(loadBrowserRowsForSchools);
const request = () => new Request("https://example.org/api/browse/schools?schools=yale");
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it("bounds even an unresponsive shared read and aborts active queries", async () => {
  vi.useFakeTimers();
  load.mockImplementationOnce(() => new Promise(() => {}));
  const result = GET(request());
  await vi.advanceTimersByTimeAsync(9000);
  expect((await result).status).toBe(504);
  expect(load.mock.calls[0][1]?.aborted).toBe(true);
});

it("never caches or discloses upstream errors", async () => {
  load.mockRejectedValueOnce(new Error("raw upstream"));
  const result = await GET(request());
  expect(result.status).toBe(500);
  expect(result.headers.get("cache-control")).toBe("no-store");
  expect(await result.text()).not.toContain("raw upstream");
});

it("reports aggregate timings and keeps success caching", async () => {
  load.mockImplementationOnce(async (schools, _, record) => {
    record?.(25);
    return { schools, missing: schools, rows: [] };
  });
  const result = await GET(request());
  expect(result.headers.get("server-timing")).toMatch(/^total;dur=\d+, supabase_primary;dur=25$/);
  expect(result.headers.get("cache-control")).toContain("s-maxage=3600");
});
