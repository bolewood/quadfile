// PRD 046 compact format, rule by rule, on small synthetic facts. The
// end-to-end round trip over the recorded 15-school fixture is in
// surface-a.test.ts; this file pins each reader rule on its own.

import { describe, expect, it } from "vitest";
import { buildCompactPayload, columnCaveat, decodeCompactCell, type CompactSchoolInput } from "./compact";
import type { FactDefinitionInput, PublicFact, PublicFactQualityFlag, PublicFactSource } from "./types";
import { formatValue } from "./values";

function def(key: string, overrides: Partial<FactDefinitionInput> = {}): FactDefinitionInput {
  return {
    key,
    label: key,
    category: "admissions",
    source_layer: "cds",
    unit: "percent",
    value_type: "percent",
    definition: key,
    ...overrides,
  };
}

function fact(
  key: string,
  value: PublicFact["value"],
  source: PublicFactSource | null,
  flag: PublicFactQualityFlag = "reported",
  note: string | null = null,
  display?: string,
): PublicFact {
  return {
    key,
    label: key,
    value,
    display_value: display ?? (value == null ? "Not available" : formatValue(value, "percent")),
    unit: "percent",
    category: "admissions",
    source,
    quality: { flag, note },
  };
}

const cds = (year: string, url: string | null = null): PublicFactSource => ({ layer: "cds", canonical_year: year, url });
const ipeds = (year: number, release_type: string, url = "https://nces.ed.gov/ipeds/"): PublicFactSource => ({
  layer: "ipeds",
  data_year: year,
  release_type,
  url,
});

function school(schoolId: string, facts: PublicFact[]): CompactSchoolInput {
  return { schoolId, scorecardVintage: null, facts: new Map(facts.map((f) => [f.key, f])) };
}

/** Every input cell must decode back to its value, display, flag, note and source detail. */
function expectRoundTrip(definitions: FactDefinitionInput[], schools: CompactSchoolInput[]) {
  const payload = buildCompactPayload(definitions, schools);
  for (const { schoolId, facts } of schools) {
    for (const [key, input] of facts) {
      const cell = decodeCompactCell(payload, schoolId, key);
      const where = `${schoolId}.${key}`;
      expect([where, cell.v]).toEqual([where, input.value]);
      if (input.value != null) expect([where, cell.d]).toEqual([where, input.display_value]);
      expect([where, cell.flag]).toEqual([where, input.quality.flag]);
      expect([where, cell.note]).toEqual([where, input.quality.note]);
      if (input.source) {
        expect([where, cell.source?.url ?? null]).toEqual([where, input.source.url ?? null]);
        if (input.source.release_type) expect([where, cell.source?.release_type]).toEqual([where, input.source.release_type]);
      } else {
        expect([where, cell.source]).toEqual([where, null]);
      }
    }
  }
  return payload;
}

describe("conflicting source details", () => {
  it("keys 2 and 3 conflicting URLs as :2 and :3, never as <field>_alt", () => {
    const defs = [def("a"), def("b"), def("c")];
    const payload = expectRoundTrip(defs, [
      school("s", [
        fact("a", 0.1, cds("2025-26", "https://s.edu/one.pdf")),
        fact("b", 0.2, cds("2025-26", "https://s.edu/two.pdf")),
        fact("c", 0.3, cds("2025-26", "https://s.edu/three.pdf")),
      ]),
    ]);
    expect(Object.keys(payload.source_refs).sort()).toEqual(["s:cds:2025-26", "s:cds:2025-26:2", "s:cds:2025-26:3"]);
    expect(JSON.stringify(payload)).not.toMatch(/_alt/);
    expect(decodeCompactCell(payload, "s", "c").ref).toBe("s:cds:2025-26:3");
  });

  it("keys conflicting release types the same way, and keeps a shared one on the layer", () => {
    const defs = [def("a", { source_layer: "ipeds" }), def("b", { source_layer: "ipeds" }), def("c", { source_layer: "ipeds" })];
    const conflicting = expectRoundTrip(defs, [
      school("s", [fact("a", 0.1, ipeds(2024, "provisional")), fact("b", 0.2, ipeds(2024, "final")), fact("c", 0.3, ipeds(2024, "revised"))]),
    ]);
    expect(conflicting.source_refs).toEqual({
      "s:ipeds:2024": { release_type: "provisional" },
      "s:ipeds:2024:2": { release_type: "final" },
      "s:ipeds:2024:3": { release_type: "revised" },
    });
    expect(conflicting.source_layers.ipeds.url).toBe("https://nces.ed.gov/ipeds/");

    const shared = expectRoundTrip(defs.slice(0, 2), [
      school("s", [fact("a", 0.1, ipeds(2024, "provisional"))]),
      school("t", [fact("a", 0.4, ipeds(2024, "provisional")), fact("b", 0.5, ipeds(2024, "provisional"))]),
    ]);
    expect(shared.source_layers.ipeds).toMatchObject({ vintage: "2024", release_type: "provisional" });
    // Nothing school-specific is left, so no entry restates its own key.
    expect(shared.source_refs).toEqual({});
  });
});

describe("cells without a source", () => {
  it("marks a sourced-less value ref: null and never lends it a default", () => {
    const defs = [def("a"), def("b")];
    const payload = expectRoundTrip(defs, [
      school("s", [fact("a", 0.1, cds("2025-26", "https://s.edu/cds.pdf")), fact("b", 0.2, null, "derived")]),
      school("t", [fact("a", 0.3, cds("2025-26", "https://t.edu/cds.pdf")), fact("b", 0.4, cds("2025-26", "https://t.edu/cds.pdf"))]),
    ]);
    expect(payload.rows[0].values.b).toMatchObject({ v: 0.2, ref: null });
    expect(decodeCompactCell(payload, "s", "b").source).toBeNull();
  });

  it("gives a not_available null no source unless it names one", () => {
    const defs = [def("a")];
    const payload = expectRoundTrip(defs, [
      school("s", [fact("a", null, null, "not_available")]),
      school("t", [fact("a", null, cds("2025-26", "https://t.edu/cds.pdf"), "not_available")]),
      school("u", [fact("a", 0.5, cds("2025-26", "https://u.edu/cds.pdf"))]),
    ]);
    expect(payload.rows[0].values.a).toBeNull();
    expect(payload.rows[1].values.a).toMatchObject({ v: null, ref: "t:cds:2025-26" });
  });
});

describe("flags", () => {
  it("never hoists empty or warning flags to the column", () => {
    for (const flag of ["not_available", "not_tracked", "suppressed", "low_confidence_extract"] as const) {
      const value = flag === "low_confidence_extract" ? 0.5 : null;
      const source = flag === "not_available" ? null : cds("2025-26", "https://s.edu/cds.pdf");
      const payload = expectRoundTrip([def("a")], [
        school("s", [fact("a", value, source, flag)]),
        school("t", [fact("a", value, source && cds("2025-26", "https://t.edu/cds.pdf"), flag)]),
      ]);
      expect([flag, payload.columns[0].flag]).toEqual([flag, undefined]);
      // Only a bare null may leave not_available implied; every other state is on the cell.
      if (flag !== "not_available") for (const row of payload.rows) expect(row.values.a).toMatchObject({ flag });
    }
  });

  it("hoists derived only when every valued cell is derived", () => {
    const all = expectRoundTrip([def("a")], [
      school("s", [fact("a", 0.1, null, "derived")]),
      school("t", [fact("a", 0.2, null, "derived")]),
      school("u", [fact("a", null, null, "not_available")]),
    ]);
    expect(all.columns[0].flag).toBe("derived");
    const mixed = expectRoundTrip([def("a")], [
      school("s", [fact("a", 0.1, null, "derived")]),
      school("t", [fact("a", 0.2, null, "derived")]),
      school("u", [fact("a", 0.3, null, "reported")]),
    ]);
    expect(mixed.columns[0].flag).toBeUndefined();
  });
});

describe("notes, caveats and vintages", () => {
  it("says a shared note once and marks the cells without it note: null", () => {
    const long = "Graduate students are over 35% of enrollment; graduate housing may inflate this.";
    const payload = expectRoundTrip([def("a")], [
      school("s", [fact("a", 0.1, null, "reported", long)]),
      school("t", [fact("a", 0.2, null, "reported", long)]),
      school("u", [fact("a", 0.3, null, "reported", long)]),
      school("v", [fact("a", 0.4, null)]),
    ]);
    expect(payload.columns[0].note).toBe(long);
    expect(payload.rows[3].values.a).toMatchObject({ note: null });
  });

  it("keeps a caveat two columns of one family share on the layer, and says none where a column has none", () => {
    const caveat = "College Scorecard figures cover students who received federal (Title IV) aid, not every student.";
    const scorecard = (key: string, withCaveat: boolean) =>
      def(key, { source_layer: "scorecard", ...(withCaveat ? { caveat } : {}) });
    const src: PublicFactSource = { layer: "scorecard", data_year: 2024, url: "https://collegescorecard.ed.gov/" };
    const defs = [scorecard("a", true), scorecard("b", true), scorecard("c", false)];
    const payload = expectRoundTrip(defs, [school("s", [fact("a", 0.1, src), fact("b", 0.2, src), fact("c", 0.3, src)])]);
    expect(payload.source_layers.scorecard.caveat).toBe(caveat);
    expect(defs.map((d) => columnCaveat(payload, d.key))).toEqual([caveat, caveat, null]);
    expect(JSON.stringify(payload).split(caveat).length - 1).toBe(1);
  });

  it("gives a whole column on another year its own vintage, but leaves per-school years to row.refs", () => {
    const sfa: PublicFactSource = { layer: "ipeds", data_year: 2023, academic_year: "2023-24", url: "https://nces.ed.gov/ipeds/" };
    const defs = [def("now", { source_layer: "ipeds" }), def("other", { source_layer: "ipeds" }), def("pell", { source_layer: "ipeds" })];
    const ipeds24: PublicFactSource = { layer: "ipeds", data_year: 2024, url: "https://nces.ed.gov/ipeds/" };
    const payload = expectRoundTrip(defs, [
      school("s", [fact("now", 0.1, ipeds24), fact("other", 0.15, ipeds24), fact("pell", 0.2, sfa)]),
      school("t", [fact("now", 0.3, ipeds24), fact("other", 0.35, ipeds24), fact("pell", 0.4, sfa)]),
    ]);
    expect(payload.columns.find((c) => c.key === "pell")?.vintage).toBe("2023-24");
    expect(payload.rows.every((row) => !row.refs && typeof row.values.pell === "number")).toBe(true);

    const perSchool = expectRoundTrip([def("a"), def("b")], [
      school("s", [fact("a", 0.1, cds("2024-25")), fact("b", 0.2, cds("2024-25"))]),
      school("t", [fact("a", 0.3, cds("2025-26")), fact("b", 0.4, cds("2025-26"))]),
      school("u", [fact("a", 0.5, cds("2025-26")), fact("b", 0.6, cds("2025-26"))]),
    ]);
    expect(perSchool.columns.every((c) => c.vintage === undefined)).toBe(true);
    expect(perSchool.rows[0].refs).toEqual({ cds: "s:cds:2024-25" });
    expect(perSchool.mixed_vintages).toBe(true);
  });
});

// PRD 050: a retained row is dated by its own row, not by a vintage passed in.
describe("retained Scorecard ref", () => {
  it("keeps its own year and release marker beside a current school", () => {
    const definition = { key: "avg_net_price", label: "Average net price", category: "cost", value_type: "money", unit: "usd", source_layer: "scorecard" } as never as Parameters<typeof buildCompactPayload>[0][number];
    const input = (schoolId: string, vintage: string, source: PublicFactSource) => ({
      schoolId,
      scorecardVintage: vintage,
      facts: new Map([
        [definition.key, { key: definition.key, label: definition.label, value: 100, display_value: "$100", unit: "usd", category: definition.category, source, quality: { flag: "reported", note: null } } as never],
      ]),
    });
    const payload = buildCompactPayload(
      [definition],
      [
        input("old-school", "2025-26", { layer: "scorecard", data_year: 2022, release_id: "2026-03-23", is_current_release: false }),
        input("new-school", "2023-24", { layer: "scorecard", data_year: 2023 }),
      ],
    );
    const refs = JSON.stringify(payload);
    expect(refs).toContain("old-school:scorecard:2022");
    expect(refs).not.toContain("old-school:scorecard:2025-26");
    expect(refs).toContain('"release_id":"2026-03-23"');
    expect(refs).toContain('"is_current_release":"false"');
    expect(refs).toContain("new-school:scorecard:2023-24");
  });
});
