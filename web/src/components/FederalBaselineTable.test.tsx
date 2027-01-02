import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { federalBaseline } from "@/lib/ipeds-baseline";
import { federalFactQuality } from "@/lib/compare/extended-facts";
import type { SchoolFactUnifiedRow } from "@/lib/types";
import { FederalBaselineTable } from "@/components/FederalBaselineTable";

function fact(overrides: Partial<SchoolFactUnifiedRow>): SchoolFactUnifiedRow {
  return {
    ipeds_id: "100001",
    school_id: "example-college",
    school_name: "Example College",
    city: null,
    state: null,
    in_scope: true,
    collection_year: "2024-25",
    data_year: 2024,
    field_key: "tuition",
    field_label: "Tuition",
    display_value: "100",
    value_numeric: 100,
    value_text: null,
    value_label: null,
    unit: null,
    cohort: null,
    population: null,
    source_layer: "ipeds",
    source_table: "IC2024",
    source_variable: "TUITION",
    source_title: "IPEDS",
    release_type: "final",
    imputation_flag: null,
    imputation_label: null,
    quality_flag: "reported",
    definition_alignment: "direct",
    definition_note: null,
    display_group: "Cost",
    created_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

const MIXED = [
  fact({}),
  fact({
    field_key: "grad_rate",
    field_label: "Graduation rate",
    source_table: "GR2023",
    source_variable: "GRTOTLT",
    collection_year: "2023-24",
    data_year: 2023,
    release_type: "provisional",
  }),
];

/** Text of the <tr> whose row header contains `label`. */
function row(html: string, label: string): string {
  const at = html.indexOf(`>${label}`);
  const start = html.lastIndexOf("<tr", at);
  return html.slice(start, html.indexOf("</tr>", at));
}

describe("FederalBaselineTable per-row release", () => {
  it("labels each row with its own release type, collection year and data year", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={MIXED} />);
    const tuition = row(html, "Tuition");
    const grad = row(html, "Graduation rate");
    expect(tuition).toContain("Final 2024-25 release");
    expect(tuition).toContain("Data year 2024");
    expect(tuition).toContain("IC2024.TUITION");
    expect(grad).toContain("Provisional 2023-24 release");
    expect(grad).toContain("Data year 2023");
    expect(grad).toContain("GR2023.GRTOTLT");
    expect(grad).not.toContain("2024");
  });

  it("puts the release in a real column header and in the source cell's accessible name", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={MIXED} />);
    expect(html).toMatch(/<th scope="col"[^>]*>Release<\/th>/);
    expect(row(html, "Graduation rate")).toMatch(/aria-label="GR2023\.GRTOTLT\. Provisional 2023-24 release, data year 2023\./);
  });

  it("does not present the first row's release as the whole table's release when rows differ", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={MIXED} collapsible />);
    const summary = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
    expect(summary).not.toContain("Final 2024-25 release");
    expect(summary).toContain("2023–2024");
    // Both rows still carry their own vintage inside the closed disclosure.
    const details = html.slice(html.indexOf("<details"));
    expect(details).toContain("Provisional 2023-24 release");
    expect(details).toContain("Final 2024-25 release");
  });

  it("keeps the single shared label when every row has the same release", () => {
    const html = renderToStaticMarkup(
      <FederalBaselineTable facts={[fact({}), fact({ field_key: "fees", field_label: "Fees", source_variable: "FEES" })]} compact />,
    );
    expect(html).toContain("Final 2024-25 release, data year 2024");
    expect(html).not.toContain("<details");
    expect(row(html, "Fees")).toContain("Data year 2024");
  });

  it("distinguishes multiple data years from multiple releases", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={[
      fact({}), fact({ field_key: "fees", data_year: 2022 }),
    ]} />);
    expect(html).toContain("Final 2024-25 release, data years 2022–2024");
    expect(html).not.toContain("Mixed releases");
  });

  it("never invents a release date", () => {
    const html = renderToStaticMarkup(<FederalBaselineTable facts={MIXED} />);
    expect(html).not.toMatch(/released (on|in)\b/i);
    expect(html).not.toMatch(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\b/);
  });
});

describe("current IPEDS facts shared with the facts API", () => {
  it("retains all-source dollars, split-table zeros and research awards under the same keys", () => {
    const rows = [
      fact({ source_table: "SFA2324", source_variable: "LOAN_A", field_key: "federal_loan_average", unit: "usd", value_numeric: 11176 }),
      fact({ source_table: "SFA1617_P1", source_variable: "LOAN_P", field_key: "federal_loan_rate", value_numeric: 0, display_value: "0%" }),
      fact({ source_table: "DRVC2024", source_variable: "DOCDEGRS", field_key: "doctor_degrees_awarded", value_numeric: 84, display_value: "84" }),
    ];
    const facts = rows.map(federalBaseline);
    const html = renderToStaticMarkup(<FederalBaselineTable facts={facts} />);
    expect(row(html, "Average student loans")).toContain("$11,176");
    expect(row(html, "Share awarded student loans")).toContain("0%");
    expect(html).toContain("Excludes parent loans");
    expect(row(html, "Research and scholarship")).toContain("84");
    expect(federalFactQuality(facts[2]).flag).toBe("derived");
    expect(facts.map(f => f.field_key)).toEqual(rows.map(f => f.field_key));
    const federalOnly = { ...rows[0], source_variable: "FLOAN_A" };
    expect(federalBaseline(federalOnly)).toBe(federalOnly);
  });

  it.each([
    ["J", "Logical imputation"], ["K", "Ratio adjustment"], ["L", "Group median"],
    ["N", "Nearest neighbor"], ["P", "Carry forward"],
  ])("reads %s without a stored label and keeps loan scope and zero", (flag, method) => {
    const current = federalBaseline(fact({ source_table: "SFA2324", source_variable: "LOAN_P",
      value_numeric: 0, display_value: "0%", imputation_flag: flag }));
    expect(current).toMatchObject({ value_numeric: 0, imputation_label: method, quality_flag: "imputed" });
    expect(federalFactQuality(current).flag).toBe("imputed");
    const html = renderToStaticMarkup(<FederalBaselineTable facts={[current]} />);
    expect(html).toContain("all sources");
    expect(html).toContain("0%");
    expect(html).toContain(method);
  });

  it("keeps missing and suppressed values distinct and leaves other flags alone", () => {
    for (const flag of ["R", "Z", "C", "G", null]) {
      const current = fact({ imputation_flag: flag });
      expect(federalBaseline(current)).toBe(current);
    }
    const zero = fact({ value_numeric: 0, display_value: "0%", imputation_flag: "Z", imputation_label: "Implied zero" });
    expect(federalFactQuality(federalBaseline(zero)).flag).not.toBe("imputed");
    for (const quality_flag of ["reported", "not_applicable", "suppressed", "missing"] as const) {
      const current = fact({ value_numeric: null, display_value: null, quality_flag, imputation_flag: "P" });
      expect(federalBaseline(current)).toBe(current);
    }
  });

  it("covers a missing flag only for the exact verified provisional SAT values", () => {
    const old = fact({ ipeds_id: "230995", source_table: "ADM2024", source_variable: "SATVR25",
      release_type: "provisional", value_numeric: 540, display_value: "540" });
    const current = federalBaseline(old);
    expect(current.value_numeric).toBe(540);
    expect(federalFactQuality(current).flag).toBe("imputed");
    const html = renderToStaticMarkup(<FederalBaselineTable facts={[current]} />);
    expect(html).toContain("imputed (Carry forward)");
    expect(html).not.toContain("Status: reported");
    for (const changed of [{ imputation_flag: "R" }, { release_type: "final" },
      { ipeds_id: "123456" }, { value_numeric: 541 }]) {
      expect(federalBaseline({ ...old, ...changed }).quality_flag).toBe("reported");
    }
    expect(federalBaseline({ ...old, ipeds_id: "123456", imputation_flag: "P" }).quality_flag).toBe("imputed");
  });

  it.each([
    ["215442", "ADM2023", "ACTPCT", 7, "Not applicable"],
    ["206589", "DRVGR2023", "TRRTTOT", 13, "Unavailable"],
    ["141237", "DRVGR2023", "TRRTTOT", 40, "Unavailable"],
    ["485546", "DRVGR2023", "GBA4RTT", 9, "Unavailable"],
    ["485546", "DRVGR2023", "GBA5RTT", 10, "Unavailable"],
    ["485546", "DRVGR2023", "GBA6RTT", 10, "Unavailable"],
    ["485546", "DRVGR2023", "GRRTTOT", 10, "Unavailable (revised)"],
    ["496803", "ADM2023", "ENRLT", 19, "Unavailable (revised)"],
    ["496803", "ADM2023", "ENRLFT", 19, "Unavailable (revised)"],
  ] as const)("does not carry an original number into the final %s row", (id, table, variable, number, message) => {
    const old = fact({ ipeds_id: id, source_table: table, source_variable: variable,
      collection_year: "2023-24", data_year: 2023, value_numeric: number, display_value: number + "%",
      value_text: "stale", value_label: "stale" });
    const current = federalBaseline(old);
    expect(current).toMatchObject({ value_numeric: null, value_text: null, value_label: null, display_value: message });
    expect(federalFactQuality(current).flag).toBe("not_available");
    const html = renderToStaticMarkup(<FederalBaselineTable facts={[current]} />);
    expect(html).toContain(message);
    if (["ENRLT", "ENRLFT", "GRRTTOT"].includes(variable)) {
      expect(html).toContain("NCES revised this figure");
      expect(federalFactQuality(current).note).toContain("NCES revised this figure");
    } else if (message === "Unavailable") {
      expect(html).toContain("Blank in the final release");
    }
    expect(html).not.toContain("stale");
    expect(html).not.toContain(number + "%");
    for (const changed of [{ release_type: "provisional" }, { data_year: 2024 },
      { ipeds_id: "123456" }, { value_numeric: 0 }, { value_numeric: 14 }, { source_variable: "SATPCT_OTHER" },
      { collection_year: "2022-23" }, { source_table: "OTHER2023" },
      { quality_flag: "suppressed" as const }]) {
      const control = { ...old, ...changed };
      expect(federalBaseline(control)).toBe(control);
    }
  });
});
