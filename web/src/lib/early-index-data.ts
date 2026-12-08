// PRD 042 Layer 4: the Quadfile Early Index. Two batched reads for every
// binding-ED school in data/early-rounds/ (school_browser_rows, then the
// cds_manifest rows those cite), cached for an hour. Each school is ranked on
// its newest row that passes every check; a school with no such row is listed
// as a holdout with the reason, never guessed.

import { unstable_cache } from "next/cache";
import { supabase } from "./supabase";
import { compareCdsYearDesc, isCanonicalCdsYear, storageUrl } from "./format";
import {
  EARLY_INDEX_PATH,
  EARLY_ROUNDS_LAST_VERIFIED,
  allBindingEdSchools,
  allEarlyActionOnlySchools,
  computeEarlyIndexMetrics,
  dec2025StatusLabel,
  dec2026StatusLabel,
  earlyRoundPath,
  earlyRoundPlanBadge,
  roundRate,
  type EarlyRoundSchool,
} from "./early-rounds";
import { SCHOOL_DATA_TAG } from "./school-cache-tags";
import { REPO_URL } from "./repo";

export const EARLY_INDEX_REVALIDATE_SECONDS = 3600;
export const EARLY_INDEX_TAG = "early-index";
export const ISSUE_651_URL = `${REPO_URL}/issues/651`;

/**
 * Newest CDS year the Index trusts without a hand check. A row from a later
 * year ranks only when index_audit.verified_date records that someone read
 * the archived source file and confirmed its year: that date is the gate.
 * #651 raised the worry that 2026-27 labels were mislabeled 2025-26 files.
 * The 2026-12-08 audit found the 2026-27 files for Carnegie Mellon,
 * Lafayette and Harvey Mudd are genuine Fall 2026 filings (every page header,
 * C1 and C21 name Fall 2026), so those three carry a verified_date and rank.
 *
 * The gate is per school, not per file: any verified_date also admits every
 * later year for that school. Schools audited against an older file
 * (Northeastern, Dartmouth, Barnard, Tulane, Tufts, Davidson) would rank a
 * new 2026-27 row without a fresh check. A school with no verified_date has
 * its 2026-27 row held out until someone checks it.
 */
export const EARLY_INDEX_MAX_YEAR_START = 2025;

/**
 * Schools whose binding Early Decision round is too new for any Common Data
 * Set year to report it (C21 covers the class that entered last fall).
 * Michigan began ED for fall 2026 entry; Florida, Florida State and USC
 * began it this cycle. WashU's 2026-27 change added Early Action, not ED.
 */
const NEW_BINDING_ED = new Set(["umich", "uf", "florida-state-university", "usc"]);

const HIDDEN_FLAGS = new Set(["wrong_file", "blank_template", "low_coverage"]);

export type BrowserIndexRow = {
  school_id: string;
  document_id: string | null;
  canonical_year: string | null;
  year_start: number | null;
  applied: number | null;
  admitted: number | null;
  ed_applicants: number | null;
  ed_admitted: number | null;
  data_quality_flag: string | null;
  archive_url: string | null;
};

export type ManifestIndexRow = {
  document_id: string;
  source_storage_path: string | null;
  source_format: string | null;
  source_url: string | null;
};

export type Dec2026Summary = {
  status: EarlyRoundSchool["dec_2026"]["status"];
  label: string;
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
  newPlan: boolean;
  eaInNonEdPool: boolean;
  auditNote: string | null;
  earlyIndex: number;
  edRate: number;
  nonEdRate: number;
  edShare: number;
  applied: number;
  admitted: number;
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
  holdouts: EarlyIndexHoldout[];
  earlyActionSchools: EarlyActionEntry[];
  /** True when the CDS read failed; the page then says so instead of showing an empty table. */
  loadError: boolean;
};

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
export function checkIndexRow(row: BrowserIndexRow, school: EarlyRoundSchool): RowCheck {
  const start = yearStartOf(row);
  if (start == null) {
    return {
      ok: false,
      reason: "Year unverified",
      detail: "The newest report on file has no confirmed academic year.",
      skippable: true,
    };
  }
  if (start > EARLY_INDEX_MAX_YEAR_START && !school.index_audit.verified_date) {
    return {
      ok: false,
      reason: "Year unverified",
      detail: `A report labeled ${row.canonical_year} is being checked against the original file.`,
      skippable: true,
    };
  }
  if (HIDDEN_FLAGS.has(row.data_quality_flag ?? "")) {
    return {
      ok: false,
      reason: "Report couldn't be read",
      detail: "The newest report could not be read reliably.",
      skippable: true,
    };
  }
  if (!row.ed_applicants || !row.ed_admitted || row.ed_applicants <= 0 || row.ed_admitted <= 0) {
    return {
      ok: false,
      reason: "Missing early decision counts",
      detail: "The report doesn't give usable early decision applicant and admit counts.",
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
      detail: "Early decision counts are larger than the totals they belong to, so the row is held for a check.",
      skippable: false,
    };
  }
  return { ok: true };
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
  const ranked: Omit<EarlyIndexRow, "rank">[] = [];
  const holdouts: EarlyIndexHoldout[] = [];

  for (const school of schools) {
    if (school.route_kind !== "early-decision") continue;
    const base = { schoolId: school.school_id, name: school.display_name, pagePath: earlyRoundPath(school.school_id) };
    if (school.index_audit.holdout_reason) {
      holdouts.push({ ...base, reason: "Held for a source check", detail: school.index_audit.holdout_reason });
      continue;
    }
    // Real years newest first; "unknown" and malformed years last (#651).
    const rows = [...(bySchool.get(school.school_id) ?? [])].sort((a, b) =>
      compareCdsYearDesc(a.canonical_year, b.canonical_year),
    );
    if (rows.length === 0) {
      holdouts.push({
        ...base,
        reason: "No Common Data Set on file",
        detail: "No recent Common Data Set report with admissions counts is in the archive.",
      });
      continue;
    }
    let chosen: BrowserIndexRow | null = null;
    let firstFailure: RowCheck | null = null;
    for (const row of rows) {
      const check = checkIndexRow(row, school);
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
      if (NEW_BINDING_ED.has(school.school_id)) {
        holdouts.push({
          ...base,
          reason: "New early decision plan",
          detail: "Its binding early decision round is new this cycle, so no Common Data Set year reports it yet.",
        });
      } else {
        holdouts.push({ ...base, reason: failure.reason, detail: school.index_audit.audit_note ?? failure.detail });
      }
      continue;
    }
    const metrics = computeEarlyIndexMetrics({
      applied: chosen.applied,
      admitted: chosen.admitted,
      edApplicants: chosen.ed_applicants,
      edAdmitted: chosen.ed_admitted,
    });
    const doc = chosen.document_id ? manifestById.get(chosen.document_id) : undefined;
    const year = chosen.canonical_year as string;
    ranked.push({
      ...base,
      officialName: school.official_name,
      institutionType: school.institution_type,
      planBadge: earlyRoundPlanBadge(school),
      newPlan: school.plan_change_2026_27 != null,
      eaInNonEdPool: school.index_audit.ea_in_non_ed_pool,
      auditNote: school.index_audit.audit_note,
      earlyIndex: metrics.earlyIndex as number,
      edRate: metrics.edRate as number,
      nonEdRate: metrics.nonEdRate as number,
      edShare: metrics.edShare as number,
      applied: chosen.applied as number,
      admitted: chosen.admitted as number,
      edApplicants: chosen.ed_applicants as number,
      edAdmitted: chosen.ed_admitted as number,
      cdsYear: year,
      yearPagePath: `/schools/${school.school_id}/${year}`,
      sourceUrl: storageUrl(doc?.source_storage_path ?? null) ?? doc?.source_url ?? chosen.archive_url ?? null,
      sourceLabel: fileLabel(doc?.source_storage_path ?? null, doc?.source_format ?? null),
      dec2025Label: dec2025StatusLabel(school.dec_2025),
      dec2026: dec2026Summary(school),
    });
  }

  ranked.sort((a, b) => b.earlyIndex - a.earlyIndex || a.name.localeCompare(b.name));
  const rows = ranked.map((row, index) => ({ ...row, rank: index + 1 }));
  holdouts.sort((a, b) => a.name.localeCompare(b.name));

  return {
    lastVerified,
    rows,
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
  "school_id, document_id, canonical_year, year_start, applied, admitted, ed_applicants, ed_admitted, data_quality_flag, archive_url";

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
    .select("document_id, source_storage_path, source_format, source_url")
    .in("document_id", documentIds)
    .limit(2000);
  if (manifest.error) throw new Error(`early index manifest rows: ${manifest.error.message}`);
  return { browserRows, manifestRows: (manifest.data ?? []) as ManifestIndexRow[] };
}

const cachedIndexRows = unstable_cache(
  async (schoolIds: string[]) => readIndexRows(schoolIds),
  ["early-index-rows-v1"],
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

/** One school's ranked row, or null. */
export async function earlyIndexRowFor(schoolId: string): Promise<{ row: EarlyIndexRow; total: number } | null> {
  const data = await loadEarlyIndex();
  const row = data.rows.find((item) => item.schoolId === schoolId);
  return row ? { row, total: data.rows.length } : null;
}

export { EARLY_INDEX_PATH };
