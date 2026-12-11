import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import webManifest from "@/data/campus-quads.json";
import {
  ALL_QUADS,
  FEATURED_QUADS,
  HOMEPAGE_QUADS,
  STARTER_QUADS,
  interleaveByRegion,
  pickDailyQuad,
  quadForSchool,
} from "./featured-quads";

const PUBLIC_DIR = join(process.cwd(), "public");
const REPO_MANIFEST = join(process.cwd(), "..", "data", "campus-quads.json");
const WEB_MANIFEST = join(process.cwd(), "src", "data", "campus-quads.json");
const API_HOST = /api\.(quadfile\.org|collegedata\.fyi)/i;
const CC_DEED = /^https:\/\/creativecommons\.org\/(licenses\/by(-sa)?\/\d\.\d|publicdomain\/zero\/1\.0)\/$/;

describe("featured-quads registry", () => {
  it("keeps the web copy of the manifest byte-identical to data/campus-quads.json", () => {
    expect(readFileSync(WEB_MANIFEST, "utf8")).toBe(readFileSync(REPO_MANIFEST, "utf8"));
  });

  it("points every starter quad at existing WebP and JPEG assets", () => {
    expect(STARTER_QUADS).toHaveLength(11);
    for (const q of STARTER_QUADS) {
      expect(existsSync(join(PUBLIC_DIR, q.webpSrc.replace(/^\//, "")))).toBe(true);
      expect(existsSync(join(PUBLIC_DIR, q.jpgSrc.replace(/^\//, "")))).toBe(true);
    }
  });

  it("serves manifest photos from the campus-photos bucket, never the API host", () => {
    const manifestQuads = ALL_QUADS.filter((q) => !STARTER_QUADS.includes(q));
    expect(manifestQuads.length).toBe(webManifest.photos.length);
    for (const q of manifestQuads) {
      expect(q.webpSrc).toMatch(/\/storage\/v1\/object\/public\/campus-photos\/quads\/[a-z0-9-]+\.[0-9a-f]{8}\.webp$/);
      expect(q.jpgSrc).toMatch(/\/storage\/v1\/object\/public\/campus-photos\/quads\/[a-z0-9-]+\.[0-9a-f]{8}\.jpg$/);
      expect([q.width, q.height]).toEqual([960, 640]);
    }
    for (const q of ALL_QUADS) {
      for (const url of [q.webpSrc, q.jpgSrc, q.commonsUrl, q.licenseUrl ?? ""]) {
        expect(url).not.toMatch(API_HOST);
      }
    }
  });

  it("gives every quad a unique slug and complete, open-license attribution", () => {
    const seen = new Set<string>();
    for (const q of ALL_QUADS) {
      expect(seen.has(q.schoolSlug)).toBe(false);
      seen.add(q.schoolSlug);
      expect(q.schoolSlug).toMatch(/^[a-z0-9-]+$/);
      expect(q.width / q.height).toBeCloseTo(1.5, 5);
      expect(q.license).toMatch(/^(Public Domain|CC0( 1\.0)?|CC BY(-SA)? \d\.\d)$/);
      expect(q.commonsUrl).toMatch(/^https:\/\/commons\.wikimedia\.org\/wiki\/File:/);
      expect(q.alt.length).toBeGreaterThan(20);
      expect(q.author.trim()).not.toBe("");
      if (q.license.startsWith("CC")) {
        expect(q.licenseUrl).toMatch(CC_DEED);
      } else {
        expect(q.licenseUrl).toBeNull();
      }
      if (/^CC BY(-SA)? /.test(q.license)) {
        // The deed matches the label: "CC BY-SA 3.0" -> /licenses/by-sa/3.0/.
        const [, kind, version] = q.license.match(/^CC (BY(?:-SA)?) (\d\.\d)$/)!;
        expect(q.licenseUrl).toBe(`https://creativecommons.org/licenses/${kind.toLowerCase()}/${version}/`);
      }
    }
  });

  it("resolves all starter and manifest schools by canonical slug", () => {
    const starterSlugs = new Set(STARTER_QUADS.map((q) => q.schoolSlug));
    const netNewManifest = webManifest.photos.filter((r) => !starterSlugs.has(r.school_id)).length;
    expect(ALL_QUADS).toHaveLength(STARTER_QUADS.length + netNewManifest);
    expect(ALL_QUADS.length).toBeGreaterThanOrEqual(600);
    for (const q of ALL_QUADS) expect(quadForSchool(q.schoolSlug)).toBe(q);
    for (const slug of ["unc", "goshen-college", "scripps-college", "colorado-college", "uc-irvine", "wesleyan-university", "virginia-tech"]) {
      expect(quadForSchool(slug)?.schoolSlug).toBe(slug);
    }
    expect(quadForSchool("unc")?.placeName).toBe("Polk Place");
    expect(quadForSchool("goshen-college")?.jpgSrc).toBe("/about/goshen-college-gate.jpg");
    expect(quadForSchool("nonexistent-college")).toBeNull();
  });

  it("puts the 11 starters and every homepage-eligible manifest photo on the homepage", () => {
    const eligible = webManifest.photos.filter((row) => row.homepage_eligible).map((row) => row.school_id);
    expect(HOMEPAGE_QUADS.length).toBeGreaterThanOrEqual(27);
    expect(HOMEPAGE_QUADS).toHaveLength(11 + eligible.length);
    expect(FEATURED_QUADS).toBe(HOMEPAGE_QUADS);
    const slugs = HOMEPAGE_QUADS.map((q) => q.schoolSlug);
    for (const q of STARTER_QUADS) expect(slugs).toContain(q.schoolSlug);
    for (const slug of eligible) expect(slugs).toContain(slug);
    expect(slugs).not.toContain("uc-irvine"); // not homepage-eligible
    expect(HOMEPAGE_QUADS[0].schoolSlug).toBe("unc");
  });

  it("interleaves manifest photos so neighbours come from different regions", () => {
    const manifestOnHome = HOMEPAGE_QUADS.filter((q) => !STARTER_QUADS.includes(q));
    const ordered = interleaveByRegion(manifestOnHome);
    expect(ordered).toEqual(manifestOnHome);
    const state = (q: (typeof ordered)[number]) => q.location.split(",").pop()!.trim();
    let sameStateNeighbours = 0;
    for (let i = 1; i < ordered.length; i++) if (state(ordered[i]) === state(ordered[i - 1])) sameStateNeighbours++;
    expect(sameStateNeighbours).toBe(0);
  });

  it("rotates deterministically by UTC day across the full homepage list", () => {
    const seen = new Set<string>();
    for (let day = 0; day < HOMEPAGE_QUADS.length; day++) {
      const date = new Date(Date.UTC(2026, 11, 1) + day * 86_400_000);
      const pick = pickDailyQuad(date);
      expect(pick).toBeDefined();
      expect(pickDailyQuad(new Date(date.getTime() + 12 * 3_600_000))).toBe(pick);
      seen.add(pick.schoolSlug);
    }
    expect(seen.size).toBe(HOMEPAGE_QUADS.length);
    // Far past and future dates never fall off the list.
    for (const d of [new Date(0), new Date(Date.UTC(1999, 0, 1)), new Date(Date.UTC(2100, 6, 4))]) {
      expect(HOMEPAGE_QUADS).toContain(pickDailyQuad(d));
    }
  });
});
