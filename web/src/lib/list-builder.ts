import {
  SCORE_BAND_ORDER,
  bestScorePosition,
  evaluateScoreBands,
  formatScorePosition,
  scorePosition,
  scorePositionRank,
  type ScoreBand,
  type ScoreBandEvaluation,
  type ScorePositionMark,
  type AcademicFit,
  type AdmissionsOutlook,
  type PositionResult,
  type SchoolAcademicProfile,
  type StudentProfile,
} from "./positioning";

export type SchoolControl = "public" | "private_nonprofit" | "private_for_profit" | "unknown";
export type Region = "northeast" | "midwest" | "south" | "west" | "territory" | "unknown";
export type TestPolicySignal = "high_submit" | "effective_optional" | "mostly_non_submitters" | "unknown";
export type CarnegieBucket =
  | "doctoral"
  | "masters"
  | "baccalaureate"
  | "associates"
  | "special_focus"
  | "tribal"
  | "unknown";

export type MatchBuilderSchool = SchoolAcademicProfile & {
  documentId: string;
  archiveUrl: string | null;
  yearStart: number | null;
  schoolUrl: string;
  ipedsId: string | null;
  state: string | null;
  control: SchoolControl;
  region: Region;
  carnegieBasic: number | null;
  carnegieBucket: CarnegieBucket;
  testPolicySignal: TestPolicySignal;
};

export type MatchFilters = {
  control: "all" | SchoolControl;
  region: "all" | Region;
  admitRate: "all" | "under_25" | "25_50" | "50_plus";
  testPolicy: "all" | TestPolicySignal;
  currentOnly: boolean;
  carnegie: "all" | CarnegieBucket;
  sort: "fit" | "admit_rate" | "name";
};

export type RankedMatchSchool = MatchBuilderSchool & {
  result: PositionResult;
  bestPercentile: number | null;
  /** Display position: the better of the SAT and ACT marks (SAT on a full tie). */
  bestPosition: ScorePositionMark | null;
  rankScore: number;
};

export const DEFAULT_MATCH_FILTERS: MatchFilters = {
  control: "all",
  region: "all",
  admitRate: "all",
  testPolicy: "all",
  currentOnly: false,
  carnegie: "all",
  sort: "fit",
};

const ACADEMIC_FIT_ORDER: Record<AcademicFit, number> = {
  strong_academic_fit: 0,
  above_range: 1,
  in_range: 2,
  below_range: 3,
  unknown: 4,
};

const OUTLOOK_ORDER: Record<AdmissionsOutlook, number> = {
  high_reach: 0,
  reach: 1,
  possible: 2,
  likely: 3,
  unknown: 4,
};

const REGION_BY_STATE: Record<string, Region> = {
  CT: "northeast",
  ME: "northeast",
  MA: "northeast",
  NH: "northeast",
  RI: "northeast",
  VT: "northeast",
  NJ: "northeast",
  NY: "northeast",
  PA: "northeast",
  IL: "midwest",
  IN: "midwest",
  MI: "midwest",
  OH: "midwest",
  WI: "midwest",
  IA: "midwest",
  KS: "midwest",
  MN: "midwest",
  MO: "midwest",
  NE: "midwest",
  ND: "midwest",
  SD: "midwest",
  DE: "south",
  DC: "south",
  FL: "south",
  GA: "south",
  MD: "south",
  NC: "south",
  SC: "south",
  VA: "south",
  WV: "south",
  AL: "south",
  KY: "south",
  MS: "south",
  TN: "south",
  AR: "south",
  LA: "south",
  OK: "south",
  TX: "south",
  AZ: "west",
  CO: "west",
  ID: "west",
  MT: "west",
  NV: "west",
  NM: "west",
  UT: "west",
  WY: "west",
  AK: "west",
  CA: "west",
  HI: "west",
  OR: "west",
  WA: "west",
  AS: "territory",
  GU: "territory",
  MP: "territory",
  PR: "territory",
  VI: "territory",
};

export function controlFromScorecard(value: number | null | undefined): SchoolControl {
  if (value === 1) return "public";
  if (value === 2) return "private_nonprofit";
  if (value === 3) return "private_for_profit";
  return "unknown";
}

export function regionFromState(state: string | null | undefined): Region {
  if (!state) return "unknown";
  return REGION_BY_STATE[state.toUpperCase()] ?? "unknown";
}

export function carnegieBucket(code: number | null | undefined): CarnegieBucket {
  if (code == null) return "unknown";
  if (code >= 15 && code <= 17) return "doctoral";
  if (code >= 18 && code <= 20) return "masters";
  if (code >= 21 && code <= 23) return "baccalaureate";
  if (code >= 1 && code <= 14) return "associates";
  if (code >= 24 && code <= 32) return "special_focus";
  if (code === 33) return "tribal";
  return "unknown";
}

export function testPolicySignal(
  satSubmitRate: number | null,
  actSubmitRate: number | null,
): TestPolicySignal {
  const rates = [satSubmitRate, actSubmitRate].filter(
    (rate): rate is number => rate != null && Number.isFinite(rate),
  );
  if (rates.length === 0) return "unknown";
  const highest = Math.max(...rates);
  if (highest >= 0.85) return "high_submit";
  if (highest <= 0.1) return "mostly_non_submitters";
  return "effective_optional";
}

export function isRankableSchool(school: MatchBuilderSchool): boolean {
  const hasTestData = school.satCompositeP50 != null || school.actCompositeP50 != null;
  return hasTestData;
}

function normalizedSchoolName(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function nearlyEqual(a: number | null, b: number | null): boolean {
  if (a == null || b == null) return a == null && b == null;
  return Math.abs(a - b) < 0.000001;
}

function sameMatchProfile(a: MatchBuilderSchool, b: MatchBuilderSchool): boolean {
  return (
    nearlyEqual(a.acceptanceRate, b.acceptanceRate) &&
    nearlyEqual(a.satCompositeP25, b.satCompositeP25) &&
    nearlyEqual(a.satCompositeP50, b.satCompositeP50) &&
    nearlyEqual(a.satCompositeP75, b.satCompositeP75) &&
    nearlyEqual(a.actCompositeP25, b.actCompositeP25) &&
    nearlyEqual(a.actCompositeP50, b.actCompositeP50) &&
    nearlyEqual(a.actCompositeP75, b.actCompositeP75)
  );
}

function shouldCollapseAliasDuplicate(a: MatchBuilderSchool, b: MatchBuilderSchool): boolean {
  if (normalizedSchoolName(a.schoolName) !== normalizedSchoolName(b.schoolName)) return false;
  if (!sameMatchProfile(a, b)) return false;
  if (a.ipedsId != null && b.ipedsId != null && a.ipedsId !== b.ipedsId) return false;
  return true;
}

function preferMatchDuplicate(a: MatchBuilderSchool, b: MatchBuilderSchool): MatchBuilderSchool {
  if (a.ipedsId != null && b.ipedsId == null) return a;
  if (b.ipedsId != null && a.ipedsId == null) return b;
  const yearDelta = (b.yearStart ?? -1) - (a.yearStart ?? -1);
  if (yearDelta > 0) return b;
  if (yearDelta < 0) return a;
  return a.schoolId.localeCompare(b.schoolId) <= 0 ? a : b;
}

export function dedupeMatchSchools(schools: MatchBuilderSchool[]): MatchBuilderSchool[] {
  const groups = new Map<string, MatchBuilderSchool[]>();
  for (const school of schools) {
    const key = normalizedSchoolName(school.schoolName);
    const siblings = groups.get(key) ?? [];
    const duplicateIndex = siblings.findIndex((sibling) => shouldCollapseAliasDuplicate(sibling, school));
    if (duplicateIndex === -1) {
      siblings.push(school);
    } else {
      siblings[duplicateIndex] = preferMatchDuplicate(siblings[duplicateIndex], school);
    }
    groups.set(key, siblings);
  }
  return Array.from(groups.values()).flat();
}

export function applyMatchFilters(
  schools: MatchBuilderSchool[],
  filters: MatchFilters,
): MatchBuilderSchool[] {
  const latestYear = Math.max(
    ...schools
      .map((school) => school.yearStart)
      .filter((year): year is number => year != null),
  );

  return schools.filter((school) => {
    if (!isRankableSchool(school)) return false;
    if (filters.control !== "all" && school.control !== filters.control) return false;
    if (filters.region !== "all" && school.region !== filters.region) return false;
    if (filters.testPolicy !== "all" && school.testPolicySignal !== filters.testPolicy) return false;
    if (filters.currentOnly && school.yearStart !== latestYear) return false;
    if (filters.carnegie !== "all" && school.carnegieBucket !== filters.carnegie) return false;
    if (filters.admitRate === "under_25" && !((school.acceptanceRate ?? 1) < 0.25)) return false;
    if (
      filters.admitRate === "25_50" &&
      !((school.acceptanceRate ?? 0) >= 0.25 && (school.acceptanceRate ?? 1) < 0.5)
    ) {
      return false;
    }
    if (filters.admitRate === "50_plus" && !((school.acceptanceRate ?? 0) >= 0.5)) return false;
    return true;
  });
}

export function rankMatchSchools(
  profile: StudentProfile,
  schools: MatchBuilderSchool[],
  filters: MatchFilters = DEFAULT_MATCH_FILTERS,
): RankedMatchSchool[] {
  return dedupeMatchSchools(applyMatchFilters(schools, filters))
    .map((school) => {
      const result = scorePosition(profile, school);
      const bestPercentile = Math.max(result.satPercentile ?? -1, result.actPercentile ?? -1);
      const normalizedBestPercentile = bestPercentile < 0 ? null : bestPercentile;
      // Chosen from the raw-score marks, not the rounded percentiles, so a
      // score below the band never wins a rounded tie (SAT 1199 vs ACT at the
      // 25th). An exact published anchor beats an estimate that rounds to the
      // same number, by design.
      const bestPosition = bestScorePosition(result.satPosition, result.actPosition);
      const admitBonus = (school.acceptanceRate ?? 0) * 25;
      const gpaTiebreaker =
        profile.gpa != null && school.avgHsGpa != null
          ? Math.max(-2, Math.min(2, (profile.gpa - school.avgHsGpa) * 2))
          : 0;
      return {
        ...school,
        result,
        bestPercentile: normalizedBestPercentile,
        bestPosition,
        rankScore: (normalizedBestPercentile ?? 0) + admitBonus + gpaTiebreaker,
      };
    })
    .sort((a, b) => {
      const fitDelta = ACADEMIC_FIT_ORDER[a.result.academicFit] - ACADEMIC_FIT_ORDER[b.result.academicFit];
      if (fitDelta !== 0) return fitDelta;
      if (filters.sort === "admit_rate") {
        const admitDelta = (b.acceptanceRate ?? -1) - (a.acceptanceRate ?? -1);
        if (admitDelta !== 0) return admitDelta;
      }
      if (filters.sort === "name") {
        return a.schoolName.localeCompare(b.schoolName);
      }
      const outlookDelta = OUTLOOK_ORDER[a.result.admissionsOutlook] - OUTLOOK_ORDER[b.result.admissionsOutlook];
      if (outlookDelta !== 0) return outlookDelta;
      const selectivityDelta = (a.acceptanceRate ?? 1) - (b.acceptanceRate ?? 1);
      if (selectivityDelta !== 0) return selectivityDelta;
      const scoreDelta = b.rankScore - a.rankScore;
      if (scoreDelta !== 0) return scoreDelta;
      return a.schoolName.localeCompare(b.schoolName);
    });
}

export function groupRankedSchools(rows: RankedMatchSchool[]): Record<AcademicFit, RankedMatchSchool[]> {
  return rows.reduce(
    (groups, row) => {
      groups[row.result.academicFit].push(row);
      return groups;
    },
    {
      strong_academic_fit: [],
      above_range: [],
      in_range: [],
      below_range: [],
      unknown: [],
    } as Record<AcademicFit, RankedMatchSchool[]>,
  );
}

export function csvValue(value: string | number | null | undefined): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  const text = /^[\t\r]|^[ \t]*[=+\-@]/.test(value) ? `'${value}` : value;
  if (!/[",\r\n]/.test(text)) return text;
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * The Match "Download CSV" file. Columns are a public contract for counselors.
 *
 * Changed 2026-12-12: `best_percentile` (an integer, extrapolated to 5..95
 * outside the published band) was replaced by `score_vs_enrolled`, text:
 * "Below 25th", "approx. Nth" (estimate between published anchors), "25th",
 * "50th" or "75th" (exactly an anchor), "Above 75th", or empty without a
 * usable score band. ASCII "approx." because the file has no UTF-8 BOM.
 * The text does not sort numerically; sort by academic_fit or tier instead.
 */
export function rankedSchoolsCsv(rows: RankedMatchSchool[]): string {
  const header = [
    "school_name",
    "school_url",
    "academic_fit",
    "admissions_outlook",
    "tier",
    "score_vs_enrolled",
    "admit_rate",
    "cds_year",
    "source_pdf_url",
  ];
  const body = rows.map((row) => [
    row.schoolName,
    row.schoolUrl,
    row.result.academicFit,
    row.result.admissionsOutlook,
    row.result.tier,
    formatScorePosition(row.bestPosition, "ascii"),
    row.acceptanceRate == null ? null : Number((row.acceptanceRate * 100).toFixed(1)),
    row.cdsYear,
    row.archiveUrl,
  ]);

  return [header, ...body].map((line) => line.map(csvValue).join(",")).join("\n");
}

export type ScoreBandSort = "position" | "admit_rate_desc" | "admit_rate_asc" | "name";

export type ScoreBandMatchSchool = RankedMatchSchool & {
  bandEvaluation: ScoreBandEvaluation;
};

/**
 * Separated-signal Match grouping & ordering (PRD 051 M5B-Q1 B).
 *
 * Groups strictly by inclusive middle-50% test score bands without the legacy
 * `strong_academic_fit` vs `above_range` inversion or cross-scale GPA sorting.
 * Still computes legacy `result` solely so `rankedSchoolsCsv` keeps its stable
 * counselor spreadsheet export contract.
 */
export function rankMatchSchoolsByBand(
  profile: StudentProfile,
  schools: MatchBuilderSchool[],
  filters: MatchFilters = DEFAULT_MATCH_FILTERS,
  sortBy: ScoreBandSort = "position",
): ScoreBandMatchSchool[] {
  return dedupeMatchSchools(applyMatchFilters(schools, filters))
    .map((school) => {
      const bandEvaluation = evaluateScoreBands(profile, school);
      const result = scorePosition(profile, school);
      const bestPercentile = Math.max(result.satPercentile ?? -1, result.actPercentile ?? -1);
      const normalizedBestPercentile = bestPercentile < 0 ? null : bestPercentile;
      return {
        ...school,
        result,
        bandEvaluation,
        bestPercentile: normalizedBestPercentile,
        bestPosition: bandEvaluation.bestPosition ?? bestScorePosition(result.satPosition, result.actPosition),
        rankScore: scorePositionRank(bandEvaluation.bestPosition),
      };
    })
    .sort((a, b) => {
      if (sortBy === "name") {
        return a.schoolName.localeCompare(b.schoolName);
      }
      const bandDelta =
        SCORE_BAND_ORDER[a.bandEvaluation.band] - SCORE_BAND_ORDER[b.bandEvaluation.band];
      if (bandDelta !== 0) return bandDelta;

      if (sortBy === "admit_rate_desc") {
        const admitDesc = (b.acceptanceRate ?? -1) - (a.acceptanceRate ?? -1);
        if (admitDesc !== 0) return admitDesc;
        return a.schoolName.localeCompare(b.schoolName);
      }
      if (sortBy === "admit_rate_asc") {
        const admitAsc = (a.acceptanceRate ?? 2) - (b.acceptanceRate ?? 2);
        if (admitAsc !== 0) return admitAsc;
        return a.schoolName.localeCompare(b.schoolName);
      }

      const rankDelta =
        scorePositionRank(b.bandEvaluation.bestPosition) -
        scorePositionRank(a.bandEvaluation.bestPosition);
      if (rankDelta !== 0) return rankDelta;
      const admitDesc = (b.acceptanceRate ?? -1) - (a.acceptanceRate ?? -1);
      if (admitDesc !== 0) return admitDesc;
      return a.schoolName.localeCompare(b.schoolName);
    });
}

export function groupByScoreBand(
  rows: ScoreBandMatchSchool[],
): Record<ScoreBand, ScoreBandMatchSchool[]> {
  return rows.reduce(
    (groups, row) => {
      groups[row.bandEvaluation.band].push(row);
      return groups;
    },
    {
      above_middle_50: [],
      within_middle_50: [],
      below_middle_50: [],
      no_comparable_range: [],
    } as Record<ScoreBand, ScoreBandMatchSchool[]>,
  );
}
