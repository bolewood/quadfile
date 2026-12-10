import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { searchCatalog } from "../discovery-ranker";
import type { DiscoveryDatasetFile, DiscoveryManifest } from "../discovery-types";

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

  it("breaks ties by universe before enrollment", () => {
    const broward = catalog.find((s) => s.slug === "broward-college");
    const got = searchCatalog(catalog, "bc", 10).map((s) => s.slug);
    expect(got[0]).toBe("boston-college");
    if (broward) expect(broward.universe).toBe("extended");
  });
});
