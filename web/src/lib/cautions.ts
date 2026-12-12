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

const isCount = (n: number | undefined): n is number => n != null && Number.isFinite(n) && n > 0;

/** The latest C1 fall's early decision figures, never an earlier fall's. */
export function earlyDecisionGap(schoolName: string, rows: readonly SchoolTrendYearRow[]): Caution | null {
  const applicants = cdsCounts(rows, "applicants");
  const admitted = cdsCounts(rows, "admitted");
  // Any C1 figure marks a fall as the latest, even when its counts are incomplete.
  const falls = [...applicants.keys(), ...admitted.keys(), ...cdsCounts(rows, "admit_rate").keys()];
  if (falls.length === 0) return null;
  const fall = Math.max(...falls);
  const apps = applicants.get(fall);
  const adm = admitted.get(fall);
  const edApps = cdsCounts(rows, "ed_applicants").get(fall);
  const edAdm = cdsCounts(rows, "ed_admitted").get(fall);
  if (!isCount(apps) || !isCount(adm) || !isCount(edApps) || !isCount(edAdm)) return null;

  // Counts that look wrong: more admits than applicants, everyone (or more) admitted
  // early, or early decision over 60% of admits (likely early action).
  if (adm > apps || edAdm >= edApps || 5 * edAdm > 3 * adm) return null;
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

// A sentence ends at . ! or ? before a capital, digit or opening quote. "St.",
// "Mt." and "Ft." never end one; "U.S." and "D.C." end one only before a word
// that plainly starts the next sentence.
const SENTENCE_BREAK =
  /(?<=[.!?]["”’]?)(?<!\b(?:St|Mt|Ft|Dr|U\.S|D\.C)\.)\s+(?=[A-Z0-9"“‘(])|(?<=\b(?:U\.S|D\.C)\.)\s+(?=\d|(?:The|It|Its|In|Among|Over|Applications|Students|From|Between|For|At|IPEDS|College|SAT|ACT)\b)/;
/** Where another subject starts inside a sentence. "Between 2022 and 2025" is not one. */
const CLAUSE_BREAK = /;|\b(?:while|whereas|but|compared|with)\b|,\s*and\b|\band\b(?=\s+(?:the|its|applications?|acceptance|SAT|ACT)\b)/i;
const TAG = /\{([a-z0-9_]+)\}/g;
/** A calendar year on its own: not "$2,025", a tagged count, or an academic "2022–23". */
const BARE_YEAR = /(?<![$\d,.])\b(?:19|20)\d{2}\b(?![–-]\d|%|\{|,\d|\.\d)/g;
const isScoreTag = (tag: string) => tag === "sat_submit" || tag === "act_submit";

/**
 * The latest year the summary gives for a SAT or ACT share. Within a clause a
 * year belongs to the tagged figure before it (or, when it leads, the first one
 * after it), so another metric's later year is not borrowed.
 */
export function latestCitedScoreFall(taggedText: string): number | null {
  const years: number[] = [];
  for (const sentence of taggedText.split(SENTENCE_BREAK)) {
    let leading: number[] = [];
    let lastTag: string | null = null;
    for (const clause of sentence.split(CLAUSE_BREAK)) {
      const tags = [...clause.matchAll(TAG)];
      const found = [...clause.matchAll(BARE_YEAR)];
      if (tags.length === 0) {
        leading.push(...found.map((y) => Number(y[0])));
        continue;
      }
      if (isScoreTag(tags[0][1])) years.push(...leading);
      leading = [];
      for (const year of found) {
        const owner = tags.findLast((t) => t.index < year.index) ?? tags[0];
        if (isScoreTag(owner[1])) years.push(Number(year[0]));
      }
      lastTag = tags.at(-1)![1];
    }
    // "..., and did so by fall 2025": trailing years stay with the last figure.
    if (lastTag && isScoreTag(lastTag)) years.push(...leading);
  }
  return years.length ? Math.max(...years) : null;
}

const K_WORDS: Record<number, string> = { 2: "two", 3: "three" };

export function smallClass(rows: readonly SchoolTrendYearRow[], taggedText: string): Caution | null {
  const fall = latestCitedScoreFall(taggedText);
  if (fall == null) return null;
  const n = cdsCounts(rows, "enrolled").get(fall);
  if (n == null || !(n > 0 && n < 300)) return null;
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
  /** Null when the summary has no tagged copy: notes that don't need it still show. */
  taggedText: string | null | undefined;
}): Caution[] {
  const tagged = taggedText ?? "";
  const candidates: CautionCandidate<Caution>[] = [];
  const add = (caution: Caution | null, cited: boolean) => {
    if (caution) candidates.push({ caution, severity: caution.severity, cited, order: CAUTION_ORDER.indexOf(caution.id) });
  };
  add(earlyDecisionGap(schoolName, rows), tagged.includes("{admit_rate}"));
  add(smallClass(rows, tagged), true);
  return selectCautions(candidates);
}

/** Years behind the freshness floor at which the school page says the report is old. */
export const OLD_REPORT_YEARS = 3;

/** The newest real CDS year among a school's listed documents, in any order. */
export function newestCdsYear(years: readonly (string | null | undefined)[]): string | null {
  return years.filter(isCanonicalCdsYear).reduce<string | null>((max, y) => (max == null || y > max ? y : max), null);
}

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
