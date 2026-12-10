// PRD 049: Shortlist Briefing CSV, built in the browser. Header on row 1,
// UTF-8 BOM, CRLF, no comment rows (PRD 040). Cells go through the shared
// csvEscape, so formula strings are neutralized while signed numbers such as
// -3.5 stay numeric. Units live in the header names, never in the cells.

import { DATA_LICENSE_NAME, DATA_LICENSE_URL } from "./data-license";
import type { DiscoverySchool, Subgroup } from "./discovery-types";
import { SUBGROUPS } from "./discovery-types";
import { csvEscape } from "./spreadsheet";

/** "federal_or_cds": per row, the admit_rate_source column names which one. */
export type ColumnSource = "quadfile" | "federal" | "cds" | "federal_or_cds";

/** Small-cohort label shared by the CSV and the prompt packet. */
export type ConfidenceTier = "too_few" | "small_group" | "standard" | "none";

export function confidenceTier(n: number | null | undefined): ConfidenceTier {
  if (n === null || n === undefined) return "none";
  if (n < 30) return "too_few";
  return n < 90 ? "small_group" : "standard";
}

type Cell = string | number | boolean | null | undefined;

interface Column {
  key: string;
  source: ColumnSource;
  value: (s: DiscoverySchool) => Cell;
}

const groupColumns = (g: Subgroup): Column[] => [
  { key: `${g}_6yr_grad_pct`, source: "federal", value: (s) => s.grad[g]?.rate },
  { key: `${g}_n_3yr`, source: "federal", value: (s) => s.grad[g]?.n },
  { key: `${g}_years_in_window`, source: "federal", value: (s) => s.grad[g]?.years },
  { key: `${g}_confidence_tier`, source: "federal", value: (s) => confidenceTier(s.grad[g]?.n) },
  { key: `${g}_gap_pts`, source: "federal", value: (s) => s.grad[g]?.gap },
  { key: `${g}_gap_status`, source: "federal", value: (s) => s.grad[g]?.gap_status },
  { key: `${g}_undergrads`, source: "federal", value: (s) => s.enrollment[g] },
];

export const DISCOVERY_CSV_COLUMNS: readonly Column[] = [
  { key: "school_id", source: "quadfile", value: (s) => s.slug },
  { key: "school_name", source: "federal", value: (s) => s.name },
  { key: "ipeds_id", source: "federal", value: (s) => s.unitid },
  { key: "city", source: "federal", value: (s) => s.city },
  { key: "state", source: "federal", value: (s) => s.state },
  { key: "control", source: "federal", value: (s) => (s.control === 1 ? "public" : "private nonprofit") },
  { key: "undergrads_fall_2024", source: "federal", value: (s) => s.ug },
  { key: "admit_rate_pct", source: "federal_or_cds", value: (s) => s.admit.rate_pct },
  { key: "admit_rate_source", source: "quadfile", value: (s) => s.admit.source },
  { key: "open_admission", source: "federal", value: (s) => (s.admit.open_admission ? "yes" : "no") },
  { key: "cohort_window", source: "federal", value: () => "fall 2016-2018 entering classes" },
  { key: "overall_6yr_grad_pct", source: "federal", value: (s) => s.grad.overall?.rate },
  { key: "overall_n_3yr", source: "federal", value: (s) => s.grad.overall?.n },
  { key: "overall_years_in_window", source: "federal", value: (s) => s.grad.overall?.years },
  { key: "overall_confidence_tier", source: "federal", value: (s) => confidenceTier(s.grad.overall?.n) },
  ...SUBGROUPS.flatMap(groupColumns),
  { key: "pell_undergrad_pct", source: "federal", value: (s) => s.enrollment.pell_pct },
  { key: "two_or_more_races_undergrads", source: "federal", value: (s) => s.enrollment.two_or_more },
  { key: "net_price_avg_usd", source: "federal", value: (s) => s.cost.net_price.avg },
  { key: "net_price_0_48k_usd", source: "federal", value: (s) => s.cost.net_price["0_48k"] },
  { key: "net_price_48_75k_usd", source: "federal", value: (s) => s.cost.net_price["48_75k"] },
  { key: "net_price_75_110k_usd", source: "federal", value: (s) => s.cost.net_price["75_110k"] },
  { key: "net_price_110k_plus_usd", source: "federal", value: (s) => s.cost.net_price["110k_plus"] },
  { key: "institutional_grant_recipients_pct", source: "federal", value: (s) => s.cost.inst_grant_pct },
  { key: "institutional_grant_avg_usd", source: "federal", value: (s) => s.cost.inst_grant_avg },
  { key: "median_debt_usd", source: "federal", value: (s) => s.cost.median_debt },
  { key: "median_earnings_10yr_usd", source: "federal", value: (s) => s.cost.earnings_10yr },
  { key: "housing_capacity_per_undergrad_pct", source: "federal", value: (s) => s.campus.residential_pct },
  { key: "grad_student_share_pct", source: "federal", value: (s) => s.grad_share_pct },
  { key: "student_faculty_ratio", source: "federal", value: (s) => s.campus.student_faculty_ratio },
  { key: "faculty_black_pct", source: "federal", value: (s) => s.faculty?.black_pct },
  { key: "faculty_hispanic_pct", source: "federal", value: (s) => s.faculty?.hispanic_pct },
  { key: "faculty_asian_pct", source: "federal", value: (s) => s.faculty?.asian_pct },
  { key: "faculty_intl_pct", source: "federal", value: (s) => s.faculty?.intl_pct },
  { key: "medical_school_faculty_share", source: "federal", value: (s) => medicalShareLabel(s) },
  { key: "cds_housing_pct", source: "cds", value: (s) => s.campus.cds_housing_pct },
  { key: "cds_classes_under_20_pct", source: "cds", value: (s) => s.cds.campus?.small_classes_pct },
  { key: "cds_merit_aid_pct", source: "cds", value: (s) => s.cds.merit?.pct },
  { key: "cds_merit_aid_avg_usd", source: "cds", value: (s) => s.cds.merit?.avg },
  { key: "cds_intl_aid_avg_usd", source: "cds", value: (s) => s.cds.merit?.intl_aid_avg },
  { key: "cds_year", source: "cds", value: (s) => s.cds.admissions?.year ?? s.cds.merit?.year ?? s.cds.campus?.year },
];

/**
 * Human-readable medical-school share of full-time instructional staff.
 * Blank when there is no faculty record: absence of data is never reported
 * as "no medical school".
 */
export function medicalShareLabel(s: DiscoverySchool): string {
  const f = s.faculty;
  if (!f) return "";
  if (f.medical === "none") return "no medical school";
  if (f.medical === "separate_campus") return "0% (separate medical campus)";
  return f.medical_share_pct === null ? "" : `${f.medical_share_pct}%`;
}

/** Shown next to the download button; the file itself carries no license rows (PRD 040). */
export const DISCOVERY_CSV_LICENSE_NOTE =
  `Columns marked federal come from NCES IPEDS and the College Scorecard, which are public federal data our license does not cover. ` +
  `admit_rate_pct comes from a school's Common Data Set or from IPEDS, as admit_rate_source says for each row. ` +
  `Columns from the Common Data Set (admit rate when sourced from a CDS, cds_*) are Quadfile extracts licensed ${DATA_LICENSE_NAME} (${DATA_LICENSE_URL}).`;

export const DISCOVERY_CSV_FILENAME = "quadfile-shortlist.csv";

function cell(v: Cell): string {
  return v === null || v === undefined ? "" : String(v);
}

/** Rows stay in the order given (as entered); there is no score column. */
export function buildDiscoveryCsv(schools: readonly DiscoverySchool[]): string {
  const lines = [DISCOVERY_CSV_COLUMNS.map((c) => c.key).join(",")];
  for (const s of schools) {
    lines.push(DISCOVERY_CSV_COLUMNS.map((c) => csvEscape(cell(c.value(s)))).join(","));
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
