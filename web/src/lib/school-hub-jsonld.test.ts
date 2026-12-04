import { describe, expect, it } from "vitest";
import { hubDateModified, hubJsonLd } from "./school-hub-jsonld";
import { hubMetadataDescription } from "./school-seo";

const NOW = new Date("2026-12-04T12:00:00Z");

describe("hubDateModified", () => {
  it("takes the newest of extracted, discovered and source-modified dates as YYYY-MM-DD", () => {
    expect(
      hubDateModified(
        [
          { extracted_at: "2026-10-02T08:00:00Z", discovered_at: "2026-09-30T00:00:00Z", source_modification_date: null },
          { extracted_at: null, discovered_at: "2026-11-15T23:59:00Z", source_modification_date: "2026-08-01" },
        ],
        NOW,
      ),
    ).toBe("2026-11-15");
  });

  it("ignores junk and future dates instead of throwing", () => {
    expect(
      hubDateModified(
        [{ extracted_at: "not a date", discovered_at: "2026-06-01T00:00:00Z", source_modification_date: "2099-01-01" }],
        NOW,
      ),
    ).toBe("2026-06-01");
    expect(hubDateModified([{ source_modification_date: "0000-00-00" }], NOW)).toBeNull();
    expect(hubDateModified([], NOW)).toBeNull();
  });
});

describe("hubJsonLd", () => {
  const base = {
    schoolId: "example-college",
    name: "Example College",
    alternateNames: [],
    documentCount: 2,
    years: ["2024-25", "2025-26"],
    city: "Goshen",
    state: "IN",
  };
  const byType = (nodes: Record<string, unknown>[], type: string) => nodes.find((node) => node["@type"] === type)!;

  it("puts dateModified on the DataCatalog node only", () => {
    const nodes = hubJsonLd({ ...base, dateModified: "2026-11-15" });
    expect(byType(nodes, "DataCatalog").dateModified).toBe("2026-11-15");
    expect(byType(nodes, "CollegeOrUniversity")).not.toHaveProperty("dateModified");
    expect(byType(nodes, "BreadcrumbList")).not.toHaveProperty("dateModified");
    // No separate top-level Dataset block: datasets stay inside the catalog.
    expect(nodes.map((node) => node["@type"])).toEqual(["CollegeOrUniversity", "BreadcrumbList", "DataCatalog"]);
    expect(JSON.parse(JSON.stringify(nodes))).toEqual(nodes);
  });

  it("omits dateModified when no usable date exists", () => {
    const nodes = hubJsonLd({ ...base, dateModified: null });
    expect(byType(nodes, "DataCatalog")).not.toHaveProperty("dateModified");
  });

  it("keeps the catalog's per-year datasets", () => {
    const catalog = byType(hubJsonLd({ ...base, dateModified: null }), "DataCatalog") as { dataset: { url: string }[] };
    expect(catalog.dataset.map((d) => d.url)).toEqual([
      expect.stringMatching(/\/schools\/example-college\/2024-25$/),
      expect.stringMatching(/\/schools\/example-college\/2025-26$/),
    ]);
  });

  it("leaves the hub metadata description's Common Data Set lead alone", () => {
    expect(hubMetadataDescription({ schoolName: "Example College", years: ["2024-25", "2025-26"] })).toMatch(
      /^Example College Common Data Set/,
    );
  });
});
