// PRD 049 Milestone 2: pure helpers behind the /browse Discovery UI. Everything
// here is deterministic and DOM-free so the presets, the "Why it surfaced"
// strip, the drawer, the briefing table and the analytics payloads can be unit
// tested without a browser. Nothing in this file touches the network.

import { netPriceControlFromIpeds, netPriceShort } from "@/lib/net-price-copy";
import { confidenceTier } from "./discovery-csv";
import { GROUP_LABEL } from "./discovery-prompt";
import { DEFAULT_FILTERS, DEFAULT_WEIGHTS, effectiveAdmitRate, rankSchools, windowNote } from "./discovery-ranker";
import type {
  AxisId,
  DiscoveryFilters,
  DiscoverySchool,
  DiscoveryWeights,
  GapStatus,
  GroupOutcome,
  Level,
  LocaleBucket,
  ConceptInfo,
  MissionBadge,
  NetPriceBracket,
  OverallOutcome,
  RankedSchool,
  SelectivityMode,
  SizeBucket,
  Subgroup,
} from "./discovery-types";
import { SUBGROUPS } from "./discovery-types";

// The cap, alias resolution and key shape live with the browser-local shortlist.
import { MAX_PINS, isSlugKey } from "./shortlist-storage";
export { MAX_PINS, canonicalSlugs, isSlugKey } from "./shortlist-storage";
export const SHOW_MORE_STEPS = [20, 50, 100] as const;
export const COHORT_LABEL = "2016–18 entering classes";

// ---------------------------------------------------------------------------
// Labels (plain English: no federal variable names on /browse)
// ---------------------------------------------------------------------------

export const GROUP_CHIP_LABEL: Record<Subgroup, string> = {
  black: "Black students",
  hispanic: "Hispanic / Latino students",
  pell: "Pell Grant recipients",
  intl: "International students",
  asian: "Asian students",
};

export const BRACKET_LABEL: Record<NetPriceBracket, string> = {
  "0_48k": "$0–48k",
  "48_75k": "$48–75k",
  "75_110k": "$75–110k",
  "110k_plus": "$110k+",
  avg: "Average",
};

export const LOCALE_LABEL: Record<LocaleBucket, string> = {
  city: "City",
  suburb: "Suburb",
  town: "Small city or town",
  rural: "Rural",
};

export const SIZE_LABEL: Record<SizeBucket, string> = {
  small: "Small (under 3,000)",
  mid: "Mid (3,000–15,000)",
  large: "Large (15,000+)",
};

export const MISSION_OPTIONS: { id: MissionBadge; label: string }[] = [
  { id: "hbcu", label: "HBCU" },
  { id: "hsi", label: "Hispanic-Serving (HSI)" },
  { id: "womens", label: "Women’s college" },
  { id: "religious", label: "Religiously affiliated" },
];

export const BADGE_LABEL: Record<MissionBadge, string> = {
  hbcu: "HBCU",
  pbi: "Predominantly Black Institution",
  hsi: "HSI",
  tribal: "Tribal college",
  religious: "Religiously affiliated",
  womens: "Women’s college",
};

/**
 * Badges a card shows. Religious affiliation is common and says little on its
 * own, so it appears only when the family filtered by it.
 */
export function cardBadges(badges: readonly MissionBadge[], missions: readonly MissionBadge[]): MissionBadge[] {
  return badges.filter((b) => b !== "religious" || missions.includes("religious"));
}

/** Data-supplied source labels ("CDS 2025-26") spelled out for families. */
export function sourceLabel(src: string): string {
  return src.replace(/^CDS\b/, "Common Data Set");
}

/** IPEDS OBEREG regions shown as plain names. 0 (service schools) and 9 (outlying areas) are left out. */
export const REGION_OPTIONS: { id: number; label: string }[] = [
  { id: 1, label: "New England" },
  { id: 2, label: "Mid-Atlantic" },
  { id: 3, label: "Great Lakes" },
  { id: 4, label: "Plains" },
  { id: 5, label: "Southeast" },
  { id: 6, label: "Southwest" },
  { id: 7, label: "Rocky Mountains" },
  { id: 8, label: "West Coast (Far West)" },
];

export const SELECTIVITY_OPTIONS: { id: SelectivityMode; label: string }[] = [
  { id: "balanced", label: "Balanced" },
  { id: "exclude_under_15", label: "15%+ admit rate only" },
  { id: "unconstrained", label: "Remove the selectivity limit" },
];

export const SELECTIVITY_PHRASE: Record<SelectivityMode, string> = {
  balanced: "Balanced",
  exclude_under_15: "15%+ admit rate only",
  unconstrained: "Remove the selectivity limit",
};

export const ADMIT_BAND_PRESETS: { id: "any" | "25_75" | "50_plus"; label: string; band: DiscoveryFilters["admitBand"] }[] = [
  { id: "any", label: "Any", band: null },
  { id: "25_75", label: "25–75%", band: { min: 25, max: 75 } },
  { id: "50_plus", label: "50%+", band: { min: 50, max: null } },
];

/** True when both custom admit inputs parse and the minimum is above the maximum. */
export function admitBandInverted(minText: string, maxText: string): boolean {
  const b = admitBandFromInputs(minText, maxText);
  return b !== null && b.min !== null && b.max !== null && b.min > b.max;
}

/**
 * Admit band from the two custom inputs. Clearing both sends `null`, never
 * `{ min: null, max: null }`, so a cleared band is plainly "no filter".
 */
export function admitBandFromInputs(minText: string, maxText: string): DiscoveryFilters["admitBand"] {
  const parse = (t: string): number | null => {
    const trimmed = t.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    if (!Number.isFinite(n)) return null;
    return Math.min(100, Math.max(0, n));
  };
  const min = parse(minText);
  const max = parse(maxText);
  if (min === null && max === null) return null;
  return { min, max };
}

// ---------------------------------------------------------------------------
// Starter presets (intent-based; never a race-plus-major combination)
// ---------------------------------------------------------------------------

export type PresetId =
  | "outcomes_for_me"
  | "affordable_nursing"
  | "cs_engineering"
  | "intl_support"
  | "grants_residential";

export interface StudioSettings {
  filters: DiscoveryFilters;
  weights: DiscoveryWeights;
  selectivity: SelectivityMode;
}

export interface StarterPreset {
  id: PresetId;
  label: string;
  blurb: string;
  /** Show the inline "pick the groups that describe you" prompt. */
  asksForGroups: boolean;
  settings: () => StudioSettings;
}

function base(): StudioSettings {
  return {
    filters: { ...DEFAULT_FILTERS, majors: [], missions: [], locales: [], sizes: [], controls: [], regions: [] },
    weights: { ...DEFAULT_WEIGHTS, groups: [] },
    selectivity: "balanced",
  };
}

export const STARTER_PRESETS: readonly StarterPreset[] = [
  {
    id: "outcomes_for_me",
    label: "Where do students like me thrive and graduate?",
    blurb: "Pick optional student groups in this tab. Starts ordered by overall graduation rate.",
    asksForGroups: true,
    settings: () => {
      const s = base();
      // Groups stay unselected: the family picks them. Until they do, overall
      // graduation orders the list so it is never an alphabetical wall.
      s.weights = { ...s.weights, outcomes: "high", community: "nice", overallGrad: "nice" };
      return s;
    },
  },
  {
    id: "affordable_nursing",
    label: "Where can I study nursing without heavy debt?",
    blurb: "Requires Nursing (BSN) degrees; assumes $0–48k income for net price (change anytime) and prioritizes graduation and lower debt.",
    asksForGroups: false,
    settings: () => {
      const s = base();
      s.filters = { ...s.filters, majors: ["nursing"] };
      s.weights = {
        ...s.weights,
        netPrice: "high",
        netPriceBracket: "0_48k",
        lowDebt: "nice",
        overallGrad: "high",
      };
      return s;
    },
  },
  {
    id: "cs_engineering",
    label: "Which CS and engineering schools lead to strong earnings?",
    blurb: "Requires CS or engineering degrees; prioritizes 10-year earnings, graduation, and overall average net price.",
    asksForGroups: false,
    settings: () => {
      const s = base();
      s.filters = {
        ...s.filters,
        majors: ["computer_science", "electrical_computer_engineering", "mechanical_engineering", "civil_engineering"],
      };
      s.weights = { ...s.weights, earnings: "high", netPrice: "nice", netPriceBracket: "avg", overallGrad: "high" };
      return s;
    },
  },
  {
    id: "intl_support",
    label: "Which colleges publish aid for international students?",
    blurb: "Requires published Common Data Set aid for international students; prioritizes their graduation rate and campus community.",
    asksForGroups: false,
    settings: () => {
      const s = base();
      s.filters = { ...s.filters, requireCdsIntlAid: true };
      s.weights = { ...s.weights, groups: ["intl"], outcomes: "high", community: "nice" };
      return s;
    },
  },
  {
    id: "grants_residential",
    label: "Where can I find generous grants on a residential campus?",
    blurb: "Requires small-city or town campuses (25–75% admit rate); prioritizes grants, housing, and $75–110k net price (change anytime).",
    asksForGroups: false,
    settings: () => {
      const s = base();
      s.filters = { ...s.filters, locales: ["town"], admitBand: { min: 25, max: 75 } };
      s.weights = {
        ...s.weights,
        instGrant: "high",
        residential: "high",
        netPrice: "high",
        netPriceBracket: "75_110k",
      };
      return s;
    },
  },
];

export function blankSettings(): StudioSettings {
  return base();
}

export function presetById(id: PresetId): StarterPreset {
  const p = STARTER_PRESETS.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset ${id}`);
  return p;
}

/** Number of priorities switched on (for the coarse analytics counter and the summary). */
export function activePriorityCount(w: DiscoveryWeights, f: DiscoveryFilters): number {
  const levels: Level[] = [
    w.groups.length ? w.outcomes : "off",
    w.groups.length ? w.community : "off",
    w.overallGrad,
    f.majors.length ? w.majorDepth : "off",
    w.residential,
    w.smallClasses,
    w.netPrice,
    w.instGrant,
    w.lowDebt,
    w.earnings,
  ];
  return levels.filter((l) => l !== "off").length;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

export function usd(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return `${v < 0 ? "-" : ""}$${Math.abs(Math.round(v)).toLocaleString("en-US")}`;
}

export function count(v: number | null | undefined): string | null {
  return v === null || v === undefined ? null : v.toLocaleString("en-US");
}

function pctText(v: number | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  return `${Math.round(v)}%`;
}

/** Percentile in tenths (0–1000) as "82nd percentile". */
export function percentileText(tenths: number | null): string {
  if (tenths === null) return "—";
  const p = Math.round(tenths / 10);
  const mod100 = p % 100;
  const ending: Record<number, string> = { 1: "st", 2: "nd", 3: "rd" };
  const suffix = mod100 >= 11 && mod100 <= 13 ? "th" : (ending[p % 10] ?? "th");
  return `${p}${suffix} percentile`;
}

/**
 * A cohort rate in plain words: "—" under 30 students, small-group wording for
 * 30–89, and the headcount beside every percentage.
 */
export function cohortRateText(o: OverallOutcome | null | undefined): string {
  if (!o) return "—";
  if (o.rate === null || o.n < 30) return "—";
  const base = `${Math.round(o.rate)}% of ${o.n.toLocaleString("en-US")} students`;
  return confidenceTier(o.n) === "small_group"
    ? `${base}; small group, a few students either way moves this several points`
    : base;
}

/** Context for the subgroup-vs-everyone-else gap. Shown only, never scored. */
export function gapText(o: GroupOutcome | null | undefined): string | null {
  if (!o || o.rate === null) return null;
  const status: GapStatus = o.gap_status;
  switch (status) {
    case "reportable":
      return o.gap === null ? null : `${o.gap > 0 ? "+" : ""}${o.gap} pts vs. everyone else in the class`;
    case "hbcu_pbi_mission":
      return "HBCU/PBI mission";
    case "extreme_majority":
      return "Most of the class; no comparison";
    default:
      return "Too few to compare";
  }
}

export function vintageText(o: OverallOutcome | null | undefined): string {
  const partial = o ? windowNote(o.years) : null;
  return partial ? `${COHORT_LABEL} (${partial})` : COHORT_LABEL;
}

/**
 * Why a cohort rate shows a dash, in words. `null` when there is a rate.
 * Suppression (no cohort, or under 30 students) is never confused with a
 * cohort of 30 or more whose rate the federal file leaves blank.
 */
export function outcomeGapReason(o: OverallOutcome | null | undefined): string | null {
  if (!o) return "No cohort in the federal data, or fewer than 30 students";
  if (o.rate !== null) return null;
  if (o.n < 30) return "Fewer than 30 students in the reporting period";
  return "Rate not available in the federal data";
}

/** Undergraduate share and headcount for a community group. */
export function communityText(s: DiscoverySchool, g: Subgroup): string {
  const head = s.enrollment[g];
  const share = g === "pell" ? s.enrollment.pell_pct : head !== null && s.ug ? (100 * head) / s.ug : null;
  if (head === null && share === null) return "—";
  if (head === null) return `${pctText(share)} of undergraduates`;
  if (share === null) return `${head.toLocaleString("en-US")} students`;
  return `${pctText(share)} of undergraduates (${head.toLocaleString("en-US")} students)`;
}

const RACE_GROUPS: readonly Subgroup[] = ["black", "hispanic", "asian"];

export function twoOrMoreNote(s: DiscoverySchool, groups: readonly Subgroup[]): string | null {
  if (!groups.some((g) => RACE_GROUPS.includes(g))) return null;
  const n = s.enrollment.two_or_more;
  if (n === null) return null;
  return `${n.toLocaleString("en-US")} students report two or more races; federal records count them separately.`;
}

// ---------------------------------------------------------------------------
// "Why it surfaced": one line per active axis, plus CDS stamps
// ---------------------------------------------------------------------------

export interface ReasonLine {
  key: string;
  label: string;
  value: string;
  /** Plain-English context: vintage, gap, small-group wording, caveats. */
  notes: string[];
}

export interface CdsStamp {
  key: "merit" | "small_classes" | "intl_aid";
  text: string;
}

/**
 * The "Why it surfaced" lines, in display order, without any school's values:
 * what the Table view uses for its extra columns. Derived from the settings
 * alone, so a column never depends on which school happens to be first.
 */
export function reasonColumns(
  weights: DiscoveryWeights,
  filters: DiscoveryFilters,
  concepts: readonly ConceptInfo[],
): { key: string; label: string }[] {
  const cols: { key: string; label: string }[] = [];
  const groups = SUBGROUPS.filter((g) => weights.groups.includes(g));
  if (weights.outcomes !== "off") for (const g of groups) cols.push({ key: `outcome_${g}`, label: `Graduation rate, ${GROUP_LABEL[g]} students` });
  if (weights.community !== "off") for (const g of groups) cols.push({ key: `community_${g}`, label: `${GROUP_LABEL[g]} students on campus` });
  if (weights.overallGrad !== "off") cols.push({ key: "overall_grad", label: "Overall 6-year graduation rate" });
  // A chosen major is itself a reason a school is on the list, so its degree
  // count shows whether or not Major depth is weighted.
  for (const id of filters.majors) {
    cols.push({ key: `major_${id}`, label: `${concepts.find((c) => c.id === id)?.label ?? id} bachelor’s degrees` });
  }
  if (weights.residential !== "off") cols.push({ key: "residential", label: "Residential campus" });
  if (weights.smallClasses !== "off") cols.push({ key: "faculty_access", label: "Smaller classes & faculty access" });
  if (weights.netPrice !== "off") {
    const b = weights.netPriceBracket;
    cols.push({ key: `net_price_${b}`, label: b === "avg" ? "Average net price" : `Average net price, family income ${BRACKET_LABEL[b]}` });
  }
  if (weights.instGrant !== "off") cols.push({ key: "inst_grant", label: "Grants from the college" });
  if (weights.lowDebt !== "off") cols.push({ key: "low_debt", label: "Median debt at graduation" });
  if (weights.earnings !== "off") cols.push({ key: "earnings", label: "Median earnings 10 years after starting" });
  return cols;
}

/** Keys the Table view already shows as fixed columns (overall graduation, net price for the chosen bracket). */
export function isFixedTableColumn(key: string): boolean {
  return key === "overall_grad" || key.startsWith("net_price_");
}

/** Extra Table columns: the reason columns minus any the table already has. */
export function tableReasonColumns(
  weights: DiscoveryWeights,
  filters: DiscoveryFilters,
  concepts: readonly ConceptInfo[],
): { key: string; label: string }[] {
  return reasonColumns(weights, filters, concepts).filter((c) => !isFixedTableColumn(c.key));
}

/** Short per-card note for a major with an entry caveat; the full caveat shows once above the results. */
export const MAJOR_ENTRY_NOTE = "Based on recent bachelor’s degrees awarded — confirm current first-year program entry.";

export function whySurfaced(
  s: DiscoverySchool,
  weights: DiscoveryWeights,
  filters: DiscoveryFilters,
  concepts: readonly ConceptInfo[],
): ReasonLine[] {
  const lines: ReasonLine[] = [];
  const groups = SUBGROUPS.filter((g) => weights.groups.includes(g));
  if (weights.outcomes !== "off") {
    for (const g of groups) {
      const o = s.grad[g];
      const notes = [vintageText(o)];
      const gap = gapText(o);
      if (gap) notes.push(gap);
      const why = outcomeGapReason(o);
      if (why) notes.push(why);
      lines.push({ key: `outcome_${g}`, label: `Graduation rate, ${GROUP_LABEL[g]} students`, value: cohortRateText(o), notes });
    }
  }
  if (weights.community !== "off") {
    for (const g of groups) {
      lines.push({ key: `community_${g}`, label: `${GROUP_LABEL[g]} students on campus`, value: communityText(s, g), notes: [] });
    }
  }
  if (weights.overallGrad !== "off") {
    const notes = [vintageText(s.grad.overall)];
    const why = outcomeGapReason(s.grad.overall);
    if (why) notes.push(why);
    lines.push({ key: "overall_grad", label: "Overall 6-year graduation rate", value: cohortRateText(s.grad.overall), notes });
  }
  if (filters.majors.length) {
    for (const id of filters.majors) {
      const concept = concepts.find((c) => c.id === id);
      const entry = Object.hasOwn(s.majors, id) ? s.majors[id] : null;
      lines.push({
        key: `major_${id}`,
        label: `${concept?.label ?? id} bachelor’s degrees`,
        value: entry ? `${entry[0].toLocaleString("en-US")} awarded in a year` : "—",
        notes: concept?.caveat ? [MAJOR_ENTRY_NOTE] : [],
      });
    }
  }
  if (weights.residential !== "off") {
    const notes = ["Share of undergraduates the college has campus beds for, from federal data"];
    if ((s.grad_share_pct ?? 0) > 35)
      notes.push(`${Math.round(s.grad_share_pct!)}% of campus is graduate students, so beds may include graduate housing`);
    if (s.campus.housing_diverges && s.campus.cds_housing_pct !== null)
      notes.push(`The school’s own Common Data Set reports ${Math.round(s.campus.cds_housing_pct)}% of undergraduates in college housing`);
    lines.push({
      key: "residential",
      label: "Residential campus",
      value: s.campus.residential_pct === null ? "—" : `Beds for ${Math.round(s.campus.residential_pct)}% of undergrads`,
      notes,
    });
  }
  if (weights.smallClasses !== "off") {
    lines.push({
      key: "faculty_access",
      label: "Smaller classes & faculty access",
      value: s.campus.student_faculty_ratio === null ? "—" : `${s.campus.student_faculty_ratio} students per faculty member`,
      notes: [],
    });
  }
  if (weights.netPrice !== "off") {
    const b = weights.netPriceBracket;
    const v = usd(s.cost.net_price[b]);
    lines.push({
      key: `net_price_${b}`,
      label: b === "avg" ? "Average net price" : `Average net price, family income ${BRACKET_LABEL[b]}`,
      value: v ? `${v} a year` : "—",
      notes: [
        `${netPriceShort(netPriceControlFromIpeds(s.control))} · College Scorecard`,
        ...((s.cost.net_price[b] ?? 0) < 0 ? ["Below zero: grants exceed the listed cost of attendance"] : []),
      ],
    });
  }
  if (weights.instGrant !== "off") {
    const p = s.cost.inst_grant_pct;
    const avg = usd(s.cost.inst_grant_avg);
    lines.push({
      key: "inst_grant",
      label: "Grants from the college",
      value: p === null ? "—" : `${Math.round(p)}% of first-years${avg ? `, averaging ${avg}` : ""}`,
      notes: [],
    });
  }
  if (weights.lowDebt !== "off") {
    lines.push({ key: "low_debt", label: "Median debt at graduation", value: usd(s.cost.median_debt) ?? "—", notes: [] });
  }
  if (weights.earnings !== "off") {
    lines.push({
      key: "earnings",
      label: "Median earnings 10 years after starting",
      value: usd(s.cost.earnings_10yr) ?? "—",
      notes: [],
    });
  }
  return lines;
}

export const MAJOR_CAVEAT = "Counts recent bachelor’s degrees awarded (reported in federal data), not guaranteed current first-year direct entry.";

/** A concept's caveat in plain words (no federal agency acronyms on /browse). */
export function plainCaveat(caveat: string): string {
  return caveat.replace(/\s*\(NCES\)/g, " in federal data").replace(/Bachelor's/g, "Bachelor’s");
}

/** The chosen majors that carry an entry caveat, for the one banner above the results. */
export function majorCaveats(majors: readonly string[], concepts: readonly ConceptInfo[]): { label: string; text: string }[] {
  return majors.flatMap((id) => {
    const c = concepts.find((x) => x.id === id);
    return c?.caveat ? [{ label: c.label, text: plainCaveat(c.caveat) }] : [];
  });
}

function stampYear(year: string | null | undefined): string {
  return year ? ` (Common Data Set ${year})` : " (Common Data Set)";
}

/** CDS detail stamps. A published $0 merit figure is said plainly, never hidden as missing. */
export function cdsStamps(s: DiscoverySchool): CdsStamp[] {
  const stamps: CdsStamp[] = [];
  const merit = s.cds.merit;
  if (merit && merit.pct !== null) {
    const yr = stampYear(merit.year);
    const share = merit.pct > 0 && merit.pct < 0.5 ? "<1%" : `${Math.round(merit.pct)}%`;
    stamps.push({
      key: "merit",
      text:
        merit.pct === 0
          ? `Reports no non-need merit aid${yr}`
          : `${share} got non-need merit aid${merit.avg ? `, avg ${usd(merit.avg)}` : ""}${yr}`,
    });
  }
  const small = s.cds.campus?.small_classes_pct;
  if (small !== null && small !== undefined) {
    stamps.push({ key: "small_classes", text: `${Math.round(small)}% of classes under 20 students${stampYear(s.cds.campus?.year)}` });
  }
  if (merit?.intl_aid_avg) {
    stamps.push({ key: "intl_aid", text: `International aid averages ${usd(merit.intl_aid_avg)}${stampYear(merit.year)}` });
  }
  return stamps;
}

// ---------------------------------------------------------------------------
// "How your list is ordered" drawer
// ---------------------------------------------------------------------------

export function axisLabel(axis: AxisId, concepts: readonly ConceptInfo[], majors: readonly string[]): string {
  if (axis === "overall_grad") return "Overall graduation rate";
  if (axis === "major_depth") {
    const names = majors.map((m) => concepts.find((c) => c.id === m)?.label ?? m);
    return `Major depth (${names.join(", ")})`;
  }
  if (axis === "residential") return "Residential campus";
  if (axis === "faculty_access") return "Smaller classes & faculty access";
  if (axis === "inst_grant") return "Grants from the college";
  if (axis === "low_debt") return "Lower graduate debt";
  if (axis === "earnings") return "10-year median earnings";
  if (axis.startsWith("net_price_")) {
    const b = axis.slice("net_price_".length) as NetPriceBracket;
    return b === "avg" ? "Lower net price (average)" : `Lower net price (${BRACKET_LABEL[b]})`;
  }
  if (axis.startsWith("outcome_")) return `Graduation rate, ${GROUP_LABEL[axis.slice(8) as Subgroup]} students`;
  if (axis.startsWith("community_")) return `Community, ${GROUP_LABEL[axis.slice(10) as Subgroup]} students`;
  return axis;
}

export interface DrawerRow {
  label: string;
  level: "Nice to have" | "Very important";
  percentile: string;
}

export interface DrawerContent {
  rows: DrawerRow[];
  overallGrad: string;
  facultyShare: { label: string; value: string }[];
  /** A sentence about medical-school faculty, or null when the school has no medical school. */
  medical: string | null;
}

/** How the faculty figures treat a medical school, in words; null when there is none. */
export function medicalFacultyNote(f: DiscoverySchool["faculty"]): string | null {
  if (!f || f.medical === "none") return null;
  if (f.medical === "separate_campus") return "The medical school reports separately, so its faculty are not included";
  return f.medical_share_pct === null
    ? "Includes medical school faculty"
    : `Includes medical school faculty (${Math.round(f.medical_share_pct)}% of the federal total)`;
}

export function drawerContent(r: RankedSchool, concepts: readonly ConceptInfo[], majors: readonly string[]): DrawerContent {
  const s = r.school;
  const f = s.faculty;
  const fac = (label: string, v: number | null | undefined) => ({ label, value: v === null || v === undefined ? "—" : `${Math.round(v)}%` });
  return {
    rows: r.breakdown.axes.map((a) => ({
      label: axisLabel(a.axis, concepts, majors),
      level: a.level === "high" ? "Very important" : "Nice to have",
      percentile: percentileText(a.pct),
    })),
    overallGrad: cohortRateText(s.grad.overall),
    facultyShare: f
      ? [
          fac("Black faculty", f.black_pct),
          fac("Hispanic / Latino faculty", f.hispanic_pct),
          fac("Asian faculty", f.asian_pct),
          fac("International faculty", f.intl_pct),
        ]
      : [],
    medical: medicalFacultyNote(f),
  };
}

// ---------------------------------------------------------------------------
// Results summary, table sort, admit buckets, share link
// ---------------------------------------------------------------------------

/**
 * The line above the results. `sort` names a custom Table sort when one is
 * active, so the line never claims priority or A–Z order the rows don't follow.
 */
export const ORDERING_NON_PREDICTION_NOTE = "Ordered by your priorities — not admission odds.";

/** Compact results count/order line for tight above-the-fold framing. */
export function compactResultsSummary(
  total: number,
  ordered: boolean,
  sort?: { key: TableSortKey; dir: "asc" | "desc"; bracket?: NetPriceBracket } | null,
): string {
  if (total === 0) return "0 colleges match";
  const noun = total === 1 ? "college" : "colleges";
  if (sort && !isDefaultSort(sort, ordered)) {
    return `${total.toLocaleString("en-US")} ${noun} · sorted by ${sortPhrase(sort.key, sort.dir, sort.bracket ?? "avg")}`;
  }
  if (ordered) return `${total.toLocaleString("en-US")} ${total === 1 ? "college matches" : "colleges match"}`;
  return `${total.toLocaleString("en-US")} ${noun} · in A–Z order`;
}

export function resultsSummary(
  total: number,
  shown: number,
  mode: SelectivityMode,
  ordered: boolean,
  sort?: { key: TableSortKey; dir: "asc" | "desc"; bracket?: NetPriceBracket } | null,
): string {
  const noun = total === 1 ? "college matches" : "colleges match";
  const n = Math.min(shown, total);
  const head = `${total.toLocaleString("en-US")} ${noun} your filters`;
  if (total === 0) return `${head}`;
  const showing = total <= n && total > 1 ? `showing all ${n.toLocaleString("en-US")}` : `showing ${n.toLocaleString("en-US")}`;
  if (sort && !isDefaultSort(sort, ordered)) return `${head}; ${showing} sorted by ${sortPhrase(sort.key, sort.dir, sort.bracket ?? "avg")}`;
  const order = ordered
    ? mode === "unconstrained"
      ? "preference order (no selectivity limit)"
      : mode === "exclude_under_15"
        ? "15%+ admit rate order"
        : `${SELECTIVITY_PHRASE[mode]} order`
    : "A–Z order";
  return `${head}; ${showing} in ${order}`;
}

const SORT_NOUN: Record<TableSortKey, string> = {
  rank: "priority order",
  name: "name",
  admit: "admit rate",
  ug: "undergraduate size",
  overall: "overall graduation rate",
  net_price: "net price",
  sat: "SAT 75th percentile",
  yield: "yield",
  retention: "retention",
};

export function sortPhrase(key: TableSortKey, dir: "asc" | "desc", bracket: NetPriceBracket = "avg"): string {
  if (key === "name") return dir === "asc" ? "name (A–Z)" : "name (Z–A)";
  if (key === "rank") return dir === "asc" ? "priority order" : "priority order (reversed)";
  const noun = key === "net_price" && bracket !== "avg" ? `net price for ${BRACKET_LABEL[bracket]} incomes` : SORT_NOUN[key];
  return `${noun} (${dir === "asc" ? "lowest first" : "highest first"})`;
}

/**
 * The Table view's own default: priority order when priorities are on, else
 * A–Z, both ascending. A reversed rank or Z–A name sort is a custom sort.
 */
export function isDefaultSort(sort: { key: TableSortKey; dir: "asc" | "desc" }, ordered: boolean): boolean {
  return sort.dir === "asc" && (ordered ? sort.key === "rank" : sort.key === "name");
}

export function defaultTableSort(ordered: boolean): { key: TableSortKey; dir: "asc" | "desc" } {
  return { key: ordered ? "rank" : "name", dir: "asc" };
}

/**
 * The rows a view shows: the whole ranked list sorted first (when a custom
 * Table sort is active), then cut to the first `shown`. Sorting after the cut
 * would only reorder the top 20.
 */
export function visibleRows(
  ranked: readonly RankedSchool[],
  shown: number,
  sort: { key: TableSortKey; dir: "asc" | "desc" } | null,
  bracket: NetPriceBracket = "avg",
): RankedSchool[] {
  const all = sort ? sortTableRows(ranked, sort.key, sort.dir, bracket) : ranked;
  return all.slice(0, shown);
}

/** Coarse bucket for outbound-click analytics. Never a school id. */
export type AdmitBucket = "<15%" | "15–50%" | "50%+" | "open_or_unknown";

export function admitBucket(s: DiscoverySchool): AdmitBucket {
  if (s.admit.open_admission) return "open_or_unknown";
  const rate = effectiveAdmitRate(s);
  if (rate === null) return "open_or_unknown";
  if (rate < 15) return "<15%";
  return rate < 50 ? "15–50%" : "50%+";
}

/**
 * The only /browse URL the studio ever writes: school slugs and nothing else
 * about the session. Keys for schools without a page ("unitid:" + id) are dropped.
 */
export function briefingPath(keys: readonly string[]): string {
  const clean = keys.filter((s) => /^[a-z0-9-]+$/.test(s) && isSlugKey(s));
  return clean.length ? `/browse?schools=${clean.join(",")}` : "/browse";
}

/** The shareable link: the origin plus briefingPath. */
export function buildShareUrl(origin: string, slugs: readonly string[]): string {
  return `${origin}${briefingPath(slugs)}`;
}

export type TableSortKey = "rank" | "name" | "admit" | "ug" | "overall" | "net_price" | "sat" | "yield" | "retention";

export function tableSortValue(r: RankedSchool, key: TableSortKey, bracket: NetPriceBracket = "avg"): number | string | null {
  const s = r.school;
  switch (key) {
    case "rank":
      return r.rank;
    case "name":
      return s.name;
    case "admit":
      return effectiveAdmitRate(s);
    case "ug":
      return s.ug;
    case "overall":
      return s.grad.overall?.rate ?? null;
    case "net_price":
      return s.cost.net_price[bracket];
    case "sat":
      return s.cds.admissions?.sat75 ?? null;
    case "yield":
      return s.cds.admissions?.yield_pct ?? null;
    case "retention":
      return s.cds.admissions?.retention_pct ?? null;
  }
}

/** Sort for the Table view. Empty values always go last, whichever way. */
export function sortTableRows(
  rows: readonly RankedSchool[],
  key: TableSortKey,
  dir: "asc" | "desc",
  bracket: NetPriceBracket = "avg",
): RankedSchool[] {
  const sign = dir === "asc" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const av = tableSortValue(a, key, bracket);
    const bv = tableSortValue(b, key, bracket);
    if (av === null && bv === null) return a.rank - b.rank;
    if (av === null) return 1;
    if (bv === null) return -1;
    const c = typeof av === "string" ? av.localeCompare(String(bv)) : av - (bv as number);
    return c === 0 ? a.rank - b.rank : sign * c;
  });
}

/**
 * Shortlist key: the school slug when it has a page, else "unitid:" + IPEDS id.
 * The colon can never appear in a slug, so the two namespaces cannot collide,
 * and only slug keys ever reach a URL.
 */
export function shortlistKey(s: Pick<DiscoverySchool, "slug" | "unitid">): string {
  return s.slug ?? `unitid:${s.unitid}`;
}

/** The note beside "Copy shareable link" when some schools can't be in it; null when all can. */
export function shareLinkNote(total: number, slugCount: number): string | null {
  const missing = total - slugCount;
  if (missing <= 0) return null;
  const who = missing === 1 ? "1 school on your list doesn’t" : `${missing} schools on your list don’t`;
  const rest = slugCount === 1 ? "the other 1" : `the other ${slugCount}`;
  const link = slugCount === 0 ? "so there is no shareable link yet" : `so the shareable link includes ${rest}`;
  // Schools without a page always come from the Discovery data, so the CSV and
  // the prompt (both built from that data) do carry them.
  return `${who} have a Quadfile page yet, ${link}; the CSV and the AI copy still include ${missing === 1 ? "it" : "them"}.`;
}

/** Pin toggle with the 25-school cap. */
export function togglePin(pins: readonly string[], key: string): { pins: string[]; action: "pin" | "unpin" | "full" } {
  if (pins.includes(key)) return { pins: pins.filter((p) => p !== key), action: "unpin" };
  if (pins.length >= MAX_PINS) return { pins: [...pins], action: "full" };
  return { pins: [...pins, key], action: "pin" };
}

export type MoveAction = "up" | "down" | "top";

/**
 * Reorder the shortlist from the briefing table. `visible` is the row order the
 * table shows (pins without a Discovery record have no row), so Move up swaps
 * with the row above on screen. Make #1 puts the school first in the whole
 * list, which is what the URL, the comparison anchor and the prompt follow.
 */
/**
 * What the briefing announces after a move. Only a school with a Quadfile
 * page (a slug key) can anchor the Common Data Set comparison, so moving a
 * school without one to #1 says only that it is #1 on the shortlist.
 */
export function moveAnnouncement(key: string, name: string, to: number, action: MoveAction): string {
  if (to === 0) {
    return isSlugKey(key)
      ? `Moved ${name} to #1. Side-by-side comparisons now anchor on ${name}.`
      : `Moved ${name} to #1 on your shortlist.`;
  }
  return `Moved ${name} ${action === "down" ? "down" : "up"} to #${to + 1}.`;
}

export function moveKey(pins: readonly string[], visible: readonly string[], key: string, action: MoveAction): string[] {
  const i = visible.indexOf(key);
  if (i < 0 || !pins.includes(key)) return [...pins];
  const without = pins.filter((k) => k !== key);
  if (action === "top") return pins[0] === key ? [...pins] : [key, ...without];
  const target = visible[action === "up" ? i - 1 : i + 1];
  if (target === undefined) return [...pins];
  const t = without.indexOf(target);
  if (t < 0) return [...pins];
  const at = action === "up" ? t : t + 1;
  return [...without.slice(0, at), key, ...without.slice(at)];
}

// ---------------------------------------------------------------------------
// Active recipe: every switched-on priority and filter as a removable pill
// ---------------------------------------------------------------------------

export interface RecipeItem {
  /** Stable id, used to restore focus after a removal. */
  id: string;
  label: string;
  kind: "priority" | "filter";
  /** The settings with this one item switched off. */
  remove: (s: StudioSettings) => StudioSettings;
}

const LEVEL_WORD: Record<Level, string> = { off: "Off", nice: "Nice to have", high: "Very important" };

/** The weights that are Off / Nice / High switches (not the groups list or the income range). */
export type LevelWeightKey = {
  [K in keyof DiscoveryWeights]: DiscoveryWeights[K] extends Level ? K : never;
}[keyof DiscoveryWeights];

/**
 * Weights that only mean something beside another choice: Major depth needs a
 * major, and the two group weights need a group. When an edit removes the last
 * major or the last group, switch the dependent weights off so no invisible
 * priority keeps ordering the list (or lingers as a pill). Only that
 * transition resets them: a starter goal may set group weights before any
 * group is picked, and those stay.
 */
export function dropOrphanWeights(prev: StudioSettings, next: StudioSettings): StudioSettings {
  let weights = next.weights;
  if (prev.filters.majors.length > 0 && next.filters.majors.length === 0 && weights.majorDepth !== "off") {
    weights = { ...weights, majorDepth: "off" };
  }
  if (prev.weights.groups.length > 0 && weights.groups.length === 0 && (weights.outcomes !== "off" || weights.community !== "off")) {
    weights = { ...weights, outcomes: "off", community: "off" };
  }
  return weights === next.weights ? next : { ...next, weights };
}

/**
 * The "Active recipe" strip above the results, in the order the wizard asks:
 * major and community, then cost and campus, then selectivity and extras.
 * Selectivity's default (Balanced) is not a pill: it is not something to remove.
 */
export function activeRecipe(settings: StudioSettings, concepts: readonly ConceptInfo[]): RecipeItem[] {
  const { filters: f, weights: w, selectivity } = settings;
  const out: RecipeItem[] = [];
  const weight = (id: LevelWeightKey, label: string) => {
    const v = w[id];
    if (v === "off") return;
    out.push({
      id: `w:${id}`,
      label: `${label}: ${LEVEL_WORD[v]}`,
      kind: "priority",
      remove: (s) => ({ ...s, weights: { ...s.weights, [id]: "off" } }),
    });
  };
  const list = <K extends "majors" | "missions" | "locales" | "sizes" | "controls" | "regions">(
    key: K,
    label: (v: DiscoveryFilters[K][number]) => string,
  ) => {
    for (const v of f[key] as DiscoveryFilters[K][number][]) {
      out.push({
        id: `f:${key}:${v}`,
        label: label(v),
        kind: "filter",
        remove: (s) => ({ ...s, filters: { ...s.filters, [key]: (s.filters[key] as unknown[]).filter((x) => x !== v) } }),
      });
    }
  };

  list("majors", (id) => concepts.find((c) => c.id === id)?.label ?? String(id));
  if (f.majors.length) weight("majorDepth", "Major depth");
  for (const g of w.groups) {
    out.push({
      id: `g:${g}`,
      label: GROUP_CHIP_LABEL[g],
      kind: "priority",
      remove: (s) => ({ ...s, weights: { ...s.weights, groups: s.weights.groups.filter((x) => x !== g) } }),
    });
  }
  if (w.groups.length) {
    weight("outcomes", "Graduation for these groups");
    weight("community", "Community size");
  }
  weight("overallGrad", "Overall graduation");
  weight("netPrice", `Lower net price (${BRACKET_LABEL[w.netPriceBracket]})`);
  weight("instGrant", "Grants from the college");
  weight("lowDebt", "Lower debt");
  weight("earnings", "10-yr earnings");
  weight("residential", "Residential campus");
  weight("smallClasses", "Smaller classes");
  list("locales", (v) => LOCALE_LABEL[v as LocaleBucket]);
  list("sizes", (v) => SIZE_LABEL[v as SizeBucket].replace(/ \(.*\)$/, ""));
  list("controls", (v) => (v === "public" ? "Public" : "Private nonprofit"));
  if (selectivity !== "balanced") {
    out.push({
      id: "selectivity",
      label: SELECTIVITY_PHRASE[selectivity],
      kind: "filter",
      remove: (s) => ({ ...s, selectivity: "balanced" }),
    });
  }
  if (f.admitBand) {
    const { min, max } = f.admitBand;
    const text = min !== null && max !== null ? `${min}–${max}%` : min !== null ? `${min}%+` : `up to ${max}%`;
    out.push({
      id: "admitBand",
      label: `Admit rate ${text}`,
      kind: "filter",
      remove: (s) => ({ ...s, filters: { ...s.filters, admitBand: null } }),
    });
  }
  list("regions", (v) => REGION_OPTIONS.find((r) => r.id === v)?.label ?? String(v));
  list("missions", (v) => BADGE_LABEL[v as MissionBadge]);
  const toggle = (key: "requireCdsMerit" | "requireCdsIntlAid" | "requireSmallClasses", label: string) => {
    if (!f[key]) return;
    out.push({ id: `f:${key}`, label, kind: "filter", remove: (s) => ({ ...s, filters: { ...s.filters, [key]: false } }) });
  };
  toggle("requireCdsMerit", "Merit aid published");
  toggle("requireCdsIntlAid", "International aid published");
  toggle("requireSmallClasses", "Classes under 20");
  return out.toSorted((a, b) => (a.kind === b.kind ? 0 : a.kind === "filter" ? -1 : 1));
}

export interface EvidenceRoleTag {
  text: string;
  kind: "requirement" | "priority";
}

/**
 * Links each card evidence row explicitly back to what the family set:
 * "Must have" for required majors (or combines depth weight if active),
 * "Very important", or "Nice to have".
 */
export function evidenceRoleTag(reasonKey: string, weights: DiscoveryWeights): EvidenceRoleTag {
  if (reasonKey.startsWith("major_")) {
    return weights.majorDepth !== "off"
      ? { text: `${LEVEL_WORD[weights.majorDepth]} · Must have`, kind: "priority" }
      : { text: "Must have", kind: "requirement" };
  }
  const levelFor = (): Level => {
    if (reasonKey.startsWith("outcome_")) return weights.outcomes;
    if (reasonKey.startsWith("community_")) return weights.community;
    if (reasonKey === "overall_grad") return weights.overallGrad;
    if (reasonKey === "residential") return weights.residential;
    if (reasonKey === "faculty_access") return weights.smallClasses;
    if (reasonKey.startsWith("net_price_")) return weights.netPrice;
    if (reasonKey === "inst_grant") return weights.instGrant;
    if (reasonKey === "low_debt") return weights.lowDebt;
    if (reasonKey === "earnings") return weights.earnings;
    return "nice";
  };
  const lvl = levelFor();
  return {
    text: lvl === "high" ? "Very important" : lvl === "nice" ? "Nice to have" : "Preference",
    kind: "priority",
  };
}

export interface RecoveryOption {
  id: string;
  label: string;
  matchCount: number;
  nextSettings: StudioSettings;
}

/**
 * When no college satisfies all requirements simultaneously, compute which
 * single requirement removals restore qualifying matches so families can
 * adjust cleanly without losing their preferences.
 */
export function computeRecoverySuggestions(
  universe: readonly DiscoverySchool[] | null,
  settings: StudioSettings,
  concepts: readonly ConceptInfo[],
): RecoveryOption[] {
  if (!universe) return [];
  const items = activeRecipe(settings, concepts).filter((item) => item.kind === "filter");
  const out: RecoveryOption[] = [];
  for (const item of items) {
    const candidate = item.remove(settings);
    const matchCount = rankSchools(universe, candidate.filters, candidate.weights, candidate.selectivity).length;
    if (matchCount > 0) {
      out.push({ id: item.id, label: item.label, matchCount, nextSettings: candidate });
    }
  }
  return out.toSorted((a, b) => b.matchCount - a.matchCount).slice(0, 4);
}

export function sortedConcepts<C extends ConceptInfo>(concepts: readonly C[]): C[] {
  return concepts.toSorted((a, b) => a.label.localeCompare(b.label));
}

export function filterConcepts<C extends ConceptInfo>(concepts: readonly C[], query: string): C[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortedConcepts(concepts);
  return sortedConcepts(concepts).filter((c) => c.label.toLowerCase().includes(q) || c.id.replace(/_/g, " ").includes(q));
}
