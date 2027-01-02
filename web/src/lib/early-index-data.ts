// PRD 042 Layer 4: the Quadfile Early Index. Two batched reads for every
// binding-ED school in data/early-rounds/ (school_browser_rows, then the
// cds_manifest rows those cite), cached for an hour. Each school is ranked on
// its newest row that passes every check; a school with no such row is listed
// as a holdout with the reason, never guessed.

import { septemberOnly } from "./annual-links";
import { approvedEd, cdsHistory, type HistoryManifest } from "./cds-history";
import { unstable_cache } from "next/cache";
import { supabase } from "./supabase";
import { compareCdsYearDesc, isCanonicalCdsYear, storageUrl } from "./format";
import {
  EARLY_INDEX_PATH,
  EARLY_ROUNDS_LAST_VERIFIED,
  allBindingEdSchools,
  allEarlyActionOnlySchools,
  computeEarlyIndexMetrics,
  computeEdShareOfClass,
  dec2025StatusLabel,
  dec2026Figures,
  dec2026ShortFigure,
  dec2026StatusLabel,
  earlyRoundPath,
  earlyRoundPlanBadge,
  roundIsApproximate,
  roundRate,
  roundScope,
  type C21CohortStatus,
  type EarlyRoundSchool,
  type EdShareOfClass,
  type PlanType,
  type QbInC21,
} from "./early-rounds";
import { saneEnrolledFirstYear } from "./admission-strategy";
import { SCHOOL_DATA_TAG } from "./school-cache-tags";
import { REPO_URL } from "./repo";
import {
  buildEarlyIndexTrend,
  TREND_BASELINE_YEAR,
  type BaselineCounts,
  type EarlyIndexTrend,
} from "./early-index-trend";
import { baselinePlans, baselineSourceReadings, plans2025Overrides } from "./early-index-baseline";

export const EARLY_INDEX_REVALIDATE_SECONDS = 3600;
export const EARLY_INDEX_TAG = "early-index";
export const ISSUE_651_URL = `${REPO_URL}/issues/651`;

/**
 * Newest CDS year the Index trusts without a hand check. A row from a later
 * year ranks only when index_audit records that someone read that year's
 * archived source file and confirmed its year: verified_date says when, and
 * verified_cds_year says which year it vouches for. #651 raised the worry
 * that 2026-27 labels were mislabeled 2025-26 files. The 2026-12-08 audit
 * found the 2026-27 files for Carnegie Mellon, Lafayette and Harvey Mudd are
 * genuine Fall 2026 filings (every page header, C1 and C21 name Fall 2026),
 * so those three carry verified_cds_year "2026-27" and rank.
 *
 * The gate is per year: a school audited against its 2025-26 file (Dartmouth,
 * Barnard, Tulane, Tufts, Davidson) still holds out a new 2026-27 row until
 * someone checks that file too.
 */
export const EARLY_INDEX_MAX_YEAR_START = 2025;

const HIDDEN_FLAGS = new Set(["wrong_file", "blank_template", "low_coverage"]);

export type BrowserIndexRow = {
  school_id: string;
  document_id: string | null;
  canonical_year: string | null;
  year_start: number | null;
  applied: number | null;
  admitted: number | null;
  enrolled_first_year?: number | null;
  ed_applicants: number | null;
  ed_admitted: number | null;
  data_quality_flag: string | null;
  archive_url: string | null;
};

export type ManifestIndexRow = HistoryManifest & {
  document_id: string;
  source_storage_path: string | null;
  source_format: string | null;
  source_url: string | null;
};

export type Dec2026Summary = {
  status: EarlyRoundSchool["dec_2026"]["status"];
  label: string;
  /** The short public figure ("29.6%", "551 admitted"), or null before any figure is out. */
  figure: string | null;
  /** The narrower pool the figures cover ("Georgia residents"), or null for every applicant. */
  pool: string | null;
  approximate: boolean;
  when: string | null;
  rate: number | null;
  admitted: number | null;
  applications: number | null;
  sourceUrl: string | null;
};

export type EarlyIndexRow = {
  rank: number;
  schoolId: string;
  name: string;
  officialName: string;
  institutionType: EarlyRoundSchool["institution_type"];
  planBadge: string;
  planType: PlanType | null;
  qbInC21: QbInC21 | null;
  c21CohortStatus: C21CohortStatus | null;
  newPlan: boolean;
  eaInNonEdPool: boolean;
  auditNote: string | null;
  earlyIndex: number;
  ppGap: number | null;
  oddsRatio: number | null;
  edRate: number;
  nonEdRate: number;
  edShare: number;
  edShareOfClass: EdShareOfClass | null;
  applied: number;
  admitted: number;
  enrolledFirstYear: number | null;
  edApplicants: number;
  edAdmitted: number;
  cdsYear: string;
  yearPagePath: string;
  sourceUrl: string | null;
  sourceLabel: string;
  pagePath: string;
  dec2025Label: string;
  dec2026: Dec2026Summary;
};

export type HoldoutReason =
  | "Missing early decision counts"
  | "Year unverified"
  | "Counts don't add up"
  | "Report couldn't be read"
  | "No Common Data Set on file"
  | "New early decision plan"
  | "Held for a source check";

export type EarlyIndexHoldout = {
  schoolId: string;
  name: string;
  reason: HoldoutReason;
  detail: string;
  pagePath: string;
};

export type EarlyActionEntry = {
  schoolId: string;
  name: string;
  officialName: string;
  planBadge: string;
  planLabel: string;
  pagePath: string;
  dec2025: EarlyRoundSchool["dec_2025"] & { statusLabel: string; rate: number | null };
  dec2026: Dec2026Summary;
};

export type EarlyIndexData = {
  lastVerified: string;
  rows: EarlyIndexRow[];
  rows2025_26: EarlyIndexRow[];
  holdouts: EarlyIndexHoldout[];
  earlyActionSchools: EarlyActionEntry[];
  /** True when the CDS read failed; the page then says so instead of showing an empty table. */
  loadError: boolean;
};

/** Holdout detail for a binding-ED round too new for any Common Data Set year. */
export function newBindingEdDetail(firstFall: number): string {
  return `Its binding Early Decision round began with applicants for fall ${firstFall}, so no Common Data Set year reports it yet.`;
}

function fileLabel(path: string | null, format: string | null): string {
  const ext = (path ?? "").split(".").pop()?.toLowerCase() ?? "";
  if (ext === "xlsx" || ext === "xls" || format?.includes("xlsx")) return "XLSX";
  if (ext === "docx" || ext === "doc" || format?.includes("docx")) return "DOCX";
  if (ext === "html" || ext === "htm" || format?.includes("html")) return "HTML";
  return "PDF";
}

function yearStartOf(row: BrowserIndexRow): number | null {
  if (!isCanonicalCdsYear(row.canonical_year)) return null;
  return row.year_start ?? Number(row.canonical_year.slice(0, 4));
}

export function dec2026Summary(school: EarlyRoundSchool): Dec2026Summary {
  const round = school.dec_2026;
  return {
    status: round.status,
    label: dec2026StatusLabel(round),
    figure: dec2026Figures(round) ? dec2026ShortFigure(round) : null,
    pool: roundScope(round)?.pool ?? null,
    approximate: roundIsApproximate(round),
    when: round.scheduled_or_released,
    rate: roundRate(round),
    admitted: round.admitted,
    applications: round.applications,
    sourceUrl: round.source_url,
  };
}

/**
 * `skippable` failures (an unverified year label, an unreadable file) let the
 * Index fall back to the school's next labeled year. Missing or conflicting
 * counts never do: an older year of a school whose newest counts are broken
 * is held out with it (#651: Duke and Cornell).
 */
type RowCheck = { ok: true } | { ok: false; reason: HoldoutReason; detail: string; skippable: boolean };

/** Why a projected row can or cannot be ranked. */
export function checkIndexRow(row: BrowserIndexRow, school: EarlyRoundSchool, doc?: ManifestIndexRow): RowCheck {
  // A held C21 cannot be paired with this filing's C1, even when the
  // browser projection still has two plausible counts. Use the same decision
  // as the specialist history and annual page, including its source identity.
  if (doc && row.document_id === doc.document_id && row.canonical_year) {
    const history = cdsHistory(school.school_id, [doc]);
    if (approvedEd(history, doc.document_id, row.canonical_year) === null) {
      return {
        ok: false,
        reason: "Held for a source check",
        detail: history.find(d => d.topic === "C21")?.reason ?? "The reports do not establish a comparable Early Decision rate.",
        skippable: false,
      };
    }
  }
  const start = yearStartOf(row);
  if (start == null) {
    return {
      ok: false,
      reason: "Year unverified",
      detail: "The newest report on file has no confirmed academic year.",
      skippable: true,
    };
  }
  const audit = school.index_audit;
  const yearVerified = Boolean(audit.verified_date) && audit.verified_cds_year === row.canonical_year;
  if (start > EARLY_INDEX_MAX_YEAR_START && !yearVerified) {
    return {
      ok: false,
      reason: "Year unverified",
      detail: `A report labeled ${row.canonical_year} is being checked against the original file.`,
      skippable: true,
    };
  }
  // Name the year: a school page shows older CDS figures right beside this line.
  const year = (row.canonical_year as string).replace("-", "–");
  if (HIDDEN_FLAGS.has(row.data_quality_flag ?? "")) {
    return {
      ok: false,
      reason: "Report couldn't be read",
      detail: `Its ${year} Common Data Set could not be read reliably.`,
      skippable: true,
    };
  }
  if (!row.ed_applicants || !row.ed_admitted || row.ed_applicants <= 0 || row.ed_admitted <= 0) {
    return {
      ok: false,
      reason: "Missing early decision counts",
      detail: `Its ${year} Common Data Set doesn’t give usable early decision applicant and admit counts.`,
      skippable: false,
    };
  }
  const metrics = computeEarlyIndexMetrics({
    applied: row.applied,
    admitted: row.admitted,
    edApplicants: row.ed_applicants,
    edAdmitted: row.ed_admitted,
  });
  if (metrics.earlyIndex == null) {
    return {
      ok: false,
      reason: "Counts don't add up",
      detail: `Its ${year} Common Data Set lists early decision counts larger than the totals they belong to, so the row is held for a check.`,
      skippable: false,
    };
  }
  return { ok: true };
}

function buildRankedRow(
  school: EarlyRoundSchool,
  chosen: BrowserIndexRow,
  manifestById: Map<string, ManifestIndexRow>,
): Omit<EarlyIndexRow, "rank"> {
  const metrics = computeEarlyIndexMetrics({
    applied: chosen.applied,
    admitted: chosen.admitted,
    edApplicants: chosen.ed_applicants,
    edAdmitted: chosen.ed_admitted,
  });
  const doc = chosen.document_id ? manifestById.get(chosen.document_id) : undefined;
  const year = chosen.canonical_year as string;
  const enrolledFirstYear = saneEnrolledFirstYear(
    chosen.enrolled_first_year ?? null,
    chosen.admitted,
    chosen.applied,
  );
  const edShareOfClass = computeEdShareOfClass({
    cdsYear: year,
    applied: chosen.applied,
    admitted: chosen.admitted,
    enrolledFirstYear,
    edAdmitted: chosen.ed_admitted,
    exactEdEnrolled: school.index_audit.c21_ed_enrolled,
  });
  return {
    schoolId: school.school_id,
    name: school.display_name,
    pagePath: earlyRoundPath(school.school_id),
    officialName: school.official_name,
    institutionType: school.institution_type,
    planBadge: earlyRoundPlanBadge(school),
    planType: school.plan_type,
    qbInC21: school.qb_in_c21,
    c21CohortStatus: school.index_audit.c21_cohort_status,
    newPlan: school.plan_change_2026_27 != null,
    eaInNonEdPool: school.index_audit.ea_in_non_ed_pool,
    auditNote: septemberOnly(school.index_audit.audit_note) && school.index_audit.verified_cds_year !== year
      ? null : school.index_audit.audit_note,
    earlyIndex: metrics.earlyIndex as number,
    ppGap: metrics.ppGap,
    oddsRatio: metrics.oddsRatio,
    edRate: metrics.edRate as number,
    nonEdRate: metrics.nonEdRate as number,
    edShare: metrics.edShare as number,
    edShareOfClass,
    applied: chosen.applied as number,
    admitted: chosen.admitted as number,
    enrolledFirstYear,
    edApplicants: chosen.ed_applicants as number,
    edAdmitted: chosen.ed_admitted as number,
    cdsYear: year,
    yearPagePath: `/schools/${school.school_id}/${year}`,
    sourceUrl: storageUrl(doc?.source_storage_path ?? null) ?? doc?.source_url ?? chosen.archive_url ?? null,
    sourceLabel: fileLabel(doc?.source_storage_path ?? null, doc?.source_format ?? null),
    dec2025Label: dec2025StatusLabel(school.dec_2025),
    dec2026: dec2026Summary(school),
  };
}

/**
 * Pure: rank binding-ED schools from projected rows and manifest rows.
 * Exported for tests; the page calls loadEarlyIndex().
 */
export function buildEarlyIndex(
  schools: readonly EarlyRoundSchool[],
  browserRows: readonly BrowserIndexRow[],
  manifestRows: readonly ManifestIndexRow[],
  lastVerified: string = EARLY_ROUNDS_LAST_VERIFIED,
  earlyActionSchools: readonly EarlyRoundSchool[] = allEarlyActionOnlySchools(),
): EarlyIndexData {
  const bySchool = new Map<string, BrowserIndexRow[]>();
  for (const row of browserRows) {
    const list = bySchool.get(row.school_id) ?? [];
    list.push(row);
    bySchool.set(row.school_id, list);
  }
  const manifestById = new Map(manifestRows.map((doc) => [doc.document_id, doc]));
  const manifestFor = (row: BrowserIndexRow) => row.document_id ? manifestById.get(row.document_id) : undefined;
  const ranked: Omit<EarlyIndexRow, "rank">[] = [];
  const ranked2025: Omit<EarlyIndexRow, "rank">[] = [];
  const holdouts: EarlyIndexHoldout[] = [];

  for (const school of schools) {
    if (school.route_kind !== "early-decision") continue;
    const base = { schoolId: school.school_id, name: school.display_name, pagePath: earlyRoundPath(school.school_id) };
    if (school.index_audit.holdout_reason) {
      holdouts.push({ ...base, reason: "Held for a source check", detail: school.index_audit.holdout_reason });
      continue;
    }
    // Real years newest first; "unknown" and malformed years last (#651).
    const schoolRows = [...(bySchool.get(school.school_id) ?? [])].sort((a, b) =>
      compareCdsYearDesc(a.canonical_year, b.canonical_year),
    );
    if (schoolRows.length === 0 && school.ed_first_entry_fall == null) {
      holdouts.push({
        ...base,
        reason: "No Common Data Set on file",
        detail: "No recent Common Data Set report with admissions counts is in the archive.",
      });
      continue;
    }
    let chosen: BrowserIndexRow | null = null;
    let firstFailure: RowCheck | null = null;
    for (const row of schoolRows) {
      const check = checkIndexRow(row, school, manifestFor(row));
      if (check.ok) {
        chosen = row;
        break;
      }
      firstFailure ??= check;
      if (!check.skippable) break;
    }
    if (!chosen) {
      const failure = firstFailure as Extract<RowCheck, { ok: false }>;
      // No Common Data Set year can report a round this new, whatever else is wrong with the row.
      if (school.ed_first_entry_fall != null) {
        holdouts.push({
          ...base,
          reason: "New early decision plan",
          detail: school.index_audit.audit_note ?? newBindingEdDetail(school.ed_first_entry_fall),
        });
      } else {
        // audit_note is a ranking caveat (UChicago's EA pool), not why the school is held out.
        holdouts.push({ ...base, reason: failure.reason, detail: failure.detail });
      }
      continue;
    }
    ranked.push(buildRankedRow(school, chosen, manifestById));
    const row2025 = schoolRows.find((r) => r.canonical_year === "2025-26");
    if (row2025 && checkIndexRow(row2025, school, manifestFor(row2025)).ok) {
      ranked2025.push(buildRankedRow(school, row2025, manifestById));
    }
  }

  ranked.sort((a, b) => b.earlyIndex - a.earlyIndex || a.name.localeCompare(b.name));
  const rows = ranked.map((row, index) => ({ ...row, rank: index + 1 }));
  ranked2025.sort((a, b) => b.earlyIndex - a.earlyIndex || a.name.localeCompare(b.name));
  const rows2025_26 = ranked2025.map((row, index) => ({ ...row, rank: index + 1 }));
  holdouts.sort((a, b) => a.name.localeCompare(b.name));

  return {
    lastVerified,
    rows,
    rows2025_26,
    holdouts,
    earlyActionSchools: earlyActionSchools.map((school) => ({
      schoolId: school.school_id,
      name: school.display_name,
      officialName: school.official_name,
      planBadge: earlyRoundPlanBadge(school),
      planLabel: school.early_plan_label,
      pagePath: earlyRoundPath(school.school_id),
      dec2025: { ...school.dec_2025, statusLabel: dec2025StatusLabel(school.dec_2025), rate: roundRate(school.dec_2025) },
      dec2026: dec2026Summary(school),
    })),
    loadError: false,
  };
}

type UntypedSupabase = { from: (table: string) => any };

const BROWSER_SELECT =
  "school_id, document_id, canonical_year, year_start, applied, admitted, enrolled_first_year, ed_applicants, ed_admitted, data_quality_flag, archive_url";

async function readIndexRows(schoolIds: string[]): Promise<{
  browserRows: BrowserIndexRow[];
  manifestRows: ManifestIndexRow[];
}> {
  const db = supabase as unknown as UntypedSupabase;
  const browser = await db
    .from("school_browser_rows")
    .select(BROWSER_SELECT)
    .in("school_id", schoolIds)
    .is("sub_institutional", null)
    .limit(2000);
  if (browser.error) throw new Error(`early index browser rows: ${browser.error.message}`);
  const browserRows = (browser.data ?? []) as BrowserIndexRow[];
  const documentIds = Array.from(
    new Set(browserRows.map((row) => row.document_id).filter((id): id is string => Boolean(id))),
  );
  if (documentIds.length === 0) return { browserRows, manifestRows: [] };
  const manifest = await db
    .from("cds_manifest")
    .select("document_id, school_id, school_name, canonical_year, participation_status, removed_at, data_quality_flag, source_storage_path, source_format, source_url")
    .in("document_id", documentIds)
    .limit(2000);
  if (manifest.error) throw new Error(`early index manifest rows: ${manifest.error.message}`);
  return { browserRows, manifestRows: (manifest.data ?? []) as ManifestIndexRow[] };
}

const cachedIndexRows = unstable_cache(
  async (schoolIds: string[]) => readIndexRows(schoolIds),
  ["early-index-rows-v3"],
  { revalidate: EARLY_INDEX_REVALIDATE_SECONDS, tags: [EARLY_INDEX_TAG, SCHOOL_DATA_TAG] },
);

/** The whole Index: never throws, so the page and every school page can call it. */
export async function loadEarlyIndex(): Promise<EarlyIndexData> {
  const schools = allBindingEdSchools();
  try {
    const { browserRows, manifestRows } = await cachedIndexRows(schools.map((school) => school.school_id));
    return buildEarlyIndex(schools, browserRows, manifestRows);
  } catch (error) {
    console.warn(`loadEarlyIndex: ${String(error)}`);
    return { ...buildEarlyIndex(schools, [], []), holdouts: [], loadError: true };
  }
}

export type EarlyIndexEntry =
  | { kind: "ranked"; row: EarlyIndexRow; total: number }
  | { kind: "holdout"; holdout: EarlyIndexHoldout };

/** One school's ranked row, or why it is held out, or null (not an Index school, or the read failed). */
export async function earlyIndexRowFor(schoolId: string): Promise<EarlyIndexEntry | null> {
  const data = await loadEarlyIndex();
  const row = data.rows.find((item) => item.schoolId === schoolId);
  if (row) return { kind: "ranked", row, total: data.rows.length };
  const holdout = data.holdouts.find((item) => item.schoolId === schoolId);
  return holdout ? { kind: "holdout", holdout } : null;
}

export { EARLY_INDEX_PATH };

// ── 2019-20 baseline for the trend chart ────────────────────────────────────

const TREND_METRICS = ["applicants", "admitted", "enrolled", "ed_applicants", "ed_admitted"] as const;

type TrendYearRead = {
  school_id: string;
  metric_key: (typeof TREND_METRICS)[number];
  value_numeric: number | null;
  source_document_id: string | null;
};

/** Pure: school_trend_years rows for one CDS year → counts per school. Exported for tests. */
export function baselineCountsFromTrendRows(rows: readonly TrendYearRead[]): Map<string, BaselineCounts> {
  const out = new Map<string, BaselineCounts>();
  for (const row of rows) {
    const entry =
      out.get(row.school_id) ??
      ({
        schoolId: row.school_id,
        applied: null,
        admitted: null,
        enrolled: null,
        edApplicants: null,
        edAdmitted: null,
        documentId: row.source_document_id,
      } satisfies BaselineCounts);
    const value = row.value_numeric == null ? null : Number(row.value_numeric);
    if (row.metric_key === "applicants") entry.applied = value;
    else if (row.metric_key === "admitted") entry.admitted = value;
    else if (row.metric_key === "enrolled") entry.enrolled = value;
    else if (row.metric_key === "ed_applicants") entry.edApplicants = value;
    else if (row.metric_key === "ed_admitted") entry.edAdmitted = value;
    out.set(row.school_id, entry);
  }
  return out;
}

async function readBaselineRows(schoolIds: string[]): Promise<TrendYearRead[]> {
  const db = supabase as unknown as UntypedSupabase;
  const result = await db
    .from("school_trend_years")
    .select("school_id, metric_key, value_numeric, source_document_id")
    .eq("source", "cds")
    .eq("academic_year", TREND_BASELINE_YEAR)
    .eq("gate_status", "passed")
    .in("metric_key", [...TREND_METRICS])
    .in("school_id", schoolIds)
    .limit(1000);
  if (result.error) throw new Error(`early index trend rows: ${result.error.message}`);
  return (result.data ?? []) as TrendYearRead[];
}

const cachedBaselineRows = unstable_cache(
  async (schoolIds: string[]) => readBaselineRows(schoolIds),
  ["early-index-trend-baseline-v1"],
  { revalidate: EARLY_INDEX_REVALIDATE_SECONDS, tags: [EARLY_INDEX_TAG, SCHOOL_DATA_TAG] },
);

/** The trend chart's data, built from the same 2025-26 rows the table shows. Never throws: null hides the chart. */
export async function loadEarlyIndexTrend(data: EarlyIndexData): Promise<EarlyIndexTrend | null> {
  if (data.loadError || data.rows2025_26.length === 0) return null;
  try {
    const rows = await cachedBaselineRows(data.rows2025_26.map((row) => row.schoolId).sort());
    const trend = buildEarlyIndexTrend({
      rows2025_26: data.rows2025_26,
      baseline: baselineCountsFromTrendRows(rows),
      sourceReadings: baselineSourceReadings(),
      plans2019: baselinePlans(),
      plans2025: plans2025Overrides(),
    });
    // Ranked only on an older report: named, so the skip list covers every ranked college.
    const in2025 = new Set(data.rows2025_26.map((row) => row.schoolId));
    const olderOnly = data.rows
      .filter((row) => !in2025.has(row.schoolId))
      .map((row) => ({ schoolId: row.schoolId, name: row.name, reason: "No 2025–26 row in the table" as const }));
    return {
      ...trend,
      skipped: [...trend.skipped, ...olderOnly].sort((a, b) => a.name.localeCompare(b.name)),
    };
  } catch (error) {
    console.warn(`loadEarlyIndexTrend: ${String(error)}`);
    return null;
  }
}
