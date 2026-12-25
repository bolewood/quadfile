import { readFileSync } from "node:fs";
import path from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./supabase", () => ({ STORAGE_BASE_URL: "https://example.test/storage", supabase: {} }));
vi.mock("./queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./queries")>()),
  fetchSiteStats: vi.fn(async () => ({ scorecard_data_year: "2022-23" })),
}));

import { H2_COHORTS } from "./api-field-guide";
import { DERIVED_DATA_LICENSE_SENTENCE, SOURCE_OWNERSHIP_SENTENCE } from "./data-license";
import { LLMS_TXT } from "./llms-txt";

const ROOT = path.resolve(__dirname, "../../..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

type Field = { question_number: string; question: string; cohort: string; unit_load: string; category: string; residency: string };
const schema = (year: string): Field[] => JSON.parse(read(`schemas/cds_schema_${year}.json`)).fields;
const field = (fields: Field[], id: string) => fields.find((row) => row.question_number === id)!;

/** What the docs claim, checked against the schemas, the year mapping and the table constraint. */
describe("raw API field guide", () => {
  let apiText = "";
  beforeAll(async () => {
    const { default: ApiDocsPage } = await import("../app/api/page");
    apiText = renderToStaticMarkup(await ApiDocsPage());
  });

  it("uses field-number examples that hold in the schemas and the year mapping", () => {
    const y24 = schema("2024_25");
    const y25 = schema("2025_26");
    expect(field(y24, "C.120")).toMatchObject({ category: "Applied", residency: "In-State" });
    expect(field(y25, "C.120")).toMatchObject({ category: "Admitted", residency: "In-State" });
    expect(field(y24, "C.126")).toMatchObject({ category: "Applied", residency: "Nonresidents" });
    expect(field(y25, "C.126")).toMatchObject({ category: "Admitted", residency: "Nonresidents" });
    const mapping: { field_id: string; canonical_field_id: string | null; equivalence_kind: string }[] = JSON.parse(
      read("schemas/cds_schema_2024_25-to-2025_26.diff.json"),
    ).fields;
    const mapped = (id: string) => mapping.find((row) => row.field_id === id)?.canonical_field_id;
    expect(mapped("C.121")).toBe("C.120");
    expect(mapped("C.2106")).toBe("C.2110");
    // The documented limit: unmatched questions carry no canonical number.
    const unmatched = mapping.filter((row) => row.equivalence_kind !== "direct");
    expect(unmatched.length).toBeGreaterThan(0);
    expect(unmatched.every((row) => row.canonical_field_id === null)).toBe(true);
  });

  it("warns above the resource list, and gives the cross-year filter on both surfaces", () => {
    const warning = apiText.indexOf('href="#field-numbering"');
    expect(warning).toBeGreaterThan(-1);
    expect(warning).toBeLessThan(apiText.indexOf("GET /rest/v1/"));
    expect(apiText).toContain('id="field-numbering"');
    for (const text of [apiText, LLMS_TXT]) {
      expect(text).toContain("canonical_field_id");
      expect(text).toContain("schema_version=in.(2024-25,2025-26)");
    }
  });

  it("documents exactly the value_status values the table allows", () => {
    const sql = read("supabase/migrations/20260426120000_queryable_browser_backend.sql");
    const constraint = /cds_fields_value_status_valid\s+CHECK \(value_status IN \(([^)]*)\)/.exec(sql)![1];
    const statuses = [...constraint.matchAll(/'(\w+)'/g)].map((match) => match[1]);
    expect(statuses).toHaveLength(4);
    for (const status of statuses) {
      expect(apiText).toContain(`>${status}</code>`);
      expect(LLMS_TXT).toContain(`\`${status}\`:`);
    }
  });

  it("labels the three H2 and H2A blocks, in every supported form year", () => {
    const expected = [
      ["First-time, first-year", "FT"],
      ["Undergraduates", "FT"],
      ["Undergraduates", "PT"],
    ];
    for (const year of ["2024_25", "2025_26", "2026_27"]) {
      const fields = schema(year);
      for (const key of ["h2", "h2a"] as const) {
        const blocks = H2_COHORTS.map((row) => {
          const [from, to] = row[key].split("–").map((id) => fields.findIndex((f) => f.question_number === id));
          return fields.slice(from, to + 1);
        });
        const labels = (block: Field[]) => block.map((row) => row.question.slice(0, 40));
        blocks.forEach((block, i) => {
          expect(block).toHaveLength(key === "h2" ? 13 : 4);
          // H2A's part-time cells are typed FT in the schema file, so its load is not checked.
          expect(block.every((row) => row.cohort === expected[i][0])).toBe(true);
          if (key === "h2") expect(block.every((row) => row.unit_load === expected[i][1])).toBe(true);
          expect(labels(block)).toEqual(labels(blocks[0]));
        });
      }
    }
    for (const row of H2_COHORTS) {
      for (const text of [apiText, LLMS_TXT]) {
        expect(text).toContain(row.cohort);
        expect(text).toContain(row.h2);
        expect(text).toContain(row.h2a);
      }
    }
  });

  it("names every C7 column, the key's location, and the license split", () => {
    const columns = [
      ...new Set(read("tools/browser_backend/project_browser_data.py").match(/"c7\d\d_\w+_factor"/g)!.map((c) => c.slice(1, -1))),
    ];
    expect(columns).toHaveLength(5);
    expect(apiText).toContain('id="anon-key"');
    expect(LLMS_TXT).toContain("/api#anon-key");
    for (const text of [apiText.replaceAll("&#x27;", "'"), LLMS_TXT]) {
      for (const column of columns) expect(text).toContain(column);
      expect(text).toContain(DERIVED_DATA_LICENSE_SENTENCE);
      expect(text).toContain(SOURCE_OWNERSHIP_SENTENCE);
    }
  });
});
