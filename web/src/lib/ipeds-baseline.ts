import type { SchoolFactUnifiedRow as Fact } from "./types";

// Existing releases store the old labels. Keep their keys and operands stable,
// including when the all-source and federal-only amounts happen to agree.
function scope(row: Fact): Fact {
  const { source_table: table, source_variable: variable } = row;
  if (/^SFA\d{4}(_P\d+)?$/.test(table) && (variable === "LOAN_A" || variable === "LOAN_P")) {
    return {
      ...row,
      field_label: variable === "LOAN_A"
        ? "Average student loans per recipient, all sources"
        : "Share awarded student loans from all sources",
      population: table === "SFA2324"
        ? "2023–24 · Full-time, first-time undergraduates seeking a degree or certificate"
        : row.population,
      definition_note: "Includes federal, institutional and private student loans. Excludes parent loans.",
    };
  }
  if (/^DRVC\d{4}$/.test(table) && variable === "DOCDEGRS") {
    return {
      ...row,
      field_label: "Research and scholarship doctorates awarded",
      population: table === "DRVC2024" ? "First majors, July 2023 through June 2024" : row.population,
      definition_note: "Derived from completions. Excludes professional practice and other doctorates.",
    };
  }
  return row;
}

// Temporary read guards for verified NCES release differences. Match the
// original number too, to avoid masking a different number in the same release.
// Remove after a separately verified projection refresh (tools/ipeds/README).
const carryForward = new Map([
  ["SATVR25", 540], ["SATVR50", 600], ["SATVR75", 650],
  ["SATMT25", 520], ["SATMT50", 590], ["SATMT75", 670],
]);
const notApplicable = new Map([
  ["ACTCM25", 19], ["ACTCM50", 23], ["ACTCM75", 27], ["ACTPCT", 7],
  ["SATVR25", 520], ["SATVR50", 590], ["SATVR75", 650],
  ["SATMT25", 515], ["SATMT50", 550], ["SATMT75", 590], ["SATPCT", 24],
]);

export function federalBaseline(row: Fact): Fact {
  const { ipeds_id, source_table, source_variable, value_numeric } = row;
  if (row.quality_flag !== "reported" || value_numeric == null) return scope(row);

  // ADM2024 complete file, item X flags (absent in the Access values).
  if (source_table === "ADM2024" && row.collection_year === "2024-25" &&
      row.data_year === 2024 && row.release_type === "provisional" &&
      (row.imputation_flag === "P" ||
       (ipeds_id === "230995" && !row.imputation_flag && carryForward.get(source_variable) === value_numeric))) {
    return { ...row, quality_flag: "imputed", imputation_flag: "P", imputation_label: "Carry forward" };
  }

  // A final blank must mask every value representation, without falling
  // through to the original member or substituting a numeric zero.
  if (row.collection_year === "2023-24" && row.data_year === 2023 && row.release_type === "final") {
    const na = source_table === "ADM2023" && ipeds_id === "215442" &&
      notApplicable.get(source_variable) === value_numeric;
    const blank = source_table === "DRVGR2023" && ipeds_id === "206589" &&
      source_variable === "TRRTTOT" && value_numeric === 13;
    if (na || blank) {
      return {
        ...row, value_numeric: null, value_label: null, value_text: null,
        display_value: na ? "Not applicable" : "Unavailable",
        quality_flag: na ? "not_applicable" : "missing",
        imputation_flag: na ? "A" : null, imputation_label: null,
        definition_note: na ? "NCES marks this item not applicable in the final release." : "Blank in the final release.",
      };
    }
  }
  return scope(row);
}
