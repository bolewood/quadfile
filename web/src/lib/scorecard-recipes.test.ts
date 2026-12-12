import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// PRD 050: a published cohort query must not mix in rows the current release dropped.

const root = path.resolve(__dirname, "../../..");
const FILTER = "or=(is_current_release.is.true,release_id.is.null)";
const files = ["web/src/app/recipes", "docs/recipes"].flatMap((dir) =>
  readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
    .filter((file) => /\.(tsx|md)$/.test(file) && !file.includes(".test."))
    .map((file) => path.join(dir, file)),
);
const queries = files.flatMap((file) =>
  (readFileSync(path.join(root, file), "utf8").match(/rest\/v1\/(scorecard_summary|school_merit_profile|cds_scorecard)\?[^']*/g) ?? []).map(
    (query) => ({ file, query }),
  ),
);

describe("recipe example queries", () => {
  it("cover both recipe pages and the written recipe", () => {
    expect(new Set(queries.map((q) => q.file)).size).toBe(3);
    expect(queries.length).toBe(9);
  });

  it("ask for current-release rows only", () => {
    expect(queries.filter((q) => !q.query.includes(FILTER))).toEqual([]);
  });
});

describe("/api column lists", () => {
  const page = readFileSync(path.join(root, "web/src/app/api/page.tsx"), "utf8");

  it.each([
    ["school_merit_profile", ["release_id", "is_current_release", "current_release_id"]],
    ["cds_scorecard", ["release_id", "is_current_release", "current_release_id"]],
    ["scorecard_summary", ["release_id", "is_current_release"]],
  ])("%s documents its release columns", (name, columns) => {
    const start = page.indexOf(`name="${name}"`);
    const fields = page.slice(page.indexOf("allFields", start), page.indexOf("]", page.indexOf("allFields", start)));
    expect(start).toBeGreaterThan(-1);
    for (const column of columns) expect(fields).toContain(`"${column}"`);
  });
});
