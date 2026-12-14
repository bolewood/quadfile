import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { nextConfig } from "../../next.config";
import {
  FOUNDER_JSON_LD_ID,
  ORGANIZATION_JSON_LD_ID,
  WEBSITE_JSON_LD_ID,
  buildAboutJsonLd,
  buildHomeJsonLd,
} from "./json-ld";
import { buildContentSecurityPolicy, buildSecurityHeaders } from "./security-headers";
import { API_ORIGIN, SITE_ORIGIN } from "./site";

describe("domain security headers (#754)", () => {
  it("applies HSTS with includeSubDomains and baseline security headers to all routes", async () => {
    const rules = (await nextConfig.headers?.()) ?? [];
    const globalRule = rules.find((entry) => entry.source === "/:path*");
    expect(globalRule).toBeDefined();

    const byKey = new Map(
      (globalRule?.headers ?? []).map((h) => [h.key.toLowerCase(), h.value]),
    );
    expect(byKey.get("strict-transport-security")).toBe(
      "max-age=63072000; includeSubDomains",
    );
    expect(byKey.get("x-content-type-options")).toBe("nosniff");
    expect(byKey.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("x-frame-options")).toBe("DENY");
    expect(byKey.get("permissions-policy")).toContain("camera=()");

    const csp = byKey.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self' data: https://*.supabase.co");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("form-action 'self' https://formspree.io");
    expect(csp).toContain("https://formspree.io");
    expect(csp).not.toContain("'unsafe-eval'");
  });

  it("allows the production search and photo origin only for connections and images", () => {
    const sources = buildContentSecurityPolicy({ upgradeInsecureRequests: true })
      .split("; ")
      .map((rule) => rule.split(" "))
      .filter((tokens) => tokens.includes(API_ORIGIN));
    expect(sources.map(([name]) => name)).toEqual(["img-src", "connect-src"]);
    for (const tokens of sources) expect(tokens).toContain("https://*.supabase.co");
  });

  it("enables upgrade-insecure-requests only when requested (Vercel production) and unsafe-eval only in dev", () => {
    const prodVercel = buildContentSecurityPolicy({
      isDev: false,
      upgradeInsecureRequests: true,
    });
    expect(prodVercel).toContain("upgrade-insecure-requests");
    expect(prodVercel).not.toContain("'unsafe-eval'");

    const localProd = buildContentSecurityPolicy({
      isDev: false,
      upgradeInsecureRequests: false,
    });
    expect(localProd).not.toContain("upgrade-insecure-requests");

    const dev = buildContentSecurityPolicy({ isDev: true });
    expect(dev).toContain("'unsafe-eval'");

    expect(buildSecurityHeaders().length).toBeGreaterThanOrEqual(6);
  });
});

describe("JSON-LD @id entity graph (#754)", () => {
  it("connects WebSite, Organization, and Person nodes with stable @id links on /", () => {
    const doc = buildHomeJsonLd("Test description");
    expect(doc["@context"]).toBe("https://schema.org");
    const [website, org, founder] = doc["@graph"];
    expect(website["@type"]).toBe("WebSite");
    expect(website["@id"]).toBe(WEBSITE_JSON_LD_ID);
    expect(website.publisher).toEqual({ "@id": ORGANIZATION_JSON_LD_ID });
    expect(org["@type"]).toBe("Organization");
    expect(org["@id"]).toBe(ORGANIZATION_JSON_LD_ID);
    expect(org.founder).toEqual({ "@id": FOUNDER_JSON_LD_ID });
    expect(founder["@type"]).toBe("Person");
    expect(founder["@id"]).toBe(FOUNDER_JSON_LD_ID);
  });

  it("connects AboutPage to WebSite and Organization on /about", () => {
    const doc = buildAboutJsonLd();
    const [aboutPage, org, founder] = doc["@graph"];
    expect(aboutPage["@type"]).toBe("AboutPage");
    expect(aboutPage.isPartOf).toEqual({ "@id": WEBSITE_JSON_LD_ID });
    expect(aboutPage.mainEntity).toEqual({ "@id": ORGANIZATION_JSON_LD_ID });
    expect(org["@id"]).toBe(ORGANIZATION_JSON_LD_ID);
    expect(founder["@id"]).toBe(FOUNDER_JSON_LD_ID);
  });
});

describe("HTML MCP discovery hint (#754)", () => {
  it("exposes <link rel=\"mcp\"> in RootLayout pointing to /api/mcp", () => {
    const layoutPath = join(dirname(fileURLToPath(import.meta.url)), "../app/layout.tsx");
    const src = readFileSync(layoutPath, "utf-8");
    expect(src).toContain('<link rel="mcp" href={`${SITE_ORIGIN}/api/mcp`} />');
    expect(SITE_ORIGIN).toBe("https://www.quadfile.org");
  });
});
