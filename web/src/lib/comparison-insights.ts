import type { BrowserRow } from "./browser-search";
import { formatCurrency, formatPercent } from "./format";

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
  leftPercent: number;
  widthPercent: number;
  medianPercent: number | null;
};

export type SatComparisonCard = {
  takeaway: string | null;
  items: SatRangeItem[];
};

const SHORT_NAME_OVERRIDES: Record<string, string> = {
  "University of North Carolina at Chapel Hill": "UNC-Chapel Hill",
  "University of Virginia-Main Campus": "UVA",
  "University of Michigan-Ann Arbor": "Michigan",
  "University of California-Berkeley": "UC Berkeley",
  "University of California-Los Angeles": "UCLA",
  "University of California-Riverside": "UC Riverside",
  "Georgia Institute of Technology-Main Campus": "Georgia Tech",
  "Georgia Institute of Technology": "Georgia Tech",
  "University of Wisconsin-Madison": "UW-Madison",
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
};

export function shortComparisonName(name: string): string {
  const trimmed = name.trim();
  if (SHORT_NAME_OVERRIDES[trimmed]) return SHORT_NAME_OVERRIDES[trimmed];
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

function buildTakeaway(
  id: ComparisonMetricId,
  populated: Array<{ shortName: string; value: number; formatted: string }>,
): string | null {
  if (populated.length < 2) return null;

  const sorted = populated.toSorted((a, b) => a.value - b.value);
  const minVal = sorted[0].value;
  const maxVal = sorted[sorted.length - 1].value;
  const minFormatted = sorted[0].formatted;
  const maxFormatted = sorted[sorted.length - 1].formatted;

  // All schools display identically at this precision
  if (minFormatted === maxFormatted) {
    return `All ${populated.length} reporting schools are at ${minFormatted}.`;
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

  const specs: Array<{
    id: ComparisonMetricId;
    sectionCode: string;
    title: string;
    subtitle: string;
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
      subtitle: "College Scorecard annual average",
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

    const items: ComparisonBarItem[] = rawItems.map(({ row, shortName, value, formatted }) => ({
      schoolId: row.school_id,
      schoolName: row.school_name,
      shortName,
      canonicalYear: row.canonical_year,
      isHero: row.school_id === heroId,
      value,
      formattedValue: formatted,
      barPercent:
        value != null && scaleMax > 0
          ? Math.max(3, Math.min(100, (value / scaleMax) * 100))
          : 0,
    }));

    return {
      id: spec.id,
      sectionCode: spec.sectionCode,
      title: spec.title,
      subtitle: spec.subtitle,
      takeaway: buildTakeaway(spec.id, populated),
      items,
    };
  });
}

const SAT_MIN = 800;
const SAT_MAX = 1600;
const SAT_SPAN = SAT_MAX - SAT_MIN;

function satScalePct(score: number): number {
  return Math.max(0, Math.min(100, ((score - SAT_MIN) / SAT_SPAN) * 100));
}

export function buildSatComparison(rows: BrowserRow[]): SatComparisonCard | null {
  if (rows.length === 0) return null;
  const heroId = rows[0].school_id;

  const items: SatRangeItem[] = rows.map((row) => {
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
      leftPercent,
      widthPercent: hasBand ? Math.max(2, rightPercent - leftPercent) : 0,
      medianPercent: hasBand && p50 != null ? satScalePct(p50) : null,
    };
  });

  const populated = items.filter((item) => item.p25 != null && item.p75 != null);
  if (populated.length < 2) return null;

  const byP75 = populated.toSorted((a, b) => (b.p75 ?? 0) - (a.p75 ?? 0));
  const topP75 = byP75[0].p75!;
  const topSchools = byP75.filter((x) => x.p75 === topP75).map((x) => x.shortName);
  const byP25 = populated.toSorted((a, b) => (a.p25 ?? 0) - (b.p25 ?? 0));
  const lowP25 = byP25[0].p25!;
  const lowSchools = byP25.filter((x) => x.p25 === lowP25).map((x) => x.shortName);

  const takeaway =
    topP75 === byP75[byP75.length - 1].p75 && lowP25 === byP25[byP25.length - 1].p25
      ? `Middle-50% SAT bands match across all ${populated.length} reporting schools (${Math.round(lowP25)}–${Math.round(topP75)}).`
      : `Highest 75th percentile: ${joinNames(topSchools)} (${Math.round(topP75)}); lowest 25th percentile: ${joinNames(lowSchools)} (${Math.round(lowP25)}).`;

  return { takeaway, items };
}
