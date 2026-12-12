import { releaseMonth, retainedReleaseId, type ScorecardReleaseStamp } from "./scorecard-release";
import {
  sanitizeBrowserRow,
  type BrowserFilter,
  type BrowserRow,
  type BrowserSort,
} from "./browser-search";
import { isCanonicalCdsYear, storageUrl } from "./format";

export const MAX_COMPARE_SCHOOLS = 25;

export type DirectoryRow = {
  ipeds_id: string | null;
  school_id: string;
  school_name: string;
  undergraduate_enrollment: number | null;
};

export type ManifestFallbackRow = {
  document_id: string;
  school_id: string;
  school_name: string | null;
  ipeds_id: string | null;
  canonical_year: string | null;
  source_format: string | null;
  source_storage_path: string | null;
  data_quality_flag: string | null;
  removed_at: string | null;
};

export type UnifiedFactRow = {
  school_id: string;
  ipeds_id: string | null;
  school_name: string | null;
  field_key: string;
  value_numeric: number | string | null;
  data_year: number | null;
};

export type ScorecardFallbackRow = ScorecardReleaseStamp & {
  ipeds_id: string;
  school_name: string | null;
  scorecard_data_year?: string | null;
  enrollment: number | null;
  avg_net_price: number | null;
  pell_grant_rate: number | string | null;
  retention_rate_ft: number | string | null;
};

export type CdsTestPolicyFieldRow = {
  document_id: string;
  school_id: string;
  canonical_year: string;
  year_start: number;
  field_id: string;
  value_text: string | null;
};

export type TestPolicyDecision = {
  policy: "test_blind";
  source: {
    field: string;
    year: string;
    value: string;
  };
};

export function hasNoReportedTestScores(row: BrowserRow): boolean {
  return (
    row.sat_composite_p25 == null &&
    row.sat_composite_p75 == null &&
    row.sat_ebrw_p25 == null &&
    row.sat_math_p25 == null &&
    row.act_composite_p25 == null &&
    row.sat_submit_rate == null &&
    row.act_submit_rate == null
  );
}

function classifySingleDocTestPolicy(
  fields: CdsTestPolicyFieldRow[],
): { kind: "test_blind" | "considers"; field: string; value: string } | null {
  const byId = new Map<string, string>();
  for (const f of fields) {
    const text = (f.value_text ?? "").trim();
    if (text) byId.set(f.field_id, text);
  }

  for (const fid of ["C.8A02", "C.802"]) {
    const raw = byId.get(fid);
    if (!raw) continue;
    const v = raw.toLowerCase();
    if (
      v.includes("test-blind") ||
      v.includes("test-free") ||
      v.includes("not used") ||
      (v.includes("not consider") && !v.includes("but considered"))
    ) {
      return { kind: "test_blind", field: fid, value: raw };
    }
    if (
      v.includes("required") ||
      v.includes("considered") ||
      v.includes("recommended") ||
      v.includes("optional")
    ) {
      return { kind: "considers", field: fid, value: raw };
    }
  }

  const c704 = byId.get("C.704");
  if (c704) {
    const v = c704.toLowerCase();
    if (v.includes("not consider")) {
      return { kind: "test_blind", field: "C.704", value: c704 };
    }
    if (
      v.includes("very important") ||
      v.includes("important") ||
      v.includes("considered")
    ) {
      return { kind: "considers", field: "C.704", value: c704 };
    }
  }

  return null;
}

/**
 * Determine whether a school with blank SAT/ACT scores is explicitly test-blind
 * according to CDS policy fields (C.8A02, C.802, C.704). Checks the current
 * document first, and only falls back to the most recent prior CDS year when
 * the current document has no policy field extracted.
 */
export function classifyTestPolicyFromCdsFields(
  currentDocumentId: string,
  fields: CdsTestPolicyFieldRow[],
): TestPolicyDecision | null {
  if (fields.length === 0) return null;

  const currentFields = fields.filter((f) => f.document_id === currentDocumentId);
  const currentDecision = classifySingleDocTestPolicy(currentFields);
  if (currentDecision) {
    if (currentDecision.kind === "test_blind") {
      return {
        policy: "test_blind",
        source: {
          field: currentDecision.field,
          year: currentFields[0]?.canonical_year ?? "",
          value: currentDecision.value,
        },
      };
    }
    return null;
  }

  const byDoc = new Map<
    string,
    { yearStart: number; canonicalYear: string; rows: CdsTestPolicyFieldRow[] }
  >();
  for (const f of fields) {
    if (f.document_id === currentDocumentId) continue;
    const entry = byDoc.get(f.document_id);
    if (entry) {
      entry.rows.push(f);
    } else {
      byDoc.set(f.document_id, {
        yearStart: f.year_start,
        canonicalYear: f.canonical_year,
        rows: [f],
      });
    }
  }

  const priorDocs = Array.from(byDoc.values()).sort(
    (a, b) => b.yearStart - a.yearStart,
  );
  for (const doc of priorDocs) {
    const decision = classifySingleDocTestPolicy(doc.rows);
    if (!decision) continue;
    if (decision.kind === "test_blind") {
      return {
        policy: "test_blind",
        source: {
          field: decision.field,
          year: doc.canonicalYear,
          value: decision.value,
        },
      };
    }
    return null;
  }

  return null;
}

export const IPEDS_FALLBACK_FIELDS = [
  "applicants_total",
  "admissions_total",
  "enrolled_total",
  "admit_rate_total",
  "yield_rate_total",
  "undergraduate_enrollment",
  "retention_rate_full_time",
  "pell_grant_rate",
  "sat_submit_rate",
  "act_submit_rate",
  "sat_ebrw_p25",
  "sat_ebrw_p50",
  "sat_ebrw_p75",
  "sat_math_p25",
  "sat_math_p50",
  "sat_math_p75",
  "act_composite_p25",
  "act_composite_p50",
  "act_composite_p75",
] as const;

const NUMERIC_BROWSER_FIELDS = new Set<string>([
  "applied",
  "admitted",
  "enrolled_first_year",
  "acceptance_rate",
  "yield_rate",
  "undergrad_enrollment_scorecard",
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
]);

/**
 * Parse a comma-separated `?schools=` parameter into deduplicated canonical school slugs,
 * preserving requested order and capping at MAX_COMPARE_SCHOOLS.
 */
export function parseSchoolsParam(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const slug = part.trim().toLowerCase();
    if (!slug || !/^[a-z0-9-]+$/.test(slug) || seen.has(slug)) continue;
    seen.add(slug);
    out.push(slug);
    if (out.length >= MAX_COMPARE_SCHOOLS) break;
  }
  return out;
}

/**
 * Read `?schools=` from a query string using URLSearchParams (supports repeated keys or comma-separated values).
 */
export function readSchoolsFromSearch(search: string): string[] {
  const params = new URLSearchParams(search);
  const all = params.getAll("schools");
  if (all.length === 0) return [];
  return parseSchoolsParam(all.join(","));
}

function toFiniteNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function percentToFraction(value: number | null): number | null {
  if (value == null) return null;
  return value > 1 ? value / 100 : value;
}

export function buildFallbackBrowserRow(input: {
  schoolId: string;
  directory?: DirectoryRow | null;
  latestDoc?: ManifestFallbackRow | null;
  facts?: UnifiedFactRow[];
  scorecard?: ScorecardFallbackRow | null;
}): BrowserRow | null {
  const { schoolId, directory, latestDoc, facts = [], scorecard } = input;
  if (!directory && !latestDoc && facts.length === 0 && !scorecard) return null;

  const latestFact = new Map<string, UnifiedFactRow>();
  for (const row of facts) {
    const prev = latestFact.get(row.field_key);
    if (!prev || (row.data_year ?? 0) > (prev.data_year ?? 0)) {
      latestFact.set(row.field_key, row);
    }
  }
  const factNum = (key: string): number | null => toFiniteNumber(latestFact.get(key)?.value_numeric);

  const schoolName =
    directory?.school_name ??
    latestDoc?.school_name ??
    scorecard?.school_name ??
    facts[0]?.school_name ??
    schoolId;

  const applied = factNum("applicants_total");
  const admitted = factNum("admissions_total");
  const enrolled = factNum("enrolled_total");

  const acceptanceRate =
    applied != null && applied > 0 && admitted != null && admitted >= 0 && admitted <= applied
      ? admitted / applied
      : percentToFraction(factNum("admit_rate_total"));

  const yieldRate =
    admitted != null && admitted > 0 && enrolled != null && enrolled >= 0 && enrolled <= admitted
      ? enrolled / admitted
      : percentToFraction(factNum("yield_rate_total"));

  const retentionRate =
    toFiniteNumber(scorecard?.retention_rate_ft) ??
    percentToFraction(factNum("retention_rate_full_time"));

  const pellRate =
    toFiniteNumber(scorecard?.pell_grant_rate) ??
    percentToFraction(factNum("pell_grant_rate"));

  const undergradEnrollment =
    toFiniteNumber(scorecard?.enrollment) ??
    toFiniteNumber(directory?.undergraduate_enrollment) ??
    factNum("undergraduate_enrollment");

  const ipedsYear = facts.reduce<number | null>(
    (best, row) => (row.data_year != null && (best == null || row.data_year > best) ? row.data_year : best),
    null,
  );

  const latestCdsYear = isCanonicalCdsYear(latestDoc?.canonical_year) ? latestDoc.canonical_year : null;
  // PRD 050: a school the current release dropped keeps its values, and the
  // row's provenance label (also in the CSV export) says which release.
  const retained = retainedReleaseId(scorecard);
  const baseline = latestCdsYear ? `Latest CDS ${latestCdsYear} · IPEDS baseline` : "IPEDS / Scorecard baseline";
  const provenance = retained
    ? `${baseline} · Scorecard values from the ${releaseMonth(retained)} release`
    : baseline;
  const archivedDocUrl = latestDoc?.source_storage_path ? storageUrl(latestDoc.source_storage_path) : null;

  return sanitizeBrowserRow({
    document_id: `ipeds-fallback:${schoolId}`,
    school_id: schoolId,
    school_name: schoolName,
    sub_institutional: provenance,
    canonical_year: ipedsYear ? `IPEDS ${ipedsYear}` : latestCdsYear ?? "IPEDS",
    applied,
    admitted,
    enrolled_first_year: enrolled,
    acceptance_rate: acceptanceRate,
    yield_rate: yieldRate,
    undergrad_enrollment_scorecard: undergradEnrollment,
    scorecard_data_year: retained ? null : (scorecard?.scorecard_data_year ?? null),
    retention_rate: retentionRate,
    avg_net_price: toFiniteNumber(scorecard?.avg_net_price),
    pell_rate: pellRate,
    sat_submit_rate: percentToFraction(factNum("sat_submit_rate")),
    act_submit_rate: percentToFraction(factNum("act_submit_rate")),
    // Do not sum EBRW + Math percentiles into a synthetic composite percentile
    sat_composite_p25: null,
    sat_composite_p50: null,
    sat_composite_p75: null,
    sat_ebrw_p25: factNum("sat_ebrw_p25"),
    sat_ebrw_p50: factNum("sat_ebrw_p50"),
    sat_ebrw_p75: factNum("sat_ebrw_p75"),
    sat_math_p25: factNum("sat_math_p25"),
    sat_math_p50: factNum("sat_math_p50"),
    sat_math_p75: factNum("sat_math_p75"),
    act_composite_p25: factNum("act_composite_p25"),
    act_composite_p50: factNum("act_composite_p50"),
    act_composite_p75: factNum("act_composite_p75"),
    source_format: archivedDocUrl ? (latestDoc?.source_format ?? "ipeds") : "ipeds",
    data_quality_flag: null,
    archive_url: archivedDocUrl ?? `/schools/${schoolId}`,
    federal_baseline_available: true,
    federal_source_mode: "ipeds_baseline_only",
  });
}

export function rowMatchesFilters(row: BrowserRow, filters: BrowserFilter[]): boolean {
  for (const filter of filters) {
    const raw = row[filter.field as keyof BrowserRow];
    const populated = raw !== null && raw !== undefined && raw !== "";
    if (filter.op === "is blank") {
      if (populated) return false;
      continue;
    }
    if (filter.op === "is not blank") {
      if (!populated) return false;
      continue;
    }
    if (!populated || filter.value == null) return false;

    if (NUMERIC_BROWSER_FIELDS.has(filter.field)) {
      const left = Number(raw);
      const right = Number(filter.value);
      if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
      if (filter.op === "=" && left !== right) return false;
      if (filter.op === "!=" && left === right) return false;
      if (filter.op === ">" && !(left > right)) return false;
      if (filter.op === ">=" && !(left >= right)) return false;
      if (filter.op === "<" && !(left < right)) return false;
      if (filter.op === "<=" && !(left <= right)) return false;
    } else {
      const left = String(raw);
      const right = String(filter.value);
      if (filter.op === "=" && left !== right) return false;
      if (filter.op === "!=" && left === right) return false;
    }
  }
  return true;
}

export function sortBrowserRows(
  rows: BrowserRow[],
  sort: BrowserSort | null,
  orderedSchoolIds?: string[],
): BrowserRow[] {
  if (!sort) {
    if (!orderedSchoolIds?.length) return rows;
    const rank = new Map(orderedSchoolIds.map((slug, idx) => [slug, idx]));
    return rows.toSorted((a, b) => {
      const ra = rank.get(a.school_id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.school_id) ?? Number.MAX_SAFE_INTEGER;
      return ra - rb;
    });
  }

  const direction = sort.direction === "desc" ? -1 : 1;
  const isNumeric = NUMERIC_BROWSER_FIELDS.has(sort.field);

  return rows.toSorted((a, b) => {
    const av = a[sort.field as keyof BrowserRow];
    const bv = b[sort.field as keyof BrowserRow];
    const aEmpty = av === null || av === undefined || av === "";
    const bEmpty = bv === null || bv === undefined || bv === "";
    if (aEmpty && bEmpty) return a.school_name.localeCompare(b.school_name);
    if (aEmpty) return 1;
    if (bEmpty) return -1;

    if (isNumeric) {
      const diff = (Number(av) - Number(bv)) * direction;
      if (diff !== 0) return diff;
    } else {
      const diff = String(av).localeCompare(String(bv)) * direction;
      if (diff !== 0) return diff;
    }
    return a.school_name.localeCompare(b.school_name);
  });
}
