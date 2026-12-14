import { describe, expect, it } from "vitest";
import { DEFAULT_WEIGHTS, DEFAULT_FILTERS, rankSchools } from "../discovery-ranker";
import {
  MAX_PINS,
  activeRecipe,
  dropOrphanWeights,
  moveKey,
  STARTER_PRESETS,
  activePriorityCount,
  admitBandFromInputs,
  admitBucket,
  blankSettings,
  buildShareUrl,
  canonicalSlugs,
  admitBandInverted,
  cardBadges,
  cdsStamps,
  cohortRateText,
  communityText,
  compactResultsSummary,
  computeRecoverySuggestions,
  drawerContent,
  evidenceRoleTag,
  gapText,
  isSlugKey,
  majorCaveats,
  medicalFacultyNote,
  isDefaultSort,
  outcomeGapReason,
  percentileText,
  presetById,
  reasonColumns,
  resultsSummary,
  shareLinkNote,
  shortlistKey,
  sortTableRows,
  sourceLabel,
  tableReasonColumns,
  togglePin,
  visibleRows,
  whySurfaced,
} from "../discovery-ui";
import type { DiscoveryWeights, GroupOutcome, MajorConcept } from "../discovery-types";
import { makeSchool } from "./discovery-test-school";

const CONCEPTS: MajorConcept[] = [
  {
    id: "nursing",
    label: "Nursing (BSN)",
    cips: [],
    prefixes: [],
    caveat: "Bachelor's degrees awarded (NCES); confirm first-year direct entry. Some nursing counts include accelerated second-degree tracks.",
  },
  { id: "computer_science", label: "Computer science", cips: [], prefixes: [] },
];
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
    // The multiracial headcount is a footnote on the card, not a reason line.
    expect(byKey.two_or_more).toBeUndefined();
    expect(byKey.overall_grad.notes[0]).toBe("2016–18 entering classes (2 of 3 yrs)");
    expect(byKey.major_nursing.notes).toEqual([
      "Based on recent bachelor’s degrees awarded — confirm current first-year program entry.",
    ]);
    expect(byKey.residential.notes.join(" ")).toMatch(/41% of campus is graduate students, so beds may include graduate housing/);
    expect(byKey.residential.notes.join(" ")).toMatch(/own Common Data Set reports 40%/);
    expect(byKey.net_price_avg.label).toBe("Average net price");
    expect(byKey.net_price_avg.value).toBe("-$1,336 a year");
    expect(byKey.net_price_avg.notes[0]).toContain("College Scorecard");
    const bracketed = whySurfaced(
      s,
      { ...w, netPriceBracket: "75_110k" },
      { ...DEFAULT_FILTERS, majors: ["nursing"] },
      CONCEPTS,
    ).find((l) => l.key === "net_price_75_110k")!;
    expect(bracketed.label).toBe("Average net price, family income $75–110k");
    expect(byKey.faculty_access.value).toBe("9 students per faculty member");
    expect(lines.map((l) => l.key)).toEqual(
      expect.arrayContaining(["inst_grant", "low_debt", "earnings"]),
    );
    // Never a numerical score or percentile on the card strip (source attribution "College Scorecard" is allowed).
    expect(JSON.stringify(lines)).not.toMatch(/percentile|\bscore\b/i);
  });

  it("omits the two-or-more note when only non-race groups are picked", () => {
    const s = makeSchool(8, { grad: { overall: null, black: null, hispanic: null, pell: group(), intl: null, asian: null } });
    const lines = whySurfaced(s, { ...DEFAULT_WEIGHTS, groups: ["pell"], outcomes: "high" }, DEFAULT_FILTERS, CONCEPTS);
    expect(lines.map((l) => l.key)).toEqual(["outcome_pell"]);
  });

  it("tells a published $0 merit figure apart from a missing one", () => {
    const zero = makeSchool(9, { cds: { admissions: null, campus: null, merit: { year: "2025-26", pct: 0, avg: null, basis: null, intl_aid_avg: null } } });
    expect(cdsStamps(zero)[0].text).toBe("Reports no non-need merit aid (Common Data Set 2025-26)");
    expect(cdsStamps(makeSchool(10))).toEqual([]);
  });

  it("says <1% for a tiny merit share and dates every stamp", () => {
    const s = makeSchool(12, {
      cds: {
        admissions: null,
        campus: { year: "2024-25", small_classes_pct: 61 } as never,
        merit: { year: "2025-26", pct: 0.3, avg: 15000, basis: null, intl_aid_avg: 20000 },
      },
    });
    expect(cdsStamps(s).map((x) => x.text)).toEqual([
      "<1% got non-need merit aid, avg $15,000 (Common Data Set 2025-26)",
      "61% of classes under 20 students (Common Data Set 2024-25)",
      "International aid averages $20,000 (Common Data Set 2025-26)",
    ]);
  });

  it("never calls a cohort of 30+ with a blank rate 'fewer than 30'", () => {
    expect(outcomeGapReason(null)).toBe("No cohort in the federal data, or fewer than 30 students");
    expect(outcomeGapReason({ n: 12, rate: null, years: 3 } as never)).toBe("Fewer than 30 students in the reporting period");
    expect(outcomeGapReason({ n: 140, rate: null, years: 3 } as never)).toBe("Rate not available in the federal data");
    expect(outcomeGapReason({ n: 140, rate: 81, years: 3 } as never)).toBeNull();
    // Any published rate means no gap, whatever the cohort size.
    expect(outcomeGapReason({ n: 12, rate: 81, years: 3 } as never)).toBeNull();
    const s = makeSchool(13, { grad: { overall: null, black: group({ n: 140, rate: null }), hispanic: null, pell: null, intl: null, asian: null } });
    const line = whySurfaced(s, { ...DEFAULT_WEIGHTS, groups: ["black"], outcomes: "high" }, DEFAULT_FILTERS, CONCEPTS)[0];
    expect(line.notes.join(" ")).not.toMatch(/Fewer than 30/);
    expect(line.notes).toContain("Rate not available in the federal data");
  });

  it("writes a headcount alone when the share is unknown", () => {
    const s = makeSchool(14, { ug: 0, enrollment: { ...makeSchool(14).enrollment, black: 100 } });
    expect(communityText(s, "black")).toBe("100 students");
  });
});

describe("table columns and full-list sort", () => {
  it("derives priority columns from the settings, with every chosen major and no duplicate fixed columns", () => {
    const w: DiscoveryWeights = { ...DEFAULT_WEIGHTS, overallGrad: "high", netPrice: "high", netPriceBracket: "0_48k", earnings: "nice" };
    const f = { ...DEFAULT_FILTERS, majors: ["nursing", "computer_science"] };
    const keys = tableReasonColumns(w, f, CONCEPTS).map((c) => c.key);
    expect(keys).toEqual(["major_nursing", "major_computer_science", "earnings"]);
    expect(reasonColumns(w, f, CONCEPTS).map((c) => c.key)).toEqual(
      expect.arrayContaining(["overall_grad", "net_price_0_48k"]),
    );
    // The columns match the card lines key for key, for any school.
    const lines = whySurfaced(makeSchool(1), w, f, CONCEPTS).map((l) => l.key);
    expect(reasonColumns(w, f, CONCEPTS).map((c) => c.key)).toEqual(lines);
  });

  it("sorts the whole matching list before cutting it to the rows shown", () => {
    // 45 schools named A00..A44 in A–Z order; the cheapest is the last one.
    const schools = Array.from({ length: 45 }, (_, i) =>
      makeSchool(i + 1, {
        name: `A${String(i).padStart(2, "0")}`,
        cost: { ...makeSchool(1).cost, net_price: { ...makeSchool(1).cost.net_price, avg: 50000 - i * 1000 } },
      }),
    );
    const ranked = rankSchools(schools, DEFAULT_FILTERS, DEFAULT_WEIGHTS, "balanced");
    expect(ranked[0].school.name).toBe("A00");
    const top = visibleRows(ranked, 20, { key: "net_price", dir: "asc" });
    expect(top).toHaveLength(20);
    expect(top[0].school.name).toBe("A44");
    expect(top[19].school.name).toBe("A25");
    expect(visibleRows(ranked, 20, null)[0].school.name).toBe("A00");
  });

  it("names a custom sort in the summary instead of claiming priority or A–Z order", () => {
    expect(resultsSummary(1608, 20, "balanced", false, { key: "net_price", dir: "asc" })).toBe(
      "1,608 colleges match your filters; showing 20 sorted by net price (lowest first)",
    );
    expect(resultsSummary(896, 20, "balanced", true, { key: "overall", dir: "desc" })).toBe(
      "896 colleges match your filters; showing 20 sorted by overall graduation rate (highest first)",
    );
    expect(resultsSummary(50, 20, "balanced", true, { key: "net_price", dir: "asc", bracket: "0_48k" })).toBe(
      "50 colleges match your filters; showing 20 sorted by net price for $0–48k incomes (lowest first)",
    );
    // The default sort for the view is not "custom".
    expect(resultsSummary(50, 20, "balanced", true, { key: "rank", dir: "asc" })).toBe(
      "50 colleges match your filters; showing 20 in Balanced order",
    );
    expect(resultsSummary(50, 20, "balanced", false, { key: "name", dir: "asc" })).toBe(
      "50 colleges match your filters; showing 20 in A–Z order",
    );
    expect(resultsSummary(50, 20, "exclude_under_15", true, { key: "rank", dir: "asc" })).toBe(
      "50 colleges match your filters; showing 20 in 15%+ admit rate order",
    );
    expect(resultsSummary(50, 20, "unconstrained", true, { key: "rank", dir: "asc" })).toBe(
      "50 colleges match your filters; showing 20 in preference order (no selectivity limit)",
    );
  });

  it("treats a reversed default (Z–A, or priority order reversed) as a custom sort", () => {
    expect(isDefaultSort({ key: "name", dir: "asc" }, false)).toBe(true);
    expect(isDefaultSort({ key: "name", dir: "desc" }, false)).toBe(false);
    expect(isDefaultSort({ key: "rank", dir: "asc" }, true)).toBe(true);
    expect(isDefaultSort({ key: "rank", dir: "desc" }, true)).toBe(false);
    expect(resultsSummary(1608, 20, "balanced", false, { key: "name", dir: "desc" })).toBe(
      "1,608 colleges match your filters; showing 20 sorted by name (Z–A)",
    );
    expect(resultsSummary(896, 20, "balanced", true, { key: "rank", dir: "desc" })).toBe(
      "896 colleges match your filters; showing 20 sorted by priority order (reversed)",
    );
  });

  it("reverses the whole list for Z–A and reversed priority order, before the cut", () => {
    const schools = Array.from({ length: 45 }, (_, i) =>
      makeSchool(i + 1, {
        name: `A${String(i).padStart(2, "0")}`,
        cost: { ...makeSchool(1).cost, net_price: { ...makeSchool(1).cost.net_price, avg: 10000 + i * 1000 } },
      }),
    );
    // Lower net price on: priority order puts the cheapest (A00) first.
    const ranked = rankSchools(schools, DEFAULT_FILTERS, { ...DEFAULT_WEIGHTS, netPrice: "high" }, "balanced");
    expect(ranked[0].school.name).toBe("A00");
    const zToA = visibleRows(ranked, 20, { key: "name", dir: "desc" });
    expect(zToA[0].school.name).toBe("A44");
    expect(zToA[19].school.name).toBe("A25");
    const reversed = visibleRows(ranked, 20, { key: "rank", dir: "desc" });
    expect(reversed[0].school.name).toBe(ranked[ranked.length - 1].school.name);
    expect(reversed[0].school.name).not.toBe("A00");
    expect(reversed.map((r) => r.school.name)).toEqual(
      ranked.slice(-20).reverse().map((r) => r.school.name),
    );
  });
});

describe("cards and briefing copy", () => {
  it("shows religious affiliation only when the family filtered by it", () => {
    expect(cardBadges(["hbcu", "religious"], [])).toEqual(["hbcu"]);
    expect(cardBadges(["hbcu", "religious"], ["religious"])).toEqual(["hbcu", "religious"]);
  });

  it("spells out Common Data Set in source labels", () => {
    expect(sourceLabel("CDS 2025-26")).toBe("Common Data Set 2025-26");
    expect(sourceLabel("IPEDS Fall 2024")).toBe("IPEDS Fall 2024");
  });

  it("flags an inverted custom admit band instead of applying it", () => {
    expect(admitBandInverted("60", "20")).toBe(true);
    expect(admitBandInverted("20", "60")).toBe(false);
    expect(admitBandInverted("60", "")).toBe(false);
  });

  it("says plainly when a shortlist link must leave schools out", () => {
    expect(shareLinkNote(4, 4)).toBeNull();
    expect(shareLinkNote(4, 3)).toBe(
      "1 school on your list doesn’t have a Quadfile page yet, so the shareable link includes the other 3; the CSV and the AI copy still include it.",
    );
    expect(shareLinkNote(2, 0)).toMatch(/^2 schools on your list don’t have a Quadfile page yet, so there is no shareable link yet/);
  });

  it("describes medical-school faculty only when there is a medical school", () => {
    expect(medicalFacultyNote(null)).toBeNull();
    expect(medicalFacultyNote({ medical: "none", medical_share_pct: null } as never)).toBeNull();
    expect(medicalFacultyNote({ medical: "bundled", medical_share_pct: 64.6 } as never)).toBe(
      "Includes medical school faculty (65% of the federal total)",
    );
  });

  it("shows a nursing-style caveat once, in plain words", () => {
    expect(majorCaveats(["nursing", "computer_science"], CONCEPTS)).toEqual([
      {
        label: "Nursing (BSN)",
        text: "Bachelor’s degrees awarded in federal data; confirm first-year direct entry. Some nursing counts include accelerated second-degree tracks.",
      },
    ]);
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
    expect(d.rows).toEqual([{ label: "Overall graduation rate", level: "Very important", percentile: "83rd percentile" }]);
    expect(d.facultyShare.find((f) => f.label === "Hispanic / Latino faculty")?.value).toBe("—");
    expect(d.medical).toBe("The medical school reports separately, so its faculty are not included");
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
    expect(resultsSummary(194, 20, "balanced", true)).toBe("194 colleges match your filters; showing 20 in Balanced order");
    expect(resultsSummary(1, 20, "balanced", true)).toBe("1 college matches your filters; showing 1 in Balanced order");
    expect(resultsSummary(12, 20, "balanced", false)).toBe("12 colleges match your filters; showing all 12 in A–Z order");
    expect(resultsSummary(0, 20, "balanced", false)).toBe("0 colleges match your filters");
    expect(compactResultsSummary(194, true)).toBe("194 colleges match");
    expect(compactResultsSummary(1, true)).toBe("1 college matches");
    expect(compactResultsSummary(1608, false)).toBe("1,608 colleges · in A–Z order");
    expect(compactResultsSummary(0, false)).toBe("0 colleges match");
    expect(compactResultsSummary(129, true, { key: "net_price", dir: "asc", bracket: "75_110k" })).toBe(
      "129 colleges · sorted by net price for $75–110k incomes (lowest first)",
    );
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
    expect(buildShareUrl("https://www.quadfile.org", ["unc", "unitid:12345", "umich", "Bad Slug", "x&groups=black"])).toBe(
      "https://www.quadfile.org/browse?schools=unc,umich",
    );
    expect(buildShareUrl("https://www.quadfile.org", ["unitid:1"])).toBe("https://www.quadfile.org/browse");
  });

  it("keys schools without a page as unitid:<id>, which no slug can collide with", () => {
    expect(shortlistKey(makeSchool(5))).toBe("school-5");
    expect(shortlistKey(makeSchool(5, { slug: null }))).toBe("unitid:5");
    expect(isSlugKey("unitid:5")).toBe(false);
    // A slug that merely looks like the old "u" + id key is a real slug.
    expect(isSlugKey("u5")).toBe(true);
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

describe("moveKey (briefing reorder)", () => {
  const pins = ["a", "unitid:9", "b", "c", "d"];
  const visible = ["a", "b", "c", "d"]; // unitid:9 has no row

  it("moves up and down past rows on screen, skipping keys without a row", () => {
    expect(moveKey(pins, visible, "b", "up")).toEqual(["b", "a", "unitid:9", "c", "d"]);
    expect(moveKey(pins, visible, "a", "down")).toEqual(["unitid:9", "b", "a", "c", "d"]);
    expect(moveKey(pins, visible, "c", "down")).toEqual(["a", "unitid:9", "b", "d", "c"]);
  });

  it("makes a school #1 in the whole list and is a no-op at the edges", () => {
    expect(moveKey(pins, visible, "c", "top")).toEqual(["c", "a", "unitid:9", "b", "d"]);
    expect(moveKey(pins, visible, "a", "up")).toEqual(pins);
    expect(moveKey(pins, visible, "d", "down")).toEqual(pins);
    expect(moveKey(pins, visible, "a", "top")).toEqual(pins);
    expect(moveKey(pins, visible, "zzz", "top")).toEqual(pins);
  });
});

describe("activeRecipe (removable pills)", () => {
  const concepts = [{ id: "nursing", label: "Nursing (BSN)" }];

  it("lists a preset's filters and priorities in plain words, with major depth beside the major", () => {
    const s = presetById("affordable_nursing").settings();
    s.weights.majorDepth = "nice";
    const labels = activeRecipe(s, concepts).map((r) => r.label);
    expect(labels.slice(0, 2)).toEqual(["Nursing (BSN)", "Major depth: Nice to have"]);
    expect(labels).toContain("Lower net price ($0–48k): Very important");
    expect(labels).toContain("Overall graduation: Very important");
    expect(labels).toContain("Lower debt: Nice to have");
    expect(labels.join(" ")).not.toMatch(/Balanced/);
  });

  it("is empty for a blank start and hides group weights until a group is picked", () => {
    expect(activeRecipe(blankSettings(), concepts)).toEqual([]);
    const s = presetById("outcomes_for_me").settings();
    expect(activeRecipe(s, concepts).map((r) => r.id)).toEqual(["w:overallGrad"]);
    s.weights.groups = ["pell"];
    expect(activeRecipe(s, concepts).map((r) => r.id)).toEqual(["g:pell", "w:outcomes", "w:community", "w:overallGrad"]);
  });

  it("removing a pill switches off exactly that item", () => {
    const s = presetById("grants_residential").settings();
    for (const item of activeRecipe(s, concepts)) {
      const next = item.remove(s);
      const ids = activeRecipe(next, concepts).map((r) => r.id);
      expect(ids, item.id).not.toContain(item.id);
      expect(ids.length, item.id).toBe(activeRecipe(s, concepts).length - 1);
    }
  });
});

describe("dropOrphanWeights (dependent priorities)", () => {
  const concepts = [{ id: "nursing", label: "Nursing (BSN)" }];

  it("switches Major depth off when the last major goes, by pill or by picker", () => {
    const s = presetById("affordable_nursing").settings();
    s.weights.majorDepth = "high";
    const pill = activeRecipe(s, concepts).find((r) => r.id === "f:majors:nursing")!;
    expect(dropOrphanWeights(s, pill.remove(s)).weights.majorDepth).toBe("off");
    const picker = { ...s, filters: { ...s.filters, majors: [] } };
    expect(dropOrphanWeights(s, picker).weights.majorDepth).toBe("off");
    // With a major still chosen, depth stays.
    const two = { ...s, filters: { ...s.filters, majors: ["nursing", "biology"] } };
    expect(dropOrphanWeights(two, s).weights.majorDepth).toBe("high");
  });

  it("switches the group weights off when the last group goes, but leaves a goal's weights before any pick", () => {
    const s = presetById("outcomes_for_me").settings();
    // The goal sets group weights before a group is picked: an unrelated edit keeps them.
    const edit = { ...s, weights: { ...s.weights, lowDebt: "nice" as const } };
    expect(dropOrphanWeights(s, edit).weights.outcomes).toBe("high");
    const picked = { ...s, weights: { ...s.weights, groups: ["pell" as const] } };
    const pill = activeRecipe(picked, concepts).find((r) => r.id === "g:pell")!;
    const next = dropOrphanWeights(picked, pill.remove(picked));
    expect([next.weights.outcomes, next.weights.community]).toEqual(["off", "off"]);
    expect(activeRecipe(next, concepts).map((r) => r.id)).toEqual(["w:overallGrad"]);
  });
});

describe("moveKey guard", () => {
  it("returns the pins unchanged when the visible neighbour is not pinned", () => {
    expect(moveKey(["a", "b"], ["a", "x", "b"], "b", "up")).toEqual(["a", "b"]);
  });
});

describe("evidenceRoleTag and computeRecoverySuggestions", () => {
  it("tags evidence rows back to student inputs", () => {
    expect(evidenceRoleTag("major_nursing", DEFAULT_WEIGHTS)).toEqual({ text: "Must have", kind: "requirement" });
    expect(evidenceRoleTag("net_price_avg", { ...DEFAULT_WEIGHTS, netPrice: "high" })).toEqual({
      text: "Very important",
      kind: "priority",
    });
    expect(evidenceRoleTag("overall_grad", { ...DEFAULT_WEIGHTS, overallGrad: "nice" })).toEqual({
      text: "Nice to have",
      kind: "priority",
    });
  });

  it("computes real single-requirement recovery options when combined filters match nothing", () => {
    const schools = [
      makeSchool(1, { region: 1, badges: ["hbcu"], pct: { overall_grad: 800 } }),
      makeSchool(2, { region: 1, badges: ["hbcu"], pct: { overall_grad: 700 } }),
      makeSchool(3, { region: 7, badges: [], pct: { overall_grad: 900 } }),
    ];
    const conflict = {
      ...blankSettings(),
      filters: { ...DEFAULT_FILTERS, regions: [7], missions: ["hbcu" as const] },
      weights: { ...DEFAULT_WEIGHTS, overallGrad: "high" as const },
    };
    expect(rankSchools(schools, conflict.filters, conflict.weights, conflict.selectivity)).toHaveLength(0);
    const options = computeRecoverySuggestions(schools, conflict, CONCEPTS);
    expect(options.map((o) => ({ id: o.id, matchCount: o.matchCount }))).toEqual([
      { id: "f:regions:7", matchCount: 2 },
      { id: "f:missions:hbcu", matchCount: 1 },
    ]);
    // Preferences remain intact in recovery suggestions.
    expect(options[0].nextSettings.weights.overallGrad).toBe("high");
    expect(computeRecoverySuggestions(null, conflict, CONCEPTS)).toEqual([]);
  });
});
