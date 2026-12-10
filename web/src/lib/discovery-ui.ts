// PRD 049 Milestone 2: pure helpers behind the /browse Discovery UI. Everything
// here is deterministic and DOM-free so the presets, the "Why it surfaced"
// strip, the drawer, the briefing table and the analytics payloads can be unit
// tested without a browser. Nothing in this file touches the network.

import { confidenceTier, medicalShareLabel } from "./discovery-csv";
import { GROUP_LABEL } from "./discovery-prompt";
import { DEFAULT_FILTERS, DEFAULT_WEIGHTS, effectiveAdmitRate, windowNote } from "./discovery-ranker";
import type {
  AxisId,
  DiscoveryFilters,
  DiscoverySchool,
  DiscoveryWeights,
  GapStatus,
  GroupOutcome,
  Level,
  LocaleBucket,
  MajorConcept,
  MissionBadge,
  NetPriceBracket,
  OverallOutcome,
  RankedSchool,
  SelectivityMode,
  SizeBucket,
  Subgroup,
} from "./discovery-types";
import { SUBGROUPS } from "./discovery-types";

export const MAX_PINS = 25;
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
  town: "Small city or town (Census)",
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
  pbi: "PBI",
  hsi: "HSI",
  tribal: "Tribal college",
  religious: "Religious affiliation",
  womens: "Women’s college",
};

/** IPEDS OBEREG regions shown as plain names. 0 (service schools) and 9 (outlying areas) are left out. */
export const REGION_OPTIONS: { id: number; label: string }[] = [
  { id: 1, label: "New England" },
  { id: 2, label: "Mid East" },
  { id: 3, label: "Great Lakes" },
  { id: 4, label: "Plains" },
  { id: 5, label: "Southeast" },
  { id: 6, label: "Southwest" },
  { id: 7, label: "Rocky Mountains" },
  { id: 8, label: "Far West" },
];

export const SELECTIVITY_OPTIONS: { id: SelectivityMode; label: string }[] = [
  { id: "balanced", label: "Balanced" },
  { id: "exclude_under_15", label: "Exclude under 15% admit" },
  { id: "unconstrained", label: "Unconstrained" },
];

export const SELECTIVITY_PHRASE: Record<SelectivityMode, string> = {
  balanced: "Balanced",
  exclude_under_15: "Exclude under 15% admit",
  unconstrained: "Unconstrained",
};

export const ADMIT_BAND_PRESETS: { id: "any" | "25_75" | "50_plus"; label: string; band: DiscoveryFilters["admitBand"] }[] = [
  { id: "any", label: "Any", band: null },
  { id: "25_75", label: "25–75%", band: { min: 25, max: 75 } },
  { id: "50_plus", label: "50%+", band: { min: 50, max: null } },
];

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
    label: "Strong outcomes for students like me",
    blurb: "Pick the groups that describe you; graduation rates lead.",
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
    label: "An affordable nursing degree",
    blurb: "Nursing programs, low net price for families under $48k, low debt.",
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
    label: "High-earning CS & engineering",
    blurb: "Computer science, strong earnings and graduation, average net price.",
    asksForGroups: false,
    settings: () => {
      const s = base();
      s.filters = { ...s.filters, majors: ["computer_science"] };
      s.weights = { ...s.weights, earnings: "high", netPrice: "nice", netPriceBracket: "avg", overallGrad: "high" };
      return s;
    },
  },
  {
    id: "intl_support",
    label: "Aid & support for international students",
    blurb: "International graduation rates, community, and published aid.",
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
    label: "Generous grants & small-city residential campuses",
    blurb: "Institutional grants, housing for most students, 25–75% admit.",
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

/** Undergraduate share and headcount for a community group. */
export function communityText(s: DiscoverySchool, g: Subgroup): string {
  const head = s.enrollment[g];
  const share = g === "pell" ? s.enrollment.pell_pct : head !== null && s.ug ? (100 * head) / s.ug : null;
  if (head === null && share === null) return "—";
  if (head === null) return `${pctText(share)} of undergraduates`;
  return `${pctText(share) ?? "—"} of undergraduates (${head.toLocaleString("en-US")} students)`;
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

export function whySurfaced(
  s: DiscoverySchool,
  weights: DiscoveryWeights,
  filters: DiscoveryFilters,
  concepts: readonly MajorConcept[],
): ReasonLine[] {
  const lines: ReasonLine[] = [];
  const groups = SUBGROUPS.filter((g) => weights.groups.includes(g));
  if (weights.outcomes !== "off") {
    for (const g of groups) {
      const o = s.grad[g];
      const notes = [vintageText(o)];
      const gap = gapText(o);
      if (gap) notes.push(gap);
      if (o && (o.rate === null || o.n < 30)) notes.push("Fewer than 30 students in the window");
      lines.push({ key: `outcome_${g}`, label: `Graduation rate, ${GROUP_LABEL[g]} students`, value: cohortRateText(o), notes });
    }
  }
  if (weights.community !== "off") {
    for (const g of groups) {
      lines.push({ key: `community_${g}`, label: `${GROUP_LABEL[g]} students on campus`, value: communityText(s, g), notes: [] });
    }
  }
  if (groups.length && (weights.outcomes !== "off" || weights.community !== "off")) {
    const note = twoOrMoreNote(s, groups);
    if (note) lines.push({ key: "two_or_more", label: "Two or more races", value: count(s.enrollment.two_or_more) ?? "—", notes: [note] });
  }
  if (weights.overallGrad !== "off") {
    lines.push({
      key: "overall_grad",
      label: "Overall 6-year graduation rate",
      value: cohortRateText(s.grad.overall),
      notes: [vintageText(s.grad.overall)],
    });
  }
  // A chosen major is itself a reason a school is on the list, so its degree
  // count and caveat show whether or not Major depth is weighted.
  if (filters.majors.length) {
    for (const id of filters.majors) {
      const concept = concepts.find((c) => c.id === id);
      const entry = Object.hasOwn(s.majors, id) ? s.majors[id] : null;
      lines.push({
        key: `major_${id}`,
        label: `${concept?.label ?? id} bachelor’s degrees`,
        value: entry ? `${entry[0].toLocaleString("en-US")} awarded in a year` : "—",
        notes: [MAJOR_CAVEAT],
      });
    }
  }
  if (weights.residential !== "off") {
    const notes = ["Housing capacity relative to undergrads, federal"];
    if ((s.grad_share_pct ?? 0) > 35) notes.push(`Graduate students are ${Math.round(s.grad_share_pct!)}% of enrollment and may share this housing`);
    if (s.campus.housing_diverges && s.campus.cds_housing_pct !== null)
      notes.push(`The school’s own CDS reports ${Math.round(s.campus.cds_housing_pct)}% of undergrads in college housing`);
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
      label: b === "avg" ? "Average net price" : `Net price, family income ${BRACKET_LABEL[b]}`,
      value: v ? `${v} a year` : "—",
      notes: (s.cost.net_price[b] ?? 0) < 0 ? ["Below zero: grants exceed the listed cost of attendance"] : [],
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

export const MAJOR_CAVEAT =
  "Bachelor’s degrees awarded (NCES); confirm first-year direct entry (some fields such as nursing include accelerated second-degree tracks).";

/** CDS detail stamps. A published $0 merit figure is said plainly, never hidden as missing. */
export function cdsStamps(s: DiscoverySchool): CdsStamp[] {
  const stamps: CdsStamp[] = [];
  const merit = s.cds.merit;
  if (merit && merit.pct !== null) {
    const yr = merit.year ? ` (CDS ${merit.year})` : " (CDS)";
    stamps.push({
      key: "merit",
      text:
        merit.pct === 0
          ? `Reports no non-need merit aid${yr}`
          : `${Math.round(merit.pct)}% got non-need merit aid${merit.avg ? `, avg ${usd(merit.avg)}` : ""}${yr}`,
    });
  }
  const small = s.cds.campus?.small_classes_pct;
  if (small !== null && small !== undefined) {
    stamps.push({ key: "small_classes", text: `${Math.round(small)}% of classes under 20 students (CDS)` });
  }
  if (merit?.intl_aid_avg) {
    stamps.push({ key: "intl_aid", text: `International aid averages ${usd(merit.intl_aid_avg)} (CDS)` });
  }
  return stamps;
}

// ---------------------------------------------------------------------------
// "How your list is ordered" drawer
// ---------------------------------------------------------------------------

export function axisLabel(axis: AxisId, concepts: readonly MajorConcept[], majors: readonly string[]): string {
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
  level: "Nice" | "High";
  percentile: string;
}

export interface DrawerContent {
  rows: DrawerRow[];
  overallGrad: string;
  facultyShare: { label: string; value: string }[];
  medical: string;
}

export function drawerContent(r: RankedSchool, concepts: readonly MajorConcept[], majors: readonly string[]): DrawerContent {
  const s = r.school;
  const f = s.faculty;
  const fac = (label: string, v: number | null | undefined) => ({ label, value: v === null || v === undefined ? "—" : `${Math.round(v)}%` });
  return {
    rows: r.breakdown.axes.map((a) => ({
      label: axisLabel(a.axis, concepts, majors),
      level: a.level === "high" ? "High" : "Nice",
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
    medical: medicalShareLabel(s) || "—",
  };
}

// ---------------------------------------------------------------------------
// Results summary, table sort, admit buckets, share link
// ---------------------------------------------------------------------------

export function resultsSummary(total: number, shown: number, mode: SelectivityMode, ordered: boolean): string {
  const noun = total === 1 ? "college matches" : "colleges match";
  const order = ordered ? `${SELECTIVITY_PHRASE[mode]} order` : "A–Z order";
  return `${total.toLocaleString("en-US")} ${noun} your filters; showing ${total === 0 ? 0 : `top ${Math.min(shown, total)}`} in ${order}`;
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
 * about the session. Keys for schools without a page ("u" + id) are dropped.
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

export function tableSortValue(r: RankedSchool, key: TableSortKey): number | string | null {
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
      return s.cost.net_price.avg;
    case "sat":
      return s.cds.admissions?.sat75 ?? null;
    case "yield":
      return s.cds.admissions?.yield_pct ?? null;
    case "retention":
      return s.cds.admissions?.retention_pct ?? null;
  }
}

/** Sort for the Table view. Empty values always go last, whichever way. */
export function sortTableRows(rows: readonly RankedSchool[], key: TableSortKey, dir: "asc" | "desc"): RankedSchool[] {
  const sign = dir === "asc" ? 1 : -1;
  return rows.toSorted((a, b) => {
    const av = tableSortValue(a, key);
    const bv = tableSortValue(b, key);
    if (av === null && bv === null) return a.rank - b.rank;
    if (av === null) return 1;
    if (bv === null) return -1;
    const c = typeof av === "string" ? av.localeCompare(String(bv)) : av - (bv as number);
    return c === 0 ? a.rank - b.rank : sign * c;
  });
}

/** Pin toggle with the 25-school cap. Returns the same array when nothing changes. */
/**
 * Shortlist key: the school slug when it has a page, else "u" + IPEDS id. Only
 * slug keys ever reach a URL.
 */
export function shortlistKey(s: Pick<DiscoverySchool, "slug" | "unitid">): string {
  return s.slug ?? `u${s.unitid}`;
}

export function isSlugKey(key: string): boolean {
  return !/^u\d+$/.test(key);
}

export function togglePin(pins: readonly string[], key: string): { pins: string[]; action: "pin" | "unpin" | "full" } {
  if (pins.includes(key)) return { pins: pins.filter((p) => p !== key), action: "unpin" };
  if (pins.length >= MAX_PINS) return { pins: [...pins], action: "full" };
  return { pins: [...pins, key], action: "pin" };
}

export function sortedConcepts(concepts: readonly MajorConcept[]): MajorConcept[] {
  return concepts.toSorted((a, b) => a.label.localeCompare(b.label));
}

export function filterConcepts(concepts: readonly MajorConcept[], query: string): MajorConcept[] {
  const q = query.trim().toLowerCase();
  if (!q) return sortedConcepts(concepts);
  return sortedConcepts(concepts).filter((c) => c.label.toLowerCase().includes(q) || c.id.replace(/_/g, " ").includes(q));
}

/**
 * `?schools=` slugs resolved through the retired-alias list (the same file the
 * server redirects use), deduplicated in first-seen order, so an old link to a
 * renamed school still finds its Discovery record and pin.
 */
export function canonicalSlugs(
  slugs: readonly string[],
  redirects: readonly { alias: string; school_id: string }[],
): string[] {
  const map = new Map(redirects.map((r) => [r.alias, r.school_id]));
  const out: string[] = [];
  for (const s of slugs) {
    const c = map.get(s) ?? s;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}
