import { septemberOnly, type Observation } from "./annual-links";
import { getEarlyRoundSchool } from "./early-rounds";

// The Early Index review covers a particular filing year. Other audit notes
// (including uncertain start terms) are not affirmative population findings.
export function admissionsScope(school?: string | null, edition?: string | null) {
  const audit = school && getEarlyRoundSchool(school)?.index_audit;
  return audit && audit.verified_date && audit.verified_cds_year === edition &&
    audit.c21_cohort_status === "confirmed" && !audit.holdout_reason && septemberOnly(audit.audit_note)
    ? audit.audit_note : null;
}

// Add the qualification to the reader's existing note, including the ledger's
// source dialog and downloads. The approved observations remain unchanged.
export function withAdmissionsScope(records: Observation[]) {
  return records.map((row) => {
    if (row.topic !== "C1" && row.topic !== "C21") return row;
    const scope = admissionsScope(row.school, row.source.edition);
    return scope ? { ...row, note: [scope, row.note].filter(Boolean).join(" ") } : row;
  });
}
