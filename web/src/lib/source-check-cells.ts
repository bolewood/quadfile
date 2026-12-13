// The raw C1 cells behind a held count (#729). source-checks.ts decides which
// counts are held; this says which cells the year page's table and the
// per-school downloads must blank for them. Every cell of the stage goes, not
// only its total: parts that add up to a wrong total would publish it again.
import { c1TemplateForArtifact } from "./c1-headline-totals";
import { usesC1Numbering2024 } from "./reconstructed-tables";
import type { CheckedMetric } from "./source-checks";
import type { FieldValue } from "./types";

export type WithheldReason = "source_check_stored_wrong" | "source_check_wrong_document";
export type HeldCounts = ReadonlyMap<CheckedMetric, WithheldReason>;
export type Withheld = { stages: HeldCounts; cells: ReadonlyMap<string, WithheldReason> };

const ids = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `C.${from + i}`);
/** One residency group per three cells: applied, admitted, enrolled. */
const everyThird = (from: number) => [0, 3, 6, 9].map((i) => `C.${from + i}`);

/** schemas/cds_schema_*.json, C.101 on. 2023-24 has no unknown-gender cells, so their ids are unused there. */
const NUMBERING_2024: Record<CheckedMetric, string[]> = {
  applicants: [...ids(101, 104), "C.117", ...everyThird(120)],
  admitted: [...ids(105, 108), "C.118", ...everyThird(121)],
  enrolled: [...ids(109, 116), "C.119", ...everyThird(122)],
};
/** 2025-26 and 2026-27; C.1T0x is the 2026-27 Total row by sex. */
const NUMBERING_2025: Record<CheckedMetric, string[]> = {
  applicants: [...ids(101, 103), "C.116", "C.1T01", ...everyThird(119)],
  admitted: [...ids(104, 106), "C.117", "C.1T02", ...everyThird(120)],
  enrolled: [...ids(107, 115), "C.118", "C.1T03", ...everyThird(121)],
};

export function withheldC1Cells(
  stages: HeldCounts,
  values: Record<string, FieldValue>,
  artifact: { schemaVersion: string | null; producer: string | null; yearStart: number | null },
  /** The schema version the surface lays the cells out with. */
  layoutSchemaVersion: string | null | undefined,
): Withheld {
  const { template } = c1TemplateForArtifact(artifact);
  // Only a template with a known cell map picks one numbering. With any other,
  // or one the table's layout disagrees with, the same id can be a different
  // stage: blank the held stage under both.
  const known =
    template === "2023-24" || template === "2024-25" ? NUMBERING_2024 : template === "2025-26" ? NUMBERING_2025 : null;
  const numberings =
    known == null || (known === NUMBERING_2024) !== usesC1Numbering2024(values, layoutSchemaVersion)
      ? [NUMBERING_2024, NUMBERING_2025]
      : [known];
  const cells = new Map<string, WithheldReason>();
  for (const [metric, reason] of stages) {
    for (const numbering of numberings) {
      for (const id of numbering[metric]) {
        if (cells.get(id) !== "source_check_wrong_document") cells.set(id, reason);
      }
    }
  }
  return { stages, cells };
}
