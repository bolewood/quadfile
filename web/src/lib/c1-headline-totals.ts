import type { FieldValue } from "@/lib/types";

export type C1HeadlineTotals = {
  applied: number | null;
  admitted: number | null;
  enrolled: number | null;
};

type HeadlineSpec = {
  total: string;
  gender: string[];
  /**
   * The men's and the women's rows within `gender`. When no total was read, a
   * sum has to include both to stand in for it (see sumLeavesOutASex).
   */
  sexes?: { men: string[]; women: string[] };
  /**
   * The Total row printed under the table by sex (2026-27 on). It is the
   * school's own total, so it is used before a sum of the rows by sex. A
   * 2025-26 extract never has these ids.
   */
  bySexTotal?: string;
  residency?: {
    inState: string;
    outOfState: string;
    nonresidents: string;
    unknown: string;
  };
};

/**
 * 2026-27 keeps the 2025-26 C1 numbering (it adds a Total row by sex,
 * C.1T01-C.1T03, and renumbers nothing), so it is read as "2025-26" here.
 */
const NUMBERED_LIKE_2025_26: ReadonlySet<string> = new Set(["2025-26", "2026-27"]);

// 2023-24 and 2024-25 share these row numbers for men and women.
const SEXES_2024 = {
  applied: { men: ["C.101"], women: ["C.102"] },
  admitted: { men: ["C.105"], women: ["C.106"] },
  enrolled: { men: ["C.109", "C.110"], women: ["C.111", "C.112"] },
};

export function headlineSpecs(schemaVersion?: string | null): {
  applied: HeadlineSpec;
  admitted: HeadlineSpec;
  enrolled: HeadlineSpec;
} {
  if (schemaVersion === "2024-25") {
    return {
      applied: {
        total: "C.117",
        gender: ["C.101", "C.102", "C.103", "C.104"],
        sexes: SEXES_2024.applied,
        residency: {
          inState: "C.120",
          outOfState: "C.123",
          nonresidents: "C.126",
          unknown: "C.129",
        },
      },
      admitted: {
        total: "C.118",
        gender: ["C.105", "C.106", "C.107", "C.108"],
        sexes: SEXES_2024.admitted,
        residency: {
          inState: "C.121",
          outOfState: "C.124",
          nonresidents: "C.127",
          unknown: "C.130",
        },
      },
      enrolled: {
        total: "C.119",
        gender: ["C.109", "C.110", "C.111", "C.112", "C.113", "C.114", "C.115", "C.116"],
        sexes: SEXES_2024.enrolled,
        residency: {
          inState: "C.122",
          outOfState: "C.125",
          nonresidents: "C.128",
          unknown: "C.131",
        },
      },
    };
  }

  // The 2023-24 template uses the 2024-25 numbering without the
  // unknown-gender rows (C.104, C.108, C.115, C.116).
  if (schemaVersion === "2023-24") {
    return {
      applied: { total: "C.117", gender: ["C.101", "C.102", "C.103"], sexes: SEXES_2024.applied },
      admitted: { total: "C.118", gender: ["C.105", "C.106", "C.107"], sexes: SEXES_2024.admitted },
      enrolled: {
        total: "C.119",
        gender: ["C.109", "C.110", "C.111", "C.112", "C.113", "C.114"],
        sexes: SEXES_2024.enrolled,
      },
    };
  }

  if (schemaVersion != null && NUMBERED_LIKE_2025_26.has(schemaVersion)) {
    return {
      applied: {
        total: "C.116",
        gender: ["C.101", "C.102", "C.103"],
        sexes: { men: ["C.101"], women: ["C.102"] },
        bySexTotal: "C.1T01",
        residency: {
          inState: "C.119",
          outOfState: "C.122",
          nonresidents: "C.125",
          unknown: "C.128",
        },
      },
      admitted: {
        total: "C.117",
        gender: ["C.104", "C.105", "C.106"],
        sexes: { men: ["C.104"], women: ["C.105"] },
        bySexTotal: "C.1T02",
        residency: {
          inState: "C.120",
          outOfState: "C.123",
          nonresidents: "C.126",
          unknown: "C.129",
        },
      },
      enrolled: {
        total: "C.118",
        gender: ["C.107", "C.108", "C.109"],
        sexes: { men: ["C.107"], women: ["C.108"] },
        bySexTotal: "C.1T03",
        residency: {
          inState: "C.121",
          outOfState: "C.124",
          nonresidents: "C.127",
          unknown: "C.130",
        },
      },
    };
  }

  return {
    applied: { total: "C.101", gender: ["C.101", "C.102", "C.103"] },
    admitted: { total: "C.104", gender: ["C.104", "C.105", "C.106"] },
    enrolled: { total: "C.107", gender: ["C.107", "C.108", "C.109"] },
  };
}

export function fieldNumber(
  values: Record<string, FieldValue>,
  id: string,
): number | null {
  const field = values[id];
  if (!field) return null;
  const raw = field.value_decoded ?? field.value;
  if (raw == null || raw === "") return null;
  const n = parseFloat(String(raw).replace(/,/g, ""));
  return Number.isNaN(n) ? null : n;
}

/** Trimmed text from an extract cell, or null when empty. */
export function fieldText(values: Record<string, FieldValue>, id: string): string | null {
  const field = values[id];
  if (!field) return null;
  const raw = field.value_decoded ?? field.value;
  if (raw == null) return null;
  const text = String(raw).replace(/\s+/g, " ").trim();
  return text || null;
}

function sumPresent(
  values: Record<string, FieldValue>,
  spec: HeadlineSpec,
): { sum: number; max: number; count: number; rows: Record<string, number>; bothSexesPositive: boolean; singleSexZero: "men" | "women" | null } | null {
  const present: Record<string, number> = {};
  for (const id of spec.gender) {
    const n = fieldNumber(values, id);
    if (n != null) present[id] = n;
  }
  const presentIds = Object.keys(present);
  if (presentIds.length === 0) return null;

  let bothSexesPositive = false;
  let singleSexZero: "men" | "women" | null = null;
  let excludedExtra = new Set<string>();
  if (spec.sexes) {
    const menPresent = spec.sexes.men.some((id) => present[id] != null);
    const womenPresent = spec.sexes.women.some((id) => present[id] != null);
    const menSum = spec.sexes.men.reduce((acc, id) => acc + (present[id] ?? 0), 0);
    const womenSum = spec.sexes.women.reduce((acc, id) => acc + (present[id] ?? 0), 0);
    bothSexesPositive = menPresent && womenPresent && menSum > 0 && womenSum > 0;
    if (menPresent && womenPresent) {
      if (menSum === 0 && womenSum > 0) singleSexZero = "men";
      else if (womenSum === 0 && menSum > 0) singleSexZero = "women";
    }
    const binarySum = menSum + womenSum;
    if (bothSexesPositive && binarySum >= 20) {
      const known = new Set([...spec.sexes.men, ...spec.sexes.women]);
      excludedExtra = new Set(
        presentIds.filter((id) => !known.has(id) && Math.abs(present[id] - binarySum) <= 1),
      );
    }
  }

  let sum = 0;
  let max = -Infinity;
  let count = 0;
  const rows: Record<string, number> = {};
  for (const id of presentIds) {
    if (excludedExtra.has(id)) continue;
    const n = present[id];
    rows[id] = n;
    sum += n;
    if (n > max) max = n;
    count += 1;
  }
  if (count === 0) return null;
  return { sum, max, count, rows, bothSexesPositive, singleSexZero };
}

/**
 * The printed Total row by sex, when it can be a total: positive (the blank
 * form's auto-sum prints 0) and not smaller than a row it totals. Same rule as
 * the projection's _c1_by_sex_total.
 */
function printedBySexTotal(
  values: Record<string, FieldValue>,
  spec: HeadlineSpec,
  gender: { max: number } | null,
): number | null {
  if (!spec.bySexTotal) return null;
  const printed = fieldNumber(values, spec.bySexTotal);
  if (printed == null || printed <= 0) return null;
  if (gender && printed < gender.max) return null;
  return printed;
}

/**
 * True when the rows that were read are men only or women only. With no total
 * read, such a sum is not a total: UPenn 2024-25 showed its men's rows alone
 * as first-year enrollment. Same rule as the projection's
 * _sum_includes_both_sexes. A men's or women's college is unaffected when its
 * other row is 0 or its total was read.
 */
function sumLeavesOutASex(values: Record<string, FieldValue>, spec: HeadlineSpec): boolean {
  if (!spec.sexes) return false;
  const any = (ids: string[]) => ids.some((id) => fieldNumber(values, id) != null);
  return !(any(spec.sexes.men) && any(spec.sexes.women));
}

/**
 * True when a third-category cell holds a copy of a men's or women's cell and
 * two separate sums say so: the other rows by sex, and in-state + out-of-state
 * + nonresidents, each equal `total` exactly (#753, Notre Dame 2025-26). Equal
 * cells alone prove nothing: small groups can really be the same size. Same
 * rule as the projection's _c1_copied_cell_total_confirmed.
 */
function copiedCellTotalConfirmed(
  total: number,
  present: Record<string, number>,
  sexes: HeadlineSpec["sexes"],
  placed: (number | null)[],
  unknown: number | null,
): boolean {
  const add = (numbers: number[]) => numbers.reduce((acc, n) => acc + n, 0);
  const located = placed.filter((n): n is number => n != null);
  if (!sexes || located.length !== placed.length || add(located) !== total) return false;
  if (unknown && !located.includes(unknown)) return false;
  const known = new Set([...sexes.men, ...sexes.women]);
  const rows = Object.entries(present);
  const bySex = new Set(rows.filter(([id]) => known.has(id)).map(([, n]) => n));
  const kept = rows.filter(([id, n]) => known.has(id) || n <= 0 || !bySex.has(n));
  return kept.length < rows.length && add(kept.map(([, n]) => n)) === total;
}

function preferCoherentTotal(
  values: Record<string, FieldValue>,
  spec: HeadlineSpec,
  pairedSpecs: readonly HeadlineSpec[] = [],
): number | null {
  const gender = sumPresent(values, spec);
  const total = fieldNumber(values, spec.total);
  // What stands in for a missing or impossible total: the printed Total row
  // by sex when there is one, otherwise the sum of the rows by sex.
  const fallback = printedBySexTotal(values, spec, gender) ?? gender?.sum ?? null;

  if (total != null && total === 0 && fallback != null && fallback > 0) {
    return fallback;
  }

  if (gender && total != null && total < gender.max) {
    return fallback;
  }

  if (
    gender &&
    total != null &&
    gender.sum > 0 &&
    ((gender.bothSexesPositive && total >= 1.85 * gender.sum && total <= 2.15 * gender.sum) ||
      (gender.singleSexZero != null &&
        Math.abs(total - 2 * gender.sum) <= 1 &&
        pairedSpecs.some((paired) => sumPresent(values, paired)?.singleSexZero === gender.singleSexZero)))
  ) {
    return fallback;
  }

  const residency = spec.residency;
  if (residency && gender) {
    const inState = fieldNumber(values, residency.inState);
    const outOfState = fieldNumber(values, residency.outOfState);
    const nonresidents = fieldNumber(values, residency.nonresidents);
    const unknown = fieldNumber(values, residency.unknown);
    if (
      total != null &&
      inState != null &&
      outOfState != null &&
      nonresidents != null &&
      Math.abs(total + inState + outOfState - nonresidents) <= 1 &&
      Math.abs(nonresidents - gender.sum) <= 1 &&
      Math.abs(total - nonresidents) > 1
    ) {
      return fallback;
    }
    if (
      unknown != null &&
      Math.abs(unknown - gender.sum) <= 1 &&
      total != null &&
      total < unknown
    ) {
      return fallback;
    }
    // Older layouts with no C1 total row: the residency table's in-state
    // "Total first-time, first-year" row lands on the total id.
    if (total != null && inState != null && total === inState && gender.sum > total + 1) {
      return fallback;
    }
    // Truncated synthesized total (e.g. Columbia 2025-26 omitting unknown sex):
    // at least 2 residency breakdowns corroborate the complete gender sum.
    const resParts = [inState, outOfState, nonresidents, unknown].filter(
      (v): v is number => v != null,
    );
    if (total != null && resParts.length >= 2) {
      const resPartsSum = resParts.reduce((acc, v) => acc + v, 0);
      if (Math.abs(resPartsSum - gender.sum) <= 1 && total < resPartsSum) {
        return fallback;
      }
    }
    // Uncorroborated residency total diverging >15% from complete binary-sex sum
    // (e.g. Carleton 2024-25 C.118=2133 vs 1456; Hiram 2024-25 C.117=2417 vs 1733).
    if (
      total != null &&
      gender.bothSexesPositive &&
      gender.sum >= 50 &&
      Math.abs(total - gender.sum) > 0.15 * gender.sum
    ) {
      const gsumIsDoubleTot = 1.85 * total <= gender.sum && gender.sum <= 2.15 * total;
      const corrob =
        resParts.length >= 2 &&
        Math.abs(resParts.reduce((acc, v) => acc + v, 0) - total) <= Math.max(2, 0.02 * total);
      if (
        !corrob &&
        !gsumIsDoubleTot &&
        !copiedCellTotalConfirmed(total, gender.rows, spec.sexes, [inState, outOfState, nonresidents], unknown)
      ) {
        return fallback;
      }
    }
  }

  if (total != null && total > 0) return total;
  if (total == null && printedBySexTotal(values, spec, gender) == null && sumLeavesOutASex(values, spec)) {
    return null;
  }
  if (fallback != null) return fallback;
  if (total === 0) return null;
  return total;
}

export type C1Template = "2023-24" | "2024-25" | "2025-26";

export type C1TemplateResolution =
  | { template: C1Template; reason?: undefined }
  | { template: null; reason: string };

/**
 * Which C1 numbering an extract's values use ("2025-26" also covers 2026-27,
 * which keeps that numbering). Artifacts without a
 * schema_version come from the Tier 4 / HTML cleaners, whose label map
 * writes 2025-26 ids on every template. Older XLSX files were read with the
 * 2025-26 cell map, which does not fit pre-2024 layouts, so their C1 cells
 * are not trusted.
 */
export function c1TemplateForArtifact({
  schemaVersion,
  producer,
  yearStart,
}: {
  schemaVersion: string | null | undefined;
  producer: string | null | undefined;
  yearStart: number | null | undefined;
}): C1TemplateResolution {
  if (schemaVersion === "2023-24" || schemaVersion === "2024-25") {
    return { template: schemaVersion };
  }
  if (schemaVersion != null && NUMBERED_LIKE_2025_26.has(schemaVersion)) {
    if (producer === "tier1_xlsx" && yearStart != null && yearStart < 2024) {
      return { template: null, reason: "older XLSX layout read with the 2025-26 cell map" };
    }
    return { template: "2025-26" };
  }
  if (schemaVersion == null && (producer === "tier4_docling" || producer === "tier6_html")) {
    return { template: "2025-26" };
  }
  // PRD 038: the template overlay always records the template year it matched. It is never a base artifact,
  // so a missing schema version is not defaulted to 2025-26 the way the Tier 4 / HTML cleaners' ids are.
  if (producer === "tier2_template_overlay") {
    return { template: null, reason: "template overlay artifact without a recorded template year" };
  }
  return {
    template: null,
    reason: `no C1 mapping for schema ${schemaVersion ?? "none"} from ${producer ?? "unknown producer"}`,
  };
}

// Only the cleaner that saw an incomplete FT/PT pair can flag it. A
// missing field in a historical artifact is insufficient evidence (#753).
export function incompleteEnrollment(values: Record<string, FieldValue>): boolean {
  return Object.values(values).some(cell => cell?.incomplete_enrollment === true);
}

export function c1HeadlineTotals(
  values: Record<string, FieldValue>,
  schemaVersion?: string | null,
): C1HeadlineTotals {
  const specs = headlineSpecs(schemaVersion);
  return {
    applied: preferCoherentTotal(values, specs.applied, [specs.admitted]),
    admitted: preferCoherentTotal(values, specs.admitted, [specs.applied]),
    enrolled: incompleteEnrollment(values) ? null : preferCoherentTotal(values, specs.enrolled, [specs.applied, specs.admitted]),
  };
}

const THIRD_CATEGORY = /another gender|other\s*\/\s*unknown|unknown gender|unknown sex|gender unknown/i;

export type C1MarkdownRows = {
  /** Third sex/gender category (another gender, other/unknown, unknown sex). */
  third: C1HeadlineTotals;
  partTimeMen: number | null;
  partTimeWomen: number | null;
  /** Part-time enrolled rows present in the table, with or without a value. */
  partTimeRows: { men: boolean; women: boolean };
  /** "first-year men/women who enrolled" rows without a full-/part-time qualifier. */
  hasDirectSexEnrolled: boolean;
};

/**
 * First-year C1 rows read from the extract's markdown table, e.g.
 * "| Total first-time, first-year of another gender who applied | 5582 |".
 * The Tier 4 label map misses the "of another gender" and "other/unknown"
 * wordings and some part-time rows, so older extracts drop them and
 * men + women sums undercount. First occurrence of each row wins.
 */
export function c1MarkdownRows(markdown: string | null | undefined): C1MarkdownRows {
  const rows: C1MarkdownRows = {
    third: { applied: null, admitted: null, enrolled: null },
    partTimeMen: null,
    partTimeWomen: null,
    partTimeRows: { men: false, women: false },
    hasDirectSexEnrolled: false,
  };
  if (!markdown) return rows;
  let thirdEnrolledDirect: number | null = null;
  let thirdEnrolledParts: number | null = null;
  const seen = new Set<string>();
  for (const line of markdown.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    if (cells.length < 3) continue;
    const label = cells[1];
    if (!/first-year/i.test(label) || /transfer/i.test(label)) continue;
    const stage = /who applied/i.test(label)
      ? "applied"
      : /who were admitted/i.test(label)
        ? "admitted"
        : /who enrolled/i.test(label)
          ? "enrolled"
          : null;
    if (!stage) continue;
    const sex = THIRD_CATEGORY.test(label)
      ? "third"
      : /\bwomen\b|\bfemales?\b/i.test(label)
        ? "women"
        : /\bmen\b|\bmales?\b/i.test(label)
          ? "men"
          : null;
    if (!sex) continue;
    const load = /full-time/i.test(label) ? "ft" : /part-time/i.test(label) ? "pt" : "direct";
    if (stage === "enrolled" && sex !== "third" && load === "direct") rows.hasDirectSexEnrolled = true;
    if (stage === "enrolled" && sex !== "third" && load === "pt") rows.partTimeRows[sex] = true;

    // The value is the first non-empty cell; later cells can be subtotals.
    const valueCell = cells.slice(2).find((cell) => cell !== "");
    if (valueCell === undefined || !/^\d[\d,]*(\.0+)?$/.test(valueCell)) continue;
    const key = `${stage}|${sex}|${load}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const value = Number(valueCell.replace(/,/g, "").replace(/\.0+$/, ""));

    if (sex === "third") {
      if (stage !== "enrolled") rows.third[stage] = value;
      else if (load === "direct") thirdEnrolledDirect = value;
      else thirdEnrolledParts = (thirdEnrolledParts ?? 0) + value;
    } else if (stage === "enrolled" && load === "pt") {
      if (sex === "men") rows.partTimeMen = value;
      else rows.partTimeWomen = value;
    }
  }
  rows.third.enrolled = thirdEnrolledDirect ?? thirdEnrolledParts;
  return rows;
}

function addTo(
  values: Record<string, FieldValue>,
  id: string,
  extra: number,
): FieldValue {
  return { value: String((fieldNumber(values, id) ?? 0) + extra), source: "markdown_c1_row" };
}

/**
 * 2025-26 numbering, as the Tier 4 cleaner writes it for every template:
 * - fill C.103 / C.106 / C.109 (third category) from the markdown when empty;
 * - on templates with only full-time / part-time enrolled rows, older
 *   extractions put the full-time count in C.107 / C.108 and the part-time
 *   count in C.111 / C.113, so add part-time in where the total still equals
 *   the full-time row (newer ones already store the sum).
 */
function withMarkdownC1Rows(
  values: Record<string, FieldValue>,
  markdown: string | null | undefined,
): Record<string, FieldValue> {
  if (!markdown) return values;
  const rows = c1MarkdownRows(markdown);
  const filled = { ...values };
  const slots: [keyof C1HeadlineTotals, string][] = [
    ["applied", "C.103"],
    ["admitted", "C.106"],
    ["enrolled", "C.109"],
  ];
  for (const [stage, id] of slots) {
    const value = rows.third[stage];
    if (value != null && value > 0 && fieldNumber(values, id) == null) {
      filled[id] = { value: String(value), source: "markdown_c1_row" };
    }
  }
  if (!rows.hasDirectSexEnrolled) {
    const parts: [string, string, string, number | null][] = [
      ["C.107", "C.110", "C.111", rows.partTimeMen],
      ["C.108", "C.112", "C.113", rows.partTimeWomen],
    ];
    for (const [total, fullTimeId, partTimeId, partTimeRow] of parts) {
      const pt = fieldNumber(values, partTimeId) ?? partTimeRow;
      const stored = fieldNumber(values, total);
      const fullTime = fieldNumber(values, fullTimeId);
      // Since cleaner #248 the total is written as full-time + part-time
      // already; adding part-time again counted it twice (Barnard 2019-20:
      // 624 + 8 = 632 read as 640). Add it only to a total that is still
      // the full-time count, or when there is no full-time row to tell.
      const alreadySummed = fullTime != null && stored != null && stored !== fullTime;
      if (pt != null && pt > 0 && stored != null && !alreadySummed) {
        filled[total] = addTo(values, total, pt);
      }
    }
  }
  return filled;
}

export type C1Reading =
  | { template: C1Template; totals: C1HeadlineTotals; reason?: undefined }
  | { template: null; totals: null; reason: string };

/**
 * Headline C1 counts for display: picks the numbering the artifact uses,
 * recovers third-category rows from the markdown, and drops any stage whose
 * men + women sum is incomplete. Year pages and the acceptance history both
 * read through here so the two never disagree.
 */
export function readC1Totals({
  values,
  schemaVersion,
  producer,
  yearStart,
  markdown,
}: {
  values: Record<string, FieldValue>;
  schemaVersion: string | null | undefined;
  producer: string | null | undefined;
  yearStart: number | null | undefined;
  markdown?: string | null;
}): C1Reading {
  const mapping = c1TemplateForArtifact({ schemaVersion, producer, yearStart });
  if (!mapping.template) return { template: null, totals: null, reason: mapping.reason };
  const read = mapping.template === "2025-26" ? withMarkdownC1Rows(values, markdown) : values;
  const totals = c1HeadlineTotals(read, mapping.template);
  const unreliable = c1UnreliableSums(read, mapping.template);
  const unconfirmed = unconfirmedSums(read, mapping.template, Boolean(markdown));
  if (mapping.template === "2025-26" && markdown && !usesPublishedTotal(read, headlineSpecs("2025-26").enrolled)) {
    // Full-/part-time-only layouts sometimes lose the table's last row: one
    // part-time row read, the other missing entirely. (When both are
    // missing the rows were blank or zero in the files checked.)
    const rows = c1MarkdownRows(markdown);
    if (!rows.hasDirectSexEnrolled) {
      const men = rows.partTimeRows.men || fieldNumber(values, "C.111") != null;
      const women = rows.partTimeRows.women || fieldNumber(values, "C.113") != null;
      if (men !== women) unconfirmed.enrolled = true;
    }
  }
  return {
    template: mapping.template,
    totals: {
      applied: unreliable.applied || unconfirmed.applied ? null : totals.applied,
      admitted: unreliable.admitted || unconfirmed.admitted ? null : totals.admitted,
      enrolled: unreliable.enrolled || unconfirmed.enrolled ? null : totals.enrolled,
    },
  };
}

// Beyond men and women, each group (one category, any of its full-/part-time
// cells) must be present for a sum to count as complete.
const THIRD_CATEGORY_IDS: Record<C1Template, Record<keyof C1HeadlineTotals, string[][]>> = {
  "2023-24": { applied: [["C.103"]], admitted: [["C.107"]], enrolled: [["C.113", "C.114"]] },
  "2024-25": {
    applied: [["C.103"], ["C.104"]],
    admitted: [["C.107"], ["C.108"]],
    enrolled: [["C.113", "C.114"], ["C.115", "C.116"]],
  },
  "2025-26": { applied: [["C.103"]], admitted: [["C.106"]], enrolled: [["C.109"]] },
};

function usesPublishedTotal(
  values: Record<string, FieldValue>,
  spec: HeadlineSpec,
  pairedSpecs: readonly HeadlineSpec[] = [],
): boolean {
  const chosen = preferCoherentTotal(values, spec, pairedSpecs);
  const published = fieldNumber(values, spec.total);
  if (published != null && published > 0 && chosen === published) return true;
  // The printed Total row by sex is also the school's own total.
  const bySex = printedBySexTotal(values, spec, sumPresent(values, spec));
  return bySex != null && chosen === bySex;
}

/**
 * A men + women sum is only complete if the third category was read too.
 * Without the markdown to check, and with no third-category cell present,
 * the sum may silently leave out another-gender or unknown counts (the
 * AcroForm NON_BINARY fields, for one), so it is not shown.
 */
function unconfirmedSums(
  values: Record<string, FieldValue>,
  template: C1Template,
  hasMarkdown: boolean,
): C1UnreliableSums {
  const specs = headlineSpecs(template);
  const check = (stage: keyof C1HeadlineTotals): boolean => {
    if (usesPublishedTotal(values, specs[stage])) return false;
    if (hasMarkdown) return false;
    return !THIRD_CATEGORY_IDS[template][stage].every((group) =>
      group.some((id) => fieldNumber(values, id) != null),
    );
  };
  return { applied: check("applied"), admitted: check("admitted"), enrolled: check("enrolled") };
}

const SPLIT_GAP_MIN = 20;

export type C1UnreliableSums = { applied: boolean; admitted: boolean; enrolled: boolean };

/**
 * Stages whose headline number is a men + women sum that cannot be trusted:
 * - one side is missing or zero while a neighboring stage has at least
 *   SPLIT_GAP_MIN of that sex (400 women admitted, no women applied), or
 * - the men and women cells are identical at this stage and another one,
 *   the signature of one column read twice (seen at women's colleges).
 * Stages that use the school's own published total are never flagged. Only
 * the 2025-26 numbering is checked; the older extracts that rely on sums
 * all use it.
 */
export function c1UnreliableSums(
  values: Record<string, FieldValue>,
  template: C1Template,
): C1UnreliableSums {
  if (template !== "2025-26") return { applied: false, admitted: false, enrolled: false };
  const specs = headlineSpecs(template);
  const stages = [
    { spec: specs.applied, ids: ["C.101", "C.102"] },
    { spec: specs.admitted, ids: ["C.104", "C.105"] },
    { spec: specs.enrolled, ids: ["C.107", "C.108"] },
  ];
  const sides = stages.map(({ ids }) => ids.map((id) => fieldNumber(values, id)));
  const duplicated = sides.map(([men, women]) => men != null && men > 0 && men === women);
  const duplicatedStages = duplicated.filter(Boolean).length;

  const flagged = (stage: number): boolean => {
    if (usesPublishedTotal(values, stages[stage].spec)) return false;
    if (duplicated[stage] && duplicatedStages >= 2) return true;
    return [0, 1].some((side) => {
      const here = sides[stage][side];
      if (here != null && here !== 0) return false;
      return [stage - 1, stage + 1].some((neighbor) => {
        const count = sides[neighbor]?.[side];
        return count != null && count >= SPLIT_GAP_MIN;
      });
    });
  };
  return { applied: flagged(0), admitted: flagged(1), enrolled: flagged(2) };
}
