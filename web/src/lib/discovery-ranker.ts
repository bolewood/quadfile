// PRD 049: browser-side ordering for /browse Discovery. Pure and
// deterministic; mirrors tools/discovery_v2/ranker.py rule for rule, and
// discovery-ranker.test.ts checks both against the same golden fixture.
//
// - Hard filters only include or exclude; percentiles are fixed at build time.
// - Score = sum(weight × percentile tenths) / sum(weight) over the active axes
//   the school has data for (off 0, nice 1, high 2). Integers only; scores are
//   compared by cross-multiplication, so Python and JS agree exactly.
// - Community groups share one slot: with k groups selected, each group's
//   outcome and presence axes keep their level weight and every other axis is
//   multiplied by k (the same as 1/k per group), so two groups never outweigh
//   cost, major or campus 2:1.
// - A school missing any axis set to High (with several groups, any selected
//   group's High axis), or holding data for under half of the active weight,
//   is flagged missingKeyData and sorted after every complete school.
// - Ties: overall graduation rate (desc, missing last), then unitid (asc).
//   With no active priority the order is by name, then unitid.
// - Selectivity: "balanced" keeps at most 5 schools under 15.0% admit in the
//   top 20 among complete schools (the rest move below position 20, in order,
//   still ahead of every missingKeyData school); with no active priority the
//   list stays A-Z and no cap applies. "exclude_under_15"
//   drops schools with a published rate under 15.0% (no rate: kept);
//   "unconstrained" does neither.

import type {
  AxisContribution,
  AxisId,
  DiscoveryFilters,
  DiscoverySchool,
  DiscoveryWeights,
  Level,
  LocaleBucket,
  OrderingBreakdown,
  RankedSchool,
  SelectivityMode,
  SizeBucket,
} from "./discovery-types";
import { SUBGROUPS } from "./discovery-types";

export const TOP_N = 20;
export const BALANCED_MAX_SELECTIVE = 5;
export const SELECTIVE_CUTOFF_PCT = 15.0;
export const SMALL_CLASSES_MIN_PCT = 50;

const LEVEL_WEIGHT: Record<Level, number> = { off: 0, nice: 1, high: 2 };

const LOCALE_BUCKETS: Record<LocaleBucket, readonly number[]> = {
  city: [11, 12],
  suburb: [21, 22, 23],
  town: [13, 31, 32, 33],
  rural: [41, 42, 43],
};

export const DEFAULT_FILTERS: DiscoveryFilters = {
  majors: [],
  missions: [],
  locales: [],
  sizes: [],
  controls: [],
  regions: [],
  admitBand: null,
  requireCdsMerit: false,
  requireCdsIntlAid: false,
  requireSmallClasses: false,
};

export const DEFAULT_WEIGHTS: DiscoveryWeights = {
  groups: [],
  outcomes: "off",
  community: "off",
  overallGrad: "off",
  majorDepth: "off",
  residential: "off",
  smallClasses: "off",
  netPrice: "off",
  netPriceBracket: "avg",
  instGrant: "off",
  lowDebt: "off",
  earnings: "off",
};

export function localeBucket(code: number | null): LocaleBucket | null {
  if (code === null) return null;
  for (const [bucket, codes] of Object.entries(LOCALE_BUCKETS) as [LocaleBucket, readonly number[]][]) {
    if (codes.includes(code)) return bucket;
  }
  return null;
}

export function sizeBucket(ug: number | null): SizeBucket | null {
  if (ug === null) return null;
  if (ug < 3000) return "small";
  return ug < 15000 ? "mid" : "large";
}

/** Published admit rate; open-admission schools count as 100%. */
export function effectiveAdmitRate(school: DiscoverySchool): number | null {
  if (school.admit.septemberOnly) return null;
  if (school.admit.rate_pct !== null) return school.admit.rate_pct;
  return school.admit.open_admission ? 100 : null;
}

/** Under 15.0%, compared on the same 1-decimal value the card shows. */
export function isSelective(school: DiscoverySchool): boolean {
  const rate = effectiveAdmitRate(school);
  return rate !== null && rate < SELECTIVE_CUTOFF_PCT;
}

export function passesFilters(school: DiscoverySchool, f: DiscoveryFilters): boolean {
  if (f.majors.length && !f.majors.some((m) => Object.hasOwn(school.majors, m))) return false;
  if (f.missions.length && !f.missions.some((b) => school.badges.includes(b))) return false;
  if (f.locales.length) {
    const bucket = localeBucket(school.locale);
    if (bucket === null || !f.locales.includes(bucket)) return false;
  }
  if (f.sizes.length) {
    const bucket = sizeBucket(school.ug);
    if (bucket === null || !f.sizes.includes(bucket)) return false;
  }
  if (f.controls.length && !f.controls.includes(school.control === 1 ? "public" : "private")) return false;
  if (f.regions.length && (school.region === null || !f.regions.includes(school.region))) return false;
  // A cleared band ({ min: null, max: null }) is no filter at all.
  if (f.admitBand && (f.admitBand.min !== null || f.admitBand.max !== null)) {
    const rate = effectiveAdmitRate(school);
    if (rate === null) return false;
    if (f.admitBand.min !== null && rate < f.admitBand.min) return false;
    if (f.admitBand.max !== null && rate > f.admitBand.max) return false;
  }
  const merit = school.cds.merit;
  if (f.requireCdsMerit && !((merit?.pct ?? 0) > 0 && (merit?.avg ?? 0) > 0)) return false;
  if (f.requireCdsIntlAid && (merit?.intl_aid_avg ?? null) === null) return false;
  if (f.requireSmallClasses) {
    const small = school.cds.campus?.small_classes_pct ?? null;
    if (small === null || small < SMALL_CLASSES_MIN_PCT) return false;
  }
  return true;
}

export type ActiveAxis = [axis: AxisId, level: Level, weight: number];

/** Axes switched on, in canonical order, with their levels and integer weights. */
export function activeAxes(weights: DiscoveryWeights, filters: DiscoveryFilters): ActiveAxis[] {
  const chosen = SUBGROUPS.filter((g) => weights.groups.includes(g));
  const k = Math.max(1, chosen.length);
  const axes: [AxisId, Level, number][] = [];
  for (const g of chosen) {
    axes.push([`outcome_${g}`, weights.outcomes, 1]);
    axes.push([`community_${g}`, weights.community, 1]);
  }
  axes.push(["overall_grad", weights.overallGrad, k]);
  if (filters.majors.length) axes.push(["major_depth", weights.majorDepth, k]);
  axes.push(["residential", weights.residential, k]);
  axes.push(["faculty_access", weights.smallClasses, k]);
  axes.push([`net_price_${weights.netPriceBracket}`, weights.netPrice, k]);
  axes.push(["inst_grant", weights.instGrant, k]);
  axes.push(["low_debt", weights.lowDebt, k]);
  axes.push(["earnings", weights.earnings, k]);
  return axes
    .filter(([, level]) => LEVEL_WEIGHT[level] > 0)
    .map(([axis, level, m]) => [axis, level, LEVEL_WEIGHT[level] * m]);
}

function axisPercentile(school: DiscoverySchool, axis: AxisId, filters: DiscoveryFilters): number | null {
  if (axis === "major_depth") {
    // Best depth among the chosen concepts.
    let best: number | null = null;
    for (const m of filters.majors) {
      const depth = Object.hasOwn(school.majors, m) ? (school.majors[m][2] ?? null) : null;
      if (depth !== null && (best === null || depth > best)) best = depth;
    }
    return best;
  }
  // An omitted key is missing data, never undefined (which would turn the score into NaN).
  return school.pct[axis] ?? null;
}

interface Scored {
  school: DiscoverySchool;
  breakdown: OrderingBreakdown;
  missingKeyData: boolean;
}

function scoreSchool(school: DiscoverySchool, axes: ActiveAxis[], filters: DiscoveryFilters): Scored {
  const parts: AxisContribution[] = [];
  let numerator = 0;
  let presentWeight = 0;
  let activeWeight = 0;
  let missingHigh = false;
  for (const [axis, level, weight] of axes) {
    const pct = axisPercentile(school, axis, filters);
    parts.push({ axis, level, weight, pct });
    activeWeight += weight;
    if (pct !== null) {
      numerator += weight * pct;
      presentWeight += weight;
    } else if (level === "high") {
      missingHigh = true;
    }
  }
  return {
    school,
    breakdown: { axes: parts, activeWeight, presentWeight, numerator },
    missingKeyData: activeWeight > 0 && (missingHigh || 2 * presentWeight < activeWeight),
  };
}

function compareScored(a: Scored, b: Scored): number {
  if (a.missingKeyData !== b.missingKeyData) return a.missingKeyData ? 1 : -1;
  const pa = a.breakdown.presentWeight;
  const pb = b.breakdown.presentWeight;
  if (pa > 0 !== pb > 0) return pa > 0 ? -1 : 1;
  if (pa > 0) {
    const lhs = a.breakdown.numerator * pb;
    const rhs = b.breakdown.numerator * pa;
    if (lhs !== rhs) return lhs > rhs ? -1 : 1;
  }
  const ga = a.school.grad.overall?.rate ?? null;
  const gb = b.school.grad.overall?.rate ?? null;
  if (ga !== gb) {
    if (ga === null) return 1;
    if (gb === null) return -1;
    return ga > gb ? -1 : 1;
  }
  return a.school.unitid - b.school.unitid;
}

function compareByName(a: Scored, b: Scored): number {
  if (a.school.name !== b.school.name) return a.school.name < b.school.name ? -1 : 1;
  return a.school.unitid - b.school.unitid;
}

/**
 * Cap selective schools in the top 20 among complete rows only. Rows flagged
 * missingKeyData never move ahead of a complete row, even one pushed below
 * position 20 by the cap.
 */
export function applyBalancedCap<T extends { school: DiscoverySchool; missingKeyData: boolean }>(ordered: T[]): T[] {
  const complete = ordered.filter((r) => !r.missingKeyData);
  const incomplete = ordered.filter((r) => r.missingKeyData);
  const top: T[] = [];
  const rest: T[] = [];
  let selective = 0;
  for (const row of complete) {
    if (top.length < TOP_N) {
      if (isSelective(row.school)) {
        if (selective >= BALANCED_MAX_SELECTIVE) {
          rest.push(row);
          continue;
        }
        selective += 1;
      }
      top.push(row);
    } else {
      rest.push(row);
    }
  }
  return [...top, ...rest, ...incomplete];
}

export function rankSchools(
  schools: readonly DiscoverySchool[],
  filters: DiscoveryFilters,
  weights: DiscoveryWeights,
  mode: SelectivityMode,
): RankedSchool[] {
  const axes = activeAxes(weights, filters);
  let rows = schools
    .filter((s) => passesFilters(s, filters) && !(mode === "exclude_under_15" && isSelective(s)))
    .map((s) => scoreSchool(s, axes, filters));
  rows.sort(axes.length ? compareScored : compareByName);
  if (mode === "balanced" && axes.length) rows = applyBalancedCap(rows);
  return rows.map((r, i) => ({
    school: r.school,
    rank: i + 1,
    missingKeyData: r.missingKeyData,
    breakdown: r.breakdown,
  }));
}

// ---------------------------------------------------------------------------
// Card summary (no score) and quick-add search
// ---------------------------------------------------------------------------

/** Admit rate as the card shows it: one decimal below 20%, whole number above. */
export function formatAdmitRate(school: DiscoverySchool): string | null {
  const rate = school.admit.rate_pct;
  if (rate === null) return school.admit.open_admission ? "Open admission" : null;
  return rate < 20 ? `${rate.toFixed(1)}%` : `${Math.round(rate)}%`;
}

/** Partial cohort window label: null for all 3 entering classes, else "2 of 3 yrs". */
export function windowNote(years: number | null | undefined): string | null {
  return years === null || years === undefined || years >= 3 ? null : `${years} of 3 yrs`;
}

export interface CardSummary {
  rank: number;
  unitid: number;
  slug: string | null;
  name: string;
  city: string;
  state: string;
  control: "Public" | "Private nonprofit";
  admitRate: string | null;
  admitSource: string | null;
  badges: DiscoverySchool["badges"];
  missingKeyData: boolean;
}

/** Everything a Discovery card needs. Deliberately carries no score. */
export function cardSummary(r: RankedSchool): CardSummary {
  const s = r.school;
  return {
    rank: r.rank,
    unitid: s.unitid,
    slug: s.slug,
    name: s.name,
    city: s.city,
    state: s.state,
    control: s.control === 1 ? "Public" : "Private nonprofit",
    admitRate: formatAdmitRate(s),
    admitSource: s.admit.source,
    badges: s.badges,
    missingKeyData: r.missingKeyData,
  };
}

function normalize(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * Letters and digits only, as the search_institutions RPC compares slugs and
 * aliases: "W&M" and "w-m" both become "wm", "Ole Miss" becomes "olemiss".
 */
function compactForm(text: string): string {
  // Reuse normalize() (accents stripped, lower case); drop "&" first so it
  // does not become "and", then remove the spaces.
  return normalize(text.replace(/&/g, " ")).replace(/ /g, "");
}

/**
 * Quick-add search over the loaded catalog: name, slug, city, state,
 * nicknames and acronyms. Runs entirely in memory (no request, no
 * analytics). Ranked: exact name, slug or alias, then name, slug or alias
 * prefix, then every query token found. Ties go to the core universe before
 * extended (so "bc" is Boston College, not Broward), then bachelor's degrees
 * awarded, as suggestSchools does, then undergraduates. Bachelor's degrees
 * track the search_institutions RPC's Scorecard enrollment better than the
 * IPEDS headcount, which counts non-degree students ("wsu" is Washington
 * State, not Weber State).
 */
export function searchCatalog(schools: readonly DiscoverySchool[], query: string, limit = 10): DiscoverySchool[] {
  const q = normalize(query);
  const qc = compactForm(query);
  if (!q || !qc) return [];
  const tokens = q.split(" ");
  const hits: { school: DiscoverySchool; tier: number }[] = [];
  for (const s of schools) {
    const name = normalize(s.name);
    const aliases = s.aliases.map(normalize);
    const ids = [...(s.slug ? [compactForm(s.slug)] : []), ...s.aliases.map(compactForm)];
    let tier: number;
    if (name === q || aliases.includes(q) || ids.includes(qc)) tier = 0;
    else if (name.startsWith(q) || ids.some((id) => id.startsWith(qc))) tier = 1;
    else {
      const haystack = ` ${name} ${normalize(s.city)} ${s.state.toLowerCase()} ${aliases.join(" ")} `;
      if (!tokens.every((t) => haystack.includes(` ${t}`))) continue;
      tier = 2;
    }
    hits.push({ school: s, tier });
  }
  hits.sort(
    (a, b) =>
      a.tier - b.tier ||
      Number(a.school.universe === "extended") - Number(b.school.universe === "extended") ||
      (b.school.bachelors ?? 0) - (a.school.bachelors ?? 0) ||
      b.school.ug - a.school.ug ||
      a.school.unitid - b.school.unitid,
  );
  return hits.slice(0, limit).map((h) => h.school);
}
