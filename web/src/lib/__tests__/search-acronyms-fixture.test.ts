import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { searchCatalog } from "../discovery-ranker";
import type { DiscoveryDatasetFile, DiscoveryManifest } from "../discovery-types";
import { makeSchool } from "./discovery-test-school";

// The shared school-search fixture (issue #680). tools/acronyms/test_acronyms.py
// checks the same queries against the search_institutions RPC ranking.
interface FixtureCase {
  query: string;
  expected_first: string;
  expected_in_top_3?: string[];
}

const REPO = join(__dirname, "../../../..");
const DATA_DIR = join(REPO, "web/public/data/discovery/v1");
const manifest = JSON.parse(readFileSync(join(DATA_DIR, "manifest.json"), "utf8")) as DiscoveryManifest;
const read = (file: string) => (JSON.parse(readFileSync(join(DATA_DIR, file), "utf8")) as DiscoveryDatasetFile).schools;
// Quick-Add searches core plus extended unless specialty schools are excluded.
const catalog = [...read(manifest.files.core.file), ...read(manifest.files.extended.file)];
const fixture = JSON.parse(readFileSync(join(REPO, "data/search-acronym-fixture.json"), "utf8")) as {
  queries: FixtureCase[];
};

describe("Quick-Add search: shared acronym fixture", () => {
  it("has the cases it promises", () => {
    expect(fixture.queries.length).toBeGreaterThanOrEqual(50);
  });

  it.each(fixture.queries)("$query → $expected_first", ({ query, expected_first, expected_in_top_3 }) => {
    const got = searchCatalog(catalog, query, 10).map((s) => s.slug);
    expect(got[0]).toBe(expected_first);
    for (const slug of expected_in_top_3 ?? []) expect(got.slice(0, 3)).toContain(slug);
  });

  it("puts Boston College first on bc over the whole catalog", () => {
    expect(searchCatalog(catalog, "bc", 10)[0]?.slug).toBe("boston-college");
  });
});

describe("searchCatalog tie-breaks (synthetic)", () => {
  // Same tier (both carry the exact alias "bc"); the extended school is larger,
  // so only the universe tie-break can put the core school first.
  const core = makeSchool(1, { slug: "core-school", name: "Core School", aliases: ["bc"], universe: "core", ug: 5000 });
  const extended = makeSchool(2, {
    slug: "extended-school",
    name: "Extended School",
    aliases: ["bc"],
    universe: "extended",
    extended_reasons: ["special_focus"],
    ug: 30000,
  });

  it("ranks core before extended at the same tier, whatever the enrollment", () => {
    expect(searchCatalog([extended, core], "bc").map((s) => s.unitid)).toEqual([1, 2]);
    expect(searchCatalog([core, extended], "bc").map((s) => s.unitid)).toEqual([1, 2]);
  });

  it("then bachelor's degrees, then enrollment, within one universe", () => {
    const bigCore = makeSchool(3, { slug: "big-core", name: "Big Core", aliases: ["bc"], universe: "core", ug: 9000 });
    expect(searchCatalog([core, bigCore], "bc").map((s) => s.unitid)).toEqual([3, 1]);
    const moreDegrees = makeSchool(6, { slug: "deg", name: "Deg U", aliases: ["bc"], universe: "core", ug: 4000, bachelors: 2000 });
    expect(searchCatalog([bigCore, moreDegrees], "bc").map((s) => s.unitid)).toEqual([6, 3]);
  });

  it("matches compact forms of slugs and aliases at tier 0", () => {
    const wm = makeSchool(4, { slug: "william-and-mary", name: "William & Mary", aliases: ["wm"], ug: 7000 });
    const other = makeSchool(5, { slug: "wm-college", name: "WM College", ug: 50000 });
    expect(searchCatalog([other, wm], "w&m")[0]?.unitid).toBe(4);
    expect(searchCatalog([other, wm], "W-M")[0]?.unitid).toBe(4);
  });
});
