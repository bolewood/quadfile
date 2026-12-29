import { beforeEach, describe, expect, it, vi } from "vitest";
import cases from "../../../tests/fixtures/latest_report_cases.json";

// The school page's own read path, over the shared fixture: only the database
// client and Next's data cache are replaced.
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ unstable_cache: (fn: () => unknown) => fn }));
vi.mock("./supabase-friendly-api", () => ({ friendlyApiSupabase: {} }));

const manifest = cases.documents.map((d) => ({
  ...d,
  document_id: d.id,
  canonical_year: d.detected_year ?? d.cds_year,
  source_storage_path: `${d.id}.pdf`, // tells the documents apart in a fallback row
}));

// Like PostgREST, the mock returns only the columns a query selects, so an
// unselected flag cannot be filtered on.
vi.mock("./supabase", () => ({
  STORAGE_BASE_URL: "https://example.test/sources",
  supabase: {
    from: (table: string) => {
      const tables: Record<string, Array<Record<string, unknown>>> = {
        cds_manifest: manifest,
        institution_slug_crosswalk: cases.crosswalk,
      };
      let rows = tables[table] ?? [];
      let columns: string[] | null = null;
      const data = () =>
        columns ? rows.map((r) => Object.fromEntries(columns!.map((c) => [c, r[c]]))) : rows;
      const query = {
        select: (list = "*") => ((columns = list === "*" ? null : list.split(",").map((c) => c.trim())), query),
        order: () => query,
        gte: () => query,
        range: (from: number, to: number) => Promise.resolve({ data: data().slice(from, to + 1), error: null }),
        in: (column: string, values: unknown[]) => ((rows = rows.filter((r) => values.includes(r[column]))), query),
        is: (column: string, value: unknown) => ((rows = rows.filter((r) => r[column] === value)), query),
        not: (column: string, _op: string, list: string) => (
          (rows = rows.filter((r) => !list.slice(1, -1).split(",").includes(r[column] as string))),
          query
        ),
        then: (resolve: (result: unknown) => unknown) => Promise.resolve({ data: data(), error: null }).then(resolve),
      };
      return query;
    },
  },
}));

import { latestValidReport } from "./latest-report";
import { newestCdsYear } from "./cautions";
import { loadBrowserRowsForSchools } from "./browse-schools-server";
import { latestPrimaryDoc } from "./public-data";
import { aggregateSchools, fetchSchoolDocuments, fetchServedManifest, resetSchoolQueryCachesForTests } from "./queries";
import sitemap from "@/app/sitemap";
import SchoolsPage from "@/app/schools/page";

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

describe("latest valid report: the other read paths", () => {
  beforeEach(() => resetSchoolQueryCachesForTests());

  it("the school directory dates each school the same way", async () => {
    const schools = aggregateSchools(await fetchServedManifest());
    const latest = Object.fromEntries(schools.map((s) => [s.school_id, s.latest_year]));
    for (const [school, want] of expected) {
      expect([school, latest[school] ?? null]).toEqual([school, want.year]);
    }
  });

  it("the sitemap lists no year the school page rejects", async () => {
    const urls = (await sitemap()).map((entry) => entry.url.replace(/^.*\/schools\//, ""));
    expect(urls).toContain("own-blank/2024-25");
    expect(urls).not.toContain("own-blank/2025-26");
    expect(urls).not.toContain("flag-future/2025-26");
    // Alias slugs redirect: their years are listed under the serving school.
    expect(urls).toContain(`merged/${cases.expected.merged.year}`);
    const redirected = ["merged-old-name", "own-blank-alias"];
    expect(urls.filter((url) => redirected.includes(url.split("/")[0]))).toEqual([]);
  });

  it("the /schools page merges aliases before it hides flagged files", async () => {
    type Node = { props?: { schools?: { school_id: string; latest_year: string }[]; children?: unknown } };
    const find = (node: unknown): { school_id: string; latest_year: string }[] | undefined => {
      if (Array.isArray(node)) return node.map(find).find(Boolean);
      const props = (node as Node | null)?.props;
      return props?.schools ?? (props ? find(props.children) : undefined);
    };
    const schools = find(await SchoolsPage()) ?? [];
    const latest = Object.fromEntries(schools.map((s) => [s.school_id, s.latest_year]));
    for (const [school, want] of expected) {
      expect([school, latest[school] ?? null]).toEqual([school, want.year]);
    }
    expect(latest["own-blank-alias"]).toBeUndefined();
  });

  // Browse's fallback row for a school with nothing projected. It is scoped to
  // whole-institution filings.
  it.each([
    ["merged", "a newest year filed only under an alias"],
    ["hidden", "a newer removed or withdrawn row"],
    ["flag-blank", "a newer blank template"],
    ["flag-future", "a newer unlisted flag"],
    ["own-blank", "the school's own blank row wins its slot"],
  ])("/browse fallback, %s: %s", async (school) => {
    const want = cases.expected[school as keyof typeof cases.expected];
    const { rows } = await loadBrowserRowsForSchools([school]);
    expect([rows[0]?.canonical_year, rows[0]?.school_id]).toEqual([want.year, school]);
    expect(rows[0]?.archive_url).toContain(`${want.document_id}.pdf`);
  });

  it("latestPrimaryDoc returns nothing rather than a hidden document", () => {
    const hidden = manifest.filter((d) => d.data_quality_flag === "blank_template").slice(0, 1);
    expect(hidden).toHaveLength(1);
    expect(latestPrimaryDoc(hidden as never)).toBeNull();
  });
});
