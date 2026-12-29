// PRD 041: the trend projection must carry the same C1 numbers the site
// shows. Parity is checked against the real code paths, not copies:
//   - gatedYearFacts (acceptance-history-data.ts), the hub and year-page gate,
//     run here with the query layer mocked to serve the same extracts;
//   - buildAcceptanceHistory (acceptance-history.ts), the /acceptance-rate page.
// The two surfaces differ by design in one case (the hub gate keeps a
// projected row that IPEDS corroborates over a printed reading); the builder
// matches the hub there and reports the year, and this test pins that.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queryMocks = vi.hoisted(() => ({
  fetchExtract: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolYearFacts: vi.fn(),
}));
vi.mock("./queries", () => queryMocks);

import { gatedYearFacts } from "./acceptance-history-data";
import { buildAcceptanceHistory, type BrowserCounts, type HistoryExtract } from "./acceptance-history";
import { buildSchoolTrendRows, type SchoolTrendInput } from "./trend-gates";
import {
  LEVEL_ONLY_METRICS,
  SCHOOL_TREND_YEARS_COLUMNS,
  TREND_GATE_STATUSES,
  TREND_METRIC_KEYS,
  TREND_SOURCES,
  TREND_UNITS,
  segmentChange,
  sparklineSegment,
  trendSeries,
  type SchoolTrendYearRow,
} from "./trend-years";
import type { SchoolYearFacts } from "./school-summary";
import { doc, extract2526, federalAdmissions, schoolInput, type FederalFact } from "./__fixtures__/trend-fixtures";

// ── Parity ──────────────────────────────────────────────────────────────────

type Year = {
  year: string;
  /** Printed counts in the extract, or null for an extract with no C1 table. */
  printed: [number, number, number | null] | null;
  /** The projected browser row, or null when the year predates the browser tables. */
  browser: [number | null, number | null, number | null] | null;
};

type Scenario = { name: string; schoolId: string; years: Year[]; federal: FederalFact[] };

const SCENARIOS: Scenario[] = [
  {
    name: "pilot school, every year printed",
    schoolId: "harvard",
    federal: federalAdmissions(2024, 54_008, 1_970),
    years: [
      { year: "2025-26", printed: [47_893, 2_003, 1_675], browser: [47_893, 2_003, 1_675] },
      { year: "2024-25", printed: [54_008, 1_970, 1_647], browser: [54_000, 1_950, 1_600] },
      { year: "2023-24", printed: [56_937, 1_965, 1_645], browser: null },
      { year: "2022-23", printed: [61_221, 1_984, null], browser: null },
      { year: "2021-22", printed: [57_786, 2_318, 1_951], browser: null },
    ],
  },
  {
    name: "non-pilot: unchanged, IPEDS-accepted resolver, pre-browser years",
    schoolId: "example-college",
    // IPEDS fall 2024 matches the printed 2024-25 counts, not the projection.
    federal: federalAdmissions(2024, 30_100, 6_020),
    years: [
      { year: "2025-26", printed: [31_000, 6_100, 1_500], browser: [31_000, 6_100, 1_500] },
      { year: "2024-25", printed: [30_100, 6_020, 1_480], browser: [15_050, 3_010, 740] },
      { year: "2023-24", printed: [29_000, 5_900, 1_450], browser: null },
      { year: "2022-23", printed: null, browser: null },
    ],
  },
  {
    name: "non-pilot: IPEDS keeps the projection (the one designed hub vs history difference)",
    schoolId: "another-college",
    federal: federalAdmissions(2024, 12_000, 3_000),
    years: [
      { year: "2024-25", printed: [9_000, 2_000, 700], browser: [12_000, 3_000, 800] },
      { year: "2023-24", printed: [11_000, 2_900, 790], browser: null },
    ],
  },
  {
    name: "non-pilot: tiny adjustment, and a broken projection with no IPEDS year",
    schoolId: "third-college",
    federal: federalAdmissions(2021, 5_000, 2_500),
    years: [
      { year: "2025-26", printed: [8_000, 4_000, 900], browser: [8_003, 4_002, 900] },
      { year: "2024-25", printed: [7_900, 3_950, 880], browser: [7_900, 9_000, 880] },
    ],
  },
  {
    name: "non-pilot: insane projection and no printed table",
    schoolId: "fourth-college",
    federal: [],
    years: [{ year: "2025-26", printed: null, browser: [40, 30, 10] }],
  },
  {
    name: "administrative unit",
    schoolId: "fifth-college",
    federal: federalAdmissions(2024, 1_000, 500, [
      { field_key: "sector", value_numeric: null, value_label: "Administrative Unit", data_year: 2024 },
    ]),
    years: [{ year: "2025-26", printed: [1_000, 500, 200], browser: [1_000, 500, 200] }],
  },
  {
    name: "non-pilot: no printed table, sane projection kept (enrolled 0 and -5 are not reported)",
    schoolId: "sixth-college",
    federal: [],
    years: [
      { year: "2025-26", printed: null, browser: [9_000, 3_000, 0] },
      { year: "2024-25", printed: null, browser: [8_800, 2_900, -5] },
    ],
  },
  {
    name: "non-pilot: both agree with IPEDS, the projection is closer",
    schoolId: "seventh-college",
    federal: federalAdmissions(2025, 10_000, 2_000),
    years: [{ year: "2025-26", printed: [10_500, 2_100, 600], browser: [10_050, 2_010, 600] }],
  },
  {
    name: "non-pilot: IPEDS usable, neither reading agrees",
    schoolId: "eighth-college",
    federal: federalAdmissions(2025, 10_000, 2_000),
    years: [{ year: "2025-26", printed: [20_000, 4_000, 900], browser: [30_000, 6_000, 900] }],
  },
  {
    name: "non-pilot: no IPEDS year, printed within 2% of the projection, and more than 2% off",
    schoolId: "ninth-college",
    federal: [],
    years: [
      { year: "2025-26", printed: [10_150, 2_030, 500], browser: [10_000, 2_000, 500] },
      { year: "2024-25", printed: [12_000, 2_400, 500], browser: [10_000, 2_000, 500] },
    ],
  },
  {
    name: "non-pilot: printed equals projection but both fail the sanity check",
    schoolId: "tenth-college",
    federal: [],
    years: [{ year: "2025-26", printed: [40, 30, 10], browser: [40, 30, 10] }],
  },
  {
    // IPEDS one fall older than the report: a different rate is still ipeds_suppress.
    name: "neither reading agrees with last fall's IPEDS",
    schoolId: "test-older-fall",
    federal: federalAdmissions(2024, 1_000, 500),
    years: [{ year: "2025-26", printed: [1_000, 100, 50], browser: [900, 90, 45] }],
  },
];

/** Every GateReason in c1-hub-gate.ts. */
const ALL_GATE_REASONS = [
  "administrative_unit",
  "insane_suppress",
  "ipeds_accept_resolver",
  "ipeds_keep_projection",
  "ipeds_keep_projection_closer",
  "ipeds_mismatch_unverified",
  "ipeds_suppress",
  "no_ipeds_keep_projection",
  "no_ipeds_projection_broken_accept_resolver",
  "no_ipeds_suppress",
  "no_resolver_keep_projection",
  "no_resolver_suppress",
  "pilot_resolver",
  "tiny_adjustment",
  "unchanged",
];

function scenarioInput(s: Scenario): { input: SchoolTrendInput; extracts: Map<string, HistoryExtract> } {
  const documents = s.years.map((y) => doc(s.schoolId, y.year));
  const extracts = new Map<string, HistoryExtract>();
  const browserByDocument = new Map<string, BrowserCounts>();
  for (const y of s.years) {
    const id = `${s.schoolId}-${y.year}`;
    extracts.set(id, extract2526(y.printed));
    if (y.browser) browserByDocument.set(id, { applied: y.browser[0], admitted: y.browser[1], enrolled: y.browser[2] });
  }
  return {
    input: schoolInput(s.schoolId, { documents, extracts, browserByDocument, federalFacts: s.federal }),
    extracts,
  };
}

function yearFacts(schoolId: string, y: Year): SchoolYearFacts {
  const start = Number(y.year.slice(0, 4));
  return {
    document_id: `${schoolId}-${y.year}`,
    school_id: schoolId,
    ipeds_id: "100001",
    canonical_year: y.year,
    sub_institutional: null,
    yearStart: start,
    dataQualityFlag: null,
    applied: y.browser?.[0] ?? null,
    admitted: y.browser?.[1] ?? null,
    enrolledFirstYear: y.browser?.[2] ?? null,
    acceptanceRate: null,
    satCompositeP25: null,
    satCompositeP75: null,
    actCompositeP25: null,
    actCompositeP75: null,
    satSubmitRate: null,
    actSubmitRate: null,
    edApplicants: null,
    edAdmitted: null,
    waitListOffered: null,
    waitListAccepted: null,
    waitListAdmitted: null,
  };
}

function c1(rows: SchoolTrendYearRow[], year: string) {
  const get = (metric: string) => rows.find((r) => r.source === "cds" && r.metric_key === metric && r.academic_year === year);
  return {
    applied: get("applicants")?.value_numeric ?? null,
    admitted: get("admitted")?.value_numeric ?? null,
    enrolled: get("enrolled")?.value_numeric ?? null,
    rate: get("admit_rate")?.value_numeric ?? null,
    enrolledShare: get("enrolled_share")?.value_numeric ?? null,
    status: get("applicants")?.gate_status ?? null,
    reason: get("applicants")?.gate_reason ?? null,
  };
}

describe("C1 parity with the hub gate (gatedYearFacts)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  for (const scenario of SCENARIOS) {
    it(scenario.name, async () => {
      const { input, extracts } = scenarioInput(scenario);
      queryMocks.fetchExtract.mockImplementation(async (documentId: string) => {
        const extract = extracts.get(documentId);
        return {
          canonical: extract
            ? { producer: extract.producer, notes: { schema_version: extract.schemaVersion, markdown: extract.markdown } }
            : null,
          fallback: null,
          mergedValues: extract?.values ?? {},
        };
      });
      const { rows } = buildSchoolTrendRows(input);

      // Every year the hub gates (those with a projected row) must match exactly: counts, rate and reason.
      for (const y of scenario.years.filter((y) => y.browser)) {
        const hub = await gatedYearFacts(yearFacts(scenario.schoolId, y), [...input.documents], {
          schoolId: scenario.schoolId,
          ipedsId: "100001",
          federalFacts: scenario.federal as never,
        });
        const built = c1(rows, y.year);
        expect(built.reason, `${y.year} reason`).toBe(hub!.c1Reason);
        expect(built.applied, `${y.year} applied`).toBe(hub!.applied);
        expect(built.admitted, `${y.year} admitted`).toBe(hub!.admitted);
        // One deliberate difference: the hub gate passes an enrolled count of
        // zero or less through; the table, like acceptance-history.ts and the
        // year page, treats it as not reported (and its CHECKs reject it).
        const hubEnrolled = hub!.enrolledFirstYear != null && hub!.enrolledFirstYear > 0 ? hub!.enrolledFirstYear : null;
        expect(built.enrolled, `${y.year} enrolled`).toBe(hubEnrolled);
        if (hub!.applied != null && hub!.admitted != null) {
          expect(built.rate).toBe(hub!.admitted / hub!.applied);
          expect(built.status).toBe("passed");
        } else {
          expect(built.status).toBe("suppressed");
          expect(built.rate).toBeNull();
        }
      }
    });
  }
});

describe("C1 parity with /acceptance-rate (buildAcceptanceHistory)", () => {
  for (const scenario of SCENARIOS) {
    it(scenario.name, () => {
      const { input } = scenarioInput(scenario);
      const { rows, years } = buildSchoolTrendRows(input);
      const history = buildAcceptanceHistory(
        input.documents.map((d) => ({ doc: d, extract: input.extracts.get(d.document_id as string) ?? null })),
        input.browserByDocument,
      );
      const historyYears = new Map(history.years.map((row) => [row.year, row]));

      for (const y of years) {
        const built = c1(rows, y.year);
        const shown = historyYears.get(y.year);
        expect(y.inAcceptanceHistory, `${y.year} inAcceptanceHistory`).toBe(shown != null);
        if (built.status === "passed" && shown) {
          const agrees =
            built.applied === shown.applied && built.admitted === shown.admitted && built.enrolled === shown.enrolled;
          // A difference is allowed only where the hub gate kept the projected
          // row over the printed reading, and the builder must report it.
          if (!agrees) expect(built.reason).toMatch(/keep_projection/);
          expect(y.historyAgrees).toBe(agrees);
          if (agrees) {
            expect(built.rate).toBe(shown.rate);
            expect(built.enrolledShare).toBe(shown.yieldRate);
          }
        }
        // A year /acceptance-rate leaves out never shows a passing number here
        // unless the hub gate itself accepted it from the projected row.
        if (!shown && built.status === "passed") {
          expect(scenario.years.find((sy) => sy.year === y.year)?.browser).not.toBeNull();
        }
      }
    });
  }

  it("the scenarios exercise all 15 GateReason branches", () => {
    const reasons = new Set(
      SCENARIOS.flatMap((s) => buildSchoolTrendRows(scenarioInput(s).input).years.map((y) => y.c1Reason)),
    );
    expect([...reasons].sort()).toEqual([...ALL_GATE_REASONS].sort());
  });

  it("MUST 2: a kept projection with enrolled 0 or -5 emits no enrolled or enrolled-share row", () => {
    const scenario = SCENARIOS.find((s) => s.schoolId === "sixth-college")!;
    const { rows } = buildSchoolTrendRows(scenarioInput(scenario).input);
    for (const year of ["2025-26", "2024-25"]) {
      expect(c1(rows, year)).toMatchObject({ status: "passed", reason: "no_resolver_keep_projection", enrolled: null, enrolledShare: null });
    }
    expect(rows.some((r) => r.value_numeric != null && r.value_numeric < 0)).toBe(false);
  });

  it("pins the designed difference: IPEDS-kept projection differs from the printed history and is reported", () => {
    const scenario = SCENARIOS.find((s) => s.schoolId === "another-college")!;
    const { years, rows } = buildSchoolTrendRows(scenarioInput(scenario).input);
    expect(years.find((y) => y.year === "2024-25")).toMatchObject({ c1Reason: "ipeds_keep_projection", historyAgrees: false });
    expect(c1(rows, "2024-25")).toMatchObject({ applied: 12_000, admitted: 3_000 });
    expect(years.find((y) => y.year === "2023-24")?.historyAgrees).toBe(true);
  });

  it("reinsertion administrativeUnit: the gate's administrative_unit decision reaches every C1 row", () => {
    const scenario = SCENARIOS.find((s) => s.schoolId === "fifth-college")!;
    const { rows } = buildSchoolTrendRows(scenarioInput(scenario).input);
    const c1Rows = rows.filter((r) => ["applicants", "admitted", "enrolled", "admit_rate", "enrolled_share"].includes(r.metric_key));
    expect(c1Rows).toHaveLength(5);
    expect(c1Rows.every((r) => r.gate_status === "suppressed" && r.gate_reason === "administrative_unit")).toBe(true);
  });
});

// ── SQL schema contract ─────────────────────────────────────────────────────

const MIGRATION = readFileSync(
  join(__dirname, "..", "..", "..", "supabase", "migrations", "20261204120000_school_trend_years.sql"),
  "utf8",
);

// Later migrations that redefine a CHECK (20261209120000 added the ED metrics).
const LATER_MIGRATIONS = ["20261209120000_school_trend_years_ed_metrics.sql"].map((name) =>
  readFileSync(join(__dirname, "..", "..", "..", "supabase", "migrations", name), "utf8"),
);

/** The constraint as the newest migration that defines it leaves it. */
function checkList(constraint: string): string[] {
  const pattern = new RegExp(`constraint ${constraint} check \\((?:\\w+) in \\(([^)]*)\\)`);
  const match = [...LATER_MIGRATIONS].reverse().map((sql) => pattern.exec(sql)).find(Boolean) ?? pattern.exec(MIGRATION);
  if (!match) throw new Error(`constraint ${constraint} not found`);
  return Array.from(match[1].matchAll(/'([^']+)'/g), (m) => m[1]);
}

describe("migration contract", () => {
  const table = MIGRATION.slice(MIGRATION.indexOf("create table public.school_trend_years"), MIGRATION.indexOf("comment on table"));

  it("defines every column trend-years.ts selects", () => {
    for (const column of SCHOOL_TREND_YEARS_COLUMNS) {
      expect(table, column).toMatch(new RegExp(`^\\s+${column}\\s`, "m"));
    }
  });

  it("CHECK lists match the TypeScript catalogues", () => {
    expect(checkList("school_trend_years_metric_key_valid")).toEqual([...TREND_METRIC_KEYS]);
    expect(checkList("school_trend_years_unit_valid")).toEqual([...TREND_UNITS]);
    expect(checkList("school_trend_years_source_valid")).toEqual([...TREND_SOURCES]);
    expect(checkList("school_trend_years_gate_status_valid")).toEqual([...TREND_GATE_STATUSES]);
  });

  it("pins level-only metrics, fractional rates and value presence", () => {
    const level = /is_level_only = \(metric_key in \(([^)]*)\)\)/.exec(MIGRATION)!;
    expect(Array.from(level[1].matchAll(/'([^']+)'/g), (m) => m[1]).sort()).toEqual([...LEVEL_ONLY_METRICS].sort());
    expect(MIGRATION).toContain("unit <> 'rate' or value_numeric is null or value_numeric between 0 and 1");
    expect(MIGRATION).toContain("gate_status <> 'passed' or value_numeric is not null");
    expect(MIGRATION).toContain("gate_status <> 'suppressed' or value_numeric is null");
    expect(MIGRATION).toContain("source <> 'cds' or source_document_id is not null");
  });

  it("keys rows by school, metric, source and year", () => {
    expect(table).toContain("primary key (school_id, metric_key, source, year_start)");
  });

  it("has the hub and peer-bucket indexes", () => {
    expect(MIGRATION).toMatch(/on public\.school_trend_years \(school_id, gate_status, metric_key, year_start desc\)/);
    expect(MIGRATION).toMatch(/on public\.school_trend_years \(metric_key, gate_status, year_start\)/);
  });

  it("serves passing rows only to the public, read-only", () => {
    expect(MIGRATION).toContain("alter table public.school_trend_years enable row level security");
    expect(MIGRATION).toMatch(/for select to anon, authenticated\s+using \(gate_status = 'passed'\)/);
    expect(MIGRATION).not.toMatch(/grant (insert|update|delete)[^;]*school_trend_years[^;]*to anon/i);
    expect(MIGRATION).toContain("revoke all on table public.school_trend_years from anon, authenticated;");
    // The refresh RPCs are security invoker: the service role needs its own table grant.
    expect(MIGRATION).toContain("grant all on table public.school_trend_years to service_role;");
  });

  it("refresh RPCs write every column the builder produces and are service-role only", () => {
    const rpc = MIGRATION.slice(MIGRATION.indexOf("create or replace function public.replace_school_trend_years"));
    const writable = SCHOOL_TREND_YEARS_COLUMNS.filter((c) => c !== "refreshed_at");
    const recordset = /jsonb_to_recordset\(p_rows\) as r\(([\s\S]*?)\n  \);/.exec(rpc)![1];
    for (const column of writable) expect(recordset, column).toMatch(new RegExp(`\\b${column}\\b`));
    expect(MIGRATION).toContain("grant execute on function public.replace_school_trend_years(text, jsonb) to service_role");
    expect(MIGRATION).toContain("grant execute on function public.prune_school_trend_years(text[]) to service_role");
    expect(MIGRATION).toContain("revoke all on function public.replace_school_trend_years(text, jsonb) from public");
  });

  it("clears a document's rows when it is taken down (ADR 0008)", () => {
    expect(MIGRATION).toMatch(/after update of participation_status, removed_at on public\.cds_documents/);
    expect(MIGRATION).toContain("new.participation_status in ('withdrawn', 'verified_absent') or new.removed_at is not null");
    expect(MIGRATION).toContain("references public.cds_documents(id) on delete cascade");
  });
});

// ── Series helpers (what MetricBand and TrendCharts consume) ───────────────

function row(metric: SchoolTrendYearRow["metric_key"], source: SchoolTrendYearRow["source"], start: number, value: number | null, status: "passed" | "suppressed" = "passed"): SchoolTrendYearRow {
  const year = `${start}-${String((start + 1) % 100).padStart(2, "0")}`;
  return {
    school_id: "x",
    ipeds_id: "1",
    metric_key: metric,
    academic_year: year,
    year_start: start,
    value_numeric: status === "passed" ? value : null,
    unit: "rate",
    source,
    source_year_label: `${year} ${source.toUpperCase()}`,
    gate_status: status,
    gate_reason: "test",
    is_level_only: LEVEL_ONLY_METRICS.has(metric),
    combined_filing: false,
    source_document_id: source === "cds" ? `doc-${start}` : null,
  };
}

describe("trendSeries", () => {
  it("breaks the line on a source switch and on a gap, never interpolating", () => {
    const series = trendSeries(
      [
        row("retention_rate", "ipeds", 2022, 0.9),
        row("retention_rate", "cds", 2023, 0.91),
        row("retention_rate", "cds", 2024, 0.92),
        row("retention_rate", "cds", 2025, null, "suppressed"),
      ],
      "retention_rate",
    );
    expect(series.segments.map((s) => [s.source, s.points.length])).toEqual([["ipeds", 1], ["cds", 2]]);
    expect(series.segments[1].label).toBe("2023-24 to 2024-25 CDS");
    expect(series.latest).toMatchObject({ yearStart: 2024, source: "cds" });
  });

  it("prefers the CDS value when two sources cover a year, and skips years before fall 2022", () => {
    const series = trendSeries(
      [row("retention_rate", "ipeds", 2021, 0.8), row("retention_rate", "ipeds", 2023, 0.95), row("retention_rate", "cds", 2023, 0.93)],
      "retention_rate",
    );
    expect(series.segments).toHaveLength(1);
    expect(series.segments[0].points[0].value).toBe(0.93);
  });

  it("draws a sparkline only from three consecutive years of one source, never for a level", () => {
    const three = trendSeries([2022, 2023, 2024].map((y) => row("admit_rate", "cds", y, 0.3 - (y - 2022) / 100)), "admit_rate");
    expect(sparklineSegment(three)?.points).toHaveLength(3);
    expect(segmentChange(three, three.segments[0])?.delta).toBeCloseTo(-2);
    expect(segmentChange(three, three.segments[0])?.unit).toBe("points");
    const two = trendSeries([2023, 2024].map((y) => row("admit_rate", "cds", y, 0.3)), "admit_rate");
    expect(sparklineSegment(two)).toBeNull();
    const level = trendSeries([row("avg_net_price", "scorecard", 2022, 19_066)], "avg_net_price");
    expect(level.isLevelOnly).toBe(true);
    // Same wording order as source_year_label ("Scorecard 2022-23").
    expect(level.segments[0].label).toBe("Scorecard 2022-23");
    expect(sparklineSegment(level)).toBeNull();
    expect(segmentChange(level, level.segments[0])).toBeNull();
  });
});

it("keeps projected applications and admissions without reviving incomplete enrollment", async () => {
  const schoolId = "test-incomplete";
  const year: Year = { year: "2025-26", printed: null, browser: [600, 400, 231] };
  const { input, extracts } = scenarioInput({ name: schoolId, schoolId, years: [year], federal: [] });
  const extract = extracts.get(schoolId + "-" + year.year)!;
  extract.values["C.110"] = { value: "105", incomplete_enrollment: true };
  queryMocks.fetchExtract.mockResolvedValue({
    canonical: { producer: extract.producer, notes: { schema_version: extract.schemaVersion } },
    fallback: null, mergedValues: extract.values,
  });
  const hub = await gatedYearFacts(yearFacts(schoolId, year), [...input.documents],
    { schoolId, ipedsId: "100001", federalFacts: [] });
  expect.soft(hub).toMatchObject({ applied: 600, admitted: 400, enrolledFirstYear: null });
  const { rows } = buildSchoolTrendRows(input);
  expect(c1(rows, year.year)).toMatchObject({ applied: 600, admitted: 400, enrolled: null });
  expect(rows.some(r => r.metric_key === "enrolled_share" && r.gate_status === "passed")).toBe(false);
});
