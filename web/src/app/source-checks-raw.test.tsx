import { inflateRawSync } from "node:zlib";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// #729: the year page's raw tables and the per-school downloads blank the C1
// cells of a count a source check holds.

const mocks = vi.hoisted(() => ({
  fetchDocumentsBySchoolAndYear: vi.fn(),
  fetchExtract: vi.fn(),
  fetchSourceSha256: vi.fn(),
  /** Set to stand in for a template the cell maps do not know. */
  template: undefined as string | undefined,
}));

vi.mock("@/lib/c1-headline-totals", async (original) => {
  const actual = await original<typeof import("@/lib/c1-headline-totals")>();
  return {
    ...actual,
    c1TemplateForArtifact: (artifact: Parameters<typeof actual.c1TemplateForArtifact>[0]) =>
      mocks.template ? { template: mocks.template } : actual.c1TemplateForArtifact(artifact),
  };
});

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async (id: string) => id),
  fetchDocumentsBySchoolAndYear: mocks.fetchDocumentsBySchoolAndYear,
  fetchSchoolDocuments: vi.fn(async () => []),
  fetchSchoolYearFacts: vi.fn(async () => []),
  fetchSchoolYearFactsUnchecked: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyByDocumentId: vi.fn(async () => null),
  fetchExtract: mocks.fetchExtract,
  fetchSourceSha256: mocks.fetchSourceSha256,
}));
vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import checks from "@/data/source-checks.json";
import { withheldC1Cells } from "@/lib/source-check-cells";
import { decideSourceChecks } from "@/lib/source-checks";
import { GET as getCsv } from "./schools/[school_id]/[year]/cds.csv/route";
import { GET as getXlsx } from "./schools/[school_id]/[year]/cds.xlsx/route";
import SchoolYearPage from "./schools/[school_id]/[year]/page";

const GT = "801630fb-20ff-4446-9b66-278079850c63";
const FDU = "40df167c-f911-4e9d-ac74-85cbdcb22bbf";
const SMC = "0206234c-27da-4494-a369-54131de594e1";

/** Georgia Tech 2022's C1 cells as production holds them: no enrolled total cell. */
const GT_VALUES = {
  "C.101": "33820", "C.102": "16790", "C.104": "4847", "C.105": "3825",
  "C.107": "2099", "C.108": "6", "C.110": "2099", "C.111": "11", "C.113": "6",
  // Residency cells render outside the C1 table, one per stage.
  "C.119": "5000", "C.121": "1500",
  // Not C1 counts: must survive.
  "C.1101": "91.00", "C.1302": "75",
};
const GT_ENROLLED_CELLS = ["C.107", "C.108", "C.110", "C.111", "C.113", "C.121"];

function serve(
  documentId: string,
  year: string,
  values: Record<string, string>,
  { schemaVersion = null as string | null } = {},
) {
  const check = checks.find((c) => c.document_id === documentId);
  mocks.fetchDocumentsBySchoolAndYear.mockResolvedValue([{
    document_id: documentId,
    school_id: "school",
    school_name: "School",
    canonical_year: year,
    cds_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: "school/file.pdf",
    source_format: "pdf_flat",
  }]);
  mocks.fetchSourceSha256.mockResolvedValue(check?.source_sha256 ?? "sha");
  mocks.fetchExtract.mockResolvedValue({
    canonical: {
      producer: "tier4_docling",
      producer_version: check?.extraction_version.replace("tier4_docling-", "") ?? "0.3.0",
      notes: { schema_version: schemaVersion },
    },
    fallback: null,
    mergedValues: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }])),
  });
}

const params = (year: string) => ({ params: Promise.resolve({ school_id: "school", year }) });

function find(node: ReactNode, name: string): ReactElement | null {
  if (Array.isArray(node)) return node.map((child) => find(child, name)).find(Boolean) ?? null;
  if (!isValidElement(node)) return null;
  if (typeof node.type === "function" && node.type.name === name) return node;
  return find((node.props as { children?: ReactNode }).children, name);
}

/** The year page's raw field table, rendered. */
async function fieldsHtml(year: string): Promise<string> {
  const variant = find(await SchoolYearPage(params(year)), "DocumentVariant")!;
  const section = await (variant.type as (props: unknown) => Promise<ReactNode>)(variant.props);
  return renderToStaticMarkup(find(section, "FieldsView")!);
}

const text = (html: string) => html.replace(/<[^>]+>/g, "").replaceAll("&#x27;", "'");

/** The data cells of one C1 table row. */
function row(html: string, label: string): string[] {
  const tr = html.split("<tr>").find((part) => part.includes(`>${label}</th>`))!;
  return [...tr.split("</tr>")[0].matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((m) => m[1]);
}

/** A KV row's value, for cells outside the C1 table. */
function kv(html: string, id: string): string {
  return html.match(new RegExp(`<div id="${id}"[^>]*><span[^>]*>.*?</span><span[^>]*>(.*?)</span>`))![1];
}

async function csv(year: string): Promise<string[]> {
  const body = await (await getCsv(new Request("https://x.test/cds.csv"), params(year))).text();
  return body.trimEnd().split("\r\n");
}

const splitCsv = (line: string) =>
  line.match(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, ""));

/** field_id -> [value, value_type ... withheld, reason] for simple (unquoted) tails. */
async function csvCells(year: string) {
  const lines = await csv(year);
  return new Map(lines.slice(1).map((line) => {
    const cells = splitCsv(line);
    return [cells[8], { value: cells[10], withheld: cells[13], reason: cells[14] }];
  }));
}

/** Every section-tab row of the XLSX, keyed by field id: column letter -> text. */
async function xlsxRows(year: string) {
  const buffer = Buffer.from(await (await getXlsx(new Request("https://x.test/cds.xlsx"), params(year))).arrayBuffer());
  const rows = new Map<string, Record<string, string>>();
  const all: { cells: Record<string, string>; types: Record<string, string | undefined> }[] = [];
  let readme = "";
  let offset = 0;
  while (buffer.readUInt32LE(offset) === 0x04034b50) {
    const size = buffer.readUInt32LE(offset + 18);
    const nameLength = buffer.readUInt16LE(offset + 26);
    const start = offset + 30 + nameLength + buffer.readUInt16LE(offset + 28);
    const name = buffer.subarray(offset + 30, offset + 30 + nameLength).toString("ascii");
    const xml = inflateRawSync(buffer.subarray(start, start + size)).toString("utf-8");
    offset = start + size;
    if (name === "xl/worksheets/sheet1.xml") readme = xml;
    if (!/sheet([2-9]|\d\d)\.xml$/.test(name)) continue;
    for (const [, body] of xml.matchAll(/<row [^>]*>(.*?)<\/row>/g)) {
      const cells: Record<string, string> = {};
      const types: Record<string, string | undefined> = {};
      // An absent column key means the sheet has no <c> at all: a truly empty cell.
      for (const [, column, attrs, inner] of body.matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>(.*?)<\/c>)/g)) {
        cells[column] = (inner ?? "").replace(/<[^>]+>/g, "");
        types[column] = attrs.match(/\bt="([^"]*)"/)?.[1];
      }
      all.push({ cells, types });
      rows.set(cells.B, cells);
    }
  }
  return { rows, all, readme };
}

const NOTE = "Withheld after a check against the school's original file. The file is linked above.";

beforeEach(() => vi.clearAllMocks());

describe("Georgia Tech 2022: enrolled held", () => {
  beforeEach(() => serve(GT, "2022-23", GT_VALUES));

  it("withholds the enrolled rows, the recomputed Total and the residency cell on the page", async () => {
    const html = await fieldsHtml("2022-23");
    // Males, Females, Unknown sex, Total
    expect(row(html, "Enrolled")).toEqual(["Withheld", "Withheld", "Withheld", "Withheld"]);
    expect(row(html, "Enrolled full-time")).toEqual(["Withheld", "Withheld", "Withheld", "Not reported"]);
    expect(row(html, "Enrolled part-time")).toEqual(["Withheld", "Withheld", "Withheld", "Not reported"]);
    expect(row(html, "Applied")).toEqual(["33820", "16790", "Not reported", "50,610"]);
    expect(row(html, "Admitted")).toEqual(["4847", "3825", "Not reported", "8,672"]);
    expect(kv(html, "C.121")).toBe("Withheld");
    expect(kv(html, "C.119")).toBe("5,000");
    expect(text(html)).toContain(NOTE);
    expect(text(html)).not.toMatch(/2,?099|2,?105|2,?122|3,?647/);
  });

  it("empties the CSV values and says why", async () => {
    const cells = await csvCells("2022-23");
    for (const id of GT_ENROLLED_CELLS) {
      expect(cells.get(id), id).toEqual({ value: "", withheld: "true", reason: "source_check_stored_wrong" });
    }
    expect(cells.get("C.101")).toEqual({ value: "33820", withheld: "false", reason: "" });
    expect(cells.get("C.119")).toEqual({ value: "5000", withheld: "false", reason: "" });
    expect(cells.get("C.1101")).toEqual({ value: "91.00", withheld: "false", reason: "" });
    expect((await csv("2022-23"))[0]).toMatch(/,value,value_type,source,withheld,withheld_reason$/);
  });

  it("leaves both XLSX value columns empty, never a string in the numeric one", async () => {
    const { rows, all, readme } = await xlsxRows("2022-23");
    // A Table, B Field ID, C Field, D Value, E As published, F type, G Source, H Withheld, I reason
    for (const id of GT_ENROLLED_CELLS) {
      const cells = rows.get(id)!;
      expect([cells.D, cells.E, cells.H, cells.I], id).toEqual([undefined, undefined, "true", "source_check_stored_wrong"]);
    }
    // The parser does see a number cell (no t) and a string cell (t="inlineStr").
    const unheld = all.find((r) => r.cells.B === "C.101")!;
    expect([unheld.types.D, unheld.types.E]).toEqual([undefined, "inlineStr"]);
    expect([rows.get("C.101")!.D, rows.get("C.101")!.E, rows.get("C.101")!.H]).toEqual(["33820", "33820", "false"]);
    expect(readme).toContain("Some values are withheld");
  });

  it("still says why when the held row has no extracted cell", async () => {
    serve(GT, "2022-23", { "C.101": "33820", "C.102": "16790" });
    const html = await fieldsHtml("2022-23");
    expect(row(html, "Enrolled")).toEqual(["Withheld", "Withheld", "Withheld", "Withheld"]);
    expect(text(html)).toContain(NOTE);
  });

  it("reads the check once per page", async () => {
    await fieldsHtml("2022-23");
    expect(mocks.fetchSourceSha256).toHaveBeenCalledTimes(1);
  });

  it("fails rather than serve the stored cells when the check cannot be read", async () => {
    mocks.fetchSourceSha256.mockRejectedValue(new Error("db down"));
    await expect(fieldsHtml("2022-23")).rejects.toThrow("db down");
    await expect(csv("2022-23")).rejects.toThrow("db down");
    await expect(xlsxRows("2022-23")).rejects.toThrow("db down");
  });
});

describe("other holds", () => {
  it("withholds only Saint Mary's applicants", async () => {
    serve(SMC, "2024-25", { "C.101": "1900", "C.117": "4309", "C.118": "3816", "C.119": "424" }, { schemaVersion: "2024-25" });
    const cells = await csvCells("2024-25");
    expect(["C.101", "C.117", "C.118", "C.119"].map((id) => cells.get(id)!.withheld)).toEqual(["true", "true", "false", "false"]);
  });

  it("withholds every stage of Fairleigh Dickinson 2024", async () => {
    serve(FDU, "2024-25", { "C.101": "7000", "C.105": "6000", "C.117": "11478", "C.118": "10665", "C.119": "1188" }, { schemaVersion: "2024-25" });
    const html = await fieldsHtml("2024-25");
    for (const label of ["Applied", "Admitted", "Enrolled total"]) expect(row(html, label)).toContain("Withheld");
    expect(text(html)).toContain(NOTE);
    expect(text(html)).not.toMatch(/7,?000|6,?000|11,?478|10,?665|1,?188/);
    const cells = await csvCells("2024-25");
    expect([...cells.values()].map((c) => c.reason)).toEqual(Array(5).fill("source_check_wrong_document"));
  });
});

const INDIANA_2020 = "50ba0482-054f-427a-a146-ce5068a00861"; // only admitted is held

describe("when the template is unknown, both numberings", () => {
  // A future template with no cell map, in a 2025 layout. No stored C.118.
  const serveUnknown = () =>
    serve(INDIANA_2020, "2027-28", { "C.105": "3825", "C.107": "2099", "C.108": "2000" }, { schemaVersion: "2027-28" });

  it("never shows a Total recomputed next to its withheld parts", async () => {
    serveUnknown();
    const html = await fieldsHtml("2027-28");
    // C.105 is admitted under 2025 numbering; C.107 and C.108 are admitted under 2024's.
    expect(row(html, "Enrolled")).toEqual(["Withheld", "Withheld", "Not reported", "Withheld"]);
    expect(text(html)).not.toMatch(/4,?099/);
  });

  it("withholds the held stage's ids of both numberings from the download", async () => {
    serveUnknown();
    const cells = await csvCells("2027-28");
    expect(["C.105", "C.107", "C.108"].map((id) => cells.get(id)!.withheld)).toEqual(["true", "true", "true"]);
  });
});

describe("a template that has no cell map", () => {
  afterEach(() => (mocks.template = undefined));

  it("gets both numberings, not the 2025-26 one", () => {
    mocks.template = "2027-28";
    const withheld = withheldC1Cells(
      new Map([["enrolled", "source_check_stored_wrong"]]), {},
      { schemaVersion: "2027-28", producer: "tier4_docling", yearStart: 2027 }, "2027-28",
    );
    // C.119 is enrolled only under the 2024 numbering, C.107 only under 2025's.
    expect([withheld.cells.has("C.119"), withheld.cells.has("C.107")]).toEqual([true, true]);
  });
});

describe("two variants, one held", () => {
  beforeEach(() => {
    serve(GT, "2022-23", GT_VALUES);
    const base = { school_id: "school", school_name: "School", canonical_year: "2022-23", cds_year: "2022-23",
      extraction_status: "extracted", data_quality_flag: null, source_storage_path: "school/file.pdf", source_format: "pdf_flat" };
    mocks.fetchDocumentsBySchoolAndYear.mockResolvedValue([
      { ...base, document_id: GT, sub_institutional: null },
      { ...base, document_id: "unchecked", sub_institutional: "Evening" },
    ]);
    const gtExtract = mocks.fetchExtract();
    mocks.fetchExtract.mockImplementation(async (id: string) =>
      id === "unchecked"
        ? { canonical: null, fallback: null, mergedValues: { "C.107": { value: "20" } } }
        : gtExtract);
  });

  it("withholds only the held variant in the CSV", async () => {
    const c107 = (await csv("2022-23")).map(splitCsv).filter((c) => c[8] === "C.107");
    expect(c107.map((c) => [c[3], c[10], c[13], c[14]])).toEqual([
      ["", "", "true", "source_check_stored_wrong"],
      ["Evening", "20", "false", ""],
    ]);
  });

  it("does the same in the XLSX, one column over", async () => {
    const { all } = await xlsxRows("2022-23");
    // A Variant, B Table, C Field ID, D Field, E Value, F As published, G type, H Source, I Withheld, J reason
    const c107 = all.filter((r) => r.cells.C === "C.107").map((r) => r.cells);
    expect(c107.map((c) => [c.A, c.E, c.F, c.I, c.J])).toEqual([
      ["Main", undefined, undefined, "true", "source_check_stored_wrong"],
      ["Evening", "20", "20", "false", undefined],
    ]);
  });
});

describe("the reason comes from the deciding record", () => {
  const record = (verdict: string, sha: string) =>
    ({ metric: "enrolled", verdict, stored_value: 1, source_sha256: sha, extraction_version: "p-1" });
  const decide = (...records: ReturnType<typeof record>[]) =>
    decideSourceChecks(records, { documentId: "d", canonicalYear: "2024-25", extract: null, sha256: "now" }).verdicts.get("enrolled");

  it("is the newest negative record, not any earlier one", () => {
    expect(decide(record("wrong_document", "old"), record("stored_wrong", "older"))).toBe("stored_wrong");
    expect(decide(record("stored_wrong", "old"), record("wrong_document", "older"))).toBe("wrong_document");
  });
});

describe("a document with no checks", () => {
  beforeEach(() => serve("unchecked", "2022-23", { "C.101": "100", "C.107": "20" }));

  it("has the old CSV plus the two columns, with no extra read", async () => {
    // Every column up to `source` is what the route wrote before #729.
    expect(await csv("2022-23")).toEqual([
      "school_id,school_name,cds_year,variant,section,section_name,table,subsection,field_id,field_label,value,value_type,source,withheld,withheld_reason",
      expect.stringMatching(/^school,School,2022-23,,C,.*,C\.101,.*,100,[^,]*,parser,false,$/),
      expect.stringMatching(/^school,School,2022-23,,C,.*,C\.107,.*,20,[^,]*,parser,false,$/),
    ]);
    expect(mocks.fetchSourceSha256).not.toHaveBeenCalled();
  });

  it("shows every figure on the page and in the XLSX", async () => {
    const html = await fieldsHtml("2022-23");
    expect(html).not.toContain("Withheld");
    const { rows, readme } = await xlsxRows("2022-23");
    expect([rows.get("C.101")!.D, rows.get("C.101")!.H, rows.get("C.101")!.I ?? ""]).toEqual(["100", "false", ""]);
    expect(readme).not.toContain("withheld");
  });
});

describe("withheldC1Cells", () => {
  const enrolled = new Map([["enrolled", "source_check_stored_wrong"]] as const);
  const cells = (schemaVersion: string | null, layout: string | null, producer = "tier4_docling") =>
    [...withheldC1Cells(enrolled, {}, { schemaVersion, producer, yearStart: 2022 }, layout).cells.keys()];

  it("follows the numbering the check was read with", () => {
    expect(cells(null, "2022-23")).toContain("C.118"); // enrolled Total in 2025-26
    expect(cells(null, "2022-23")).toContain("C.1T03");
    expect(cells("2024-25", "2024-25")).not.toContain("C.118"); // admitted Total in 2024-25
    expect(cells("2024-25", "2024-25")).toEqual(expect.arrayContaining(["C.109", "C.116", "C.119", "C.131"]));
  });

  it("blanks both numberings when the template is unknown or the layout disagrees", () => {
    for (const both of [cells(null, null, "tier2_acroform"), cells(null, "2024-25")]) {
      expect(both).toEqual(expect.arrayContaining(["C.107", "C.116", "C.118", "C.119"]));
    }
  });
});

describe("C9 Percent column (#736)", () => {
  it("is settled by the page's producer and class size, as the ribbon is", async () => {
    // 2 submitters in a class of 351: "0.5" is 0.5%. Without the class it would read 50%.
    serve("00000000-0000-0000-0000-000000000736", "2024-25", {
      "C.101": "500", "C.102": "500", "C.105": "300", "C.106": "300", "C.109": "200", "C.111": "151",
      "C.117": "1000", "C.118": "600", "C.119": "351",
      "C.901": "0.5", "C.903": "2",
    }, { schemaVersion: "2024-25" });
    expect(row(await fieldsHtml("2024-25"), "SAT")).toEqual(["0.5%", "2"]);
  });
});
