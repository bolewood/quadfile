import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BALANCED_MAX_SELECTIVE,
  DEFAULT_FILTERS,
  DEFAULT_WEIGHTS,
  TOP_N,
  activeAxes,
  cardSummary,
  formatAdmitRate,
  isSelective,
  rankSchools,
  searchCatalog,
  windowNote,
} from "../discovery-ranker";
import type {
  DiscoveryDatasetFile,
  DiscoveryFilters,
  DiscoveryManifest,
  DiscoveryWeights,
  SelectivityMode,
} from "../discovery-types";
import { makeSchool } from "./discovery-test-school";

const DATA_DIR = join(__dirname, "../../../public/data/discovery/v1");
const manifest = JSON.parse(readFileSync(join(DATA_DIR, "manifest.json"), "utf8")) as DiscoveryManifest;
const core = JSON.parse(readFileSync(join(DATA_DIR, manifest.files.core.file), "utf8")) as DiscoveryDatasetFile;
const extended = JSON.parse(readFileSync(join(DATA_DIR, manifest.files.extended.file), "utf8")) as DiscoveryDatasetFile;

interface FixtureRow {
  unitid: number;
  missing_key_data: boolean;
  breakdown: {
    axes: { axis: string; level: string; weight: number; pct: number | null }[];
    active_weight: number;
    present_weight: number;
    numerator: number;
  };
}
interface ParityCase {
  id: string;
  title: string;
  universe: "core" | "all";
  filters: DiscoveryFilters;
  weights: DiscoveryWeights;
}
interface ParityFixture {
  core_file: string;
  core_sha256: string;
  extended_file: string;
  extended_sha256: string;
  top_n: number;
  cases: ParityCase[];
  expected: Record<string, Record<SelectivityMode, { match_count: number; top: FixtureRow[] }>>;
}
const fixture = JSON.parse(
  readFileSync(join(__dirname, "../__fixtures__/discovery-parity.json"), "utf8"),
) as ParityFixture;

const MODES: SelectivityMode[] = ["balanced", "exclude_under_15", "unconstrained"];
const byId = new Map([...core.schools, ...extended.schools].map((s) => [s.unitid, s]));
const pool = (c: ParityCase) => (c.universe === "all" ? [...core.schools, ...extended.schools] : core.schools);
const caseById = (id: string) => fixture.cases.find((c) => c.id === id)!;

describe("Python / TypeScript parity on the committed dataset", () => {
  it("uses the dataset files the fixture was generated from", () => {
    expect(fixture.core_file).toBe(manifest.files.core.file);
    expect(fixture.core_sha256).toBe(manifest.files.core.sha256);
    expect(fixture.extended_file).toBe(manifest.files.extended.file);
    expect(fixture.extended_sha256).toBe(manifest.files.extended.sha256);
    expect(core.schools).toHaveLength(manifest.counts.core);
    expect(fixture.top_n).toBe(TOP_N);
    expect(fixture.cases).toHaveLength(12);
  });

  for (const c of fixture.cases) {
    for (const mode of MODES) {
      it(`${c.id} / ${mode}: identical top 20, flags and breakdowns`, () => {
        const ranked = rankSchools(pool(c), c.filters, c.weights, mode);
        const expected = fixture.expected[c.id][mode];
        expect(ranked.length).toBe(expected.match_count);
        expect(
          ranked.slice(0, TOP_N).map((r) => ({
            unitid: r.school.unitid,
            missing_key_data: r.missingKeyData,
            breakdown: {
              axes: r.breakdown.axes,
              active_weight: r.breakdown.activeWeight,
              present_weight: r.breakdown.presentWeight,
              numerator: r.breakdown.numerator,
            },
          })),
        ).toEqual(expected.top);
      });
    }
  }

  it("balanced mode breaks the prestige wall for the adversarial persona", () => {
    const p = caseById("prestige_cs_earnings");
    const count = (mode: SelectivityMode) =>
      rankSchools(core.schools, p.filters, p.weights, mode).slice(0, TOP_N).filter((r) => isSelective(r.school)).length;
    expect(count("unconstrained")).toBeGreaterThan(5);
    expect(count("balanced")).toBe(5);
    expect(count("exclude_under_15")).toBe(0);
  });

  it("balanced mode keeps every missing-data row after every complete row", () => {
    const c = caseById("cap_vs_missing");
    const flags = rankSchools(pool(c), c.filters, c.weights, "balanced").map((r) => r.missingKeyData);
    const firstMissing = flags.indexOf(true);
    expect(firstMissing).toBeGreaterThan(-1);
    expect(firstMissing).toBeLessThan(TOP_N);
    expect(flags.slice(firstMissing).every(Boolean)).toBe(true);
  });

  it("with no priorities every mode but exclude keeps pure A-Z order", () => {
    const c = caseById("browse_a_to_z");
    const ids = (mode: SelectivityMode) => rankSchools(pool(c), c.filters, c.weights, mode).map((r) => r.school.unitid);
    expect(ids("balanced")).toEqual(ids("unconstrained"));
    expect(ids("unconstrained").slice(0, TOP_N).filter((u) => isSelective(byId.get(u)!)).length).toBeGreaterThan(BALANCED_MAX_SELECTIVE);
  });
});

describe("real-data anchors from PRD 049", () => {
  it("Michigan outranks Elon on sport management depth (count, not share)", () => {
    const michigan = byId.get(170976)!.majors.sport_management;
    const elon = byId.get(198516)!.majors.sport_management;
    expect(michigan[0]).toBeGreaterThan(elon[0]);
    expect(michigan[2]).toBeGreaterThan(elon[2]);
  });

  it("UNC's 31.05 degrees (first + second majors) are included", () => {
    expect(byId.get(199120)!.majors.sport_management.slice(0, 2)).toEqual([382, 87]);
  });

  it("Wellesley's 14.79% shows as 14.8% and counts toward the under-15% cap", () => {
    const wellesley = byId.get(168218)!;
    expect(wellesley.admit.rate_pct).toBe(14.8);
    expect(formatAdmitRate(wellesley)).toBe("14.8%");
    expect(isSelective(wellesley)).toBe(true);
  });
});

const weights = (w: Partial<DiscoveryWeights>): DiscoveryWeights => ({ ...DEFAULT_WEIGHTS, ...w });
const filters = (f: Partial<DiscoveryFilters>): DiscoveryFilters => ({ ...DEFAULT_FILTERS, ...f });

describe("selectivity modes", () => {
  // 30 schools in descending earnings percentile; the first 8 are under 15%.
  const schools = Array.from({ length: 30 }, (_, i) =>
    makeSchool(1000 + i, {
      admit: { rate_pct: i < 8 ? 10 : 40, source: "test", open_admission: false },
      pct: { earnings: 1000 - i },
    }),
  );
  const w = weights({ earnings: "high" });

  it("balanced keeps at most 5 under-15% schools in the top 20 and moves the rest below 20, in order", () => {
    const ranked = rankSchools(schools, DEFAULT_FILTERS, w, "balanced");
    const top = ranked.slice(0, TOP_N);
    expect(top.filter((r) => isSelective(r.school))).toHaveLength(5);
    expect(top.map((r) => r.school.unitid).slice(0, 6)).toEqual([1000, 1001, 1002, 1003, 1004, 1008]);
    expect(ranked).toHaveLength(30);
    expect(ranked.slice(TOP_N, TOP_N + 3).map((r) => r.school.unitid)).toEqual([1005, 1006, 1007]);
  });

  it("compares the 1-decimal value: 14.9 is capped, 15.0 is not, null and open admission are never capped", () => {
    expect(isSelective(makeSchool(1, { admit: { rate_pct: 14.9, source: "x", open_admission: false } }))).toBe(true);
    expect(isSelective(makeSchool(2, { admit: { rate_pct: 15.0, source: "x", open_admission: false } }))).toBe(false);
    expect(isSelective(makeSchool(3, { admit: { rate_pct: null, source: null, open_admission: false } }))).toBe(false);
    expect(isSelective(makeSchool(4, { admit: { rate_pct: null, source: null, open_admission: true } }))).toBe(false);
  });

  it("exclude_under_15 drops published rates under 15.0 and keeps schools without a rate", () => {
    const set = [
      makeSchool(1, { admit: { rate_pct: 14.9, source: "x", open_admission: false }, pct: { earnings: 900 } }),
      makeSchool(2, { admit: { rate_pct: 15.0, source: "x", open_admission: false }, pct: { earnings: 800 } }),
      makeSchool(3, { admit: { rate_pct: null, source: null, open_admission: false }, pct: { earnings: 700 } }),
    ];
    expect(rankSchools(set, DEFAULT_FILTERS, w, "exclude_under_15").map((r) => r.school.unitid)).toEqual([2, 3]);
  });
});

describe("balanced cap edge cases", () => {
  const sel = (id: number, earnings: number | null) =>
    makeSchool(id, { admit: { rate_pct: 10, source: "x", open_admission: false }, pct: { earnings } });
  const open = (id: number, earnings: number | null) => makeSchool(id, { pct: { earnings } });

  it("puts capped selective schools ahead of missing-data schools", () => {
    // 8 complete selective, 2 complete non-selective, 3 missing earnings.
    const schools = [
      ...Array.from({ length: 8 }, (_, i) => sel(100 + i, 900 - i)),
      open(200, 500),
      open(201, 400),
      ...[300, 301, 302].map((id) => open(id, null)),
    ];
    const ranked = rankSchools(schools, DEFAULT_FILTERS, weights({ earnings: "high" }), "balanced");
    expect(ranked.map((r) => r.school.unitid)).toEqual([100, 101, 102, 103, 104, 200, 201, 105, 106, 107, 300, 301, 302]);
  });

  it("does not cap the A-Z list when no priority is set", () => {
    const schools = Array.from({ length: 10 }, (_, i) => makeSchool(i + 1, { name: `A${i}`, admit: { rate_pct: 5, source: "x", open_admission: false } }));
    expect(rankSchools(schools, DEFAULT_FILTERS, DEFAULT_WEIGHTS, "balanced").map((r) => r.school.unitid)).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );
  });
});

describe("community groups", () => {
  it("two groups share one slot: other axes are scaled by k", () => {
    const w = weights({ groups: ["pell", "hispanic"], outcomes: "high", netPrice: "high" });
    expect(activeAxes(w, DEFAULT_FILTERS)).toEqual([
      ["outcome_hispanic", "high", 2],
      ["outcome_pell", "high", 2],
      ["net_price_avg", "high", 4],
    ]);
    expect(activeAxes({ ...w, groups: ["pell"] }, DEFAULT_FILTERS)).toEqual([
      ["outcome_pell", "high", 2],
      ["net_price_avg", "high", 2],
    ]);
  });

  it("flags a school missing any selected group's High axis", () => {
    const a = makeSchool(1, { pct: { outcome_hispanic: null, outcome_pell: 1000, net_price_avg: 500 } });
    const b = makeSchool(2, { pct: { outcome_hispanic: 100, outcome_pell: 100, net_price_avg: 500 } });
    const w = weights({ groups: ["hispanic", "pell"], outcomes: "high", netPrice: "high" });
    const ranked = rankSchools([a, b], DEFAULT_FILTERS, w, "unconstrained");
    expect(ranked.map((r) => [r.school.unitid, r.missingKeyData])).toEqual([
      [2, false],
      [1, true],
    ]);
  });
});

describe("scoring and missing data", () => {
  it("a missing Nice axis drops out of the denominator when half the weight is present", () => {
    const a = makeSchool(1, { pct: { earnings: 600, low_debt: null } });
    const b = makeSchool(2, { pct: { earnings: 500, low_debt: 900 } });
    const ranked = rankSchools([a, b], DEFAULT_FILTERS, weights({ earnings: "high", lowDebt: "nice" }), "unconstrained");
    // a: 600 (debt ignored) vs b: (2*500 + 900)/3 = 633.3
    expect(ranked.map((r) => r.school.unitid)).toEqual([2, 1]);
    expect(ranked.every((r) => !r.missingKeyData)).toBe(true);
    expect(ranked[1].breakdown).toMatchObject({ activeWeight: 3, presentWeight: 2, numerator: 1200 });
  });

  it("a school missing any High axis sorts below every complete school", () => {
    const strong = makeSchool(1, { pct: { outcome_pell: null, net_price_avg: 1000, low_debt: 1000 } });
    const weak = makeSchool(2, { pct: { outcome_pell: 10, net_price_avg: 10, low_debt: 10 } });
    const ranked = rankSchools(
      [strong, weak],
      DEFAULT_FILTERS,
      weights({ groups: ["pell"], outcomes: "high", netPrice: "high", lowDebt: "nice" }),
      "unconstrained",
    );
    expect(ranked.map((r) => [r.school.unitid, r.missingKeyData])).toEqual([
      [2, false],
      [1, true],
    ]);
  });

  it("under half of the active weight present is flagged even with no High axis", () => {
    const s = makeSchool(1, { pct: { earnings: 900, low_debt: null, residential: null } });
    const [r] = rankSchools([s], DEFAULT_FILTERS, weights({ earnings: "nice", lowDebt: "nice", residential: "nice" }), "unconstrained");
    expect(r.missingKeyData).toBe(true);
  });

  it("breaks score ties by overall graduation rate (missing last), then unitid", () => {
    const tie = (id: number, rate: number | null) =>
      makeSchool(id, { pct: { earnings: 500 }, grad: { ...makeSchool(0).grad, overall: rate === null ? null : { n: 500, rate, years: 3 } } });
    const ranked = rankSchools([tie(5, null), tie(4, 80), tie(3, 90), tie(2, 80)], DEFAULT_FILTERS, weights({ earnings: "nice" }), "unconstrained");
    expect(ranked.map((r) => r.school.unitid)).toEqual([3, 2, 4, 5]);
  });

  it("filters never change a school's percentiles or score", () => {
    const schools = core.schools.slice(0, 300);
    const w = weights({ earnings: "high", residential: "nice" });
    const all = new Map(rankSchools(schools, DEFAULT_FILTERS, w, "unconstrained").map((r) => [r.school.unitid, r.breakdown]));
    const some = rankSchools(schools, filters({ controls: ["public"], locales: ["city"] }), w, "unconstrained");
    expect(some.length).toBeGreaterThan(0);
    for (const r of some) expect(r.breakdown).toEqual(all.get(r.school.unitid));
  });

  it("orders by name when no priority is active", () => {
    const s = [makeSchool(3, { name: "Beta" }), makeSchool(1, { name: "Alpha" }), makeSchool(2, { name: "Alpha" })];
    expect(rankSchools(s, DEFAULT_FILTERS, DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([1, 2, 3]);
  });
});

describe("hard filters", () => {
  it("published $0 CDS merit does not satisfy the merit filter, but is kept as data", () => {
    const zero = makeSchool(1, { cds: { admissions: null, campus: null, merit: { year: "2025-26", pct: 0, avg: 0, basis: "first_year_ft", intl_aid_avg: null } } });
    const some = makeSchool(2, { cds: { admissions: null, campus: null, merit: { year: "2025-26", pct: 12.5, avg: 9000, basis: "first_year_ft", intl_aid_avg: null } } });
    const ranked = rankSchools([zero, some], filters({ requireCdsMerit: true }), DEFAULT_WEIGHTS, "unconstrained");
    expect(ranked.map((r) => r.school.unitid)).toEqual([2]);
    expect(zero.cds.merit!.pct).toBe(0);
  });

  it("Census locale buckets: 13 and 31–33 are small city or town, 11–12 city", () => {
    const s = [13, 31, 33, 11, 12, 21, 41].map((locale, i) => makeSchool(i + 1, { locale }));
    expect(rankSchools(s, filters({ locales: ["town"] }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.locale)).toEqual([13, 31, 33]);
    expect(rankSchools(s, filters({ locales: ["city"] }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.locale)).toEqual([11, 12]);
  });

  it("admit band treats open admission as 100% and drops schools with no rate", () => {
    const s = [
      makeSchool(1, { admit: { rate_pct: 60, source: "x", open_admission: false } }),
      makeSchool(2, { admit: { rate_pct: null, source: null, open_admission: true } }),
      makeSchool(3, { admit: { rate_pct: null, source: null, open_admission: false } }),
    ];
    expect(rankSchools(s, filters({ admitBand: { min: 50, max: null } }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([1, 2]);
    expect(rankSchools(s, filters({ admitBand: { min: 25, max: 75 } }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([1]);
    // A cleared band is no filter: the school without a published rate stays.
    expect(rankSchools(s, filters({ admitBand: { min: null, max: null } }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([1, 2, 3]);
  });

  it("requires a published CDS international aid average", () => {
    const merit = (intl: number | null) => ({ admissions: null, campus: null, merit: { year: "2025-26", pct: 10, avg: 5000, basis: "first_year_ft" as const, intl_aid_avg: intl } });
    const s = [makeSchool(1, { cds: merit(42000) }), makeSchool(2, { cds: merit(null) }), makeSchool(3)];
    expect(rankSchools(s, filters({ requireCdsIntlAid: true }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([1]);
  });

  it("small classes need 50.0% or more of classes under 20 (49.9 and missing fail)", () => {
    const campus = (pct: number | null) => ({ admissions: null, merit: null, campus: { year: "2025-26", housing_pct: null, small_classes_pct: pct } });
    const s = [makeSchool(1, { cds: campus(49.9) }), makeSchool(2, { cds: campus(50.0) }), makeSchool(3, { cds: campus(null) }), makeSchool(4)];
    expect(rankSchools(s, filters({ requireSmallClasses: true }), DEFAULT_WEIGHTS, "unconstrained").map((r) => r.school.unitid)).toEqual([2]);
  });

  it("major filter is any-of and major depth takes the best chosen concept", () => {
    const a = makeSchool(1, { majors: { economics: [40, 2, 300], data_science: [12, 0, 900] } });
    const b = makeSchool(2, { majors: { economics: [200, 9, 800] } });
    const c = makeSchool(3, { majors: { nursing: [100, 0, 999] } });
    const ranked = rankSchools([a, b, c], filters({ majors: ["economics", "data_science"] }), weights({ majorDepth: "high" }), "unconstrained");
    expect(ranked.map((r) => [r.school.unitid, r.breakdown.numerator])).toEqual([
      [1, 1800],
      [2, 1600],
    ]);
    // Inherited object keys are not majors.
    expect(rankSchools([a], filters({ majors: ["toString" as never] }), DEFAULT_WEIGHTS, "unconstrained")).toEqual([]);
  });
});

describe("partial percentile maps", () => {
  it("an omitted pct key counts as missing data, never NaN", () => {
    const partial = makeSchool(1);
    const complete = makeSchool(2, { pct: { earnings: 100 } });
    const [first, second] = rankSchools([partial, complete], DEFAULT_FILTERS, weights({ earnings: "high" }), "unconstrained");
    expect(first.school.unitid).toBe(2);
    expect(second).toMatchObject({ missingKeyData: true, breakdown: { numerator: 0, presentWeight: 0 } });
    expect(second.breakdown.axes[0].pct).toBeNull();
    expect(Number.isNaN(second.breakdown.numerator)).toBe(false);
  });
});

describe("card summary and quick-add search", () => {
  it("the card summary carries no score", () => {
    const [r] = rankSchools([makeSchool(1, { pct: { earnings: 700 } })], DEFAULT_FILTERS, weights({ earnings: "high" }), "unconstrained");
    const json = JSON.stringify(cardSummary(r));
    expect(json).not.toMatch(/score|numerator|pct"|700/);
    expect(cardSummary(r).rank).toBe(1);
  });

  it("formats admit rates with one decimal under 20%", () => {
    const at = (rate: number) => formatAdmitRate(makeSchool(1, { admit: { rate_pct: rate, source: "x", open_admission: false } }));
    expect([at(4.6), at(14.8), at(19.9), at(42.2)]).toEqual(["4.6%", "14.8%", "19.9%", "42%"]);
  });

  it("labels a partial cohort window", () => {
    expect([windowNote(3), windowNote(2), windowNote(1), windowNote(null)]).toEqual([null, "2 of 3 yrs", "1 of 3 yrs", null]);
  });

  it("matches nicknames, names, cities and states without a network call", () => {
    const names = (q: string) => searchCatalog(core.schools, q, 5).map((s) => s.unitid);
    expect(names("washu")[0]).toBe(179867);
    expect(names("university of michigan-ann arbor")[0]).toBe(170976);
    expect(searchCatalog(core.schools, "chapel hill nc").map((s) => s.unitid)).toContain(199120);
    expect(searchCatalog(core.schools, "   ")).toEqual([]);
  });
});
