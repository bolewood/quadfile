// The record rule of tools/trends/verified_values.jsonl (#708), shared by the
// trend builder and the pages. A record is fresh while the source file, the
// extraction version and the figure in the CURRENT canonical extract are the
// ones that were read. A check that found the figure wrong withholds it, fresh
// or not. A fresh "file matches" check releases it; a stale one decides nothing.
import { printedC1Counts, type HistoryExtract } from "./acceptance-history";
import type { C1HeadlineTotals } from "./c1-headline-totals";

const METRICS = { applicants: "applied", admitted: "admitted", enrolled: "enrolled" } as const;
export type CheckedMetric = keyof typeof METRICS;

type Check = {
  metric: string;
  verdict: string;
  stored_value: number;
  source_sha256: string;
  extraction_version: string;
};

/**
 * Per metric: the figure to show, or null to withhold it. `verdicts` is the
 * verdict of the record that decided it; `stale` lists checks no fresh one covers.
 */
export function decideSourceChecks<C extends Check>(
  documentChecks: readonly C[],
  {
    documentId,
    canonicalYear,
    extract,
    sha256,
  }: { documentId: string; canonicalYear: string; extract: HistoryExtract | null | undefined; sha256: string | null | undefined },
) {
  const stored: C1HeadlineTotals | null = printedC1Counts(documentId, canonicalYear, extract ?? null, null);
  const version = extract ? `${extract.producer}-${extract.producerVersion}` : null;
  const decided = new Map<CheckedMetric, number | null>();
  const verdicts = new Map<CheckedMetric, string>();
  const fresh = new Set<string>();
  const stale: (C & { why: string })[] = [];
  for (const check of documentChecks) {
    const metric = check.metric as CheckedMetric;
    const current = stored?.[METRICS[metric]] ?? null;
    const why =
      sha256 !== check.source_sha256
        ? "source file changed"
        : version !== check.extraction_version
          ? `extraction version changed to ${version}`
          : current !== check.stored_value
            ? `value changed to ${current ?? "none"}`
            : null;
    const matchesFile = check.verdict === "file_matches_stored";
    if (why) {
      stale.push({ ...check, why });
      if (!matchesFile && !fresh.has(metric)) {
        decided.set(metric, null);
        verdicts.set(metric, check.verdict);
      }
    } else {
      fresh.add(metric);
      decided.set(metric, matchesFile ? check.stored_value : null);
      verdicts.set(metric, check.verdict);
    }
  }
  return { decided, verdicts, stale: stale.filter((check) => !fresh.has(check.metric)) };
}

/** `counts` with the decisions in place. `release: false` only withholds. */
export function applySourceChecks<T extends C1HeadlineTotals>(
  counts: T,
  decided: ReadonlyMap<CheckedMetric, number | null>,
  release = true,
): T {
  const out = { ...counts };
  for (const [metric, value] of decided) {
    if (value == null || release) (out as C1HeadlineTotals)[METRICS[metric]] = value;
  }
  return out;
}
