// PRD 046: the two reads that were never cached, now one query per request
// instead of one per school. They stay uncached on purpose: caching an
// .in() batch would key the Data Cache by every combination of schools and
// break single-school `school:<id>` revalidation. The per-school cached reads
// (documents, coverage, federal facts, FSA) are untouched.

import { friendlyApiSupabase as supabase } from "../supabase-friendly-api";

type UntypedSupabase = { from: (table: string) => any };

export type BrowserRow = Record<string, any>;
export type MeritRow = Record<string, any>;

/** `failed` is true when the read errored or timed out: missing rows then mean "unknown", not "no data". */
export type BatchResult<T> = { rows: Map<string, T>; failed: boolean };

export const BATCH_TIMEOUT_MS = 8_000;
/**
 * Rows read per school. school_browser_rows holds one 2024+ primary row per
 * school and CDS year (two today), so 12 lasts past the 2034-35 cycle; a
 * batch that still fills its limit is topped up below, never cut short.
 */
export const BROWSER_ROWS_PER_SCHOOL = 12;

const BROWSER_SELECT =
  "document_id, school_id, school_name, canonical_year, year_start, source_format, data_quality_flag, archive_url, applied, admitted, enrolled_first_year, acceptance_rate, yield_rate, undergrad_enrollment_scorecard, scorecard_data_year, retention_rate, avg_net_price, pell_rate, sat_submit_rate, act_submit_rate, sat_composite_p25, sat_composite_p50, sat_composite_p75, act_composite_p25, act_composite_p50, act_composite_p75, ed_offered, ed_applicants, ed_admitted, ed_has_second_deadline, ea_offered, ea_restrictive, wait_list_policy, wait_list_offered, wait_list_accepted, wait_list_admitted, app_fee_amount, app_fee_waiver_offered, admission_strategy_card_quality";

/** Which counts a check against the school's file corrected or withheld (#708). */
const SOURCE_CHECK_SELECT = ", source_corrected, source_held";
/** Postgres "column does not exist": the label migration is not applied yet. */
const UNDEFINED_COLUMN = "42703";

const MERIT_SELECT =
  "school_id, school_name, canonical_year, archive_url, non_need_aid_share_first_year_ft, avg_non_need_grant_first_year_ft, non_need_aid_share_all_ft, avg_non_need_grant_all_ft, avg_need_grant_first_year_ft, avg_aid_package_first_year_ft, institutional_need_aid_nonresident, institutional_non_need_aid_nonresident, merit_profile_quality";

function db(): UntypedSupabase {
  return supabase as unknown as UntypedSupabase;
}

async function readBrowserRows(schoolIds: readonly string[]): Promise<{ data: BrowserRow[]; limit: number } | null> {
  const limit = schoolIds.length * BROWSER_ROWS_PER_SCHOOL;
  const read = (select: string) =>
    db()
      .from("school_browser_rows")
      .select(select)
      .in("school_id", schoolIds)
      .gte("year_start", 2024)
      .is("sub_institutional", null)
      .order("year_start", { ascending: false })
      // Deterministic among rows of one year: the same row wins on every request.
      .order("document_id", { ascending: false })
      .limit(limit)
      .abortSignal(AbortSignal.timeout(BATCH_TIMEOUT_MS));
  try {
    let { data, error } = await read(BROWSER_SELECT + SOURCE_CHECK_SELECT);
    // Before the migration the values are still right; only the label is missing.
    if (error?.code === UNDEFINED_COLUMN) ({ data, error } = await read(BROWSER_SELECT));
    if (error) {
      console.warn(`fetchBrowserFactsRows: ${error.message}`);
      return null;
    }
    return { data: (data ?? []) as BrowserRow[], limit };
  } catch (error) {
    console.warn(`fetchBrowserFactsRows: ${String(error)}`);
    return null;
  }
}

function keepNewest(out: Map<string, BrowserRow>, rows: BrowserRow[]) {
  // Rows arrive newest first, so the first row seen per school wins.
  for (const row of rows) {
    if (row.school_id && !out.has(row.school_id)) out.set(row.school_id, row);
  }
}

/**
 * Newest 2024+ whole-institution projected row per school. A failed read
 * reports failed: true and never throws. When the batch fills its limit, some
 * school's rows may have been cut off: the schools still missing get one
 * bounded follow-up query of their own.
 */
export async function fetchBrowserFactsRows(schoolIds: readonly string[]): Promise<BatchResult<BrowserRow>> {
  const rows = new Map<string, BrowserRow>();
  if (schoolIds.length === 0) return { rows, failed: false };
  const first = await readBrowserRows(schoolIds);
  if (!first) return { rows, failed: true };
  keepNewest(rows, first.data);
  if (first.data.length < first.limit) return { rows, failed: false };

  const missing = schoolIds.filter((id) => !rows.has(id));
  if (missing.length === 0) return { rows, failed: false };
  console.warn(`fetchBrowserFactsRows: batch hit its ${first.limit}-row limit; reading ${missing.length} school(s) again`);
  const second = await readBrowserRows(missing);
  if (!second) return { rows, failed: true };
  keepNewest(rows, second.data);
  return { rows, failed: false };
}

/** CDS C12: average high-school GPA of enrolled first-years, and the share who submitted one. */
export type C12Row = { avgHsGpa: number | null; hsGpaSubmitRate: number | null };

export const C12_FIELD_IDS = ["C.1201", "C.1202"] as const;
/**
 * cds_fields is keyed (document_id, schema_version, field_id), so a document
 * re-extracted under a newer schema holds one row per version. Four versions
 * per field is far more than any document has; a read that still fills the
 * limit is reported as failed rather than silently cut short.
 */
const C12_ROWS_PER_DOCUMENT = C12_FIELD_IDS.length * 4;
/** Floor so a one-document read still has room to see every schema version. */
const C12_MIN_LIMIT = 64;

/**
 * cds_fields.schema_version is text ("2024-25", "2025-26"). Compare its digit
 * runs as numbers so a "v10"-style version still beats "v2"; ties fall back to
 * plain string order.
 */
export function compareSchemaVersions(a: string, b: string): number {
  const pa = a.match(/\d+|\D+/g) ?? [];
  const pb = b.match(/\d+|\D+/g) ?? [];
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const x = pa[i];
    const y = pb[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x) ? Number(x) : null;
    const ny = /^\d+$/.test(y) ? Number(y) : null;
    if (nx != null && ny != null) {
      if (nx !== ny) return nx - ny;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function numberOrNull(value: unknown): number | null {
  if (value == null || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Same reading as queries.ts fetchAvgGpaBySchoolId: C.1202 may be stored as 0-1 or 0-100. */
function rateOrNull(value: unknown): number | null {
  const parsed = numberOrNull(value);
  if (parsed == null) return null;
  return parsed > 1 ? parsed / 100 : parsed;
}

/**
 * C12 GPA for a set of CDS documents in one bounded query, keyed by
 * document_id (the same filing the SAT/ACT bands come from). The newest
 * schema version wins per field. Only get_positioning_bands calls it.
 */
export async function fetchC12AvgGpaRows(documentIds: readonly string[]): Promise<BatchResult<C12Row>> {
  const rows = new Map<string, C12Row>();
  const ids = Array.from(new Set(documentIds.filter(Boolean)));
  if (ids.length === 0) return { rows, failed: false };
  const limit = Math.max(ids.length * C12_ROWS_PER_DOCUMENT, C12_MIN_LIMIT);
  try {
    // One row past the limit tells a full read (exactly `limit` rows, fine)
    // from a cut-short one (more rows than that exist).
    const { data, error } = await db()
      .from("cds_fields")
      .select("document_id, field_id, schema_version, value_num, value_text")
      .in("document_id", ids)
      .in("field_id", [...C12_FIELD_IDS])
      .order("document_id", { ascending: true })
      .order("schema_version", { ascending: false })
      .limit(limit + 1)
      .abortSignal(AbortSignal.timeout(BATCH_TIMEOUT_MS));
    if (error) {
      console.warn("fetchC12AvgGpaRows: query error");
      return { rows, failed: true };
    }
    const list = (data ?? []) as Array<Record<string, unknown>>;
    if (list.length > limit) {
      console.warn(`fetchC12AvgGpaRows: read passed its ${limit}-row limit`);
      return { rows, failed: true };
    }
    // Newest schema version per (document, field), compared numerically in JS:
    // the SQL order is text order and is only a hint.
    const newest = new Map<string, Record<string, unknown>>();
    for (const row of list) {
      const documentId = typeof row.document_id === "string" ? row.document_id : null;
      if (!documentId) continue;
      const key = `${documentId}:${String(row.field_id)}`;
      const held = newest.get(key);
      if (!held || compareSchemaVersions(String(row.schema_version ?? ""), String(held.schema_version ?? "")) > 0) {
        newest.set(key, row);
      }
    }
    for (const row of newest.values()) {
      const documentId = row.document_id as string;
      const current = rows.get(documentId) ?? { avgHsGpa: null, hsGpaSubmitRate: null };
      const raw = row.value_num ?? row.value_text;
      if (row.field_id === "C.1201") current.avgHsGpa = numberOrNull(raw);
      if (row.field_id === "C.1202") current.hsGpaSubmitRate = rateOrNull(raw);
      rows.set(documentId, current);
    }
    return { rows, failed: false };
  } catch (error) {
    console.warn(`fetchC12AvgGpaRows: ${error instanceof Error ? error.name : "error"}`);
    return { rows, failed: true };
  }
}

/** One merit profile row per school (school_merit_profile_cache is unique on school_id). */
export async function fetchMeritFactsRows(schoolIds: readonly string[]): Promise<BatchResult<MeritRow>> {
  const rows = new Map<string, MeritRow>();
  if (schoolIds.length === 0) return { rows, failed: false };
  try {
    const { data, error } = await db()
      .from("school_merit_profile")
      .select(MERIT_SELECT)
      .in("school_id", schoolIds)
      .limit(schoolIds.length)
      .abortSignal(AbortSignal.timeout(BATCH_TIMEOUT_MS));
    if (error) {
      console.warn(`fetchMeritFactsRows: ${error.message}`);
      return { rows, failed: true };
    }
    for (const row of (data ?? []) as MeritRow[]) {
      if (row.school_id && !rows.has(row.school_id)) rows.set(row.school_id, row);
    }
    return { rows, failed: false };
  } catch (error) {
    console.warn(`fetchMeritFactsRows: ${String(error)}`);
    return { rows, failed: true };
  }
}
