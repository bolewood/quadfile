import { describe, expect, it } from "vitest";
import { sanitizeWebsiteUrl, toExternalWebsiteLink } from "./safe-website-url";

describe("sanitizeWebsiteUrl", () => {
  it("preserves clean http(s) and scheme-less institution URLs", () => {
    expect(sanitizeWebsiteUrl("https://www.example.edu/")).toBe("https://www.example.edu/");
    expect(sanitizeWebsiteUrl("www.example.edu/admissions")).toBe("www.example.edu/admissions");
    expect(sanitizeWebsiteUrl("  http://example.edu/  ")).toBe("http://example.edu/");
  });

  it("strips userinfo from institutional URLs", () => {
    expect(sanitizeWebsiteUrl("https://contact@example.edu/")).toBe("https://example.edu/");
    expect(sanitizeWebsiteUrl("http://user:secret@example.edu:8080/home?a=1#top")).toBe(
      "http://example.edu:8080/home?a=1#top",
    );
    expect(sanitizeWebsiteUrl("contact@example.edu/")).toBe("example.edu/");
    expect(sanitizeWebsiteUrl("contact@example.edu")).toBe("example.edu");
    expect(sanitizeWebsiteUrl("https://@example.edu/")).toBe("https://example.edu/");
  });

  it("drops consumer webmail addresses pasted into INSTURL", () => {
    expect(sanitizeWebsiteUrl("https://owner@gmail.com/")).toBeNull();
    expect(sanitizeWebsiteUrl("owner@yahoo.com")).toBeNull();
    expect(sanitizeWebsiteUrl("https://admin@www.outlook.com/")).toBeNull();
  });

  it("rejects non-http(s) schemes, control characters, and invalid values", () => {
    expect(sanitizeWebsiteUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeWebsiteUrl("mailto:admissions@example.edu")).toBeNull();
    expect(sanitizeWebsiteUrl("data:text/html,hi")).toBeNull();
    expect(sanitizeWebsiteUrl("https://example.edu/\nfoo")).toBeNull();
    expect(sanitizeWebsiteUrl("not-a-host")).toBeNull();
    expect(sanitizeWebsiteUrl("")).toBeNull();
    expect(sanitizeWebsiteUrl(null)).toBeNull();
    expect(sanitizeWebsiteUrl(undefined)).toBeNull();
  });
});

describe("toExternalWebsiteLink", () => {
  it("returns safe href and display label with userinfo stripped", () => {
    expect(toExternalWebsiteLink("https://contact@example.edu/")).toEqual({
      href: "https://example.edu/",
      label: "example.edu/",
    });
    expect(toExternalWebsiteLink("www.example.edu")).toEqual({
      href: "https://www.example.edu",
      label: "www.example.edu",
    });
  });

  it("returns null for unsafe or consumer-email URLs", () => {
    expect(toExternalWebsiteLink("https://owner@gmail.com/")).toBeNull();
    expect(toExternalWebsiteLink("javascript:alert(1)")).toBeNull();
    expect(toExternalWebsiteLink(null)).toBeNull();
  });
});
