// The hand-checked 2019-20 record behind the Early Index trend chart
// (data/early-rounds/baseline-2019-20.json, copied here by
// tools/early_rounds/validate.py --sync). It holds each college's 2019-20
// early plan as its own C21/C22 printed it, and the C1/C21 counts read off the
// source file with page numbers, which the chart's production numbers are
// checked against. The chart's counts themselves come from school_trend_years.

import baseline from "../data/early-index-baseline-2019-20.json";
import type { BaselineCounts, BaselinePlan } from "./early-index-trend";
import type { PlanType } from "./early-rounds";

export type BaselineRecord = {
  school_id: string;
  status: "reported" | "not_on_file";
  status_note: string | null;
  document_id: string | null;
  source_url: string | null;
  plan_type: PlanType | null;
  plan_evidence: string | null;
  c1: {
    applied: number;
    admitted: number;
    enrolled: number;
    page: number | null;
  } | null;
  c21: {
    ed_applicants: number | null;
    ed_admitted: number | null;
    page: number | null;
  } | null;
};

type BaselineFile = {
  cds_year: string;
  verified_date: string;
  plan_2025_26_overrides: Record<string, { plan_type: PlanType; note: string }>;
  schools: BaselineRecord[];
};

const FILE = baseline as unknown as BaselineFile;

export function baselineRecords(): readonly BaselineRecord[] {
  return FILE.schools;
}

export function baselineVerifiedDate(): string {
  return FILE.verified_date;
}

export function baselinePlans(): Map<string, BaselinePlan> {
  return new Map(FILE.schools.map((s) => [s.school_id, { schoolId: s.school_id, planType: s.plan_type }]));
}

/** 2025-26 plans for colleges whose plan changed this cycle (2026-27), so the comparison uses the plan of the 2025-26 report. */
export function plans2025Overrides(): Map<string, PlanType | null> {
  return new Map(Object.entries(FILE.plan_2025_26_overrides).map(([id, o]) => [id, o.plan_type]));
}

/** The C1/C21 counts read by hand from each reported 2019-20 file, keyed by school. */
export function baselineSourceReadings(): Map<string, BaselineCounts> {
  const out = new Map<string, BaselineCounts>();
  for (const s of FILE.schools) {
    if (s.status !== "reported" || !s.c1) continue;
    out.set(s.school_id, {
      schoolId: s.school_id,
      applied: s.c1.applied,
      admitted: s.c1.admitted,
      enrolled: s.c1.enrolled,
      edApplicants: s.c21?.ed_applicants ?? null,
      edAdmitted: s.c21?.ed_admitted ?? null,
      documentId: s.document_id,
    });
  }
  return out;
}
