// PRD 049: types for the static discovery dataset in
// web/public/data/discovery/v1/ (written by
// tools/discovery_v2/build_discovery_dataset.py) and for the browser-side
// ordering state. Field names match the JSON exactly.

export const SUBGROUPS = ["black", "hispanic", "pell", "intl", "asian"] as const;
export type Subgroup = (typeof SUBGROUPS)[number];

export const NET_PRICE_BRACKETS = ["avg", "0_48k", "48_75k", "75_110k", "110k_plus"] as const;
export type NetPriceBracket = (typeof NET_PRICE_BRACKETS)[number];

export type MissionBadge = "hbcu" | "pbi" | "hsi" | "tribal" | "religious" | "womens";
export type ExtendedReason = "special_focus" | "distance_only" | "tiny";
export type LocaleBucket = "city" | "suburb" | "town" | "rural";
export type SizeBucket = "small" | "mid" | "large";
export type ControlFilter = "public" | "private";

export type GapStatus =
  | "reportable"
  | "too_few"
  | "small_subgroup"
  | "small_rest"
  | "hbcu_pbi_mission"
  | "extreme_majority";

/** Pooled 2016–18 entering classes. `rate` is null when n < 30 (nulled at build time). */
export interface OverallOutcome {
  n: number;
  rate: number | null;
  /** Usable entering classes, 1–3. Under 3 means a partial window. */
  years: number;
}

export interface GroupOutcome extends OverallOutcome {
  /** Everyone else in the same entering bachelor's cohort. */
  rest_n: number;
  /** Subgroup rate minus rest-of-cohort rate, in points. Display only, never scored. */
  gap: number | null;
  gap_status: GapStatus;
}

export type PercentileKey =
  | "overall_grad"
  | `outcome_${Subgroup}`
  | `community_${Subgroup}`
  | "residential"
  | "faculty_access"
  | `net_price_${NetPriceBracket}`
  | "inst_grant"
  | "low_debt"
  | "earnings";

/** [degrees awarded (first + second majors), second majors, depth percentile in tenths]. */
export type MajorEntry = [number, number, number];

export interface CdsAdmissions {
  year: string | null;
  admit_rate_pct: number | null;
  sat25: number | null;
  sat75: number | null;
  yield_pct: number | null;
  retention_pct: number | null;
}

export interface CdsMerit {
  year: string | null;
  /** Share of students with non-need merit aid. 0 means the school published zero. */
  pct: number | null;
  avg: number | null;
  basis: "first_year_ft" | "all_ft" | null;
  /** CDS H6 average international aid; values under $1,000 are dropped at build time. */
  intl_aid_avg: number | null;
}

export interface CdsCampus {
  year: string | null;
  housing_pct: number | null;
  small_classes_pct: number | null;
}

export interface FacultyProfile {
  total: number;
  black_pct: number | null;
  hispanic_pct: number | null;
  asian_pct: number | null;
  intl_pct: number | null;
  /** "separate_campus": the medical school reports under another federal ID. */
  medical: "none" | "bundled" | "separate_campus";
  medical_share_pct: number | null;
}

export interface DiscoverySchool {
  unitid: number;
  /** /schools/[slug] exists only when this is set. */
  slug: string | null;
  name: string;
  aliases: string[];
  city: string;
  state: string;
  /** IPEDS CONTROL: 1 public, 2 private nonprofit. */
  control: 1 | 2;
  /** IPEDS OBEREG region code. */
  region: number | null;
  /** IPEDS Census LOCALE code (11–43). */
  locale: number | null;
  carnegie_basic: number | null;
  relaffil: number | null;
  universe: "core" | "extended";
  extended_reasons: ExtendedReason[];
  ug: number;
  bachelors: number | null;
  grad_share_pct: number | null;
  badges: MissionBadge[];
  admit: { septemberOnly?: boolean; rate_pct: number | null; source: string | null; open_admission: boolean };
  enrollment: Record<Subgroup | "two_or_more", number | null> & { pell_pct: number | null };
  majors: Record<string, MajorEntry>;
  campus: {
    /** Housing capacity / undergraduates, capped at 100. */
    residential_pct: number | null;
    cds_housing_pct: number | null;
    /** CDS and federal housing figures differ by more than 25 points. */
    housing_diverges: boolean;
    student_faculty_ratio: number | null;
  };
  cost: {
    net_price: Record<NetPriceBracket, number | null>;
    inst_grant_pct: number | null;
    inst_grant_avg: number | null;
    inst_grant_per_student: number | null;
    median_debt: number | null;
    earnings_10yr: number | null;
  };
  faculty: FacultyProfile | null;
  cds: { admissions: CdsAdmissions | null; merit: CdsMerit | null; campus: CdsCampus | null };
  grad: { overall: OverallOutcome | null } & Record<Subgroup, GroupOutcome | null>;
  /** Fixed-universe percentiles in integer tenths (0–1000) against the core universe. */
  pct: Record<PercentileKey, number | null>;
}

export interface DiscoveryDatasetFile {
  schema_version: number;
  universe: "core" | "extended";
  schools: DiscoverySchool[];
}

/** What the browser needs about a major: no CIP lists. */
export type ConceptInfo = Pick<MajorConcept, "id" | "label" | "caveat">;

export interface MajorConcept {
  id: string;
  label: string;
  cips: string[];
  prefixes: string[];
  caveat?: string;
}

export interface DiscoveryManifest {
  schema_version: number;
  built_at: string;
  files: Record<"core" | "extended", { file: string; sha256: string; bytes: number; gzip_bytes: number }>;
  counts: Record<"core" | "extended", number>;
  graduation_window: {
    label: string;
    entering_fall: number[];
    tables: string[];
    min_report_n: number;
    min_gap_n: number;
  };
  shrinkage: { k: number; group_median_rate: Record<Subgroup, number> };
  percentiles: { reference: "core"; reference_count: number; scale: string };
  selectivity: { cutoff_pct: number; balanced_max_in_top: number; top_n: number };
  concepts: MajorConcept[];
  sources: {
    ipeds: { table: string; release: string; file: string; sha256: string }[];
    cds_snapshot: { fetched_at_utc: string | null; file_sha256: string };
  };
  license: { federal: string; cds: string };
}

// ---------------------------------------------------------------------------
// Ordering state (never written to the URL or analytics).
// ---------------------------------------------------------------------------

export type Level = "off" | "nice" | "high";
export type SelectivityMode = "balanced" | "exclude_under_15" | "unconstrained";

export interface DiscoveryFilters {
  /** Major concept ids; a school qualifies if it awarded a degree in any of them. */
  majors: string[];
  /** Any-of. */
  missions: MissionBadge[];
  locales: LocaleBucket[];
  sizes: SizeBucket[];
  controls: ControlFilter[];
  regions: number[];
  /** Inclusive admit-rate band in percent. Open-admission schools count as 100. */
  admitBand: { min: number | null; max: number | null } | null;
  /** Published CDS non-need merit aid above zero. */
  requireCdsMerit: boolean;
  /** Published CDS H6 international aid (>= $1,000). */
  requireCdsIntlAid: boolean;
  /** CDS: at least 50% of class sections under 20 students. */
  requireSmallClasses: boolean;
}

export interface DiscoveryWeights {
  groups: Subgroup[];
  outcomes: Level;
  community: Level;
  overallGrad: Level;
  majorDepth: Level;
  residential: Level;
  smallClasses: Level;
  netPrice: Level;
  netPriceBracket: NetPriceBracket;
  instGrant: Level;
  lowDebt: Level;
  earnings: Level;
}

export type AxisId = PercentileKey | "major_depth";

export interface AxisContribution {
  axis: AxisId;
  /** The level the family chose for this priority. */
  level: Level;
  /**
   * Integer weight: the level (nice 1, high 2), times k for non-community
   * axes when k community groups are selected.
   */
  weight: number;
  /** Percentile in tenths, or null when the school has no value. */
  pct: number | null;
}

/** The "How your list is ordered" drawer. The only place a score exists. */
export interface OrderingBreakdown {
  axes: AxisContribution[];
  activeWeight: number;
  presentWeight: number;
  /** Score = numerator / presentWeight, in percentile tenths. */
  numerator: number;
}

export interface RankedSchool {
  school: DiscoverySchool;
  rank: number;
  /**
   * True when the school lacks any axis set to High, or has data for under
   * half of the active weight; such schools sort after every complete one.
   */
  missingKeyData: boolean;
  breakdown: OrderingBreakdown;
}
