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
  // IPEDS reports percentage points, including 1 for one percent.
  return value >= 0 && value <= 100 ? value / 100 : null;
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

  const rates = new Set(["yield_rate_total", "admit_rate_total", "act_submit_rate",
    "sat_submit_rate", "retention_rate_full_time", "pell_grant_rate"]);
  const usable = facts.filter((row) => {
    const value = toFiniteNumber(row.value_numeric);
    return value != null && (!rates.has(row.field_key) || percentToFraction(value) != null);
  });
  const latestFact = new Map<string, UnifiedFactRow>();
  for (const row of usable) {
    const prev = latestFact.get(row.field_key);
    if (!prev || (row.data_year ?? 0) > (prev.data_year ?? 0)) {
      latestFact.set(row.field_key, row);
    }
  }
  // Years of the IPEDS facts that actually reach the row, for an honest label.
  const usedYears = new Set<number>();
  let usedUnknownYear = false;
  const noteYear = (year: number | null | undefined) => {
    if (year == null) usedUnknownYear = true;
    else usedYears.add(year);
  };
  const factNum = (key: string): number | null => {
    const row = latestFact.get(key);
    const value = toFiniteNumber(row?.value_numeric);
    if (value != null) noteYear(row?.data_year);
    return value;
  };

  // Same-year lookup. Rows without a data_year never pair with anything: we
  // cannot show that they describe the same cohort.
  const byYear = new Map<number, Map<string, number>>();
  for (const row of usable) {
    const value = toFiniteNumber(row.value_numeric);
    if (row.data_year == null || value == null) continue;
    const year = byYear.get(row.data_year) ?? new Map<string, number>();
    year.set(row.field_key, value);
    byYear.set(row.data_year, year);
  }
  const yearsDesc = [...byYear.keys()].sort((a, b) => b - a);
  const latestYearWith = (ok: (y: Map<string, number>) => boolean): number | null =>
    yearsDesc.find((y) => ok(byYear.get(y)!)) ?? null;

  const schoolName =
    directory?.school_name ??
    latestDoc?.school_name ??
    scorecard?.school_name ??
    facts[0]?.school_name ??
    schoolId;

  const validAdmit = (y: Map<string, number>) => {
    const app = y.get("applicants_total");
    const adm = y.get("admissions_total");
    return app != null && app > 0 && adm != null && adm >= 0 && adm <= app;
  };
  const validYield = (y: Map<string, number>) => {
    const adm = y.get("admissions_total");
    const enr = y.get("enrolled_total");
    return adm != null && adm > 0 && enr != null && enr >= 0 && enr <= adm;
  };

  // Acceptance and yield are only derived from counts filed for the same IPEDS
  // year. Otherwise we use the rate IPEDS published, which is one year's figure.
  const admitYear = latestYearWith(validAdmit);
  const yieldYear = latestYearWith(validYield);
  // Show the counts from one cohort so applied/admitted/enrolled read together.
  const cohortYear = admitYear ?? yieldYear ?? latestYearWith((y) =>
    ["applicants_total", "admissions_total", "enrolled_total"].some((key) => y.has(key)),
  );
  const cohort = cohortYear != null ? byYear.get(cohortYear)! : null;
  const cohortNum = (key: string): number | null => {
    if (!cohort) return factNum(key);
    const value = cohort.get(key) ?? null;
    if (value != null) noteYear(cohortYear);
    return value;
  };

  const applied = cohortNum("applicants_total");
  const admitted = cohortNum("admissions_total");
  const enrolled = cohortNum("enrolled_total");

  let acceptanceRate: number | null;
  if (admitYear != null) {
    const y = byYear.get(admitYear)!;
    acceptanceRate = y.get("admissions_total")! / y.get("applicants_total")!;
    noteYear(admitYear);
  } else {
    acceptanceRate = percentToFraction(factNum("admit_rate_total"));
  }

  let yieldRate: number | null;
  if (yieldYear != null && (cohortYear == null || yieldYear === cohortYear)) {
    const y = byYear.get(yieldYear)!;
    yieldRate = y.get("enrolled_total")! / y.get("admissions_total")!;
    noteYear(yieldYear);
  } else {
    // A same-year yield exists only for a cohort other than the one shown:
    // prefer the published rate for the shown cohort, then the derived one.
    const published = cohort?.get("yield_rate_total");
    if (published != null) {
      yieldRate = percentToFraction(published);
      noteYear(cohortYear);
    } else if (yieldYear != null) {
      const y = byYear.get(yieldYear)!;
      yieldRate = y.get("enrolled_total")! / y.get("admissions_total")!;
      noteYear(yieldYear);
    } else {
      yieldRate = percentToFraction(factNum("yield_rate_total"));
    }
  }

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

  const satSubmitRate = percentToFraction(factNum("sat_submit_rate"));
  const actSubmitRate = percentToFraction(factNum("act_submit_rate"));
  const satEbrwP25 = factNum("sat_ebrw_p25");
  const satEbrwP50 = factNum("sat_ebrw_p50");
  const satEbrwP75 = factNum("sat_ebrw_p75");
  const satMathP25 = factNum("sat_math_p25");
  const satMathP50 = factNum("sat_math_p50");
  const satMathP75 = factNum("sat_math_p75");
  const actP25 = factNum("act_composite_p25");
  const actP50 = factNum("act_composite_p50");
  const actP75 = factNum("act_composite_p75");

  // Label the IPEDS years the row's values come from: "IPEDS 2024" for one
  // year, "IPEDS 2022–2024" when values span years, so the row never claims a
  // single cohort it does not have. Undated values add no year.
  const sortedYears = [...usedYears].sort((a, b) => a - b);
  const datedLabel =
    sortedYears.length === 0
      ? usedUnknownYear
        ? "IPEDS (year not stated)"
        : null
      : sortedYears.length === 1
        ? `IPEDS ${sortedYears[0]}`
        : `IPEDS ${sortedYears[0]}–${sortedYears[sortedYears.length - 1]}`;

  const ipedsLabel = usedUnknownYear && sortedYears.length
    ? `${datedLabel} (some years not stated)`
    : datedLabel;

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
    canonical_year: ipedsLabel ?? (scorecard ? "Scorecard" : latestCdsYear ?? "Directory"),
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
    sat_submit_rate: satSubmitRate,
    act_submit_rate: actSubmitRate,
    // Do not sum EBRW + Math percentiles into a synthetic composite percentile
    sat_composite_p25: null,
    sat_composite_p50: null,
    sat_composite_p75: null,
    sat_ebrw_p25: satEbrwP25,
    sat_ebrw_p50: satEbrwP50,
    sat_ebrw_p75: satEbrwP75,
    sat_math_p25: satMathP25,
    sat_math_p50: satMathP50,
    sat_math_p75: satMathP75,
    act_composite_p25: actP25,
    act_composite_p50: actP50,
    act_composite_p75: actP75,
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
