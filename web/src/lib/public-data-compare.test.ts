import { netPriceShort } from "./net-price-copy";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queryMocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(async () => null),
  fetchInstitutionCoverage: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolFederalBaselineIndex: vi.fn(),
  fetchSchoolFederalFacts: vi.fn(),
  fetchScorecardByIpedsId: vi.fn(),
  fetchScorecardByIpedsIds: vi.fn(),
  fetchFsaNonpaymentBySchoolId: vi.fn(),
}));

const tableRows = vi.hoisted(() => ({
  byTable: new Map<string, Record<string, unknown> | null>(),
  /** Answer a select naming the label columns as a database without them does. */
  noLabelColumns: false,
}));

vi.mock("./queries", () => queryMocks);
vi.mock("./supabase-friendly-api", () => ({
  friendlyApiSupabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      let selected = "";
      const self = () => query;
      query.select = (columns: string) => {
        selected = columns;
        return query;
      };
      for (const method of ["eq", "gte", "is", "order", "limit", "in", "abortSignal"]) {
        query[method] = self;
      }
      query.maybeSingle = async () => ({ data: tableRows.byTable.get(table) ?? null, error: null });
      // The compare batches await the builder itself and read an array.
      query.then = (resolve: (r: unknown) => unknown) => {
        if (tableRows.noLabelColumns && selected.includes("source_corrected")) {
          return Promise.resolve({ data: null, error: { code: "42703", message: "column does not exist" } }).then(resolve);
        }
        const row = tableRows.byTable.get(table);
        return Promise.resolve({ data: row ? [row] : [], error: null }).then(resolve);
      };
      return query;
    },
    rpc: vi.fn(),
  },
}));
vi.mock("./supabase", () => ({
  STORAGE_BASE_URL: "https://example.test/storage/v1/object/public/sources",
}));

import { dataLicenseFields } from "./data-license";
import {
  compareSchools,
  compareSchoolsCompact,
  getSchoolFacts,
  publicFieldDefinitions,
  SOURCE_CORRECTED_NOTE,
  SOURCE_HELD_NOTE,
} from "./public-data";

const scorecards = {
  "100001": { ipeds_id: "100001", avg_net_price: 11111, scorecard_data_year: 2023 },
  "100002": { ipeds_id: "100002", avg_net_price: 22222, scorecard_data_year: 2023 },
};

describe("compareSchools scorecard batching", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    queryMocks.fetchSchoolDocuments.mockResolvedValue([]);
    queryMocks.fetchSchoolFederalFacts.mockResolvedValue([]);
    queryMocks.fetchFsaNonpaymentBySchoolId.mockResolvedValue(null);
    queryMocks.fetchInstitutionCoverage.mockImplementation(async (schoolId: string) => ({
      school_id: schoolId,
      school_name: schoolId === "alpha" ? "Alpha College" : "Beta College",
      ipeds_id: schoolId === "alpha" ? "100001" : "100002",
    }));
    queryMocks.fetchScorecardByIpedsId.mockImplementation(async (ipedsId: string | null) =>
      ipedsId ? (scorecards[ipedsId as keyof typeof scorecards] ?? null) : null,
    );
    queryMocks.fetchScorecardByIpedsIds.mockImplementation(async (ipedsIds: Array<string | null>) => {
      const out = new Map();
      for (const id of ipedsIds) {
        if (id && id in scorecards) out.set(id, scorecards[id as keyof typeof scorecards]);
      }
      return out;
    });
  });

  it("fetches scorecard once for the set and keeps getSchoolFacts values", async () => {
    const compared = await compareSchools(["alpha", "beta"], { fields: ["avg_net_price"] });
    expect(queryMocks.fetchScorecardByIpedsIds).toHaveBeenCalledTimes(1);
    expect(queryMocks.fetchScorecardByIpedsIds).toHaveBeenCalledWith(["100001", "100002"]);
    expect(queryMocks.fetchScorecardByIpedsId).not.toHaveBeenCalled();

    const alpha = await getSchoolFacts("alpha", { fields: ["avg_net_price"] });
    expect(compared.rows[0].values.avg_net_price).toEqual(
      alpha?.facts.find((fact) => fact.key === "avg_net_price"),
    );
    expect(compared.rows[1].values.avg_net_price.value).toBe(22222);
  });

  it("says who the older net price fields cover, in v1 notes and compact columns", async () => {
    const facts = await getSchoolFacts("alpha", { fields: ["avg_net_price"] });
    expect(facts?.facts.find((fact) => fact.key === "avg_net_price")?.quality.note).toContain(netPriceShort("unknown"));
    const compact = await compareSchoolsCompact(["alpha"], { fields: ["avg_net_price"] });
    expect(JSON.stringify(compact)).toContain(netPriceShort("unknown"));
  });

  it("carries the data license and credit line on both envelopes", async () => {
    const compared = await compareSchools(["alpha"], { fields: ["avg_net_price"] });
    const facts = await getSchoolFacts("alpha", { fields: ["avg_net_price"] });
    for (const payload of [compared, facts]) {
      expect(payload).toMatchObject(dataLicenseFields());
      expect(payload?.data_license.license).toBe("CC-BY-4.0");
      // Never a bare top-level license: these payloads also carry federal facts.
      expect(payload).not.toHaveProperty("license");
    }
  });
});

describe("source-check labels (#708)", () => {
  const facts = async (row: Record<string, unknown>) => {
    tableRows.byTable.clear();
    tableRows.byTable.set("school_browser_rows", { school_id: "alpha", year_start: 2025, canonical_year: "2025-26", ...row });
    queryMocks.fetchSchoolDocuments.mockResolvedValue([]);
    queryMocks.fetchSchoolFederalFacts.mockResolvedValue([]);
    queryMocks.fetchFsaNonpaymentBySchoolId.mockResolvedValue(null);
    queryMocks.fetchInstitutionCoverage.mockResolvedValue({ school_id: "alpha", school_name: "Alpha College", ipeds_id: "100001" });
    queryMocks.fetchScorecardByIpedsIds.mockResolvedValue(new Map());
    const result = await getSchoolFacts("alpha", { fields: ["applied", "admitted", "acceptance_rate"], includeSummaries: false });
    return Object.fromEntries((result?.facts ?? []).map((fact) => [fact.key, fact]));
  };

  it("labels a corrected count and the rate computed from it", async () => {
    const shown = await facts({ applied: 9599, admitted: 9599, acceptance_rate: 1, source_corrected: ["applied"] });
    expect(shown.applied.value).toBe(9599);
    expect(shown.applied.quality.note).toContain(SOURCE_CORRECTED_NOTE);
    expect(shown.acceptance_rate.quality.note).toContain(SOURCE_CORRECTED_NOTE);
    expect(shown.admitted.quality.note ?? "").not.toContain(SOURCE_CORRECTED_NOTE);
  });

  it("still serves the values from a database without the label columns", async () => {
    tableRows.noLabelColumns = true;
    const shown = await facts({ applied: 9599, admitted: 9599, acceptance_rate: 1 });
    tableRows.noLabelColumns = false;
    expect(shown.applied.value).toBe(9599);
  });

  it("says why a held count is missing", async () => {
    const shown = await facts({ applied: null, admitted: 1365, acceptance_rate: null, source_held: ["applied"] });
    for (const key of ["applied", "acceptance_rate"]) {
      expect(shown[key].value).toBeNull();
      expect(shown[key].quality).toMatchObject({ flag: "not_available", note: SOURCE_HELD_NOTE });
    }
  });
});

describe("compareSchools with unknown school ids (#651)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tableRows.byTable.clear();
    queryMocks.fetchSchoolDocuments.mockResolvedValue([]);
    queryMocks.fetchSchoolFederalFacts.mockResolvedValue([]);
    queryMocks.fetchFsaNonpaymentBySchoolId.mockResolvedValue(null);
    queryMocks.fetchInstitutionCoverage.mockImplementation(async (schoolId: string) =>
      schoolId === "alpha" ? { school_id: "alpha", school_name: "Alpha College", ipeds_id: "100001" } : null,
    );
    queryMocks.fetchScorecardByIpedsId.mockResolvedValue(null);
    queryMocks.fetchScorecardByIpedsIds.mockImplementation(async () => new Map([["100001", scorecards["100001"]]]));
  });

  it("marks unknown ids found: false and still compares the known ones", async () => {
    const compared = await compareSchools(["alpha", "amherst-college", "tulane"], { fields: ["avg_net_price"] });
    expect(compared.schools).toEqual([
      { school_id: "alpha", school_name: "Alpha College", found: true },
      {
        school_id: "amherst-college",
        school_name: null,
        found: false,
        did_you_mean: [{ school_id: "amherst", name: "Amherst College", state: "MA" }],
      },
      { school_id: "tulane", school_name: null, found: false, did_you_mean: [{ school_id: "tulane-university", name: "Tulane University of Louisiana", state: "LA" }] },
    ]);
    expect(compared.unknown_school_ids).toEqual(["amherst-college", "tulane"]);
    expect(compared.rows.map((row) => row.found)).toEqual([true, false, false]);
    expect(compared.rows[0].values.avg_net_price.value).toBe(11111);
    const unknown = compared.rows[1];
    expect(unknown.school_name).toBeNull();
    expect(unknown.values.avg_net_price).toMatchObject({
      value: null,
      display_value: "Not available",
      source: null,
      quality: {
        flag: "not_available",
        note: "Unknown school_id. Use search_schools to find a canonical school_id.",
      },
    });
  });

  it("reports a lookup that throws as unknown instead of failing the batch", async () => {
    queryMocks.fetchInstitutionCoverage.mockImplementation(async (schoolId: string) => {
      if (schoolId === "broken") throw new Error("statement timeout");
      return { school_id: "alpha", school_name: "Alpha College", ipeds_id: "100001" };
    });
    const compared = await compareSchools(["alpha", "broken"], { fields: ["avg_net_price"] });
    expect(compared.unknown_school_ids).toEqual(["broken"]);
    expect(compared.rows[0]).toMatchObject({ school_id: "alpha", found: true });
  });

  it("returns an empty unknown list when every id resolves", async () => {
    const compared = await compareSchools(["alpha"], { fields: ["avg_net_price"] });
    expect(compared.unknown_school_ids).toEqual([]);
    expect(compared.schools[0].found).toBe(true);
  });
});

describe("field dictionary (#651)", () => {
  it("cites the wait-list item C.202 for wait_list_offered, not the early-decision item", () => {
    const field = publicFieldDefinitions().find((definition) => definition.key === "wait_list_offered");
    expect(field?.source_fields).toEqual(["C.202"]);
  });
});

describe("fact sources never prefer an unknown-year document (#651)", () => {
  function doc(id: string, year: string, flag: string | null) {
    return {
      document_id: id,
      school_id: "vanderbilt",
      school_name: "Vanderbilt University",
      canonical_year: year,
      sub_institutional: null,
      extraction_status: "extracted",
      data_quality_flag: flag,
      source_url: `https://example.test/${id}.pdf`,
      source_storage_path: `vanderbilt/${id}.pdf`,
      ipeds_id: "221999",
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    tableRows.byTable.clear();
    queryMocks.fetchSchoolFederalFacts.mockResolvedValue([]);
    queryMocks.fetchFsaNonpaymentBySchoolId.mockResolvedValue(null);
    queryMocks.fetchInstitutionCoverage.mockResolvedValue({
      school_id: "vanderbilt",
      school_name: "Vanderbilt University",
      ipeds_id: "221999",
    });
    queryMocks.fetchScorecardByIpedsId.mockResolvedValue(null);
    // Text ORDER BY canonical_year DESC: "unknown" arrives first.
    queryMocks.fetchSchoolDocuments.mockResolvedValue([
      doc("doc-unknown", "unknown", "low_coverage"),
      doc("doc-2025", "2025-26", null),
      doc("doc-2024", "2024-25", null),
    ]);
  });

  it("cites the projected row's 2025-26 document with a reported flag", async () => {
    tableRows.byTable.set("school_browser_rows", {
      document_id: "doc-2025",
      school_id: "vanderbilt",
      canonical_year: "2025-26",
      applied: 48000,
      admitted: 2600,
      enrolled_first_year: 1600,
    });
    const facts = await getSchoolFacts("vanderbilt", { fields: ["applied"] });
    const applied = facts?.facts.find((fact) => fact.key === "applied");
    expect(applied?.source?.canonical_year).toBe("2025-26");
    expect(applied?.quality.flag).toBe("reported");
  });

  it("falls back to the newest dated filing when the projected row is missing", async () => {
    tableRows.byTable.set("school_merit_profile", {
      school_id: "vanderbilt",
      canonical_year: "2024-25",
      non_need_aid_share_first_year_ft: 0.05,
    });
    const facts = await getSchoolFacts("vanderbilt", { fields: ["applied", "non_need_aid_share_first_year_ft"] });
    const applied = facts?.facts.find((fact) => fact.key === "applied");
    expect(applied?.quality.flag).toBe("not_available");
    const merit = facts?.facts.find((fact) => fact.key === "non_need_aid_share_first_year_ft");
    expect(merit?.value).toBe(0.05);
    expect(merit?.source?.canonical_year).toBe("2024-25");
  });
});
