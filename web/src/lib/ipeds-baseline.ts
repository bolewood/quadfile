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

// IPEDS "Imputation values" sheets. An X flag can survive without its label.
// R, Z (implied zero), C (analyst correction) and G (generated) are distinct.
const imputation = new Map([
  ["J", "Logical imputation"], ["K", "Ratio adjustment"], ["L", "Group median"],
  ["N", "Nearest neighbor"], ["P", "Carry forward"],
]);

// A projection without the X column loses this confirmed ADM2024 signal.
// Use the individual file only for these cells, never over an explicit flag.
const carryForward = new Map([
  ["SATVR25", 540], ["SATVR50", 600], ["SATVR75", 650],
  ["SATMT25", 520], ["SATMT50", 590], ["SATMT75", 670],
]);

// Verified original-member values only. No replacement numbers here.
// Remove after a separately verified projection refresh (tools/ipeds/README).
const superseded = [
  { id: "215442", table: "ADM2023", reason: "na", prior: {
    ACTCM25: 19, ACTCM50: 23, ACTCM75: 27, ACTPCT: 7,
    SATVR25: 520, SATVR50: 590, SATVR75: 650,
    SATMT25: 515, SATMT50: 550, SATMT75: 590, SATPCT: 24,
  } },
  { id: "206589", table: "DRVGR2023", reason: "blank", prior: { TRRTTOT: 13 } },
  { id: "141237", table: "DRVGR2023", reason: "blank", prior: { TRRTTOT: 40 } },
  { id: "485546", table: "DRVGR2023", reason: "blank", prior: { GBA4RTT: 9, GBA5RTT: 10, GBA6RTT: 10 } },
  { id: "485546", table: "DRVGR2023", reason: "revised", prior: { GRRTTOT: 10 } },
  { id: "496803", table: "ADM2023", reason: "revised", prior: { ENRLT: 19, ENRLFT: 19 } },
] as const;

const notes = {
  na: "NCES marks this item not applicable in the final release.",
  blank: "Blank in the final release.",
  revised: "NCES revised this figure. The earlier value is withheld pending a source update.",
};

export function federalBaseline(input: Fact): Fact {
  const row = scope(input);
  if (row.quality_flag !== "reported" || row.value_numeric == null) return row;

  if (row.collection_year === "2023-24" && row.data_year === 2023 && row.release_type === "final") {
    const match = superseded.find(({ id, table, prior }) =>
      row.ipeds_id === id && row.source_table === table &&
      Object.entries(prior).some(([variable, value]) => row.source_variable === variable && row.value_numeric === value)
    );
    if (match) {
      const na = match.reason === "na";
      return {
        ...row, value_numeric: null, value_label: null, value_text: null,
        display_value: na ? "Not applicable" : match.reason === "revised" ? "Unavailable (revised)" : "Unavailable",
        quality_flag: na ? "not_applicable" : "missing",
        imputation_flag: na ? "A" : null, imputation_label: null,
        definition_note: notes[match.reason],
      };
    }
  }

  let flag = row.imputation_flag?.trim() ?? "";
  if (!flag && row.ipeds_id === "230995" && row.source_table === "ADM2024" &&
      row.collection_year === "2024-25" && row.data_year === 2024 && row.release_type === "provisional" &&
      carryForward.get(row.source_variable) === row.value_numeric) {
    flag = "P";
  }
  const method = imputation.get(flag);
  return method
    ? { ...row, quality_flag: "imputed", imputation_flag: flag, imputation_label: row.imputation_label || method }
    : row;
}
