/**
 * Match results view: optional grouping, pagination, URL state and display
 * checks. Everything here reads rows that `rankMatchSchoolsByBand` already
 * filtered and ordered; nothing changes scoring, eligibility or the CSV.
 */
import {
  DEFAULT_MATCH_FILTERS,
  type CarnegieBucket,
  type MatchFilters,
  type Region,
  type SchoolControl,
  type ScoreBandMatchSchool,
  type ScoreBandSort,
  type TestPolicySignal,
} from "./list-builder";
import { SCORE_BAND_SEQUENCE, SCORE_BOUNDS, scoreBandLabel, type ScoreBand } from "./positioning";
import { formatSubmitShare } from "./submit-share";

export const MATCH_PAGE_SIZE = 25;

export type MatchGrouping = "score" | "admit";

export type AdmitRateGroup = "under_10" | "10_25" | "25_50" | "50_75" | "75_plus" | "unknown";

export const ADMIT_RATE_GROUP_SEQUENCE: readonly AdmitRateGroup[] = [
  "under_10",
  "10_25",
  "25_50",
  "50_75",
  "75_plus",
  "unknown",
];

/** Exact boundaries on the unrounded CDS C1 fraction: each upper bound is exclusive. */
export function admitRateGroup(rate: number | null | undefined): AdmitRateGroup {
  if (rate == null || !Number.isFinite(rate)) return "unknown";
  if (rate < 0.1) return "under_10";
  if (rate < 0.25) return "10_25";
  if (rate < 0.5) return "25_50";
  if (rate < 0.75) return "50_75";
  return "75_plus";
}

export function admitRateGroupLabel(group: AdmitRateGroup): string {
  switch (group) {
    case "under_10":
      return "Admit rate under 10%";
    case "10_25":
      return "Admit rate 10% to under 25%";
    case "25_50":
      return "Admit rate 25% to under 50%";
    case "50_75":
      return "Admit rate 50% to under 75%";
    case "75_plus":
      return "Admit rate 75% and up";
    case "unknown":
      return "Admit rate not reported";
  }
}

/** Short label for the jump list. */
export function admitRateGroupShortLabel(group: AdmitRateGroup): string {
  switch (group) {
    case "under_10":
      return "Under 10%";
    case "10_25":
      return "10% to <25%";
    case "25_50":
      return "25% to <50%";
    case "50_75":
      return "50% to <75%";
    case "75_plus":
      return "75%+";
    case "unknown":
      return "Not reported";
  }
}

export type MatchGroupKey = ScoreBand | AdmitRateGroup;

export type MatchViewGroup = {
  key: MatchGroupKey;
  /** DOM id for the group heading. */
  id: string;
  label: string;
  shortLabel: string;
  rows: ScoreBandMatchSchool[];
  /** Index of this group's first row in the flattened display order. */
  start: number;
};

export function matchGroupId(grouping: MatchGrouping, key: MatchGroupKey): string {
  return `match-${grouping === "admit" ? "admit" : "band"}-${key.replace(/_/g, "-")}`;
}

/**
 * Splits already-ranked rows into display groups. A stable partition: rows
 * keep their ranked order inside each group, so grouping by admit rate never
 * reorders colleges within a band. Empty groups are kept (count 0) so the
 * jump list can show them as empty.
 */
export function groupMatchRows(rows: ScoreBandMatchSchool[], grouping: MatchGrouping): MatchViewGroup[] {
  const sequence: readonly MatchGroupKey[] = grouping === "admit" ? ADMIT_RATE_GROUP_SEQUENCE : SCORE_BAND_SEQUENCE;
  const buckets = new Map<MatchGroupKey, ScoreBandMatchSchool[]>(sequence.map((key) => [key, []]));
  for (const row of rows) {
    const key = grouping === "admit" ? admitRateGroup(row.acceptanceRate) : row.bandEvaluation.band;
    buckets.get(key)!.push(row);
  }
  let start = 0;
  return sequence.map((key) => {
    const groupRows = buckets.get(key)!;
    const restricted = grouping === "admit" && key === "unknown" && groupRows.some((r) => r.admissionsNote);
    const group: MatchViewGroup = {
      key,
      id: matchGroupId(grouping, key),
      label: restricted ? "No comparable admit rate" : grouping === "admit" ? admitRateGroupLabel(key as AdmitRateGroup) : scoreBandLabel(key as ScoreBand),
      shortLabel: restricted ? "Not reported or not comparable" :
        grouping === "admit" ? admitRateGroupShortLabel(key as AdmitRateGroup) : scoreBandLabel(key as ScoreBand),
      rows: groupRows,
      start,
    };
    start += groupRows.length;
    return group;
  });
}

export function pageCount(total: number, size = MATCH_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / size));
}

export function clampPage(page: number, total: number, size = MATCH_PAGE_SIZE): number {
  if (!Number.isFinite(page)) return 1;
  return Math.min(Math.max(1, Math.floor(page)), pageCount(total, size));
}

export function pageForIndex(index: number, size = MATCH_PAGE_SIZE): number {
  return Math.floor(Math.max(0, index) / size) + 1;
}

export type MatchPageSection = {
  group: MatchViewGroup;
  rows: ScoreBandMatchSchool[];
  /** 1-based position of the first row shown, within the group. */
  from: number;
  to: number;
  continued: boolean;
};

/** The slice of the flattened, grouped list for one page, split back into its groups. */
export function pageSections(groups: MatchViewGroup[], page: number, size = MATCH_PAGE_SIZE): MatchPageSection[] {
  const total = groups.reduce((sum, group) => sum + group.rows.length, 0);
  const current = clampPage(page, total, size);
  const lo = (current - 1) * size;
  const hi = lo + size;
  const sections: MatchPageSection[] = [];
  for (const group of groups) {
    const gLo = Math.max(lo, group.start);
    const gHi = Math.min(hi, group.start + group.rows.length);
    if (gLo >= gHi) continue;
    sections.push({
      group,
      rows: group.rows.slice(gLo - group.start, gHi - group.start),
      from: gLo - group.start + 1,
      to: gHi - group.start,
      continued: gLo > group.start,
    });
  }
  return sections;
}

export type ScoreSkew = { band: ScoreBand; count: number; total: number };

/**
 * When one score group holds most of a long list, grouping by admit rate is
 * easier to scan. Returns null for short lists or balanced results.
 */
export function scoreSkew(rows: ScoreBandMatchSchool[], size = MATCH_PAGE_SIZE): ScoreSkew | null {
  if (rows.length <= size * 2) return null;
  const counts = new Map<ScoreBand, number>();
  for (const row of rows) counts.set(row.bandEvaluation.band, (counts.get(row.bandEvaluation.band) ?? 0) + 1);
  for (const band of SCORE_BAND_SEQUENCE) {
    if (band === "no_comparable_range") continue;
    const count = counts.get(band) ?? 0;
    if (count / rows.length >= 0.75) return { band, count, total: rows.length };
  }
  return null;
}

/* ------------------------------------------------------------------------ */
/* URL state                                                                 */
/* ------------------------------------------------------------------------ */

export type MatchViewState = {
  filters: MatchFilters;
  sortBy: ScoreBandSort;
  grouping: MatchGrouping;
  page: number;
};

export const DEFAULT_MATCH_VIEW: MatchViewState = {
  filters: DEFAULT_MATCH_FILTERS,
  sortBy: "position",
  grouping: "score",
  page: 1,
};

const CONTROLS: readonly SchoolControl[] = ["public", "private_nonprofit", "private_for_profit"];
const REGIONS: readonly Region[] = ["northeast", "midwest", "south", "west"];
const ADMIT_FILTERS: readonly Exclude<MatchFilters["admitRate"], "all">[] = ["under_25", "25_50", "50_plus"];
const TEST_POLICIES: readonly TestPolicySignal[] = ["effective_optional", "high_submit", "mostly_non_submitters"];
const CARNEGIE: readonly CarnegieBucket[] = ["doctoral", "masters", "baccalaureate", "associates", "special_focus"];
const SORTS: readonly ScoreBandSort[] = ["position", "admit_rate_desc", "admit_rate_asc", "name"];

function pick<T extends string, F extends string>(value: string | null, allowed: readonly T[], fallback: F): T | F {
  return value != null && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;
}

/** View params this module owns. Others (`code`, `scope`) are left alone. */
export const MATCH_VIEW_PARAMS = ["group", "page", "type", "region", "admit", "tests", "carnegie", "latest", "sort"] as const;

export function parseMatchViewState(search: string): MatchViewState {
  const params = new URLSearchParams(search);
  const page = Number(params.get("page"));
  return {
    filters: {
      ...DEFAULT_MATCH_FILTERS,
      control: pick(params.get("type"), CONTROLS, "all" as const),
      region: pick(params.get("region"), REGIONS, "all" as const),
      admitRate: pick(params.get("admit"), ADMIT_FILTERS, "all" as const),
      testPolicy: pick(params.get("tests"), TEST_POLICIES, "all" as const),
      carnegie: pick(params.get("carnegie"), CARNEGIE, "all" as const),
      currentOnly: params.get("latest") === "1",
    },
    sortBy: pick(params.get("sort"), SORTS, "position"),
    grouping: params.get("group") === "admit" ? "admit" : "score",
    page: Number.isInteger(page) && page > 1 ? page : 1,
  };
}

/** Returns `search` with this module's params rewritten; defaults are omitted. */
export function writeMatchViewState(search: string, state: MatchViewState): string {
  const params = new URLSearchParams(search);
  for (const key of MATCH_VIEW_PARAMS) params.delete(key);
  const { filters } = state;
  if (state.grouping === "admit") params.set("group", "admit");
  if (filters.control !== "all") params.set("type", filters.control);
  if (filters.region !== "all") params.set("region", filters.region);
  if (filters.admitRate !== "all") params.set("admit", filters.admitRate);
  if (filters.testPolicy !== "all") params.set("tests", filters.testPolicy);
  if (filters.carnegie !== "all") params.set("carnegie", filters.carnegie);
  if (filters.currentOnly) params.set("latest", "1");
  if (state.sortBy !== "position") params.set("sort", state.sortBy);
  if (state.page > 1) params.set("page", String(state.page));
  const out = params.toString();
  return out ? `?${out}` : "";
}

/* ------------------------------------------------------------------------ */
/* Published score figures                                                   */
/* ------------------------------------------------------------------------ */

export type Exam = "sat" | "act";

export type ScoreFigures = {
  p25: number | null;
  p50: number | null;
  p75: number | null;
  submitRate: number | null;
};

export type ScoreFigureStatus =
  | { kind: "ok" }
  | { kind: "not_submitted" }
  | { kind: "missing" }
  /** 25th above 75th: the range can't be read. */
  | { kind: "inverted" }
  /** Median outside the 25th–75th range: Match won't place a score against it. */
  | { kind: "median_outside" }
  /** Ordered, but a figure falls outside the test's scale. Scored as before; the range isn't shown. */
  | { kind: "off_scale" };

export function examFigures(school: ScoreBandMatchSchool, exam: Exam): ScoreFigures {
  return exam === "sat"
    ? {
        p25: school.satCompositeP25,
        p50: school.satCompositeP50,
        p75: school.satCompositeP75,
        submitRate: school.satSubmitRate,
      }
    : {
        p25: school.actCompositeP25,
        p50: school.actCompositeP50,
        p75: school.actCompositeP75,
        submitRate: school.actSubmitRate,
      };
}

const finite = (v: number | null): v is number => v != null && Number.isFinite(v);

/**
 * Mirrors the ordering checks `classifyScoreBandForScore` applies, so the
 * reason shown always agrees with the group a college landed in.
 */
export function scoreFigureStatus(figures: ScoreFigures, exam: Exam): ScoreFigureStatus {
  const { p25, p50, p75, submitRate } = figures;
  if (submitRate != null && submitRate <= 0) return { kind: "not_submitted" };
  if (!finite(p25) || !finite(p75)) return { kind: "missing" };
  if (p25 > p75) return { kind: "inverted" };
  if (p50 != null && (!finite(p50) || p50 < p25 || p50 > p75)) return { kind: "median_outside" };
  const [lo, hi] = SCORE_BOUNDS[exam];
  if ([p25, p50, p75].some((v) => finite(v) && (v < lo || v > hi))) return { kind: "off_scale" };
  return { kind: "ok" };
}

const EXAM_LABEL: Record<Exam, string> = { sat: "SAT", act: "ACT" };

/**
 * Figures in our extracted copy that can't all be right: an inverted range, a
 * median outside its range, a figure off the test's scale, or a submission
 * share above 100%. They are treated as problems in our copy, not as what the
 * college published, so Match never shows or prints the numbers. Scoring and
 * grouping are unchanged.
 */
export type FigureProblem = "conflict" | "off_scale" | "share";

export function figureProblem(figures: ScoreFigures, exam: Exam): FigureProblem | null {
  const kind = scoreFigureStatus(figures, exam).kind;
  if (kind === "inverted" || kind === "median_outside") return "conflict";
  if (kind === "off_scale") return "off_scale";
  if (kind === "not_submitted") return null;
  const share = figures.submitRate;
  if (share != null && (!Number.isFinite(share) || share > 1)) return "share";
  return null;
}

/** True when the 25th–75th range itself must not be shown. */
export function rangeUnavailable(figures: ScoreFigures, exam: Exam): boolean {
  const problem = figureProblem(figures, exam);
  return problem === "conflict" || problem === "off_scale";
}

/** True when the submission share is a real share that can be shown. */
export function shareShowable(figures: ScoreFigures, exam: Exam): boolean {
  const share = figures.submitRate;
  return figureProblem(figures, exam) == null && share != null && Number.isFinite(share) && share > 0 && share <= 1;
}

/** A plain explanation of a figure problem. Names no figures and assigns no blame. Null when the figures are fine. */
export function scoreFigureNote(figures: ScoreFigures, exam: Exam): string | null {
  const name = EXAM_LABEL[exam];
  switch (figureProblem(figures, exam)) {
    case "conflict":
      return `The ${name} figures in our copy conflict. We’ve left this comparison out. Check the original report.`;
    case "off_scale": {
      const [lo, hi] = SCORE_BOUNDS[exam];
      return `Some ${name} figures in our copy fall outside the ${lo}–${hi} scale, so we don’t show the range. Check the original report.`;
    }
    case "share":
      return `The ${name} submission share in our copy is above 100%, so we don’t show it. Check the original report.`;
    default:
      return null;
  }
}

/** The range as a short cell value. A suspect range reads "Range unavailable" and never prints its numbers. */
export function formatPublishedRange(figures: ScoreFigures, exam: Exam): string {
  const status = scoreFigureStatus(figures, exam);
  if (status.kind === "not_submitted") return "Not applicable";
  if (rangeUnavailable(figures, exam)) return "Range unavailable";
  const { p25, p50, p75 } = figures;
  if (finite(p25) && finite(p75)) return `${Math.round(p25)}–${Math.round(p75)}`;
  if (finite(p50)) return `${Math.round(p50)} median`;
  return "Not published";
}

/** Compact sub-line under a range: the submission share, or "Check original" when our copy has a problem. */
export function compactRangeNote(figures: ScoreFigures, exam: Exam): { text: string; flag: boolean } | null {
  const status = scoreFigureStatus(figures, exam);
  if (status.kind === "not_submitted") return { text: `0% submitted ${EXAM_LABEL[exam]}`, flag: false };
  if (figureProblem(figures, exam)) return { text: "Check original", flag: true };
  if (shareShowable(figures, exam)) {
    return { text: `${formatSubmitShare(figures.submitRate as number)} submitted`, flag: false };
  }
  return null;
}

/**
 * Why a college has no comparable range for the scores entered. Uses the
 * entered exams only; a college publishing just the other test says so.
 */
export function noComparableReason(
  school: ScoreBandMatchSchool,
  entered: { sat: boolean; act: boolean },
): string {
  const parts: string[] = [];
  for (const exam of ["sat", "act"] as const) {
    if (!entered[exam]) continue;
    const status = scoreFigureStatus(examFigures(school, exam), exam);
    const name = EXAM_LABEL[exam];
    if (status.kind === "not_submitted") parts.push(`0% submitted ${name}`);
    else if (status.kind === "missing") parts.push(`No ${name} range published`);
    else if (status.kind === "inverted" || status.kind === "median_outside") parts.push(`${name} range unavailable`);
  }
  const other = entered.sat && !entered.act ? "act" : entered.act && !entered.sat ? "sat" : null;
  if (other && scoreFigureStatus(examFigures(school, other), other).kind === "ok") {
    parts.push(`${EXAM_LABEL[other]} range published`);
  }
  return parts.length ? parts.join(" · ") : "No comparable range";
}
