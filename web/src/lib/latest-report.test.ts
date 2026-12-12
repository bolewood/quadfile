import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../tests/fixtures/latest_report_cases.json";

// The school page's own read path, over the shared fixture: only the database
// client and Next's data cache are replaced.
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));

const manifest = cases.documents.map((d) => ({
  ...d,
  document_id: d.id,
  canonical_year: d.detected_year ?? d.cds_year,
}));

vi.mock("./supabase", () => ({
  STORAGE_BASE_URL: "https://example.test/sources",
  supabase: {
    from: (table: string) => {
      let rows: Array<Record<string, unknown>> = table === "cds_manifest" ? manifest : cases.crosswalk;
      const query = {
        select: () => query,
        order: () => query,
        range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
        in: (column: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[column]))), query),
        is: (column: string, value: unknown) => ((rows = rows.filter((r) => r[column] === value)), query),
        not: (column: string, _op: string, list: string) => (
          (rows = rows.filter((r) => !list.slice(1, -1).split(",").includes(r[column] as string))),
          query
        ),
        then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve),
      };
      return query;
    },
  },
}));

import { latestValidReport } from "./latest-report";
import { newestCdsYear } from "./cautions";
import { fetchSchoolDocuments, resetSchoolQueryCachesForTests } from "./queries";

const expected = Object.entries(cases.expected);

describe("latest valid report: the school page agrees with the SQL definition", () => {
  beforeEach(() => resetSchoolQueryCachesForTests());

  it.each(expected)("%s", async (school, want) => {
    const docs = await fetchSchoolDocuments(school);
    const latest = latestValidReport(docs);
    expect(latest ? [latest.canonical_year, latest.document_id] : null).toEqual(
      want.year === null ? null : [want.year, want.document_id],
    );

    // The newest year among everything the page lists is the same year.
    expect(newestCdsYear(docs.map((d) => d.canonical_year))).toBe(want.year);
  });
});

describe("latestValidReport on unfiltered rows", () => {
  const row = (canonical_year: string, data_quality_flag: string | null) => ({
    canonical_year,
    data_quality_flag,
    sub_institutional: null,
  });

  it.each(["blank_template", "wrong_file"])("never picks a %s document", (flag) => {
    expect(latestValidReport([row("2025-26", flag), row("2024-25", null)])?.canonical_year).toBe("2024-25");
  });
});
