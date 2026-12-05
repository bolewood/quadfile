import { describe, expect, it } from "vitest";
import { hubDateModified, hubJsonLd } from "./school-hub-jsonld";
import { DATA_LICENSE_URL } from "./data-license";
import { SITE_NAME, SITE_ORIGIN } from "./site";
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
    extractedYears: ["2024-25", "2025-26"],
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

  it("licenses every per-year Dataset as Quadfile's CC BY 4.0 structured extract (ADR 0009, #622)", () => {
    const catalog = byType(hubJsonLd({ ...base, dateModified: null }), "DataCatalog") as {
      dataset: Record<string, unknown>[];
    } & Record<string, unknown>;
    expect(catalog.dataset).toHaveLength(2);
    for (const dataset of catalog.dataset) {
      const year = dataset.temporalCoverage as string;
      expect(dataset.license).toBe(DATA_LICENSE_URL);
      expect(dataset.license).toBe("https://creativecommons.org/licenses/by/4.0/");
      expect(dataset.name).toBe(`Example College Common Data Set ${year} structured extract`);
      expect(dataset.description).toBe(
        `Structured Common Data Set ${year} extract for Example College derived by ${SITE_NAME} from the school's published report.`,
      );
      expect(dataset.creator).toEqual({ "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN });
      expect(dataset.provider).toEqual({ "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN });
      expect(dataset.isAccessibleForFree).toBe(true);
    }
    // The catalog also points at the schools' own documents and federal data,
    // which our license does not cover: no license on the catalog itself.
    expect(catalog).not.toHaveProperty("license");
    expect(JSON.stringify(byType(hubJsonLd({ ...base, dateModified: null }), "CollegeOrUniversity"))).not.toContain("license");
  });

  it("gives no licensed structured-extract Dataset to a year held only as the school's file (ADR 0009)", () => {
    // 2023-24 is a PDF we hold but have not extracted; 2025-26 appears twice (two extracted files).
    const nodes = hubJsonLd({
      ...base,
      documentCount: 4,
      years: ["2023-24", "2024-25", "2025-26", "2025-26"],
      extractedYears: ["2025-26", "2024-25", "2025-26"],
      dateModified: null,
    });
    const catalog = byType(nodes, "DataCatalog") as { dataset: Record<string, unknown>[] };
    expect(catalog.dataset.map((d) => d.temporalCoverage)).toEqual(["2024-25", "2025-26"]);
    expect(JSON.stringify(catalog)).not.toContain("2023-24");
    // The school node still counts every report and spans every year.
    expect(byType(nodes, "CollegeOrUniversity").description).toMatch(/^4 Common Data Set reports for Example College, 2023/);
  });

  it("omits the dataset property when no year is extracted", () => {
    const catalog = byType(hubJsonLd({ ...base, extractedYears: [], dateModified: null }), "DataCatalog");
    expect(catalog).not.toHaveProperty("dataset");
    expect(JSON.stringify(catalog)).not.toContain("license");
  });

  it("leaves the hub metadata description's Common Data Set lead alone", () => {
    expect(hubMetadataDescription({ schoolName: "Example College", years: ["2024-25", "2025-26"] })).toMatch(
      /^Example College Common Data Set/,
    );
  });
});
