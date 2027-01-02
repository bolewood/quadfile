import { describe, expect, it } from "vitest";
import { withPrintedPercentileColumns } from "./c9-percentile-columns";
import { buildReconstructedTables } from "./reconstructed-tables";
import type { FieldValue } from "./types";

// Invented scores throughout. No filing is quoted.
const values = (cells: Record<string, string>): Record<string, FieldValue> =>
  Object.fromEntries(Object.entries(cells).map(([id, value]) => [id, { value, source: "tier4_cleaner" }]));
const plain = (fields: Record<string, FieldValue>) =>
  Object.fromEntries(Object.entries(fields).map(([id, field]) => [id, field.value]));
const read = (cells: Record<string, string>, markdown: string | null) =>
  plain(withPrintedPercentileColumns(values(cells), markdown));

const TWO = `| | 25th Percentile | 75th Percentile |
|---|---|---|
| SAT Composite | 1110 | 1330 |
| SAT Math | 540 | 670 |
| ACT Composite | 22 | 29 |
`;
const SHIFTED = {
  "C.905": "1110", "C.906": "1330",
  "C.911": "540", "C.912": "670",
  "C.914": "22", "C.915": "29",
};
const MOVED = {
  "C.905": "1110", "C.907": "1330",
  "C.911": "540", "C.913": "670",
  "C.914": "22", "C.916": "29",
};

describe("withPrintedPercentileColumns", () => {
  it("moves a 75th percentile out of the median field under two printed columns", () => {
    expect(read(SHIFTED, TWO)).toEqual(MOVED);
  });

  it("shows the corrected columns in the annual table", () => {
    const table = buildReconstructedTables(withPrintedPercentileColumns(values(SHIFTED), TWO))
      .find((t) => t.key === "c9-percentiles")!;
    expect(table.rows[0].cells.map((cell) => cell.display)).toEqual(["1110", "Not reported", "1330"]);
  });

  it("leaves a complete three-column row alone", () => {
    const three = `| Assessment | 25th Percentile | 50th Percentile | 75th Percentile |
|---|---|---|---|
| SAT Composite | 1110 | 1220 | 1330 |
`;
    const cells = { "C.905": "1110", "C.906": "1220", "C.907": "1330" };
    expect(read(cells, three)).toEqual(cells);
  });

  it("keeps a median when a three-column form leaves its 75th blank", () => {
    const blank = `| Assessment | 25th Percentile | 50th Percentile | 75th Percentile |
|---|---|---|---|
| SAT Composite | 1110 | 1330 | |
`;
    const cells = { "C.905": "1110", "C.906": "1330" };
    expect(read(cells, blank)).toEqual(cells);
  });

  it.each([
    ["no headings", "| SAT Composite | 1110 | 1330 |\n|---|---|---|\n"],
    ["both percentiles in one heading", "| | 25th Percentile 75th Percentile | |\n|---|---|---|\n| SAT Composite | 1110 | 1330 |\n"],
    ["a median under a second heading row", "| | 25th Percentile | 75th Percentile | |\n|---|---|---|---|\n| | | | Median |\n| SAT Composite | 1110 | 1330 | 1220 |\n"],
    ["different printed scores", TWO.replace("1330", "1340")],
    ["headings that only appear in prose", "Report the 25th percentile and the 75th percentile.\n\n| SAT Composite | 1110 | 1330 |\n|---|---|---|\n"],
    ["another question's table under the headings", "| | 25th Percentile | 75th Percentile |\n|---|---|---|\n\n| Percent submitting | 40 | 50 |\n|---|---|---|\n| SAT Composite | 1110 | 1330 |\n"],
    ["a second table that disagrees", `${TWO}\nTransfers\n\n| SAT Composite | 1110 | 1330 |\n|---|---|---|\n`],
  ])("leaves the stored reading with %s", (_, markdown) => {
    const cells = { "C.905": "1110", "C.906": "1330" };
    expect(read(cells, markdown)).toEqual(cells);
  });

  it("does nothing without markdown, or when a 75th is already stored", () => {
    expect(read(SHIFTED, null)).toEqual(SHIFTED);
    const full = { "C.905": "1110", "C.906": "1330", "C.907": "1330" };
    expect(read(full, TWO)).toEqual(full);
  });

  it("follows the headings across a page break and past rows it does not know", () => {
    const split = `| | 25th Percentile | 75th Percentile |
|---|---|---|
| SAT Critical Reading | 530 | 650 |
| SAT Composite | 1110 | 1330 |

| SAT Math | 540 | 670 |
|---|---|---|
| C9 ACT Composite | 22 | 29 |
`;
    expect(read(SHIFTED, split)).toEqual(MOVED);
  });

  it("ends the headings at text between tables", () => {
    const apart = `| | 25th Percentile | 75th Percentile |
|---|---|---|

Transfer students

| SAT Composite | 1110 | 1330 |
|---|---|---|
`;
    const cells = { "C.905": "1110", "C.906": "1330" };
    expect(read(cells, apart)).toEqual(cells);
  });
});
