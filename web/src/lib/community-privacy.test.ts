import { describe, expect, it } from "vitest";
import { communityAnalyticsUrl, filterAnalytics, SENSITIVE_PARAMS } from "./community-privacy";

describe("communityAnalyticsUrl", () => {
  it("drops the Match code on /match", () => {
    expect(communityAnalyticsUrl("https://www.collegedata.fyi/match?code=ABC")).toBe(
      "https://www.collegedata.fyi/match",
    );
  });
  it("drops code and q on any path, case-insensitively, keeping other params", () => {
    expect(
      communityAnalyticsUrl("https://www.collegedata.fyi/coverage?state=CA&Code=X&q=yale&code=Y"),
    ).toBe("https://www.collegedata.fyi/coverage?state=CA");
  });
  it("keeps a non-sensitive parameter on another path", () => {
    expect(communityAnalyticsUrl("https://www.collegedata.fyi/coverage?state=CA")).toBe(
      "https://www.collegedata.fyi/coverage?state=CA",
    );
  });
  it("still clears query and hash on /feedback", () => {
    expect(communityAnalyticsUrl("https://www.collegedata.fyi/feedback?school=yale#top")).toBe(
      "https://www.collegedata.fyi/feedback",
    );
  });
  it("drops the /browse shortlist and every hash (PRD 049)", () => {
    expect(
      communityAnalyticsUrl("https://www.quadfile.org/browse?schools=mit,reed&view=table#groups=black"),
    ).toBe("https://www.quadfile.org/browse?view=table");
    expect(communityAnalyticsUrl("https://www.quadfile.org/schools/reed#outcomes")).toBe(
      "https://www.quadfile.org/schools/reed",
    );
  });
  it("fails closed on malformed percent-encoding instead of returning the raw URL", () => {
    const out = communityAnalyticsUrl("https://www.quadfile.org/browse/%E0%A4%A?schools=mit&view=table#groups=black");
    expect(out).toBe("https://www.quadfile.org/browse/%E0%A4%A");
    expect(out).not.toMatch(/mit|groups|view/);
  });
  it("returns unparseable input without any query or hash", () => {
    expect(communityAnalyticsUrl("not a url")).toBe("not a url");
    expect(communityAnalyticsUrl("/browse?schools=mit#groups=black")).toBe("/browse");
  });
  it("shares its list with Sentry", () => {
    expect([...SENSITIVE_PARAMS].sort()).toEqual(["code", "q", "schools"]);
  });
});

describe("Web Analytics filtering", () => {
  const page = { type: "pageview", url: "https://example.org/browse?view=table&q=secret#state" } as const;
  it.each(["/feedback", "/feedback/?code=hidden", "/%66eedback", "/api/feedback", "/%ff"])(
    "suppresses a private or malformed pageview for %s",
    url => expect(filterAnalytics({ ...page, url }, "")).toBeNull(),
  );
  it.each(["https://aocr.org/", "https://www.AOCR.org:443/x", "https://aocr.org./"])(
    "drops spam from %s",
    referrer => {
      expect(filterAnalytics(page, referrer)).toBeNull();
      expect(filterAnalytics({ ...page, type: "event" }, referrer)).toBeNull();
    },
  );
  it.each(["", "https://notaocr.org/", "https://aocr.org.example/", "https://example.org/?aocr.org", "bad"])(
    "retains and redacts other traffic from %s",
    referrer => expect(filterAnalytics(page, referrer)?.url).toBe("https://example.org/browse?view=table"),
  );
  it("preserves sanitized custom events and other paths", () => {
    expect(filterAnalytics({ type: "event", url: "/feedback?email=test" }, "")?.url).toBe("/feedback");
    expect(filterAnalytics({ ...page, url: "/feedback-guide" }, "")?.url).toBe("/feedback-guide");
  });
});
