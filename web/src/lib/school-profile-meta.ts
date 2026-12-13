import { pct } from "./acceptance-rate-copy";
import { storageUrl } from "./format";
import { latestValidReport } from "./latest-report";
import type { SchoolControl } from "./metric-band";
import type { TrendMetricKey, SchoolTrendYearRow } from "./trend-years";
import type { InstitutionCoverage, ManifestRow, ScorecardSummary, SchoolFactUnifiedRow } from "./types";

function newestLabel(
  facts: readonly Pick<SchoolFactUnifiedRow, "field_key" | "value_label" | "data_year">[] | null | undefined,
  key: string,
): string | null {
  return (
    (facts ?? [])
      .filter((f) => f.field_key === key && f.value_label != null && f.value_label.trim() !== "")
      .sort((a, b) => a.data_year - b.data_year)
      .at(-1)
      ?.value_label?.trim() ?? null
  );
}

function newestPositiveNumber(
  facts: readonly Pick<SchoolFactUnifiedRow, "field_key" | "value_numeric" | "data_year">[] | null | undefined,
  key: string,
): number | null {
  const row = (facts ?? [])
    .filter((f) => f.field_key === key && f.value_numeric != null && Number.isFinite(f.value_numeric) && f.value_numeric > 0)
    .sort((a, b) => a.data_year - b.data_year)
    .at(-1);
  return row?.value_numeric ?? null;
}

/** Translate IPEDS urbanicity locale codes ("Town: Fringe", "City: Small") into plain English. */
export function formatLocaleSetting(rawLocale: string | null | undefined): string | null {
  if (!rawLocale) return null;
  const norm = rawLocale.trim().toLowerCase();
  if (norm.startsWith("city: large")) return "Major city";
  if (norm.startsWith("city: midsize")) return "Midsize city";
  if (norm.startsWith("city: small")) return "Small city";
  if (norm.startsWith("city")) return "City";
  if (norm.startsWith("suburb")) return "Suburban";
  if (norm.startsWith("town")) return "Town";
  if (norm.startsWith("rural")) return "Rural";
  return null;
}

/**
 * Family-facing institutional characteristics shown in the Paper Folio Masthead.
 * Never prints technical identifiers (IPEDS UNITID or Carnegie codes).
 */
export function schoolCharacteristics({
  location,
  control,
  federalFacts,
  coverage,
  scorecard,
  administrativeUnit = false,
}: {
  location: string | null;
  control: SchoolControl;
  federalFacts?: readonly Pick<SchoolFactUnifiedRow, "field_key" | "value_label" | "value_numeric" | "data_year">[] | null;
  coverage?: Pick<InstitutionCoverage, "undergraduate_enrollment"> | null;
  scorecard?: Pick<ScorecardSummary, "enrollment"> | null;
  administrativeUnit?: boolean;
}): string[] {
  const items: string[] = [];
  if (location) items.push(location);

  const sector = newestLabel(federalFacts, "sector")?.toLowerCase() ?? "";
  const rawControl = newestLabel(federalFacts, "control")?.toLowerCase() ?? "";
  const controlWord =
    control === "public" || rawControl.startsWith("public")
      ? "Public"
      : rawControl.includes("not-for-profit") || rawControl.includes("nonprofit")
        ? "Private nonprofit"
        : rawControl.includes("for-profit")
          ? "Private for-profit"
          : control === "private" || rawControl.includes("private")
            ? "Private nonprofit"
            : null;
  const levelWord = /4-year|four-year/.test(sector)
    ? "4-year"
    : /2-year|two-year/.test(sector)
      ? "2-year"
      : null;

  if (controlWord && levelWord) items.push(`${controlWord} · ${levelWord}`);
  else if (controlWord) items.push(controlWord);
  else if (levelWord) items.push(levelWord);

  if (!administrativeUnit) {
    const undergrad =
      newestPositiveNumber(federalFacts, "undergraduate_enrollment") ??
      scorecard?.enrollment ??
      coverage?.undergraduate_enrollment ??
      null;
    if (undergrad != null && undergrad > 0) {
      items.push(`${Math.round(undergrad).toLocaleString("en-US")} undergraduates`);
    }
  }

  const setting = formatLocaleSetting(newestLabel(federalFacts, "locale"));
  if (setting) items.push(setting);

  return items;
}

/** Technical federal identifiers moved out of the primary masthead for researchers. */
export function researcherIdentifiers({
  ipedsId,
  carnegieCode,
}: {
  ipedsId?: string | null;
  carnegieCode?: number | string | null;
}): Array<{ label: string; value: string }> {
  const out: Array<{ label: string; value: string }> = [];
  if (ipedsId) out.push({ label: "IPEDS ID", value: String(ipedsId) });
  if (carnegieCode != null && String(carnegieCode).trim() !== "") {
    out.push({ label: "Carnegie basic classification", value: String(carnegieCode) });
  }
  return out;
}

export type LatestOriginalReportAction = {
  href: string;
  year: string;
  formatLabel: string;
  isDirectFile: boolean;
  schoolId: string;
  sourceFormat: string | null;
};

function shortFileTypeLabel(format: string | null | undefined, storagePath: string | null | undefined): string {
  const cleanPath = storagePath?.split(/[?#]/)[0]?.toLowerCase() ?? "";
  const ext = cleanPath.includes(".") ? cleanPath.slice(cleanPath.lastIndexOf(".") + 1) : "";
  const effective = ext || (format ?? "").toLowerCase();
  if (effective === "xlsx" || effective === "xls") return "XLSX";
  if (effective === "csv") return "CSV";
  if (effective === "docx" || effective === "doc") return "DOCX";
  if (effective === "html" || effective === "htm") return "HTML";
  if (effective.startsWith("pdf")) return "PDF";
  return "Source file";
}

/**
 * Direct one-click link to a school's latest valid original CDS report (#709).
 * Uses `latestValidReport` so quarantined/wrong files are excluded and federal-only
 * Directory pages never pretend to link an original CDS file.
 */
export function latestOriginalReportAction(
  docs: readonly Pick<
    ManifestRow,
    "canonical_year" | "sub_institutional" | "data_quality_flag" | "extraction_status" | "document_id" | "source_storage_path" | "source_url" | "source_format" | "school_id"
  >[],
): LatestOriginalReportAction | null {
  const best = latestValidReport([...docs]);
  if (!best || !best.canonical_year) return null;
  const direct = storageUrl(best.source_storage_path);
  const href = direct ?? best.source_url ?? null;
  if (!href) return null;
  return {
    href,
    year: best.canonical_year,
    formatLabel: shortFileTypeLabel(best.source_format, best.source_storage_path),
    isDirectFile: Boolean(direct),
    schoolId: best.school_id ?? "",
    sourceFormat: best.source_format,
  };
}

export type EarlyDecisionSpotlight = {
  fall: number;
  academicYear: string;
  edRateText: string;
  edCountsText: string;
  edAdmitShareText: string;
  edAdmitShareDetail: string;
  overallRateText: string;
  overallCountsText: string;
  planLabel: string;
  earlyDecisionHref: string;
  hasEdCaution?: boolean;
};

function cdsMap(rows: readonly SchoolTrendYearRow[], metric: TrendMetricKey): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    if (r.metric_key !== metric || r.source !== "cds" || r.gate_status !== "passed" || r.value_numeric == null) continue;
    out.set(r.year_start, r.value_numeric);
  }
  return out;
}

/**
 * Verified binding Early Decision spotlight rendered when a school has a served
 * /early-decision page and passed same-fall C1 + C21 counts (matching
 * `cautions.ts` anti-error bounds). Never derives an unsupported Regular Decision
 * rate and returns null cleanly for non-ED schools so zero empty ED space appears.
 */
export function earlyDecisionSpotlightData({
  rows,
  earlyDecisionHref,
  hasEdCaution = false,
}: {
  rows: readonly SchoolTrendYearRow[];
  earlyDecisionHref?: string | null;
  hasEdCaution?: boolean;
}): EarlyDecisionSpotlight | null {
  if (!earlyDecisionHref) return null;
  const applicants = cdsMap(rows, "applicants");
  const admitted = cdsMap(rows, "admitted");
  const edApplicants = cdsMap(rows, "ed_applicants");
  const edAdmitted = cdsMap(rows, "ed_admitted");
  const sharedFalls = [...edApplicants.keys()].filter(
    (f) =>
      applicants.has(f) &&
      admitted.has(f) &&
      edAdmitted.has(f),
  );
  if (sharedFalls.length === 0) return null;
  const fall = Math.max(...sharedFalls);
  const apps = applicants.get(fall)!;
  const adm = admitted.get(fall)!;
  const edApps = edApplicants.get(fall)!;
  const edAdm = edAdmitted.get(fall)!;

  if (
    !Number.isFinite(apps) || apps <= 0 ||
    !Number.isFinite(adm) || adm <= 0 ||
    !Number.isFinite(edApps) || edApps <= 0 ||
    !Number.isFinite(edAdm) || edAdm <= 0 ||
    adm > apps ||
    edApps > apps ||
    edAdm > adm ||
    edAdm >= edApps ||
    5 * edAdm > 3 * adm
  ) {
    return null;
  }

  return {
    fall,
    academicYear: `${fall}–${String((fall + 1) % 100).padStart(2, "0")}`,
    edRateText: pct(edAdm / edApps),
    edCountsText: `${edAdm.toLocaleString("en-US")} of ${edApps.toLocaleString("en-US")} early decision applicants`,
    edAdmitShareText: `${Math.round((100 * edAdm) / adm)}%`,
    edAdmitShareDetail: `${edAdm.toLocaleString("en-US")} of ${adm.toLocaleString("en-US")} total offers`,
    overallRateText: pct(adm / apps),
    overallCountsText: `${adm.toLocaleString("en-US")} of ${apps.toLocaleString("en-US")} total applicants`,
    planLabel: "Binding Early Decision",
    earlyDecisionHref,
    hasEdCaution,
  };
}
