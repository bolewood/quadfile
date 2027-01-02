// CDS forms before 2022-23 print C9 with two score columns, 25th and 75th.
// Extracts number C9 by the three-column form, and older ones filled it by
// position, so a printed 75th percentile sits in the 50th percentile field.
// The same artifact keeps the table as printed. This reads the column headings
// above each score and moves a value only when they prove which column it is.
//
// Never inferred from the year, the size of a score or an empty field. A table
// without its own headings is left as stored.
import { fieldNumber } from "./c1-headline-totals";
import type { FieldValue } from "./types";

type Role = "p25" | "p50" | "p75";
type Columns = Partial<Record<Role, number>>;
type Printed = { p25: string; p75: string } | "other";

/** Label as printed, then the 25th, 50th and 75th percentile fields. */
const ASSESSMENTS: [RegExp, [string, string, string]][] = [
  [/^sat composite$/, ["C.905", "C.906", "C.907"]],
  [/^sat (r )?(ebrw|evidenced? based( reading)?( and)?( writing)?)$/, ["C.908", "C.909", "C.910"]],
  [/^sat (r )?math( section)?$/, ["C.911", "C.912", "C.913"]],
  [/^act composite$/, ["C.914", "C.915", "C.916"]],
  [/^act math$/, ["C.917", "C.918", "C.919"]],
  [/^act english$/, ["C.920", "C.921", "C.922"]],
  [/^act writing$/, ["C.923", "C.924", "C.925"]],
  [/^act science$/, ["C.926", "C.927", "C.928"]],
  [/^act reading$/, ["C.929", "C.930", "C.931"]],
];

const cellsOf = (line: string) =>
  line.trim().replace(/^\||\|$/g, "").split("|").map((cell) => cell.trim());
const isRule = (cells: string[]) => cells.every((cell) => /^:?-+:?$/.test(cell));
const numeric = (cell: string | undefined) =>
  cell != null && /^\d[\d,]*(\.\d+)?$/.test(cell) ? String(Number(cell.replace(/,/g, ""))) : null;

function assessmentIds(label: string): [string, string, string] | null {
  const text = label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/^(c9 )+/, "");
  return ASSESSMENTS.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** The percentile each column is headed with; "unclear" when a heading names two, or one is named twice. */
function headingColumns(cells: string[]): Columns | "unclear" | null {
  const columns: Columns = {};
  let found = false;
  for (const [index, cell] of cells.entries()) {
    const names = new Set<Role>();
    for (const [, n] of cell.matchAll(/\b(25|50|75)\s*th\b/gi)) names.add(`p${n}` as Role);
    if (/\bmedian\b/i.test(cell)) names.add("p50");
    if (names.size === 0) continue;
    found = true;
    const [role] = names;
    if (names.size > 1 || columns[role] != null) return "unclear";
    columns[role] = index;
  }
  return found ? columns : null;
}

/**
 * The scores printed under 25th and 75th headings, by 25th percentile field.
 * "other" marks an assessment also printed some other way, which settles nothing.
 */
function printedTwoColumnScores(markdown: string): Map<string, Printed> {
  const printed = new Map<string, Printed>();
  let columns: Columns | "unclear" | null = null;
  let width = 0;
  let inTable = false;
  for (const line of markdown.split("\n")) {
    if (!line.trim()) {
      inTable = false;
      continue;
    }
    if (!line.trim().startsWith("|")) {
      // Text between tables ends the run the headings cover.
      columns = null;
      inTable = false;
      continue;
    }
    const cells = cellsOf(line);
    if (isRule(cells)) continue;
    const ids = assessmentIds(cells[0]);
    // A page break can split the table: the rest has no headings of its own
    // but the same columns, and goes straight on with another assessment.
    const other = !ids && cells.some((cell) => numeric(cell) != null);
    if (!inTable && (cells.length !== width || other)) columns = null;
    inTable = true;
    width = cells.length;

    if (!ids) {
      const heading = headingColumns(cells);
      if (!heading) continue;
      if (columns && columns !== "unclear" && heading !== "unclear") {
        // A second heading row adds to the first; it cannot rename a column.
        const merged: Columns = { ...columns, ...heading };
        const places = Object.values(merged);
        columns = new Set(places).size === places.length ? merged : "unclear";
      } else {
        columns = columns === "unclear" ? "unclear" : heading;
      }
      continue;
    }
    if (!cells.slice(1).some((cell) => numeric(cell) != null)) continue;
    const two = columns && columns !== "unclear" && columns.p50 == null ? columns : null;
    const p25 = two?.p25 != null ? numeric(cells[two.p25]) : null;
    const p75 = two?.p75 != null ? numeric(cells[two.p75]) : null;
    const before = printed.get(ids[0]);
    const row: Printed = p25 != null && p75 != null ? { p25, p75 } : "other";
    const same = before == null ||
      (before !== "other" && row !== "other" && before.p25 === row.p25 && before.p75 === row.p75);
    printed.set(ids[0], same ? row : "other");
  }
  return printed;
}

/**
 * Values with a printed 75th percentile moved out of the 50th percentile field.
 * Needs all of: 25th and 75th headings with no 50th, both printed scores equal
 * to the stored 25th and 50th, and no stored 75th.
 */
export function withPrintedPercentileColumns(
  values: Record<string, FieldValue>,
  markdown: string | null | undefined,
): Record<string, FieldValue> {
  if (!markdown) return values;
  let result = values;
  const printed = printedTwoColumnScores(markdown);
  for (const [, [p25, p50, p75]] of ASSESSMENTS) {
    const row = printed.get(p25);
    if (!row || row === "other" || !values[p50] || values[p75]) continue;
    if (fieldNumber(values, p25) !== Number(row.p25) || fieldNumber(values, p50) !== Number(row.p75)) continue;
    if (result === values) result = { ...values };
    result[p75] = values[p50];
    delete result[p50];
  }
  return result;
}
