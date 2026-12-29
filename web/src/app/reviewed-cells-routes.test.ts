// #737: the year CSV serves the reviewed C9 cells for the reviewed file only.
// The filing's identity is real; the other values are invented.
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ documents: vi.fn(), extract: vi.fn(), sha: vi.fn() }));
vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async (id: string) => id),
  fetchDocumentsBySchoolAndYear: mocks.documents,
  fetchExtract: mocks.extract,
  fetchSourceSha256: mocks.sha,
}));

import { GET as getCsv } from "./schools/[school_id]/[year]/cds.csv/route";

const SHA = "c2bfa0cc358c5eb19b810a2e054b64c8b5c36fc81dd79a4099008a4738798960";
const params = { params: Promise.resolve({ school_id: "university-of-san-francisco", year: "2022-23" }) };
const request = new Request("https://www.quadfile.org/");

function serve(sha: string) {
  mocks.sha.mockResolvedValue(sha);
  mocks.documents.mockResolvedValue([{
    document_id: "566a1532-35ac-4646-87ce-eed6fc5cb6cf", school_id: "university-of-san-francisco",
    school_name: "University of San Francisco", canonical_year: "2022-23", cds_year: "2022-23",
    extraction_status: "extracted", participation_status: "published", removed_at: null, data_quality_flag: null,
    sub_institutional: null, source_storage_path: `x/${sha}.pdf`,
  }]);
  const values = { "C.901": { value: "3", source: "tier4_cleaner" }, "C.905": { value: "1200", source: "tier4_cleaner" } };
  mocks.extract.mockResolvedValue({
    canonical: { id: "a", producer: "tier4_docling", producer_version: "0.3.0", notes: { schema_version: "2025-26", values } },
    fallback: null, mergedValues: values,
  });
}

/** field_id → [value, source] for C.901 to C.905. */
async function csvCells() {
  const csv = await (await getCsv(request, params)).text();
  const row = /,(C\.90[1-5]),(?:"[^"]*"|[^,"]*),([^,]*),(?:"[^"]*"|[^,"]*),([^,]*),false,/;
  return Object.fromEntries(csv.split("\r\n").flatMap((line) => {
    const m = row.exec(line);
    return m ? [[m[1], [m[2], m[3]]]] : [];
  }));
}

beforeEach(() => serve(SHA));

it("puts the four reviewed cells in the year CSV and leaves the next one alone", async () => {
  expect(await csvCells()).toEqual({
    "C.901": ["17.3", "reported"], "C.902": ["7.9", "reported"], "C.903": ["269", "reported"], "C.904": ["123", "reported"],
    "C.905": ["1200", "tier4_cleaner"],
  });
});

it.each([
  ["read another file (#712)", { canonical: null, fallback: null, mergedValues: {}, sourceMismatch: true }],
  ["has no artifact", { canonical: null, fallback: null, mergedValues: {} }],
])("adds no reviewed cell when the extraction %s", async (_, extract) => {
  mocks.extract.mockResolvedValue(extract);
  const csv = await (await getCsv(request, params)).text();
  expect(csv).not.toMatch(/,C\.9\d\d,/);
  // The filing's earlier reviewed topics keep their existing behaviour.
  expect(csv).toMatch(/,C\.202,/);
});

it("serves the extraction unchanged when the archived file differs", async () => {
  serve("0".repeat(64));
  expect(await csvCells()).toEqual({ "C.901": ["3", "tier4_cleaner"], "C.905": ["1200", "tier4_cleaner"] });
});
