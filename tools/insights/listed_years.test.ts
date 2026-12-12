import { describe, expect, it } from "vitest";
import type { Crosswalk } from "../trends/trend-builder";
import { newestListedYears, type ListedManifestRow } from "./listed_years";
import cases from "../../tests/fixtures/latest_report_cases.json";

const link = { school_id: "example", alias: "example-old", is_primary: false, ipeds_id: "1" };
const own = { school_id: "example", alias: "example", is_primary: true, ipeds_id: "1" };
const crosswalk: Crosswalk = {
  byAlias: new Map([["example", [own]], ["example-old", [link]]]),
  bySchoolId: new Map([["example", [own, link]]]),
};

const doc = (school_id: string, canonical_year: string, over: Partial<ListedManifestRow> = {}): ListedManifestRow => ({
  document_id: `${school_id}-${canonical_year}`,
  school_id,
  ipeds_id: "1",
  canonical_year,
  sub_institutional: null,
  extraction_status: "extracted",
  participation_status: "published",
  data_quality_flag: null,
  ...over,
});

const newest = (rows: ListedManifestRow[]) => newestListedYears(rows, crosswalk).newest.get("example") ?? null;

describe("newestListedYears selects as the school page does", () => {
  it("counts a live alias's years", () => {
    expect(newest([doc("example", "2019-20"), doc("example-old", "2024-25")])).toBe("2024-25");
  });

  it("never merges an alias row with another IPEDS id", () => {
    expect(newest([doc("example", "2019-20"), doc("example-old", "2024-25", { ipeds_id: "2" })])).toBe("2019-20");
  });

  it("picks the alias row for a year before dropping hidden files", () => {
    // The page serves the extracted alias row over the unextracted own row, and it is hidden.
    const rows = [
      doc("example", "2019-20"),
      doc("example", "2024-25", { extraction_status: "failed" }),
      doc("example-old", "2024-25", { data_quality_flag: "blank_template" }),
    ];
    expect(newest(rows)).toBe("2019-20");
  });
});

// The latest-valid-report cases (#709, docs/latest-valid-report.md): the same
// fixture runs against the SQL view, so the two agree on the year wherever
// page_year does not record the one difference (low_coverage stays listed).
describe("newestListedYears agrees with the latest valid report", () => {
  const group = (key: "alias" | "school_id") => {
    const out = new Map<string, typeof cases.crosswalk>();
    for (const row of cases.crosswalk) out.set(row[key], [...(out.get(row[key]) ?? []), row]);
    return out;
  };
  // The count script reads the manifest with removed_at=is.null.
  const manifest = cases.documents
    .filter((d) => d.removed_at == null)
    .map((d) => ({ ...d, document_id: d.id, canonical_year: d.detected_year ?? d.cds_year }));
  const newestByCase = newestListedYears(manifest, { byAlias: group("alias"), bySchoolId: group("school_id") }).newest;
  const pageYear = cases.page_year as Record<string, string>;

  it.each(Object.entries(cases.expected))("%s", (school, want) => {
    expect(newestByCase.get(school) ?? null).toBe(pageYear[school] ?? want.year);
  });
});
