import { getFieldDisplayLabel } from "./schema-labels";
import { buildReconstructedTables } from "./reconstructed-tables";
import { describe, expect, it } from "vitest";
import { annualHolds, approvedFiling, approvedC1, approvedEd, reviewedStrategy, approvedTrends, annualValues, cdsHistory, historyFacts } from "./cds-history";
// eslint-disable-next-line @typescript-eslint/no-require-imports
const published: Record<string, Record<string, { year: string; pdf: string }>> = require("../data/cds-history.json");
import type { FieldValue, ManifestRow } from "./types";

describe("published CDS histories", () => {
  for (const [school, filings] of Object.entries(published)) {
    it(`checks each share and source for ${school}`, () => {
      for (const [id, filing] of Object.entries(filings)) {
        const doc = {
          school_id: school, document_id: id, canonical_year: filing.year,
          source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published",
        } as ManifestRow;
        expect(cdsHistory(school, [{ ...doc, latest_canonical_artifact_id: "new" } as ManifestRow])).toEqual(cdsHistory(school, [doc]));
        const rows = historyFacts(cdsHistory(school, [doc]));
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map(r => r.topic)).size).toBe(rows.length);
        for (const r of rows) {
          const n = (k: string) => Number(r.counts[k].value);
          for (const count of Object.values(r.counts)) {
            if (count.basis === "Calculated")
              expect(count.inputs?.reduce((sum, item) => sum + item.value, 0)).toBe(count.value);
          }
          if (r.share === null) {
            expect(r.reason).toBeTruthy();
            continue;
          }
          expect(r.pages.length || r.locations?.length || 0).toBeGreaterThan(0);
          expect(r.share).toBe(r.topic === "I3"
            ? (n("2-9") + n("10-19")) / n("total")
            : n("admitted") / n(r.topic === "C2" ? "joined" : "applied"));
        }
        for (const change of [{ data_quality_flag: "blank_template" }, { removed_at: "2026-01-01" }, { participation_status: "withdrawn" },
          { source_storage_path: `${filing.pdf}.pdf.bak` }, { canonical_year: "unknown" }]) {
          expect(cdsHistory(school, [{...doc, ...change}])).toEqual([]);
        }
      }
    });
  }
});

it("uses the reviewed section row on both annual surfaces only while the source matches", () => {
  const [id, filing] = Object.entries(published.gwu).find(([, f]) => f.year === "2023-24")!;
  const doc = { school_id: "gwu", document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const legacy = { "I.302": { value: "146" }, "I.308": { value: "57" } };
  const fields = annualValues(doc, legacy);
  expect(fields["I.302"].value).toBe("961");
  expect(fields["I.308"].value).toBe("2009");
  expect(fields["I.316"].value).toBe("580");
  expect(annualValues({ ...doc, source_storage_path: "another" }, legacy)).toBe(legacy);
  expect(annualValues({ ...doc, removed_at: "today" }, legacy)).toBe(legacy);
});

it("publishes individually verified bands without inventing a denominator", () => {
  const school = "university-of-north-carolina-at-pembroke";
  const [id, filing] = Object.entries(published[school]).find(([, f]) => f.year === "2021-22")!;
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const fields = annualValues(doc, { "I.307": { value: "4" } });
  expect(fields["I.302"].value).toBe("287");
  expect(fields["I.314"].value).toBe("0");
  for (const id of ["I.307", "I.308", "I.315", "I.316"]) expect(fields[id]).toBeUndefined();
  expect(cdsHistory(school, [doc]).find(r => r.topic === "I3")?.share).toBeNull();
});

it("uses approved admissions operands and removes years misread as ED counts", () => {
  const school = "florida-agricultural-and-mechanical-university";
  const [id, filing] = Object.entries(published[school]).find(([, f]) => f.year === "2015-16")!;
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const legacy = { "C.118": { value: "2015" }, "C.2110": { value: "2015" },
    "C.2111": { value: "2016" }, "B.101": { value: "100" } };
  const result = annualValues(doc, legacy);
  expect(result["C.118"]).toMatchObject({ value: "1485", source: "calculated" });
  expect(result["C.2110"]).toBeUndefined();
  expect(result["C.2111"]).toBeUndefined();
  expect(result["B.101"]).toEqual(legacy["B.101"]);
  expect(annualValues({ ...doc, source_storage_path: null }, legacy)).toBe(legacy);
  expect(annualValues({ ...doc, removed_at: "today" }, legacy)).toBe(legacy);
});

it("keeps reported totals when gender detail is incomplete and labels the template correctly", () => {
  const school = "northeastern-illinois-university";
  const [id, filing] = Object.entries(published[school]).find(([, f]) => f.year === "2023-24")!;
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const values = annualValues(doc, {
    "C.101": { value: "1187" }, "C.102": { value: "1342" }, "C.103": { value: "79" },
    "C.2106": { value: "42" },
  });
  expect(getFieldDisplayLabel("C.117", values["C.117"], filing.year)).toContain("who applied");
  expect(getFieldDisplayLabel("C.2106", values["C.2106"], filing.year)).toContain("applications");
  const table = buildReconstructedTables(values, filing.year).find(t => t.key === "c1-admissions")!;
  expect(table.rows[0].cells.at(-1)?.display).toBe("8,408");
  expect(table.rows[1].cells.at(-1)?.display).toBe("5,930");
});

it("projects approved Early Decision counts only onto the matching filing and passing trends", () => {
  const id = "7d923e35-73cf-4588-a2ef-1604a729b763";
  const school = "carleton-college";
  const filing = published[school][id];
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const fields = annualValues(doc, {});
  expect(fields["C.2110"].value).toBe("556");
  expect(fields["C.2111"].value).toBe("216");
  const trend = { school_id: school, source: "cds", gate_status: "passed", source_document_id: id,
    academic_year: filing.year, year_start: 2012, metric_key: "ed_admitted", value_numeric: 2013
  } as import("./trend-years").SchoolTrendYearRow;
  const values = approvedTrends([trend, { ...trend, source_document_id: "another" },
    { ...trend, gate_status: "suppressed", value_numeric: null }, { ...trend, year_start: 2011 }],
    cdsHistory(school, [doc]));
  expect(values.map(v => v.value_numeric)).toEqual([216, 2013, null, 2013]);
});

it("uses the verified Early Decision pair for the named year only", () => {
  const school = "tulane-university";
  const id = "aa7f1a89-dcd0-40b4-b0dd-9d40c13fabda";
  const filing = published[school][id];
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const history = cdsHistory(school, [doc]);
  expect(approvedEd(history, id, "2022-23")).toEqual({ applied: 1853, admitted: 1258, rate: 1258 / 1853 });
  expect(approvedEd(history, id, "2021-22")).toBeUndefined();
});

it("preserves the Purdue workbook blanks and publishes the corroborated calculation", () => {
  const id = "5a07340a-dc1d-4248-9465-ff5e28a55577";
  const filing = published.purdue[id];
  const doc = { school_id: "purdue", document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const values = annualValues(doc, {
    "C.201": { value: "2" }, "C.103": { value: "37" }, "C.104": { value: "4431" }, "C.113": { value: "11467" },
    "C.110": { value: "37" }, "C.111": { value: "4431" }, "C.118": { value: "30272" },
  });
  for (const id of ["C.103", "C.104", "C.113"]) expect(values[id]).toBeUndefined();
  expect(values["C.201"]).toMatchObject({ value: "Yes", value_type: "YN" });
  expect(values["C.110"].value).toBe("37");
  expect(values["C.111"].value).toBe("4431");
  expect(values["C.118"]).toMatchObject({ value: "39272", source: "calculated" });
  expect(values["C.119"].value).toBe("11467");
  const point = historyFacts(cdsHistory("purdue", [doc])).find(r => r.topic === "C1")!;
  expect(point.share).toBe(39272 / 78745);
  expect(point.note).toContain("C17:C20");
});

it("retains Loyola's disclosures but suppresses the applicant denominator and rate", () => {
  const school = "loyola-university-chicago";
  const id = "576f0c2f-f313-4568-a372-7c8c8e1d539f";
  const filing = published[school][id];
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const history = cdsHistory(school, [doc]);
  const point = history.find(r => r.topic === "C1")!;
  expect(point.share).toBeNull();
  expect(point.reason).toContain("37,824");
  expect(point.fields.applied?.value).toBe(31597);
  const rows = ["applicants", "admit_rate", "admitted"].map(metric_key => ({
    school_id: school, source: "cds", gate_status: "passed", source_document_id: id,
    academic_year: filing.year, year_start: 2021, metric_key, value_numeric: 29117
  } as import("./trend-years").SchoolTrendYearRow));
  expect(approvedTrends(rows, history).map(r => r.value_numeric)).toEqual([null, null, 29117]);
});

it("uses the visible C1 totals and excludes misplaced or blank breakdowns", () => {
  for (const school of ["winthrop-university", "case-western-reserve-university"]) {
    const [id, filing] = Object.entries(published[school]).find(([, d]) => d.year === "2024-25")!;
    const doc = { school_id: school, document_id: id, canonical_year: filing.year,
      source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
    const fields = annualValues(doc, {
      "C.103": { value: "1077" }, "C.107": { value: "906" }, "C.123": { value: "1077" },
    });
    expect(fields["C.103"]).toBeUndefined();
    expect(fields["C.107"]).toBeUndefined();
    if (school === "winthrop-university") {
      expect(fields["C.123"].value).toBe("1077");
      expect(fields["C.117"].value).toBe("7552");
      const trend = { school_id: school, source: "cds", gate_status: "passed", source_document_id: id,
        academic_year: filing.year, year_start: 2024, metric_key: "enrolled_share", value_numeric: 0.13
      } as import("./trend-years").SchoolTrendYearRow;
      // The rate needs its two counts beside it: a missing one may be suppressed.
      const counts = [["enrolled", 900], ["admitted", 5985]].map(([metric_key, value_numeric]) =>
        ({ ...trend, metric_key, value_numeric }) as typeof trend);
      expect(approvedTrends([trend, ...counts], cdsHistory(school, [doc]))[0].value_numeric).toBe(900 / 5985);
      expect(approvedTrends([trend], cdsHistory(school, [doc]))[0].value_numeric).toBeNull();
    } else {
      expect(fields["C.123"]).toBeUndefined();
      expect(fields["C.117"].value).toBe("37082");
    }
  }
});

it("keeps incomplete breakdowns out of all three admissions totals", () => {
  const school = "cuny-bernard-m-baruch-college";
  const [id, filing] = Object.entries(published[school]).find(([, d]) => d.year === "2022-23")!;
  const doc = { school_id: school, document_id: id, canonical_year: filing.year,
    source_storage_path: `originals/${filing.pdf}.pdf`, participation_status: "published" } as ManifestRow;
  const history = cdsHistory(school, [doc]);
  expect(approvedC1({ applied: 25592, admitted: 12693, enrolled: 2585 }, history))
    .toEqual({ applied: null, admitted: null, enrolled: null });
  expect(history.find(t => t.topic === "I3")?.share).toBe(373 / 1767);
  const fields = Object.fromEntries([11507, 14085, 25592].map((value, i) =>
    [["C.101", "C.102", "C.116"][i], { value: String(value), source: "reported" }]));
  const tables = buildReconstructedTables(annualValues(doc, fields), "2025-26", annualHolds(approvedFiling(doc)));
  const row = tables.find(t => t.key === "c1-admissions")?.rows.find(r => r.key === "applied");
  expect(row?.cells.at(-1)?.display).toBe("Withheld");
  expect(row?.cells[0].missing).toBe(false);
  expect(cdsHistory(school, [{ ...doc, canonical_year: "2021-22" }])).toEqual([]);
});

it("keeps both Bates disclosures with their actual period and clears year-based ED summaries", () => {
  for (const [id, year, key, n] of [
    ["0d8ae2cd-faf0-43de-b345-8007cadae837", "2025-26", "C.2110", 949],
    ["63795d14-1d28-4da9-842d-db31c67c3aa7", "2024-25", "C.2106", 1128],
  ] as const) {
    const doc = { school_id: "bates", document_id: id, canonical_year: year,
      source_storage_path: `originals/${published.bates[id].pdf}.pdf`, participation_status: "published" } as ManifestRow;
    const history = cdsHistory("bates", [doc]);
    expect(historyFacts(history).find(r => r.topic === "C21")).toMatchObject({
      period: "Fall 2024 entering class", counts: { applied: { value: n } }, share: null, pages: [23],
    });
    expect(approvedEd(history, id, year)).toBeNull();
    const cached = { documentId: id, cdsYear: year, edApplicants: n, edAdmitted: 300, admitted: 1200 };
    expect(reviewedStrategy(cached, history)).toEqual({ ...cached, edApplicants: null, edAdmitted: null });
    expect(reviewedStrategy(cached, [])).toBe(cached);
    expect(annualValues(doc, { [key]: { value: String(n) } } as Record<string, FieldValue>)[key]).toBeUndefined();
  }
});
