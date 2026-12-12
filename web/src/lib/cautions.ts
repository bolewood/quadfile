// PRD 041 Amendment A: the caution library (docs/prd/041-caution-library.md).
//
// "Keep in mind" notes and the old-report note. The wording is owner-approved
// and fixed; code only fills in figures reported in the school's own files.
// Computed at read time from passed school_trend_years rows and the summary's
// tagged text, so nothing here enters school_insights or its input hash.
//
// Thresholds compare whole counts by cross-multiplying, so a school exactly on
// a boundary is never lost to floating point. Pure module: no Supabase, React
// or Next imports (tools/insights/caution_counts.ts imports it too).

import { cdsFreshnessFloor } from "./freshness";
import { isCanonicalCdsYear } from "./format";
import type { SchoolTrendYearRow, TrendMetricKey } from "./trend-years";

export type CautionId = "early_decision_gap" | "small_class";
export type CautionSeverity = "high" | "medium" | "low";

export type Caution = {
  id: CautionId;
  severity: CautionSeverity;
  /** The approved note, one string per printed paragraph. */
  paragraphs: string[];
};

export const MAX_CAUTIONS = 2;
/** Library order: the tie-break after severity and "the summary cites the figure". */
export const CAUTION_ORDER: readonly CautionId[] = ["early_decision_gap", "small_class"];

const SEVERITY_RANK: Record<CautionSeverity, number> = { high: 0, medium: 1, low: 2 };

export type CautionCandidate<T> = { caution: T; severity: CautionSeverity; cited: boolean; order: number };

/** Severity first, then a figure the summary cites, then library order; at most two. */
export function selectCautions<T>(candidates: readonly CautionCandidate<T>[]): T[] {
  return [...candidates]
    .sort(
      (a, b) =>
        SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
        Number(b.cited) - Number(a.cited) ||
        a.order - b.order,
    )
    .slice(0, MAX_CAUTIONS)
    .map((c) => c.caution);
}

/** year_start → reported count, from passed CDS rows. */
function cdsCounts(rows: readonly SchoolTrendYearRow[], metric: TrendMetricKey): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of rows) {
    if (r.metric_key !== metric || r.source !== "cds" || r.gate_status !== "passed" || r.value_numeric == null) continue;
    out.set(r.year_start, r.value_numeric);
  }
  return out;
}

const rate = (part: number, whole: number) => `${((100 * part) / whole).toFixed(1)}%`;

/** The latest C1 fall's early decision figures, never an earlier fall's. */
export function earlyDecisionGap(schoolName: string, rows: readonly SchoolTrendYearRow[]): Caution | null {
  const applicants = cdsCounts(rows, "applicants");
  const admitted = cdsCounts(rows, "admitted");
  const falls = [...applicants.keys()].filter((y) => admitted.has(y));
  if (falls.length === 0) return null;
  const fall = Math.max(...falls);
  const apps = applicants.get(fall)!;
  const adm = admitted.get(fall)!;
  const edApps = cdsCounts(rows, "ed_applicants").get(fall);
  const edAdm = cdsCounts(rows, "ed_admitted").get(fall);
  if (edApps == null || edAdm == null || !(apps > 0 && adm > 0 && edApps > 0 && edAdm > 0)) return null;

  // Counts that look wrong: everyone admitted, or over 60% of admits (likely early action).
  if (edAdm === edApps || 5 * edAdm > 3 * adm) return null;
  // ED rate at least 1.5 times the overall rate, and at least 20% of all admits.
  if (2 * edAdm * apps < 3 * edApps * adm || 5 * edAdm < adm) return null;

  const share = `${Math.round((100 * edAdm) / adm)}%`;
  return {
    id: "early_decision_gap",
    severity: 10 * edAdm >= 3 * adm ? "high" : "medium",
    paragraphs: [
      `For fall ${fall}, ${schoolName} admitted ${rate(edAdm, edApps)} of early decision applicants and ${rate(adm, apps)} of applicants overall. Early decision accounted for ${share} of all offers of admission.`,
      "Students who apply early can differ from other applicants, so these figures can't tell us whether applying early improved an individual student's chances.",
    ],
  };
}

const SUBMIT_TAG = /\{(?:sat|act)_submit\}/;
// A period after "St.", "Mt." or "Ft." is part of a name, not a sentence end.
const SENTENCE_BREAK = /(?<=[.!?])(?<!\b(?:St|Mt|Ft)\.)\s+(?=[A-Z"(])/;

/** Latest "fall YYYY" in any sentence of the summary that cites an SAT or ACT share. */
export function latestCitedScoreFall(taggedText: string): number | null {
  const falls = taggedText
    .split(SENTENCE_BREAK)
    .filter((sentence) => SUBMIT_TAG.test(sentence))
    .flatMap((sentence) => [...sentence.matchAll(/\bfall (\d{4})\b/gi)].map((m) => Number(m[1])));
  return falls.length ? Math.max(...falls) : null;
}

const K_WORDS: Record<number, string> = { 2: "two", 3: "three" };

export function smallClass(rows: readonly SchoolTrendYearRow[], taggedText: string): Caution | null {
  const fall = latestCitedScoreFall(taggedText);
  if (fall == null) return null;
  const n = cdsCounts(rows, "enrolled").get(fall);
  if (n == null || n <= 0 || n >= 300) return null;
  // Owner-approved wording by class size (2026-12-12).
  const each =
    n >= 150
      ? `just ${K_WORDS[Math.round(n / 100)]} students represent about one percentage point`
      : n >= 100
        ? "just one student represents about one percentage point"
        : `each student represents about ${(100 / n).toFixed(1)} percentage points`;
  return {
    id: "small_class",
    severity: "low",
    paragraphs: [
      `There were ${n.toLocaleString("en-US")} students in the incoming class in fall ${fall}. With a class that small, ${each}.`,
    ],
  };
}

/** The "Keep in mind" notes for a school with a published summary. */
export function schoolCautions({
  schoolName,
  rows,
  taggedText,
}: {
  schoolName: string;
  rows: readonly SchoolTrendYearRow[];
  taggedText: string;
}): Caution[] {
  const candidates: CautionCandidate<Caution>[] = [];
  const add = (caution: Caution | null, cited: boolean) => {
    if (caution) candidates.push({ caution, severity: caution.severity, cited, order: CAUTION_ORDER.indexOf(caution.id) });
  };
  add(earlyDecisionGap(schoolName, rows), taggedText.includes("{admit_rate}"));
  add(smallClass(rows, taggedText), true);
  return selectCautions(candidates);
}

/** Years behind the freshness floor at which the school page says the report is old. */
export const OLD_REPORT_YEARS = 3;

/** The note under the school name, or null when the newest report is recent enough. */
export function oldReportNote(
  schoolName: string,
  latestYear: string | null | undefined,
  asOf: Date = new Date(),
): string | null {
  if (!isCanonicalCdsYear(latestYear)) return null;
  const floor = Number(cdsFreshnessFloor(asOf).slice(0, 4));
  if (floor - Number(latestYear.slice(0, 4)) < OLD_REPORT_YEARS) return null;
  return `The newest Common Data Set we could find for ${schoolName} is for ${latestYear.replace("-", "–")}. We'd check with the college before relying on these figures.`;
}
