import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS, DEFAULT_FILTERS, rankSchools } from "../discovery-ranker";
import {
  MAX_PINS,
  STARTER_PRESETS,
  activePriorityCount,
  admitBandFromInputs,
  admitBucket,
  blankSettings,
  buildShareUrl,
  canonicalSlugs,
  cdsStamps,
  cohortRateText,
  drawerContent,
  gapText,
  percentileText,
  presetById,
  resultsSummary,
  shortlistKey,
  sortTableRows,
  togglePin,
  whySurfaced,
} from "../discovery-ui";
import type { DiscoveryWeights, GroupOutcome, MajorConcept } from "../discovery-types";
import { makeSchool } from "./discovery-test-school";

const CONCEPTS: MajorConcept[] = [{ id: "nursing", label: "Nursing (BSN)", cips: [], prefixes: [] }];
const RACE_GROUPS = ["black", "hispanic", "asian"];

function group(overrides: Partial<GroupOutcome> = {}): GroupOutcome {
  return { n: 200, rate: 80, years: 3, rest_n: 900, gap: -3.5, gap_status: "reportable", ...overrides };
}

describe("starter presets", () => {
  it("offers exactly five intent presets, none pairing a race group with a major", () => {
    expect(STARTER_PRESETS).toHaveLength(5);
    for (const p of STARTER_PRESETS) {
      const s = p.settings();
      const race = s.weights.groups.some((g) => RACE_GROUPS.includes(g));
      expect(race && s.filters.majors.length > 0, p.id).toBe(false);
      expect(s.selectivity).toBe("balanced");
    }
  });

  it("leaves community chips unselected for 'students like me' and asks for groups", () => {
    const p = presetById("outcomes_for_me");
    const s = p.settings();
    expect(p.asksForGroups).toBe(true);
    expect(s.weights.groups).toEqual([]);
    expect(s.weights.outcomes).toBe("high");
  });

  it("maps each goal to the brief's filters and weights", () => {
    const nursing = presetById("affordable_nursing").settings();
    expect(nursing.filters.majors).toEqual(["nursing"]);
    expect(nursing.weights).toMatchObject({ netPrice: "high", netPriceBracket: "0_48k", lowDebt: "nice", overallGrad: "high" });

    const cs = presetById("cs_engineering").settings();
    expect(cs.filters.majors).toContain("computer_science");
    expect(cs.weights).toMatchObject({ earnings: "high", netPrice: "nice", netPriceBracket: "avg", overallGrad: "high" });

    const intl = presetById("intl_support").settings();
    expect(intl.filters.requireCdsIntlAid).toBe(true);
    expect(intl.weights).toMatchObject({ groups: ["intl"], outcomes: "high", community: "nice" });

    const grants = presetById("grants_residential").settings();
    expect(grants.filters.locales).toEqual(["town"]);
    expect(grants.filters.admitBand).toEqual({ min: 25, max: 75 });
    expect(grants.weights).toMatchObject({ instGrant: "high", residential: "high", netPrice: "high", netPriceBracket: "75_110k" });
  });

  it("returns fresh objects so a preset cannot be mutated through state", () => {
    const a = presetById("affordable_nursing").settings();
    a.filters.majors.push("x");
    expect(presetById("affordable_nursing").settings().filters.majors).toEqual(["nursing"]);
    expect(blankSettings().filters).toEqual(DEFAULT_FILTERS);
  });
});

describe("filters never re-score", () => {
  it("keeps the same relative order with and without a filter", () => {
    const schools = [
      makeSchool(1, { locale: 11, pct: { overall_grad: 900 } }),
      makeSchool(2, { locale: 32, pct: { overall_grad: 800 } }),
      makeSchool(3, { locale: 11, pct: { overall_grad: 700 } }),
    ];
    const w: DiscoveryWeights = { ...DEFAULT_WEIGHTS, overallGrad: "high" };
    const all = rankSchools(schools, DEFAULT_FILTERS, w, "unconstrained").map((r) => r.school.unitid);
    const city = rankSchools(schools, { ...DEFAULT_FILTERS, locales: ["city"] }, w, "unconstrained").map((r) => r.school.unitid);
    expect(all).toEqual([1, 2, 3]);
    expect(city).toEqual([1, 3]);
  });

  it("counts weights, not filters, as priorities", () => {
    const f = { ...DEFAULT_FILTERS, majors: ["nursing"], locales: ["town" as const] };
    expect(activePriorityCount(DEFAULT_WEIGHTS, f)).toBe(0);
    // Group priorities do nothing until a group is picked.
    expect(activePriorityCount({ ...DEFAULT_WEIGHTS, outcomes: "high" }, f)).toBe(0);
    expect(activePriorityCount({ ...DEFAULT_WEIGHTS, outcomes: "high", groups: ["pell"], earnings: "nice" }, f)).toBe(2);
  });
});

describe("admit band inputs", () => {
  it("sends null when both inputs are cleared, never an empty band", () => {
    expect(admitBandFromInputs("", "  ")).toBeNull();
    expect(admitBandFromInputs("25", "")).toEqual({ min: 25, max: null });
    expect(admitBandFromInputs("abc", "140")).toEqual({ min: null, max: 100 });
  });
});

describe("why it surfaced", () => {
  it("uses small-group wording for 30–89 and a dash under 30", () => {
    expect(cohortRateText({ n: 43, rate: 88, years: 3 })).toBe(
      "88% of 43 students; small group, a few students either way moves this several points",
    );
    expect(cohortRateText({ n: 29, rate: null, years: 3 })).toBe("—");
    expect(cohortRateText({ n: 1200, rate: 70, years: 3 })).toBe("70% of 1,200 students");
  });

  it("shows the gap as context with its suppression reason", () => {
    expect(gapText(group())).toBe("-3.5 pts vs. everyone else in the class");
    expect(gapText(group({ gap: null, gap_status: "hbcu_pbi_mission" }))).toBe("HBCU/PBI mission");
    expect(gapText(group({ gap: null, gap_status: "small_rest" }))).toBe("Too few to compare");
  });

  it("covers every active axis with plain labels, vintage, headcounts and caveats", () => {
    const s = makeSchool(7, {
      grad_share_pct: 41,
      campus: { residential_pct: 90, cds_housing_pct: 40, housing_diverges: true, student_faculty_ratio: 9 },
      cost: {
        net_price: { avg: -1336, "0_48k": null, "48_75k": null, "75_110k": null, "110k_plus": null },
        inst_grant_pct: 95,
        inst_grant_avg: 30000,
        inst_grant_per_student: 1,
        median_debt: 12000,
        earnings_10yr: 70000,
      },
      majors: { nursing: [120, 5, 800] },
      grad: { overall: { n: 1200, rate: 70, years: 2 }, black: group({ n: 43, rate: 88 }), hispanic: null, pell: null, intl: null, asian: null },
    });
    const w: DiscoveryWeights = {
      ...DEFAULT_WEIGHTS,
      groups: ["black"],
      outcomes: "high",
      community: "nice",
      overallGrad: "nice",
      majorDepth: "nice",
      residential: "high",
      smallClasses: "nice",
      netPrice: "high",
      instGrant: "nice",
      lowDebt: "nice",
      earnings: "nice",
    };
    const lines = whySurfaced(s, w, { ...DEFAULT_FILTERS, majors: ["nursing"] }, CONCEPTS);
    const byKey = Object.fromEntries(lines.map((l) => [l.key, l]));
    expect(byKey.outcome_black.value).toContain("small group");
    expect(byKey.outcome_black.notes[0]).toBe("2016–18 entering classes");
    expect(byKey.community_black.value).toBe("5% of undergraduates (100 students)");
    expect(byKey.two_or_more.notes[0]).toMatch(/two or more races/);
    expect(byKey.overall_grad.notes[0]).toBe("2016–18 entering classes (2 of 3 yrs)");
    expect(byKey.major_nursing.notes[0]).toMatch(/confirm first-year direct entry/);
    expect(byKey.residential.notes.join(" ")).toMatch(/Graduate students are 41%/);
    expect(byKey.residential.notes.join(" ")).toMatch(/own CDS reports 40%/);
    expect(byKey.net_price_avg.value).toBe("-$1,336 a year");
    expect(byKey.faculty_access.value).toBe("9 students per faculty member");
    expect(lines.map((l) => l.key)).toEqual(
      expect.arrayContaining(["inst_grant", "low_debt", "earnings"]),
    );
    // Never a score, never a percentile, on the card strip.
    expect(JSON.stringify(lines)).not.toMatch(/percentile|score/i);
  });

  it("omits the two-or-more note when only non-race groups are picked", () => {
    const s = makeSchool(8, { grad: { overall: null, black: null, hispanic: null, pell: group(), intl: null, asian: null } });
    const lines = whySurfaced(s, { ...DEFAULT_WEIGHTS, groups: ["pell"], outcomes: "high" }, DEFAULT_FILTERS, CONCEPTS);
    expect(lines.map((l) => l.key)).toEqual(["outcome_pell"]);
  });

  it("tells a published $0 merit figure apart from a missing one", () => {
    const zero = makeSchool(9, { cds: { admissions: null, campus: null, merit: { year: "2025-26", pct: 0, avg: null, basis: null, intl_aid_avg: null } } });
    expect(cdsStamps(zero)[0].text).toBe("Reports no non-need merit aid (CDS 2025-26)");
    expect(cdsStamps(makeSchool(10))).toEqual([]);
  });
});

describe("ordering drawer", () => {
  it("keeps faculty share and the medical label in the drawer only", () => {
    const s = makeSchool(11, {
      faculty: { total: 500, black_pct: 6, hispanic_pct: null, asian_pct: 12, intl_pct: 3, medical: "separate_campus", medical_share_pct: null },
      pct: { overall_grad: 825 },
    });
    const [ranked] = rankSchools([s], DEFAULT_FILTERS, { ...DEFAULT_WEIGHTS, overallGrad: "high" }, "balanced");
    const d = drawerContent(ranked, CONCEPTS, []);
    expect(d.rows).toEqual([{ label: "Overall graduation rate", level: "High", percentile: "83rd percentile" }]);
    expect(d.facultyShare.find((f) => f.label === "Hispanic / Latino faculty")?.value).toBe("—");
    expect(d.medical).toBe("0% (separate medical campus)");
    const card = whySurfaced(s, { ...DEFAULT_WEIGHTS, overallGrad: "high" }, DEFAULT_FILTERS, CONCEPTS);
    expect(JSON.stringify(card)).not.toMatch(/faculty/i);
  });

  it("writes ordinal percentiles", () => {
    expect([10, 20, 30, 110, 120, 130, 220, null].map((t) => percentileText(t))).toEqual([
      "1st percentile",
      "2nd percentile",
      "3rd percentile",
      "11th percentile",
      "12th percentile",
      "13th percentile",
      "22nd percentile",
      "—",
    ]);
  });
});

describe("summary, buckets, share link, table sort and pins", () => {
  it("announces the count and the order in one sentence", () => {
    expect(resultsSummary(194, 20, "balanced", true)).toBe("194 colleges match your filters; showing top 20 in Balanced order");
    expect(resultsSummary(0, 20, "balanced", false)).toBe("0 colleges match your filters; showing 0 in A–Z order");
  });

  it("buckets admit rates coarsely and never returns an id", () => {
    const at = (rate: number | null, open = false) =>
      admitBucket(makeSchool(1, { admit: { rate_pct: rate, source: null, open_admission: open } }));
    expect([at(14.9), at(15), at(49.9), at(50), at(null), at(null, true)]).toEqual([
      "<15%",
      "15–50%",
      "15–50%",
      "50%+",
      "open_or_unknown",
      "open_or_unknown",
    ]);
  });

  it("builds a share link that carries school slugs and nothing else", () => {
    expect(buildShareUrl("https://www.quadfile.org", ["unc", "u12345", "umich", "Bad Slug", "x&groups=black"])).toBe(
      "https://www.quadfile.org/browse?schools=unc,umich",
    );
    expect(buildShareUrl("https://www.quadfile.org", ["u1"])).toBe("https://www.quadfile.org/browse");
  });

  it("uses an 'u' key only for schools without a page", () => {
    expect(shortlistKey(makeSchool(5))).toBe("school-5");
    expect(shortlistKey(makeSchool(5, { slug: null }))).toBe("u5");
  });

  it("sorts table rows with empty values last in both directions", () => {
    const rows = rankSchools(
      [
        makeSchool(1, { name: "A", admit: { rate_pct: 30, source: null, open_admission: false } }),
        makeSchool(2, { name: "B", admit: { rate_pct: null, source: null, open_admission: false } }),
        makeSchool(3, { name: "C", admit: { rate_pct: 10, source: null, open_admission: false } }),
      ],
      DEFAULT_FILTERS,
      DEFAULT_WEIGHTS,
      "balanced",
    );
    expect(sortTableRows(rows, "admit", "asc").map((r) => r.school.name)).toEqual(["C", "A", "B"]);
    expect(sortTableRows(rows, "admit", "desc").map((r) => r.school.name)).toEqual(["A", "C", "B"]);
  });

  it("caps the shortlist at 25 schools", () => {
    let pins: string[] = [];
    for (let i = 0; i < MAX_PINS; i++) pins = togglePin(pins, `s${i}`).pins;
    expect(togglePin(pins, "extra")).toEqual({ pins, action: "full" });
    expect(togglePin(pins, "s3").action).toBe("unpin");
  });
});

describe("deep-link slugs", () => {
  it("resolves retired aliases and drops duplicates in first-seen order", () => {
    const redirects = [{ alias: "georgia-institute-of-technology-main-campus", school_id: "georgia-tech" }];
    expect(canonicalSlugs(["unc", "georgia-institute-of-technology-main-campus", "georgia-tech", "aims"], redirects)).toEqual([
      "unc",
      "georgia-tech",
      "aims",
    ]);
  });
});
