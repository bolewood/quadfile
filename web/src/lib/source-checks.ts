// The record rule of tools/trends/verified_values.jsonl (#708): what a check of
// a school's file lets a page show. The web build cannot read tools/, so
// source-checks.json is a copy of that file (a test keeps the two equal).
import checks from "../data/source-checks.json";
import type { C1HeadlineTotals } from "./c1-headline-totals";

export const SOURCE_CORRECTED_NOTE = "Checked against the school's file: based on the total the file prints.";
export const SOURCE_HELD_NOTE =
  "Withheld: the figure read from the school's file did not hold up when checked against it.";

type Check = (typeof checks)[number];
const METRICS = { applicants: "applied", admitted: "admitted", enrolled: "enrolled" } as const;

/** What a check that still matches shows: null when the count is withheld. */
export function checkedValue(check: {
  verdict: string;
  stored_value: number;
  file_value: number | null;
  file_value_basis?: string;
}): number | null {
  if (check.verdict === "file_matches_stored") return check.stored_value;
  return check.verdict === "stored_wrong" && check.file_value_basis === "printed_total" ? check.file_value : null;
}

/**
 * The check that decides each metric of one document: the last one that still
 * matches, or null (withhold) when only checks that found the figure wrong
 * exist and none of them matches. Metrics no check decides are absent. The
 * trend builder and the pages both resolve through this (as does decide() in
 * tools/browser_backend/source_checks.py).
 */
export function resolveSourceChecks<M extends string, C extends { metric: M; verdict: string }>(
  documentChecks: readonly C[],
  matches: (check: C) => boolean,
): Map<M, C | null> {
  const out = new Map<M, C | null>();
  for (const check of documentChecks) {
    if (matches(check)) out.set(check.metric, check);
    else if (check.verdict !== "file_matches_stored" && !out.has(check.metric)) out.set(check.metric, null);
  }
  return out;
}

export function sourceChecksFor(documentId: string): readonly Check[] {
  return checks.filter((check) => check.document_id === documentId);
}

/**
 * `counts` with the checked figures in place. `stored` is the extract's own
 * reading; a check matches only while it, the file and the extraction version
 * are unchanged. `note` is null when the checks change nothing.
 */
export function applySourceChecks<T extends C1HeadlineTotals>(
  counts: T,
  documentChecks: readonly Check[],
  { stored, sha256, version }: { stored: C1HeadlineTotals | null; sha256: string | null; version: string },
): T & { note: string | null } {
  const out = { ...counts, note: null as string | null };
  type Metric = keyof typeof METRICS;
  const decided = resolveSourceChecks<Metric, Check & { metric: Metric }>(
    documentChecks as readonly (Check & { metric: Metric })[],
    (check) =>
      sha256 === check.source_sha256 &&
      version === check.extraction_version &&
      stored?.[METRICS[check.metric]] === check.stored_value,
  );
  for (const [metric, check] of decided) {
    // A figure that matches the file leaves the page's own reading alone.
    if (check?.verdict === "file_matches_stored") continue;
    const value = check ? checkedValue(check) : null;
    (out as C1HeadlineTotals)[METRICS[metric]] = value;
    if (value == null) out.note = SOURCE_HELD_NOTE;
    else out.note ??= SOURCE_CORRECTED_NOTE;
  }
  return out;
}
