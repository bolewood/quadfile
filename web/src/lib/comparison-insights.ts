import { netPriceShort, type NetPriceDetail } from "@/lib/net-price-copy";
import type { BrowserRow } from "./browser-search";
import { formatSubmitShare, withoutZeroSubmitScores } from "./submit-share";
import { formatCurrency, formatPercent, isCanonicalCdsYear } from "./format";

export type ComparisonMetricId =
  | "acceptance_rate"
  | "yield_rate"
  | "retention_rate"
  | "avg_net_price";

export type ComparisonBarItem = {
  schoolId: string;
  schoolName: string;
  shortName: string;
  canonicalYear: string;
  /** Year label displayed beside the school name, or null when omitted (e.g. uniform federal vintage in card subtitle). */
  yearLabel: string | null;
  /** True when this school's CDS year is older than the newest CDS year in the comparison. */
  isStaleYear: boolean;
  isHero: boolean;
  value: number | null;
  formattedValue: string;
  barPercent: number;
};

export type ComparisonMetricCard = {
  id: ComparisonMetricId;
  sectionCode: string;
  title: string;
  subtitle: string;
  takeaway: string | null;
  items: ComparisonBarItem[];
};

export type SatRangeItem = {
  schoolId: string;
  schoolName: string;
  shortName: string;
  canonicalYear: string;
  isHero: boolean;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  submitRate: number | null;
  testPolicy: "test_blind" | null;
  testPolicySource: BrowserRow["test_policy_source"];
  leftPercent: number;
  widthPercent: number;
  medianPercent: number | null;
};

export type SatComparisonCard = {
  takeaway: string | null;
  items: SatRangeItem[];
};

export type HeroHighlight = {
  sectionCode: string;
  label: string;
  value: string;
  /** Who the figure covers, shown under the value. */
  note?: string;
  /** Net price only: the label opens the full population definition. */
  detail?: NetPriceDetail;
};

const SHORT_NAME_OVERRIDES: Record<string, string> = {
  "University of North Carolina at Chapel Hill": "UNC-Chapel Hill",
  "University of Virginia-Main Campus": "UVA",
  "University of Virginia": "UVA",
  "University of Michigan-Ann Arbor": "Michigan",
  "University of Michigan": "Michigan",
  "University of California-Berkeley": "UC Berkeley",
  "University of California, Berkeley": "UC Berkeley",
  "University of California-Los Angeles": "UCLA",
  "University of California, Los Angeles": "UCLA",
  "University of California-Riverside": "UC Riverside",
  "University of California, Riverside": "UC Riverside",
  "Georgia Institute of Technology-Main Campus": "Georgia Tech",
  "Georgia Institute of Technology": "Georgia Tech",
  "University of Wisconsin-Madison": "UW-Madison",
  "University of Wisconsin, Madison": "UW-Madison",
  "University of Maryland-College Park": "Maryland",
  "University of Washington-Seattle Campus": "U. of Washington",
  "University of Missouri-Columbia": "Missouri",
  "Citadel Military College of South Carolina": "The Citadel",
  "The University of the South": "Sewanee",
  "Purdue University-Main Campus": "Purdue",
  "California Polytechnic State University-San Luis Obispo": "Cal Poly SLO",
  "Colorado State University-Fort Collins": "Colorado State",
  "University of Massachusetts-Lowell": "UMass Lowell",
  "University of Oklahoma-Norman Campus": "Oklahoma",
  "University of Texas at Austin": "UT Austin",
  "University of Illinois Urbana-Champaign": "UIUC",
  "University of Illinois at Urbana-Champaign": "UIUC",
  "Virginia Polytechnic Institute and State University": "Virginia Tech",
  "Massachusetts Institute of Technology": "MIT",
  "California Institute of Technology": "Caltech",
  "Pennsylvania State University-Main Campus": "Penn State",
  "Ohio State University-Main Campus": "Ohio State",
};

export function shortComparisonName(name: string): string {
  const trimmed = name.trim();
  if (SHORT_NAME_OVERRIDES[trimmed]) return SHORT_NAME_OVERRIDES[trimmed];
  const ucMatch = /^University of California(?:,\s*|-)([A-Za-z ]+)$/.exec(trimmed);
  if (ucMatch) return `UC ${ucMatch[1].trim()}`;
  return trimmed.replace(/-(?:Main|Seattle|Norman) Campus$/, "");
}

export function formatComparisonTitle(rows: BrowserRow[]): {
  lead: string;
  emphasis: string;
} {
  if (rows.length === 0) {
    return { lead: "Selected schools,", emphasis: "side by side" };
  }
  if (rows.length === 1) {
    return {
      lead: `${shortComparisonName(rows[0].school_name)},`,
      emphasis: "at a glance",
    };
  }
  if (rows.length === 2) {
    return {
      lead: `${shortComparisonName(rows[0].school_name)} and ${shortComparisonName(rows[1].school_name)},`,
      emphasis: "side by side",
    };
  }
  if (rows.length === 3) {
    return {
      lead: `${shortComparisonName(rows[0].school_name)}, ${shortComparisonName(rows[1].school_name)}, and ${shortComparisonName(rows[2].school_name)},`,
      emphasis: "side by side",
    };
  }
  return {
    lead: `${shortComparisonName(rows[0].school_name)},`,
    emphasis: "compared side by side",
  };
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

function countSubject(populatedCount: number, totalSchools: number): string {
  const words: Record<number, string> = {
    2: "Both",
    3: "All three",
    4: "All four",
    5: "All five",
  };
  const base = words[populatedCount] ?? `All ${populatedCount}`;
  return populatedCount === totalSchools ? base : `${base} reporting schools`;
}

/**
 * Returns a single note when compared schools' latest canonical CDS years differ
 * (e.g. UVA at 2024-25 while the other four are 2025-26). Returns null when all
 * CDS schools share the same year.
 */
export function buildMixedYearsNote(rows: BrowserRow[]): string | null {
  const cdsRows = rows.filter((r) => isCanonicalCdsYear(r.canonical_year));
  const distinctYears = Array.from(
    new Set(cdsRows.map((r) => r.canonical_year)),
  ).sort((a, b) => b.localeCompare(a));

  if (distinctYears.length < 2) return null;

  const newestYear = distinctYears[0];
  const newestRows = cdsRows.filter((r) => r.canonical_year === newestYear);
  const olderRows = cdsRows.filter((r) => r.canonical_year !== newestYear);

  if (olderRows.length === 1) {
    const older = olderRows[0];
    if (newestRows.length === 1) {
      return `Report years differ: ${older.school_name}'s newest file on record is ${older.canonical_year}, compared with ${newestYear} for ${newestRows[0].school_name}.`;
    }
    return `Report years differ: ${older.school_name}'s newest file on record is ${older.canonical_year}; the others are ${newestYear}.`;
  }

  const olderYears = Array.from(new Set(olderRows.map((r) => r.canonical_year)));
  if (olderYears.length === 1) {
    const names = joinNames(
      olderRows.map((r) => shortComparisonName(r.school_name)),
    );
    return `Report years differ: ${names} have ${olderYears[0]} as their newest file on record; the others are ${newestYear}.`;
  }

  const parts = olderRows.map(
    (r) => `${shortComparisonName(r.school_name)} (${r.canonical_year})`,
  );
  return `Report years differ: newest files on record include ${joinNames(parts)}; the others are ${newestYear}.`;
}

/**
 * Pick up to three headline stats for the featured-school spotlight card so it
 * carries concrete numbers rather than generic boilerplate.
 */
export function buildHeroHighlights(hero: BrowserRow): HeroHighlight[] {
  const highlights: HeroHighlight[] = [];

  if (hero.acceptance_rate != null && Number.isFinite(hero.acceptance_rate)) {
    highlights.push({
      sectionCode: "§C1",
      label: "Acceptance rate",
      value: formatPercent(hero.acceptance_rate, 1),
    });
  }

  if (hero.retention_rate != null && Number.isFinite(hero.retention_rate)) {
    highlights.push({
      sectionCode: "§B22",
      label: "First-year retention",
      value: formatPercent(hero.retention_rate, 0),
    });
  }

  if (hero.avg_net_price != null && Number.isFinite(hero.avg_net_price)) {
    highlights.push({
      sectionCode: "Scorecard",
      label: "Average net price",
      value: formatCurrency(hero.avg_net_price),
      note: netPriceShort("unknown"),
      detail: { control: "unknown" },
    });
  }

  if (
    highlights.length < 3 &&
    hero.yield_rate != null &&
    Number.isFinite(hero.yield_rate)
  ) {
    highlights.push({
      sectionCode: "§C1",
      label: "Yield rate",
      value: formatPercent(hero.yield_rate, 1),
    });
  }

  if (
    highlights.length < 3 &&
    hero.sat_composite_p25 != null &&
    hero.sat_composite_p75 != null
  ) {
    highlights.push({
      sectionCode: "§C9",
      label: "SAT 25th–75th",
      value: `${Math.round(hero.sat_composite_p25)}–${Math.round(hero.sat_composite_p75)}`,
    });
  }

  if (
    highlights.length < 3 &&
    hero.undergrad_enrollment_scorecard != null &&
    Number.isFinite(hero.undergrad_enrollment_scorecard)
  ) {
    highlights.push({
      sectionCode: hero.scorecard_data_year
        ? `Scorecard ${hero.scorecard_data_year}`
        : "Scorecard",
      label: "Undergrads",
      value: Math.round(hero.undergrad_enrollment_scorecard).toLocaleString("en-US"),
    });
  }

  return highlights.slice(0, 3);
}

const RATE_NARROW_SPREAD = 0.02;
const NET_PRICE_NARROW_SPREAD = 1000;

function isNarrowSpread(
  id: ComparisonMetricId,
  minVal: number,
  maxVal: number,
): boolean {
  const spread = maxVal - minVal;
  if (id === "avg_net_price") {
    return spread <= NET_PRICE_NARROW_SPREAD;
  }
  if (id === "retention_rate") {
    // Retention displays at whole-percent precision; treat <= 2 displayed percentage points as narrow
    const displayedPts = Math.round(maxVal * 100) - Math.round(minVal * 100);
    return spread <= RATE_NARROW_SPREAD || displayedPts <= 2;
  }
  return spread <= RATE_NARROW_SPREAD;
}

function buildTakeaway(
  id: ComparisonMetricId,
  populated: Array<{ shortName: string; value: number; formatted: string }>,
  totalSchools: number,
): string | null {
  if (populated.length < 2) return null;

  const sorted = populated.toSorted((a, b) => a.value - b.value);
  const minVal = sorted[0].value;
  const maxVal = sorted[sorted.length - 1].value;
  const minFormatted = sorted[0].formatted;
  const maxFormatted = sorted[sorted.length - 1].formatted;
  const subject = countSubject(populated.length, totalSchools);

  // All schools display identically at this precision
  if (minFormatted === maxFormatted) {
    return `${subject} are at ${minFormatted}.`;
  }

  // Spread is too small to justify naming "highest" vs "lowest"
  if (isNarrowSpread(id, minVal, maxVal)) {
    return `${subject} are within ${minFormatted}–${maxFormatted}.`;
  }

  const lowest = sorted.filter((x) => x.formatted === minFormatted).map((x) => x.shortName);
  const highest = sorted.filter((x) => x.formatted === maxFormatted).map((x) => x.shortName);
  const lowNames = joinNames(lowest);
  const highNames = joinNames(highest);
  const lowVerb = lowest.length > 1 ? "tie for lowest" : "is lowest";
  const highVerb = highest.length > 1 ? "tie for highest" : "is highest";

  switch (id) {
    case "acceptance_rate": {
      const admitVerb = lowest.length > 1 ? "admit" : "admits";
      return `${lowNames} ${admitVerb} the smallest share (${minFormatted}); ${highNames} ${highVerb} (${maxFormatted}).`;
    }
    case "yield_rate": {
      const yieldVerb = highest.length > 1 ? "yield" : "yields";
      return `${highNames} ${yieldVerb} the largest share of admits (${maxFormatted}); ${lowNames} ${lowVerb} (${minFormatted}).`;
    }
    case "retention_rate": {
      const retainVerb = highest.length > 1 ? "retain" : "retains";
      return `${highNames} ${retainVerb} the highest first-year share (${maxFormatted}); ${lowNames} ${lowVerb} (${minFormatted}).`;
    }
    case "avg_net_price": {
      const spread = Math.round(maxVal - minVal);
      const lowHas = lowest.length > 1 ? "have" : "has";
      return `${lowNames} ${lowHas} the lowest average net price (${minFormatted}); ${highNames} ${highVerb} (${maxFormatted}, a $${spread.toLocaleString("en-US")} gap).`;
    }
  }
}

export function buildMetricComparisons(rows: BrowserRow[]): ComparisonMetricCard[] {
  if (rows.length === 0) return [];
  const heroId = rows[0].school_id;

  const cdsYears = Array.from(
    new Set(
      rows
        .filter((r) => isCanonicalCdsYear(r.canonical_year))
        .map((r) => r.canonical_year),
    ),
  ).sort((a, b) => b.localeCompare(a));
  const hasMixedCdsYears = cdsYears.length >= 2;
  const newestCdsYear = cdsYears[0] ?? null;

  const specs: Array<{
    id: ComparisonMetricId;
    sectionCode: string;
    title: string;
    subtitle: string;
    isFederal?: boolean;
    extract: (r: BrowserRow) => number | null;
    format: (v: number) => string;
    fixedMax?: number;
  }> = [
    {
      id: "acceptance_rate",
      sectionCode: "§C1",
      title: "Acceptance rate",
      subtitle: "Admitted / applied first-year",
      extract: (r) => r.acceptance_rate,
      format: (v) => formatPercent(v, 1),
    },
    {
      id: "yield_rate",
      sectionCode: "§C1",
      title: "Yield rate",
      subtitle: "Enrolled / admitted first-year",
      extract: (r) => r.yield_rate,
      format: (v) => formatPercent(v, 1),
    },
    {
      id: "retention_rate",
      sectionCode: "§B22",
      title: "First-year retention",
      subtitle: "Full-time fall-to-fall share",
      extract: (r) => r.retention_rate,
      format: (v) => formatPercent(v, 0),
      fixedMax: 1,
    },
    {
      id: "avg_net_price",
      sectionCode: "§ Federal",
      title: "Average net price",
      subtitle: `College Scorecard · ${netPriceShort("unknown")}`,
      isFederal: true,
      extract: (r) => r.avg_net_price,
      format: (v) => formatCurrency(v),
    },
  ];

  return specs.map((spec) => {
    const rawItems = rows.map((row) => {
      const val = spec.extract(row);
      const finite = val != null && Number.isFinite(val) ? val : null;
      return {
        row,
        shortName: shortComparisonName(row.school_name),
        value: finite,
        formatted: finite != null ? spec.format(finite) : "Not reported",
      };
    });

    const populated = rawItems
      .filter((item): item is typeof item & { value: number } => item.value != null)
      .map((item) => ({
        shortName: item.shortName,
        value: item.value,
        formatted: item.formatted,
      }));

    const maxObserved = populated.reduce((m, x) => Math.max(m, x.value), 0);
    const scaleMax =
      spec.fixedMax ?? (maxObserved > 0 ? maxObserved * 1.12 : 1);

    const items: ComparisonBarItem[] = rawItems.map(({ row, shortName, value, formatted }) => {
      // Federal rows carry no year: the stored Scorecard year is wrong for net price.
      const yearLabel = spec.isFederal ? null : row.canonical_year;
      const isStaleYear =
        !spec.isFederal &&
        hasMixedCdsYears &&
        newestCdsYear != null &&
        isCanonicalCdsYear(row.canonical_year) &&
        row.canonical_year !== newestCdsYear;

      return {
        schoolId: row.school_id,
        schoolName: row.school_name,
        shortName,
        canonicalYear: row.canonical_year,
        yearLabel,
        isStaleYear,
        isHero: row.school_id === heroId,
        value,
        formattedValue: formatted,
        barPercent:
          value != null && scaleMax > 0
            ? Math.max(3, Math.min(100, (value / scaleMax) * 100))
            : 0,
      };
    });

    return {
      id: spec.id,
      sectionCode: spec.sectionCode,
      title: spec.title,
      subtitle: spec.subtitle,
      takeaway: buildTakeaway(spec.id, populated, rows.length),
      items,
    };
  });
}

const SAT_MIN = 800;
const SAT_MAX = 1600;
const SAT_SPAN = SAT_MAX - SAT_MIN;
const SAT_TIGHT_P75_SPREAD = 30;
const SAT_TIGHT_P25_SPREAD = 50;
const SAT_NOTABLE_SUBMIT_SPREAD = 0.15;

function satScalePct(score: number): number {
  return Math.max(0, Math.min(100, ((score - SAT_MIN) / SAT_SPAN) * 100));
}

export function buildSatComparison(rows: BrowserRow[]): SatComparisonCard | null {
  if (rows.length === 0) return null;
  const heroId = rows[0].school_id;

  const items: SatRangeItem[] = rows.map(withoutZeroSubmitScores).map((row) => {
    const p25 = row.sat_composite_p25;
    const p75 = row.sat_composite_p75;
    const p50 = row.sat_composite_p50;
    const hasBand = p25 != null && p75 != null && p75 >= p25;
    const leftPercent = hasBand ? satScalePct(p25) : 0;
    const rightPercent = hasBand ? satScalePct(p75) : 0;
    return {
      schoolId: row.school_id,
      schoolName: row.school_name,
      shortName: shortComparisonName(row.school_name),
      canonicalYear: row.canonical_year,
      isHero: row.school_id === heroId,
      p25: hasBand ? p25 : null,
      p50: hasBand ? p50 : null,
      p75: hasBand ? p75 : null,
      submitRate: row.sat_submit_rate,
      testPolicy: row.test_policy ?? null,
      testPolicySource: row.test_policy_source ?? null,
      leftPercent,
      widthPercent: hasBand ? Math.max(2, rightPercent - leftPercent) : 0,
      medianPercent: hasBand && p50 != null ? satScalePct(p50) : null,
    };
  });

  const populated = items.filter((item) => item.p25 != null && item.p75 != null);
  if (populated.length < 2) return null;

  const byP75 = populated.toSorted((a, b) => (b.p75 ?? 0) - (a.p75 ?? 0));
  const topP75 = byP75[0].p75!;
  const bottomP75 = byP75[byP75.length - 1].p75!;
  const topSchools = byP75.filter((x) => x.p75 === topP75).map((x) => x.shortName);

  const byP25 = populated.toSorted((a, b) => (a.p25 ?? 0) - (b.p25 ?? 0));
  const lowP25 = byP25[0].p25!;
  const highP25 = byP25[byP25.length - 1].p25!;
  const lowSchools = byP25.filter((x) => x.p25 === lowP25).map((x) => x.shortName);

  const p75Spread = topP75 - bottomP75;
  const p25Spread = highP25 - lowP25;
  const bandsAreTight =
    p75Spread <= SAT_TIGHT_P75_SPREAD && p25Spread <= SAT_TIGHT_P25_SPREAD;

  const withSubmit = populated.filter(
    (item): item is SatRangeItem & { submitRate: number } =>
      item.submitRate != null && Number.isFinite(item.submitRate),
  );
  let submitClause: {
    minShare: string;
    maxShare: string;
    minNames: string;
    maxNames: string;
  } | null = null;

  if (withSubmit.length >= 2) {
    const bySub = withSubmit.toSorted((a, b) => a.submitRate - b.submitRate);
    const minSub = bySub[0].submitRate;
    const maxSub = bySub[bySub.length - 1].submitRate;
    const minShare = formatSubmitShare(minSub);
    const maxShare = formatSubmitShare(maxSub);
    if (maxSub - minSub >= SAT_NOTABLE_SUBMIT_SPREAD && minShare !== maxShare) {
      const minNames = joinNames(
        bySub
          .filter((x) => formatSubmitShare(x.submitRate) === minShare)
          .map((x) => x.shortName),
      );
      const maxNames = joinNames(
        bySub
          .filter((x) => formatSubmitShare(x.submitRate) === maxShare)
          .map((x) => x.shortName),
      );
      submitClause = { minShare, maxShare, minNames, maxNames };
    }
  }

  let takeaway: string;
  if (bandsAreTight && submitClause) {
    takeaway = `Score bands are close (${Math.round(lowP25)}–${Math.round(topP75)}), but the share submitting SATs ranges from ${submitClause.minShare} (${submitClause.minNames}) to ${submitClause.maxShare} (${submitClause.maxNames}).`;
  } else if (p75Spread === 0 && p25Spread === 0) {
    takeaway = `Middle-50% SAT bands match across ${countSubject(populated.length, rows.length).toLowerCase()} (${Math.round(lowP25)}–${Math.round(topP75)}).`;
  } else if (bandsAreTight) {
    takeaway = `Middle-50% SAT bands are closely clustered (${Math.round(lowP25)}–${Math.round(topP75)} across ${countSubject(populated.length, rows.length).toLowerCase()}).`;
  } else {
    const scorePart = `Highest 75th percentile: ${joinNames(topSchools)} (${Math.round(topP75)}); lowest 25th percentile: ${joinNames(lowSchools)} (${Math.round(lowP25)}).`;
    takeaway = submitClause
      ? `${scorePart} Share submitting ranges from ${submitClause.minShare} (${submitClause.minNames}) to ${submitClause.maxShare} (${submitClause.maxNames}).`
      : scorePart;
  }

  return { takeaway, items };
}
