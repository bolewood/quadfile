// PRD 049 Phase 2: the static Discovery dataset, read once into server memory
// for /api/compare and MCP compare_schools. Zero Postgres queries.
//
// The files live in public/data/discovery/v1/ (content-hashed names listed in
// manifest.json). They are read with node:fs on first use, so next.config.ts
// lists them in outputFileTracingIncludes for every route that serves them.
// Server-only: never import this from a client component.

import { readFileSync } from "node:fs";
import path from "node:path";
import nicknameStore from "../data/search-nicknames.json";
import { sanitizeExternalText } from "./mcp/sanitize";
import type {
  DiscoveryDatasetFile,
  DiscoveryManifest,
  DiscoverySchool,
  FacultyProfile,
  GapStatus,
  MajorConcept,
  MissionBadge,
  Subgroup,
} from "./discovery-types";

export const DISCOVERY_DIR = path.join("public", "data", "discovery", "v1");

type DiscoveryIndex = {
  manifest: DiscoveryManifest;
  byUnitid: Map<number, DiscoverySchool>;
  bySlug: Map<string, DiscoverySchool>;
  search: SearchEntry[];
};

let index: DiscoveryIndex | null = null;

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(path.join(process.cwd(), DISCOVERY_DIR, file), "utf8")) as T;
}

function loadIndex(): DiscoveryIndex {
  if (index) return index;
  const manifest = readJson<DiscoveryManifest>("manifest.json");
  const schools = (["core", "extended"] as const).flatMap(
    (universe) => readJson<DiscoveryDatasetFile>(manifest.files[universe].file).schools,
  );
  const byUnitid = new Map<number, DiscoverySchool>();
  const bySlug = new Map<string, DiscoverySchool>();
  for (const school of schools) {
    byUnitid.set(school.unitid, school);
    if (school.slug) bySlug.set(school.slug, school);
  }
  index = { manifest, byUnitid, bySlug, search: buildSearchEntries(schools) };
  return index;
}

export function discoveryManifest(): DiscoveryManifest {
  return loadIndex().manifest;
}

/** "2016–18 entering classes". */
export function graduationWindowLabel(): string {
  return loadIndex().manifest.graduation_window.label;
}

/** "2016-18": the entering-class window as an ASCII vintage token. */
export function graduationWindowVintage(): string {
  const falls = loadIndex().manifest.graduation_window.entering_fall;
  const first = falls[0];
  const last = falls[falls.length - 1];
  return `${first}-${String(last % 100).padStart(2, "0")}`;
}

/**
 * The Discovery record for a school: by IPEDS unitid first (the federal key the
 * dataset is built on), then by slug. Null means the school is outside the
 * dataset (not a degree-granting 4-year college in its universe).
 */
export function discoverySchoolFor(ref: { ipedsId?: string | null; schoolId?: string | null }): DiscoverySchool | null {
  const { byUnitid, bySlug } = loadIndex();
  const unitid = ref.ipedsId ? Number(ref.ipedsId) : NaN;
  if (Number.isInteger(unitid)) {
    const hit = byUnitid.get(unitid);
    if (hit) return hit;
  }
  return ref.schoolId ? (bySlug.get(ref.schoolId) ?? null) : null;
}

// ---------------------------------------------------------------------------
// Typed lookups. Rates in the dataset are percents and gaps are points; these
// helpers return rates and shares as fractions (0–1) and gaps in points.
// ---------------------------------------------------------------------------

/** REPORTED: n >= 90. SMALL_30_89: shown with small-group wording. TOO_FEW: n < 30, nulled at build time. */
export type CohortTier = "REPORTED" | "SMALL_30_89" | "TOO_FEW";

export type SubgroupGraduation = {
  /** Pooled six-year rate as a fraction, or null when the cohort is under 30. */
  rate: number | null;
  n: number;
  years: number;
  tier: CohortTier;
  /** Subgroup minus everyone else, in points; null unless gapStatus is "reportable". */
  gap: number | null;
  gapStatus: GapStatus;
};

export function cohortTier(n: number, minReport: number, minGap: number): CohortTier {
  if (n < minReport) return "TOO_FEW";
  return n < minGap ? "SMALL_30_89" : "REPORTED";
}

export function subgroupGraduation(school: DiscoverySchool, group: Subgroup): SubgroupGraduation | null {
  const outcome = school.grad[group];
  if (!outcome) return null;
  const { min_report_n: minReport, min_gap_n: minGap } = loadIndex().manifest.graduation_window;
  const tier = cohortTier(outcome.n, minReport, minGap);
  return {
    // The build already nulls n < 30; the tier check keeps that true here too.
    rate: tier === "TOO_FEW" || outcome.rate == null ? null : outcome.rate / 100,
    n: outcome.n,
    years: outcome.years,
    tier,
    gap: outcome.gap_status === "reportable" ? outcome.gap : null,
    gapStatus: outcome.gap_status,
  };
}

export type EnrollmentGroup = Subgroup | "two_or_more";

export type EnrollmentShare = { count: number; share: number };

/** Undergraduate headcount and share of all undergraduates (fall 2024). */
export function enrollmentShare(school: DiscoverySchool, group: EnrollmentGroup): EnrollmentShare | null {
  const count = school.enrollment[group];
  if (count == null || !(school.ug > 0)) return null;
  return { count, share: Math.min(1, count / school.ug) };
}

export function missionBadges(school: DiscoverySchool): MissionBadge[] {
  const shown: MissionBadge[] = ["hbcu", "hsi", "pbi", "womens"];
  return shown.filter((badge) => school.badges.includes(badge));
}

export type FacultyGroup = "black" | "hispanic" | "asian" | "intl";

export type FacultyShare = {
  /** Fraction of instructional faculty, or null when not reported. */
  share: number | null;
  /** Plain-English medical-school context; null when the school has no medical school. */
  medicalNote: string | null;
};

/** Null when the school has no federal faculty file (never a fabricated zero). */
export function facultyShare(school: DiscoverySchool, group: FacultyGroup): FacultyShare | null {
  const faculty: FacultyProfile | null = school.faculty;
  if (!faculty) return null;
  const pct = faculty[`${group}_pct`];
  return { share: pct == null ? null : pct / 100, medicalNote: medicalSchoolNote(faculty) };
}

export function medicalSchoolNote(faculty: FacultyProfile): string | null {
  if (faculty.medical === "separate_campus") return "Medical-school faculty: 0% (separate medical campus).";
  if (faculty.medical === "bundled") {
    return faculty.medical_share_pct == null
      ? "Includes medical-school faculty."
      : `Includes medical-school faculty (${formatPct(faculty.medical_share_pct)} of the total).`;
  }
  return null;
}

export type ResidentialCapacity = {
  /** Federal housing capacity over undergraduates, capped at 1. */
  share: number;
  /** Graduate students are over 35% of enrollment, so graduate beds may inflate the ratio. */
  gradHeavy: boolean;
  /** The CDS housing figure differs by more than 25 points. */
  diverges: boolean;
  cdsShare: number | null;
};

export const GRAD_HEAVY_SHARE_PCT = 35;

export function residentialCapacity(school: DiscoverySchool): ResidentialCapacity | null {
  const pct = school.campus.residential_pct;
  if (pct == null) return null;
  return {
    share: Math.min(pct, 100) / 100,
    gradHeavy: (school.grad_share_pct ?? 0) > GRAD_HEAVY_SHARE_PCT,
    diverges: school.campus.housing_diverges,
    cdsShare: school.campus.cds_housing_pct == null ? null : school.campus.cds_housing_pct / 100,
  };
}

export type MajorDegrees = { concept: MajorConcept; degrees: number; secondMajors: number };

/** Bachelor's degrees awarded (C2024_A) in each audited concept the school awards. */
export function majorDegrees(school: DiscoverySchool): MajorDegrees[] {
  return loadIndex().manifest.concepts.flatMap((concept) => {
    const entry = school.majors[concept.id];
    return entry ? [{ concept, degrees: entry[0], secondMajors: entry[1] }] : [];
  });
}

function formatPct(pct: number): string {
  return `${Number.isInteger(pct) ? pct : pct.toFixed(1)}%`;
}

// ---------------------------------------------------------------------------
// did_you_mean: in-memory suggestions for an unknown slug. Never used to
// resolve an id, only to suggest one.
// ---------------------------------------------------------------------------

export type SchoolSuggestion = { school_id: string; name: string; state: string | null };

type SearchEntry = {
  school: DiscoverySchool & { slug: string };
  words: string[];
  coreWords: string[];
  initials: Set<string>;
  nicknames: Set<string>;
};

const INITIALS_STOPWORDS = new Set(["of", "at", "in", "the", "and", "for"]);
const GENERIC_WORDS = new Set([
  ...INITIALS_STOPWORDS,
  "university",
  "college",
  "institute",
  "school",
  "main",
  "campus",
]);

function nameWords(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function curatedNicknames(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const { school_id, aliases } of nicknameStore.nicknames) out.set(school_id, aliases);
  return out;
}

function buildSearchEntries(schools: DiscoverySchool[]): SearchEntry[] {
  const curated = curatedNicknames();
  return schools
    .filter((school): school is DiscoverySchool & { slug: string } => Boolean(school.slug))
    .map((school) => {
      const words = nameWords(school.name);
      const significant = words.filter((word) => !INITIALS_STOPWORDS.has(word));
      return {
        school,
        words,
        coreWords: words.filter((word) => !GENERIC_WORDS.has(word)),
        initials: new Set([significant, words].map((list) => list.map((word) => word[0]).join(""))),
        nicknames: new Set([...school.aliases, ...(curated.get(school.slug) ?? [])].flatMap(aliasForms)),
      };
    });
}

/** "Wash U" matches as "wash u", "wash-u" (slug form) and "washu" (compact form). */
export function aliasForms(alias: string): string[] {
  const lower = alias.trim().toLowerCase();
  const words = lower.split(/[^a-z0-9]+/).filter(Boolean);
  return [...new Set([lower, words.join("-"), words.join("")])].filter(Boolean);
}

function startsWith(words: string[], prefix: string[]): boolean {
  return prefix.length > 0 && prefix.length <= words.length && prefix.every((word, i) => words[i] === word);
}

/** Higher is a closer match; 0 is no match. */
function matchScore(entry: SearchEntry, token: string, tokenWords: string[], compact: string): number {
  if (entry.school.slug === token) return 110;
  if (entry.nicknames.has(token) || entry.nicknames.has(compact)) return 100;
  if (compact.length >= 2 && entry.initials.has(compact)) return 90;
  if (entry.coreWords.length > 0 && entry.coreWords.join(" ") === tokenWords.join(" ")) return 85;
  if (startsWith(entry.coreWords, tokenWords) || startsWith(entry.words, tokenWords)) return 80;
  if (tokenWords.every((word) => entry.words.includes(word))) return 70;
  return 0;
}

export const DID_YOU_MEAN_LIMIT = 2;

/**
 * Up to two likely schools for a slug that matched nothing. Ordered by match
 * strength, then the core 4-year universe, then bachelor's degrees awarded.
 * `excludeExact` leaves out a school whose slug is the token itself: right for
 * a valid slug the database already said is unknown, wrong for a token that
 * only became a slug by normalization ("Spelman-College!").
 */
export function suggestSchools(
  token: string,
  { limit = DID_YOU_MEAN_LIMIT, excludeExact = false }: { limit?: number; excludeExact?: boolean } = {},
): SchoolSuggestion[] {
  const normalized = token.trim().toLowerCase();
  const tokenWords = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  if (tokenWords.length === 0) return [];
  const compact = tokenWords.join("");
  const scored: Array<{ entry: SearchEntry; score: number }> = [];
  for (const entry of loadIndex().search) {
    if (excludeExact && entry.school.slug === normalized) continue;
    const score = matchScore(entry, normalized, tokenWords, compact);
    if (score > 0) scored.push({ entry, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      Number(a.entry.school.universe === "extended") - Number(b.entry.school.universe === "extended") ||
      (b.entry.school.bachelors ?? 0) - (a.entry.school.bachelors ?? 0) ||
      a.entry.school.slug.localeCompare(b.entry.school.slug),
  );
  return scored.slice(0, limit).map(({ entry }) => ({
    school_id: entry.school.slug,
    name: sanitizeExternalText(entry.school.name),
    state: entry.school.state ?? null,
  }));
}
