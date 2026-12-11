import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURED_QUADS, pickDailyQuad, quadForSchool } from "./featured-quads";

const PUBLIC_DIR = join(process.cwd(), "public");

describe("featured-quads registry", () => {
  it("points every quad at existing WebP and JPEG assets with open licenses", () => {
    expect(FEATURED_QUADS.length).toBeGreaterThanOrEqual(10);
    const seenSlugs = new Set<string>();
    for (const q of FEATURED_QUADS) {
      expect(seenSlugs.has(q.schoolSlug)).toBe(false);
      seenSlugs.add(q.schoolSlug);
      expect(q.schoolSlug).toMatch(/^[a-z0-9-]+$/);
      expect(existsSync(join(PUBLIC_DIR, q.webpSrc.replace(/^\//, "")))).toBe(true);
      expect(existsSync(join(PUBLIC_DIR, q.jpgSrc.replace(/^\//, "")))).toBe(true);
      expect(q.license).toMatch(/^(Public Domain|CC0|CC BY(-SA)? \d\.\d)$/);
      expect(q.commonsUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
      expect(q.alt.length).toBeGreaterThan(20);
    }
  });

  it("rotates deterministically by UTC day across the full catalog", () => {
    const seen = new Set<string>();
    for (let day = 1; day <= FEATURED_QUADS.length; day++) {
      const pick = pickDailyQuad(new Date(Date.UTC(2026, 11, day)));
      seen.add(pick.schoolSlug);
    }
    expect(seen.size).toBe(FEATURED_QUADS.length);
  });

  it("resolves quads by canonical school slug", () => {
    expect(quadForSchool("unc")?.placeName).toBe("Polk Place");
    expect(quadForSchool("nonexistent-college")).toBeNull();
  });
});
