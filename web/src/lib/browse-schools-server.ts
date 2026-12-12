import { sanitizeBrowserRow, type BrowserRow } from "./browser-search";
import {
  buildFallbackBrowserRow,
  classifyTestPolicyFromCdsFields,
  hasNoReportedTestScores,
  IPEDS_FALLBACK_FIELDS,
  parseSchoolsParam,
  type CdsTestPolicyFieldRow,
  type DirectoryRow,
  type ManifestFallbackRow,
  type ScorecardFallbackRow,
  type UnifiedFactRow,
} from "./browse-schools";
import { isCanonicalCdsYear } from "./format";
import { latestValidReport } from "./latest-report";
import { excludeHiddenQualityDocuments } from "./public-documents";
import { supabase } from "./supabase";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type UntypedSupabase = { from: (table: string) => any };

const BROWSER_SELECT_COLUMNS = [
  "document_id",
  "school_id",
  "school_name",
  "sub_institutional",
  "canonical_year",
  "year_start",
  "applied",
  "admitted",
  "enrolled_first_year",
  "acceptance_rate",
  "yield_rate",
  "undergrad_enrollment_scorecard",
  "scorecard_data_year",
  "retention_rate",
  "avg_net_price",
  "pell_rate",
  "sat_submit_rate",
  "act_submit_rate",
  "sat_composite_p25",
  "sat_composite_p50",
  "sat_composite_p75",
  "sat_ebrw_p25",
  "sat_ebrw_p50",
  "sat_ebrw_p75",
  "sat_math_p25",
  "sat_math_p50",
  "sat_math_p75",
  "act_composite_p25",
  "act_composite_p50",
  "act_composite_p75",
  "source_format",
  "data_quality_flag",
  "archive_url",
  "federal_baseline_available",
  "federal_source_mode",
].join(", ");

export async function loadBrowserRowsForSchools(schoolIds: string[]): Promise<{
  schools: string[];
  missing: string[];
  rows: BrowserRow[];
}> {
  const ordered = parseSchoolsParam(schoolIds.join(","));
  if (ordered.length === 0) {
    return { schools: [], missing: [], rows: [] };
  }

  const db = supabase as unknown as UntypedSupabase;

  const { data: browserData, error: browserError } = await db
    .from("school_browser_rows")
    .select(BROWSER_SELECT_COLUMNS)
    .in("school_id", ordered)
    .is("sub_institutional", null)
    .order("year_start", { ascending: false });

  if (browserError) {
    throw new Error(`school_browser_rows query failed: ${browserError.message}`, {
      cause: browserError,
    });
  }

  const rowBySchool = new Map<string, BrowserRow>();
  for (const raw of (browserData ?? []) as (BrowserRow & { year_start?: number })[]) {
    if (!rowBySchool.has(raw.school_id)) {
      rowBySchool.set(raw.school_id, sanitizeBrowserRow(raw));
    }
  }

  const missingFromBrowser = ordered.filter((slug) => !rowBySchool.has(slug));
  if (missingFromBrowser.length > 0) {
    const [dirRes, manifestRes, factsRes] = await Promise.all([
      db
        .from("institution_directory")
        .select("ipeds_id, school_id, school_name, undergraduate_enrollment")
        .in("school_id", missingFromBrowser),
      db
        .from("cds_manifest")
        .select(
          "document_id, school_id, school_name, ipeds_id, canonical_year, source_format, source_storage_path, data_quality_flag, removed_at",
        )
        .in("school_id", missingFromBrowser)
        .is("sub_institutional", null)
        .is("removed_at", null)
        .order("canonical_year", { ascending: false }),
      db
        .from("school_facts_unified")
        .select("school_id, ipeds_id, school_name, field_key, value_numeric, data_year")
        .in("school_id", missingFromBrowser)
        .in("field_key", [...IPEDS_FALLBACK_FIELDS]),
    ]);

    const dirBySchool = new Map<string, DirectoryRow>();
    for (const row of (dirRes.data ?? []) as DirectoryRow[]) {
      dirBySchool.set(row.school_id, row);
    }

    const docBySchool = new Map<string, ManifestFallbackRow>();
    // The school's latest valid report (#709); with none, the newest dated
    // document the site still lists.
    const listed = excludeHiddenQualityDocuments((manifestRes.data ?? []) as ManifestFallbackRow[]).filter(
      (row) => isCanonicalCdsYear(row.canonical_year),
    );
    for (const slug of missingFromBrowser) {
      const own = listed.filter((row) => row.school_id === slug);
      const latest = latestValidReport(own.map((row) => ({ ...row, sub_institutional: null }))) ?? own[0];
      if (latest) docBySchool.set(slug, latest);
    }

    const factsBySchool = new Map<string, UnifiedFactRow[]>();
    for (const row of (factsRes.data ?? []) as UnifiedFactRow[]) {
      const list = factsBySchool.get(row.school_id) ?? [];
      list.push(row);
      factsBySchool.set(row.school_id, list);
    }

    const ipedsIds = Array.from(
      new Set(
        missingFromBrowser
          .map(
            (slug) =>
              dirBySchool.get(slug)?.ipeds_id ??
              docBySchool.get(slug)?.ipeds_id ??
              factsBySchool.get(slug)?.[0]?.ipeds_id ??
              null,
          )
          .filter((id): id is string => Boolean(id)),
      ),
    );

    const scorecardByIpeds = new Map<string, ScorecardFallbackRow>();
    if (ipedsIds.length > 0) {
      const { data: scData } = await db
        .from("scorecard_summary")
        .select(
          "ipeds_id, school_name, scorecard_data_year, enrollment, avg_net_price, pell_grant_rate, retention_rate_ft",
        )
        .in("ipeds_id", ipedsIds);
      for (const row of (scData ?? []) as ScorecardFallbackRow[]) {
        scorecardByIpeds.set(row.ipeds_id, row);
      }
    }

    for (const slug of missingFromBrowser) {
      const directory = dirBySchool.get(slug) ?? null;
      const latestDoc = docBySchool.get(slug) ?? null;
      const facts = factsBySchool.get(slug) ?? [];
      const ipedsId = directory?.ipeds_id ?? latestDoc?.ipeds_id ?? facts[0]?.ipeds_id ?? null;
      const scorecard = ipedsId ? (scorecardByIpeds.get(ipedsId) ?? null) : null;
      const fallback = buildFallbackBrowserRow({
        schoolId: slug,
        directory,
        latestDoc,
        facts,
        scorecard,
      });
      if (fallback) {
        rowBySchool.set(slug, fallback);
      }
    }
  }

  // Enrich schools that report no SAT/ACT scores with source-backed CDS test policy (C.8A02 / C.802 / C.704)
  const blankTestSchoolIds = Array.from(rowBySchool.values())
    .filter(hasNoReportedTestScores)
    .map((r) => r.school_id);

  if (blankTestSchoolIds.length > 0) {
    const { data: policyData } = await db
      .from("cds_fields")
      .select("document_id, school_id, canonical_year, year_start, field_id, value_text")
      .in("school_id", blankTestSchoolIds)
      .in("field_id", ["C.704", "C.802", "C.8A02"])
      .gte("year_start", 2023);

    const fieldsBySchool = new Map<string, CdsTestPolicyFieldRow[]>();
    for (const f of (policyData ?? []) as CdsTestPolicyFieldRow[]) {
      const list = fieldsBySchool.get(f.school_id) ?? [];
      list.push(f);
      fieldsBySchool.set(f.school_id, list);
    }

    for (const sid of blankTestSchoolIds) {
      const row = rowBySchool.get(sid);
      if (!row) continue;
      const decision = classifyTestPolicyFromCdsFields(
        row.document_id,
        fieldsBySchool.get(sid) ?? [],
      );
      if (decision) {
        rowBySchool.set(sid, {
          ...row,
          test_policy: decision.policy,
          test_policy_source: decision.source,
        });
      }
    }
  }

  const rows: BrowserRow[] = [];
  const missing: string[] = [];
  for (const slug of ordered) {
    const row = rowBySchool.get(slug);
    if (row) {
      rows.push(row);
    } else {
      missing.push(slug);
    }
  }

  return { schools: ordered, missing, rows };
}
