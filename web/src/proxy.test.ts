import { describe, expect, it, vi } from "vitest";
import type { NextFetchEvent } from "next/server";
import { NextRequest } from "next/server";

const { recordApiUsageEvent } = vi.hoisted(() => ({ recordApiUsageEvent: vi.fn(async () => undefined) }));
vi.mock("@/lib/api-usage", () => ({
  buildApiUsageEvent: vi.fn(() => ({})),
  recordApiUsageEvent,
}));

import { isUnroutableSchoolPath, proxy } from "./proxy";

const event = { waitUntil: vi.fn() } as unknown as NextFetchEvent;
const call = (path: string) => proxy(new NextRequest(`https://www.collegedata.fyi${path}`), event);

// Sentry COLLEGEDATA-FYI-22: the last letter is a Cyrillic "о".
const CYRILLIC = "/schools/cal-poly-san-luis-obisp%D0%BE";

describe("proxy school path guard", () => {
  it("answers 404 for a school path with non-ASCII characters, on every nested route", () => {
    for (const path of [CYRILLIC, `${CYRILLIC}/2024-25`, `${CYRILLIC}/acceptance-rate`, `${CYRILLIC}/2024-25/cds.csv`, "/schools/a%20b", "/schools/%E0%A4%A"]) {
      expect(call(path).status, path).toBe(404);
    }
  });

  it("lets real school paths through and does not record them as API usage", () => {
    recordApiUsageEvent.mockClear();
    for (const path of ["/schools/yale", "/schools/yale/2024-25", "/schools/w&m", "/schools/yale/2024-25/cds.csv", "/schools/yale/feed.xml"]) {
      const res = call(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("x-middleware-next"), path).toBe("1");
    }
    expect(recordApiUsageEvent).not.toHaveBeenCalled();
  });

  it("blocks finance before the school layout or alias resolver unless explicitly previewing locally", () => {
    const path = "/schools/georgetown/finances";
    try {
      vi.stubEnv("NODE_ENV", "development").stubEnv("VERCEL", undefined).stubEnv("FINANCE_PREVIEW", undefined);
      expect(call(path).status).toBe(404);
      vi.stubEnv("FINANCE_PREVIEW", "1");
      expect(call(path).headers.get("x-middleware-next")).toBe("1");
      vi.stubEnv("VERCEL", "1");
      expect(call(path).status).toBe(404);
      vi.stubEnv("VERCEL", undefined).stubEnv("NODE_ENV", "production").stubEnv("FINANCE_PILOT_OFF", "1");
      for (const url of [path, path + "?year=2023", "/schools/unknown/finances", "/schools/bates/%66inances"]) {
        const response = call(url);
        expect(response.status).toBe(404);
        expect(response.headers.has("x-middleware-next")).toBe(false);
        expect(response.headers.get("x-robots-tag")).toContain("noindex");
      }
      expect(call("/schools/georgetown/2023-24").status).toBe(200);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  describe("finance pilot", () => {
    const NO_STORE = "private, no-cache, no-store, max-age=0, must-revalidate";
    const live = (path: string) => {
      vi.stubEnv("NODE_ENV", "production").stubEnv("VERCEL", "1").stubEnv("VERCEL_ENV", "production").stubEnv("FINANCE_PILOT_OFF", undefined);
      return call(path);
    };

    it("serves the pilot schools live, unindexed and unstored", () => {
      recordApiUsageEvent.mockClear();
      for (const path of ["/schools/bates/finances", "/schools/upenn/finances?year=2023", "/schools/mit/finances", "/schools/yale/finances"]) {
        const res = live(path);
        expect(res.headers.get("x-middleware-next"), path).toBe("1");
        expect(res.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
        expect(res.headers.get("cache-control"), path).toBe(NO_STORE);
        expect(res.headers.get("cdn-cache-control"), path).toBe("no-store");
        expect(res.headers.get("vercel-cdn-cache-control"), path).toBe("no-store");
      }
      expect(recordApiUsageEvent).not.toHaveBeenCalled();
    });

    it("refuses every other school and spelling before anything renders", () => {
      for (const path of [
        "/schools/cornell/finances",
        "/schools/emory/finances",
        "/schools/middlebury-college/finances",
        "/schools/northeastern/finances",
        "/schools/%00/finances",
        "/schools/%00/finances/",
        "/schools/%00/%66inances",
        "/schools/%00%2ffinances",
        "/schools/%00%2F%66inances",
        "/schools/%E0%A4%A/finances",
        "/schools/penn/finances",
        "/schools/constructor/finances",
        "/schools/Bates/finances",
        "/schools/bates/finances/",
        "/schools/bates/%66inances",
        "/schools/%62ates/finances",
        "/schools/bates%2Ffinances",
        "/schools/x%2Fbates/finances",
        "/schools/yale/bates/finances",
      ]) {
        const res = live(path);
        expect(res.status, path).toBe(404);
        expect(res.headers.has("x-middleware-next"), path).toBe(false);
        expect(res.headers.get("x-robots-tag"), path).toBe("noindex, nofollow");
        expect(res.headers.get("cache-control"), path).toBe(NO_STORE);
        expect(res.headers.get("cdn-cache-control"), path).toBe("no-store");
        expect(res.headers.get("vercel-cdn-cache-control"), path).toBe("no-store");
      }
    });

    it("adds no finance headers to a school's other pages", () => {
      const res = live("/schools/bates");
      expect(res.headers.has("x-robots-tag")).toBe(false);
      expect(res.headers.has("cache-control")).toBe(false);
    });
  });

  it("still records API routes", () => {
    recordApiUsageEvent.mockClear();
    expect(call("/api/schools/yale/facts").status).toBe(200);
    expect(recordApiUsageEvent).toHaveBeenCalledTimes(1);
  });

  it("classifies paths", () => {
    expect(isUnroutableSchoolPath("/schools/yale")).toBe(false);
    expect(isUnroutableSchoolPath("/schools/yalе")).toBe(true);
    expect(isUnroutableSchoolPath("/schools/yal%D0%B5")).toBe(true);
  });
});
