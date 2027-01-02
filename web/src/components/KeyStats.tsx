import { admissionsScope } from "@/lib/admissions-scope";
import type { FieldValue } from "@/lib/types";
import type { C1HeadlineTotals } from "@/lib/c1-headline-totals";
import type { SchoolYearFacts } from "@/lib/school-summary";
import type { Withheld } from "@/lib/source-check-cells";
import {
  buildYearPageRibbonBands,
  SchoolFactRibbon,
} from "./SchoolFactRibbon";

export function KeyStats({
  admissionsNote,
  schemaVersion,
  values,
  c1,
  priorFacts,
  currentYearStart,
  producer,
  withheld,
  anchorScope,
}: {
  producer: string | null;
  schemaVersion?: string;
  values: Record<string, FieldValue>;
  /** Pre-read C1 totals (see readC1Totals); computed from values when omitted. */
  c1?: C1HeadlineTotals;
  admissionsNote?: string | null;
  /** Optional prior-year facts for consecutive YoY delta annotations. */
  priorFacts?: SchoolYearFacts | null;
  currentYearStart?: number | null;
  withheld?: Withheld;
  /** Must match this report's FieldsView. */
  anchorScope?: string;
}) {
  const bands = buildYearPageRibbonBands({
    values,
    schemaVersion,
    c1,
    priorFacts: admissionsNote || admissionsScope(priorFacts?.school_id, priorFacts?.canonical_year)
      ? null : priorFacts,
    currentYearStart,
    producer,
    withheld,
    anchorScope,
  });

  if (bands.length === 0) return null;

  return (
    <>
      {admissionsNote && <p>{admissionsNote}</p>}
      <SchoolFactRibbon bands={bands} ariaLabel="Common Data Set headline statistics" />
    </>
  );
}
