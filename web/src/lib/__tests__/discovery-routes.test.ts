import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DISCOVERY_EVENTS,
  sharedViewPayload,
  shortlistOpenPayload,
  shortlistPinPayload,
  priorityChangedPayload,
  schoolOpenedPayload,
  shortlistSizePayload,
  trackDiscovery,
} from "../discovery-analytics";
import { PRIMARY_NAV_LINKS, isActive, secondaryNavLinks } from "../nav-links";
import { SITEMAP_STATIC_PATHS } from "../sitemap-static";

const src = (rel: string) => readFileSync(join(process.cwd(), "src", rel), "utf8");

vi.mock("@vercel/analytics", () => ({ track: vi.fn() }));

describe("PRD 049 routes", () => {
  it("308-redirects /discover to /browse", async () => {
    const { default: DiscoverPage } = await import("../../app/discover/page");
    let digest = "";
    try {
      DiscoverPage();
    } catch (e) {
      digest = String((e as { digest?: string }).digest);
    }
    expect(digest).toMatch(/^NEXT_REDIRECT;[a-z]+;\/browse;308;/);
  });

  it("keeps /schools a crawlable server page with a Discovery callout under the intro", () => {
    const page = src("app/schools/page.tsx");
    expect(page).not.toMatch(/^["']use client["']/m);
    expect(page).not.toMatch(/permanentRedirect|redirect\(/);
    expect(page).toContain("Looking to narrow schools by outcomes, major, cost, or campus feel?");
    expect(page).toMatch(/<Link href="\/browse">Open Schools Discovery →<\/Link>/);
    expect(page.indexOf("schools-discovery-callout")).toBeGreaterThan(page.indexOf("Colleges without a published"));
  });

  it("points primary Browse at /browse, lit on /schools, keeps Match primary and moves API into More", () => {
    expect(PRIMARY_NAV_LINKS.map((l) => l.label)).toEqual(["Browse", "Match"]);
    const browse = PRIMARY_NAV_LINKS.find((l) => l.label === "Browse")!;
    expect(browse.href).toBe("/browse");
    expect(isActive("/schools/mit", browse.href, browse.alsoActiveOn)).toBe(true);
    for (const launched of [true, false]) {
      const more = secondaryNavLinks(launched).map((l) => l.href);
      expect(more).not.toContain("/browse");
      expect(more).toContain("/api");
      expect(more.indexOf("/scholarships")).toBeLessThan(more.indexOf("/api"));
      expect(more.indexOf("/early-index")).toBeLessThan(more.indexOf("/api"));
      expect(more.indexOf("/methodology")).toBeLessThan(more.indexOf("/api"));
    }
  });

  it("links and lists the Discovery methodology", () => {
    expect(src("app/methodology/page.tsx")).toContain('href: "/methodology/discovery"');
    expect(SITEMAP_STATIC_PATHS).toContain("/methodology/discovery");
  });

  it("reads the dataset manifest by import, not from disk at request time", () => {
    const page = src("app/browse/page.tsx");
    expect(page).toMatch(/import manifestJson from "[./]+public\/data\/discovery\/v1\/manifest\.json"/);
    expect(page).not.toMatch(/readFileSync|node:fs/);
    expect(page).toMatch(/export const revalidate = 3600;/);
  });
});

describe("Discovery analytics payloads", () => {
  it("carry counts and coarse buckets only", () => {
    const payloads = [
      priorityChangedPayload(3),
      shortlistPinPayload("browse", "pin", 4),
      shortlistOpenPayload("browse", 7),
      sharedViewPayload("merge"),
      shortlistSizePayload(5),
      schoolOpenedPayload("<15%"),
    ];
    expect(payloads).toEqual([
      { active_count: 3 },
      { surface: "browse", action: "pin", count_bucket: "3-5" },
      { surface: "browse", count_bucket: "6+" },
      { action: "merge" },
      { school_count: 5 },
      { admit_bucket: "<15%" },
    ]);
    for (const p of payloads) {
      expect(Object.keys(p).join(",")).not.toMatch(/school_id|slug|unitid|group|major|preset|starter/);
    }
  });

  it("only knows the discovery and shared shortlist event names (no separate pin event)", async () => {
    expect(DISCOVERY_EVENTS).toEqual([
      "discovery_priority_changed",
      "discovery_copy_prompt",
      "discovery_csv_download",
      "discovery_school_opened",
      "shortlist_pin",
      "shortlist_open",
      "shortlist_shared_view",
    ]);
    const { track } = await import("@vercel/analytics");
    trackDiscovery("shortlist_pin", shortlistPinPayload("browse", "unpin", 0));
    expect(track).toHaveBeenCalledWith("shortlist_pin", { surface: "browse", action: "unpin", count_bucket: "0" });
  });

  it("strips school ids from the Compare dossier analytics that /browse still hosts", () => {
    const browser = src("components/SchoolBrowser.tsx");
    expect(browser).not.toMatch(/school_id: row\.school_id|schoolId: row\.school_id/);
  });

  // Every analytics call in the comparison /browse hosts, read from source:
  // each payload is the balanced-paren argument list after the call name.
  function analyticsCalls(code: string): string[] {
    const calls: string[] = [];
    for (const m of code.matchAll(/\b(trackEvent|trackSourceOpened|trackDownload|track)\(/g)) {
      let depth = 1;
      let i = m.index! + m[0].length;
      while (i < code.length && depth > 0) {
        if (code[i] === "(") depth++;
        else if (code[i] === ")") depth--;
        i++;
      }
      calls.push(code.slice(m.index!, i));
    }
    return calls;
  }

  it("sends no school identifier from any analytics call in SchoolBrowser or ComparisonDossier", () => {
    const identifier = /\b(school_id|schoolId|slug|unitid|doc_id|docId|school_name|schoolName|ipeds_id|name)\s*:|row\.(school_id|school_name|doc_id)|hero\.school_id|\bslugs?\b(?!\.length)/;
    let seen = 0;
    for (const file of ["components/SchoolBrowser.tsx", "components/ComparisonDossier.tsx"]) {
      for (const call of analyticsCalls(src(file))) {
        seen++;
        expect(call, `${file}: ${call}`).not.toMatch(identifier);
      }
    }
    // The scan found the calls it is meant to guard (sort, page, source, export, deep link…).
    expect(seen).toBeGreaterThanOrEqual(10);
  });

  it("the payload scan catches an identifier if one is put back", () => {
    const bad = `trackSourceOpened({ surface: "x", schoolId: row.school_id, cdsYear: row.canonical_year })`;
    expect(analyticsCalls(bad)[0]).toMatch(/schoolId\s*:/);
  });
});
