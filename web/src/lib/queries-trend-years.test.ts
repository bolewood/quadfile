import { beforeEach, describe, expect, it, vi } from "vitest";

const supabaseMocks = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("./supabase", () => ({
  supabase: { from: supabaseMocks.from },
  STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources",
}));

import { fetchSchoolTrendYears, isMissingRelationError } from "./queries";
import { SCHOOL_TREND_YEARS_SELECT } from "./trend-years";

type Result = { data: unknown; error: { code?: string; message: string } | null; status: number };

function mockTable(result: Result) {
  const calls = { table: "", select: "", eq: [] as [string, unknown][], order: [] as string[] };
  const query = {
    eq: vi.fn((column: string, value: unknown) => {
      calls.eq.push([column, value]);
      return query;
    }),
    order: vi.fn((column: string) => {
      calls.order.push(column);
      return calls.order.length === 2 ? Promise.resolve(result) : query;
    }),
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

describe("fetchSchoolTrendYears", () => {
  beforeEach(() => vi.clearAllMocks());

  it("reads passing rows for one school from school_trend_years", async () => {
    const calls = mockTable({
      data: [{ school_id: "example", metric_key: "admit_rate", year_start: 2025, value_numeric: "0.24" }],
      error: null,
      status: 200,
    });
    const rows = await fetchSchoolTrendYears("example");
    expect(calls.table).toBe("school_trend_years");
    expect(calls.select).toBe(SCHOOL_TREND_YEARS_SELECT);
    expect(calls.eq).toEqual([
      ["school_id", "example"],
      ["gate_status", "passed"],
    ]);
    // PostgREST may return numeric columns as strings.
    expect(rows[0].value_numeric).toBe(0.24);
  });

  it("returns [] before the migration is applied (PGRST205)", async () => {
    mockTable({
      data: null,
      error: { code: "PGRST205", message: "Could not find the table 'public.school_trend_years' in the schema cache" },
      status: 404,
    });
    await expect(fetchSchoolTrendYears("example")).resolves.toEqual([]);
  });

  it("returns [] for a Postgres missing-relation error (42P01) or a bare 404", async () => {
    mockTable({ data: null, error: { code: "42P01", message: 'relation "school_trend_years" does not exist' }, status: 400 });
    await expect(fetchSchoolTrendYears("example")).resolves.toEqual([]);
    mockTable({ data: null, error: { message: "Not Found" }, status: 404 });
    await expect(fetchSchoolTrendYears("example")).resolves.toEqual([]);
  });

  it("returns [] when the school has no rows yet", async () => {
    mockTable({ data: [], error: null, status: 200 });
    await expect(fetchSchoolTrendYears("example")).resolves.toEqual([]);
    mockTable({ data: null, error: null, status: 200 });
    await expect(fetchSchoolTrendYears("example")).resolves.toEqual([]);
  });

  it("still throws on other errors, like the other hub queries", async () => {
    mockTable({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" }, status: 500 });
    await expect(fetchSchoolTrendYears("example")).rejects.toThrow(/fetchSchoolTrendYears/);
  });

  it("recognizes missing-relation errors only", () => {
    expect(isMissingRelationError(null)).toBe(false);
    expect(isMissingRelationError({ code: "PGRST205" })).toBe(true);
    expect(isMissingRelationError({ code: "42P01" })).toBe(true);
    expect(isMissingRelationError({ code: "PGRST116" }, 406)).toBe(false);
  });
});
