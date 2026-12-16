import { afterEach, describe, expect, it, vi } from "vitest";
import { sentryInitOptions } from "./sentry";
import { SITE_ORIGIN } from "./site";
import { privateVital } from "./visitor-performance";

describe("Speed Insights", () => {
  it.each([
    ["/", "/"],
    ["/browse?schools=abc#list", "/browse"],
    ["/match?code=xyz&gpa=4", "/match"],
    ["/schools/yale", "/schools/[school_id]"],
    ["/schools/brown/2025-26?q=test", "/schools/[school_id]/[year]"],
    ["/schools/yale/gpa", "/schools/[school_id]/gpa"],
  ])("sends only the public template for %s", (path, route) => {
    expect(privateVital({ type: "vital", url: SITE_ORIGIN + path, route }))
      .toEqual({ type: "vital", url: SITE_ORIGIN + route, route });
  });

  it.each([
    ["/feedback?code=secret", "/feedback"],
    ["/feedback", "/browse"],
    ["/browse", "/[sensitive]"],
    ["/match", undefined],
    ["/schools/yale", "/schools/yale"],
    ["/schools/yale/unknown", "/schools/[school_id]/[year]"],
    ["/schools/test%2Ffeedback", "/schools/[school_id]"],
    ["https://example.org/match", "/match"],
    ["invalid", "/match"],
  ])("drops unexpected URLs or routes for %s", (path, route) => {
    const url = path.startsWith("/") ? SITE_ORIGIN + path : path;
    expect(privateVital({ type: "vital", url, route })).toBeNull();
  });
});

describe("production browser tracing", () => {
  afterEach(() => vi.unstubAllGlobals());
  it.each([
    ["http://localhost:3000", false, 0],
    ["http://127.0.0.1:3000", false, 0],
    [SITE_ORIGIN, true, 0],
    [SITE_ORIGIN, false, 0.2],
  ] as const)("samples %s (automated %s) at %s", (origin, webdriver, rate) => {
    vi.stubGlobal("window", { location: { origin, pathname: "/" }, navigator: { webdriver } });
    const config = sentryInitOptions({ NODE_ENV: "production" });
    expect(config.tracesSampler({ inheritOrSampleWith: value => value })).toBe(rate);
    expect(config.enabled).toBe(true);
  });
});
