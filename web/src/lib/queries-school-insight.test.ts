import { beforeEach, describe, expect, it, vi } from "vitest";

const supabaseMocks = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("./supabase", () => ({
  supabase: { from: supabaseMocks.from },
  STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources",
}));

import { fetchSchoolInsight } from "./queries";
import { PUBLIC_INSIGHT_SELECT } from "./school-insights";

type Result = { data: unknown; error: { code?: string; message: string } | null; status: number };

function mockTable(result: Result) {
  const calls = { table: "", select: "", eq: [] as [string, unknown][], limit: null as number | null };
  const query = {
    eq: vi.fn((column: string, value: unknown) => {
      calls.eq.push([column, value]);
      return query;
    }),
    limit: vi.fn((n: number) => {
      calls.limit = n;
      return query;
    }),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
  };
  supabaseMocks.from.mockImplementation((table: string) => {
    calls.table = table;
    return {
      select: vi.fn((columns: string) => {
        calls.select = columns;
        return query;
      }),
    };
  });
  return calls;
}

const published = {
  school_id: "example",
  paragraph_text: "Example College admitted 24% of applicants in 2025-26, down from 31% in 2021-22.",
  source_summary: "Common Data Set, 2021-22 to 2025-26.",
  updated_with_cds_year: "2025-26",
  published_at: "2026-12-04T00:00:00Z",
  public_visible: true,
};

describe("fetchSchoolInsight", () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns the published row, asking school_insights for public rows only", async () => {
    const calls = mockTable({ data: { ...published, tagged_text: "24%{admit_rate}" }, error: null, status: 200 });
    await expect(fetchSchoolInsight("example")).resolves.toEqual({ insight: published, taggedText: "24%{admit_rate}" });
    expect(calls.table).toBe("school_insights");
    // One read for both, so the paragraph and its tags cannot be cached apart.
    expect(calls.select).toBe(`${PUBLIC_INSIGHT_SELECT}, tagged_text`);
    expect(PUBLIC_INSIGHT_SELECT).not.toContain("tagged_text");
    expect(supabaseMocks.from).toHaveBeenCalledTimes(1);
    expect(calls.eq).toEqual([
      ["school_id", "example"],
      ["public_visible", true],
    ]);
    expect(calls.limit).toBe(1);
  });

  it("returns null for a hidden row or a blank paragraph, even if one comes back", async () => {
    mockTable({ data: { ...published, public_visible: false }, error: null, status: 200 });
    await expect(fetchSchoolInsight("example")).resolves.toBeNull();
    mockTable({ data: { ...published, paragraph_text: "   " }, error: null, status: 200 });
    await expect(fetchSchoolInsight("example")).resolves.toBeNull();
    mockTable({ data: null, error: null, status: 200 });
    await expect(fetchSchoolInsight("example")).resolves.toBeNull();
  });

  it("returns null before the migration is applied (PGRST205, 42P01)", async () => {
    mockTable({
      data: null,
      error: { code: "PGRST205", message: "Could not find the table 'public.school_insights' in the schema cache" },
      status: 404,
    });
    await expect(fetchSchoolInsight("example")).resolves.toBeNull();
    mockTable({ data: null, error: { code: "42P01", message: 'relation "school_insights" does not exist' }, status: 400 });
    await expect(fetchSchoolInsight("example")).resolves.toBeNull();
  });

  it("throws on other errors, like the other hub queries", async () => {
    mockTable({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" }, status: 500 });
    await expect(fetchSchoolInsight("example")).rejects.toThrow(/fetchSchoolInsight/);
  });
});
