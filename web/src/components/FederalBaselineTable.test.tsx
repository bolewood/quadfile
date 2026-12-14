import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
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
