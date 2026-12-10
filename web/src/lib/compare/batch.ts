// PRD 046: the two reads that were never cached, now one query per request
// instead of one per school. They stay uncached on purpose: caching an
// .in() batch would key the Data Cache by every combination of schools and
// break single-school `school:<id>` revalidation. The per-school cached reads
// (documents, coverage, federal facts, FSA) are untouched.

import { friendlyApiSupabase as supabase } from "../supabase-friendly-api";

type UntypedSupabase = { from: (table: string) => any };

export type BrowserRow = Record<string, any>;
export type MeritRow = Record<string, any>;

export const BATCH_TIMEOUT_MS = 8_000;
/** school_browser_rows keeps a handful of 2024+ primary rows per school; this bounds a bad day. */
const BROWSER_ROWS_PER_SCHOOL = 4;

const BROWSER_SELECT =
  "document_id, school_id, school_name, canonical_year, year_start, source_format, data_quality_flag, archive_url, applied, admitted, enrolled_first_year, acceptance_rate, yield_rate, undergrad_enrollment_scorecard, scorecard_data_year, retention_rate, avg_net_price, pell_rate, sat_submit_rate, act_submit_rate, sat_composite_p25, sat_composite_p50, sat_composite_p75, act_composite_p25, act_composite_p50, act_composite_p75, ed_offered, ed_applicants, ed_admitted, ed_has_second_deadline, ea_offered, ea_restrictive, wait_list_policy, wait_list_offered, wait_list_accepted, wait_list_admitted, app_fee_amount, app_fee_waiver_offered, admission_strategy_card_quality";

const MERIT_SELECT =
  "school_id, school_name, canonical_year, archive_url, non_need_aid_share_first_year_ft, avg_non_need_grant_first_year_ft, non_need_aid_share_all_ft, avg_non_need_grant_all_ft, avg_need_grant_first_year_ft, avg_aid_package_first_year_ft, institutional_need_aid_nonresident, institutional_non_need_aid_nonresident, merit_profile_quality";

function db(): UntypedSupabase {
  return supabase as unknown as UntypedSupabase;
}

/** Newest 2024+ whole-institution projected row per school. A failed read is an empty map, never a thrown batch. */
export async function fetchBrowserFactsRows(schoolIds: readonly string[]): Promise<Map<string, BrowserRow>> {
  const out = new Map<string, BrowserRow>();
  if (schoolIds.length === 0) return out;
  try {
    const { data, error } = await db()
      .from("school_browser_rows")
      .select(BROWSER_SELECT)
      .in("school_id", schoolIds)
      .gte("year_start", 2024)
      .is("sub_institutional", null)
      .order("year_start", { ascending: false })
      .limit(schoolIds.length * BROWSER_ROWS_PER_SCHOOL)
      .abortSignal(AbortSignal.timeout(BATCH_TIMEOUT_MS));
    if (error) {
      console.warn(`fetchBrowserFactsRows: ${error.message}`);
      return out;
    }
    // Rows arrive newest first, so the first row seen per school wins.
    for (const row of (data ?? []) as BrowserRow[]) {
      if (row.school_id && !out.has(row.school_id)) out.set(row.school_id, row);
    }
  } catch (error) {
    console.warn(`fetchBrowserFactsRows: ${String(error)}`);
  }
  return out;
}

/** One merit profile row per school (the view is unique on school_id). */
export async function fetchMeritFactsRows(schoolIds: readonly string[]): Promise<Map<string, MeritRow>> {
  const out = new Map<string, MeritRow>();
  if (schoolIds.length === 0) return out;
  try {
    const { data, error } = await db()
      .from("school_merit_profile")
      .select(MERIT_SELECT)
      .in("school_id", schoolIds)
      .limit(schoolIds.length)
      .abortSignal(AbortSignal.timeout(BATCH_TIMEOUT_MS));
    if (error) {
      console.warn(`fetchMeritFactsRows: ${error.message}`);
      return out;
    }
    for (const row of (data ?? []) as MeritRow[]) {
      if (row.school_id && !out.has(row.school_id)) out.set(row.school_id, row);
    }
  } catch (error) {
    console.warn(`fetchMeritFactsRows: ${String(error)}`);
  }
  return out;
}
