// D2 in the 2023-24 numbering, on the page and in both downloads. Invented counts.
import { inflateRawSync } from "node:zlib";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { FieldsView } from "./FieldsView";
import { buildReconstructedTables } from "@/lib/reconstructed-tables";
import { buildCdsCsv, buildCdsWorkbook, type SpreadsheetInput } from "@/lib/spreadsheet";
import type { FieldValue } from "@/lib/types";

type Values = Record<string, FieldValue>;
const cells = (counts: Record<number, string>, source = "tier4_cleaner"): Values =>
  Object.fromEntries(Object.entries(counts).map(([n, value]) => [`D.${n}`, { value, source }]));

// Men, women, (another gender), total. The applied total is 7 over its parts, as printed.
const FIVES = cells({ 201: "310", 202: "420", 205: "737", 206: "31", 207: "0", 210: "31", 211: "11", 212: "0", 215: "11" });
const FOURS = cells({ 201: "310", 202: "420", 204: "730", 205: "31", 206: "42", 208: "73", 209: "11", 210: "12", 212: "23" });

const d2 = (values: Values, schema: string | null = "2023-24") =>
  buildReconstructedTables(values, schema).find((t) => t.key === "d2-transfer-admissions")!;
const shown = (values: Values, schema?: string | null) =>
  d2(values, schema).rows.map((row) => row.cells.map((c) => (c.missing ? null : c.display)));
const NEW = ["Men", "Women", "Another gender", "Total"];
const OLD = ["Males", "Females", "Unknown", "Total"];

const input = (values: Values, schemaVersion = "2023-24"): SpreadsheetInput => ({
  schoolId: "example", schoolName: "Example", year: "2023-24", generatedAt: "2027-01-02",
  documents: [{ variant: null, schemaVersion, sourceUrl: null, values }],
});
function csvLabels(values: Values, schema?: string) {
  return buildCdsCsv(input(values, schema)).split("\r\n").flatMap((line) => {
    const m = /,([^,]*),(D\.2\d\d),([^,]*),([^,]*),([^,]*),/.exec(line);
    return m ? [m.slice(1)] : [];
  });
}
function sheetText(xlsx: Buffer): string {
  let text = "";
  for (let at = 0; xlsx.readUInt32LE(at) === 0x04034b50; ) {
    const size = xlsx.readUInt32LE(at + 18);
    const body = at + 30 + xlsx.readUInt16LE(at + 26) + xlsx.readUInt16LE(at + 28);
    const raw = xlsx.subarray(body, body + size);
    text += xlsx.readUInt16LE(at + 8) ? inflateRawSync(raw) : raw;
    at = body + size;
  }
  return text;
}

describe("2023-24 D2 numbered by fives", () => {
  it("puts each count under its own group and keeps zeros, blanks and the printed total", () => {
    expect(d2(FIVES).columns).toEqual(NEW);
    expect(shown(FIVES)).toEqual([
      ["310", "420", null, "737"],
      ["31", "0", null, "31"],
      ["11", "0", null, "11"],
    ]);
  });

  it("keeps Another gender apart from Unknown, which the form does not ask", () => {
    const table = d2({ ...FIVES, ...cells({ 203: "7", 208: "0", 213: "0" }) });
    expect(table.rows.map((r) => [r.cells[2].fieldId, r.cells[2].display])).toEqual([["D.203", "7"], ["D.208", "0"], ["D.213", "0"]]);
    expect(table.rows[0].cells.map((c) => c.label)).toEqual(NEW);
  });

  it("reads a filing that reports totals only", () => {
    expect(shown(cells({ 205: "1,910", 210: "1,715", 215: "1,081" }))).toEqual([
      [null, null, null, "1,910"], [null, null, null, "1,715"], [null, null, null, "1,081"],
    ]);
  });

  it("prints one table on the page and repeats no count below it", () => {
    const html = renderToStaticMarkup(<FieldsView values={FIVES} schemaVersion="2023-24" />);
    const text = html.replace(/<[^>]+>/g, "|");
    expect(text).toMatch(/Men\|+Women\|+Another gender\|+Total/);
    expect(text).toMatch(/Applied\|+310\|+420\|+Not reported\|+737\|/);
    expect(text).toMatch(/Enrolled\|+11\|+0\|+Not reported\|+11\|/);
    expect(text).not.toMatch(/Males|D\.2\d\d/);
  });

  it("labels the same fields the same way in the CSV and the workbook", () => {
    const rows = csvLabels(FIVES);
    expect(rows.map(([, id, label, value]) => [id, label, value])).toEqual([
      ["D.201", "Men", "310"], ["D.202", "Women", "420"], ["D.205", "Total", "737"],
      ["D.206", "Men", "31"], ["D.207", "Women", "0"], ["D.210", "Total", "31"],
      ["D.211", "Men", "11"], ["D.212", "Women", "0"], ["D.215", "Total", "11"],
    ]);
    expect(new Set(rows.map(([subsection, , , , type]) => subsection + type))).toEqual(new Set(["Fall ApplicantsNumber"]));
    const sheet = sheetText(buildCdsWorkbook(input(FIVES)));
    const book = [...sheet.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map((m) => m[1].replace(/<[^>]+>/g, "|"));
    for (const [, id, label, value] of rows) {
      const row = book.find((r) => r.includes(`|${id}|`));
      expect(row?.split("|")).toEqual(expect.arrayContaining([label, value]));
    }
  });

  it("relabels D2 only", () => {
    const other = { "C.101": { value: "5" }, "D.301": { value: "X" } };
    const line = (csv: string, id: string) => csv.split("\r\n").find((l) => l.includes(`,${id},`));
    for (const id of ["C.101", "D.301"])
      expect(line(buildCdsCsv(input({ ...FIVES, ...other })), id)).toBe(line(buildCdsCsv(input(other)), id));
  });
});

describe("D2 layouts without that proof stay as they were", () => {
  it.each<[string, Values, string | null]>([
    ["2023-24 numbered by fours", FOURS, "2023-24"],
    ["2023-24 with no enrolled total or other gender", cells({ 201: "310", 202: "420", 205: "730" }), "2023-24"],
    ["2023-24 with a number the form lacks", { ...FOURS, ...cells({ 215: "11" }) }, "2023-24"],
    ["2023-24 where only the fallback reader wrote D.215", { ...cells({ 201: "310", 205: "31" }), ...cells({ 215: "11" }, "tier4_llm_fallback") }, "2023-24"],
    ["another year's schema", FIVES, "2025-26"],
    ["no schema", FIVES, null],
  ])("%s", (_, values, schema) => {
    expect(d2(values, schema).columns).toEqual(OLD);
    expect(d2(values, schema).rows[0].cells.map((c) => c.fieldId)).toEqual(["D.201", "D.202", "D.203", "D.204"]);
    if (schema) expect(csvLabels(values, schema).find(([, id]) => id === "D.205")?.[2]).toBe("Males (Males)");
  });

  it("keeps Unknown in the 2024-25 table and its mixed numbering", () => {
    expect(d2({ ...FIVES, ...cells({ 204: "7" }) }, "2024-25").columns).toEqual(["Men", "Women", "Another gender", "Unknown", "Total"]);
    expect(d2(FOURS, "2024-25").columns).toEqual(OLD);
  });
});
