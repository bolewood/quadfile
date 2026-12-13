// PRD 042 invariant: an EA, REA or SCEA-only school's page never says "early
// decision" in its title, description, H1, kicker, breadcrumb, structured data
// or prose, even when the school's Common Data Set files carry C21 counts.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolYearFacts: vi.fn(),
  fetchExtract: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  earlyIndexRowFor: vi.fn(),
}));

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: mocks.fetchCanonicalSchoolId,
  fetchSchoolDocuments: mocks.fetchSchoolDocuments,
  fetchSchoolYearFacts: mocks.fetchSchoolYearFacts,
  fetchSchoolYearFactsUnchecked: mocks.fetchSchoolYearFacts,
  fetchExtract: mocks.fetchExtract,
  fetchSchoolBrandColors: mocks.fetchSchoolBrandColors,
}));
vi.mock("@/lib/early-index-data", () => ({
  ISSUE_651_URL: "https://github.com/bolewood/quadfile/issues/651",
  earlyIndexRowFor: mocks.earlyIndexRowFor,
}));
vi.mock("next/navigation", () => ({
  permanentRedirect: vi.fn(() => {
    throw new Error("NEXT_REDIRECT");
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));

import EarlyActionPage, { generateMetadata } from "./schools/[school_id]/early-action/page";
import EarlyDecisionPage, { generateMetadata as generateEdMetadata } from "./schools/[school_id]/early-decision/page";
import { allBindingEdSchools, allEarlyActionOnlySchools, getEarlyRoundSchool } from "@/lib/early-rounds";
import { TITLE_MAX, DESCRIPTION_MAX } from "@/lib/acceptance-rate-copy";

const EARLY_DECISION = /early[\s-]+decision/i;
const EA_ONLY = [
  "harvard", "yale", "princeton", "stanford", "mit", "georgetown",
  "university-of-notre-dame", "caltech", "unc", "georgia-tech", "uga",
];

const YEARS = ["2025-26", "2024-25", "2023-24", "2022-23"];

function manifest(schoolId: string, name: string) {
  return YEARS.map((year) => ({
    document_id: `${schoolId}-${year}`,
    school_id: schoolId,
    school_name: name,
    canonical_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: `${schoolId}/${year}/file.pdf`,
    source_format: "pdf_flat",
  }));
}

/** C1 totals plus C21 early-decision counts and a C21 note, to prove the EA page strips them. */
function extractFor(documentId: string) {
  const year = documentId.slice(-7);
  const start = Number(year.slice(0, 4));
  const c1 =
    start >= 2025
      ? { "C.116": { value: "40000" }, "C.117": { value: "2000" } }
      : { "C.117": { value: "40000" }, "C.118": { value: "2100" }, "C.119": { value: "1600" } };
  const c21 =
    start >= 2025
      ? { "C.2110": { value: "5000" }, "C.2111": { value: "700" } }
      : { "C.2106": { value: "5000" }, "C.2107": { value: "700" } };
  const schema = start >= 2025 ? "2025-26" : start >= 2024 ? "2024-25" : "2023-24";
  return {
    canonical: {
      producer: "tier4_docling",
      notes: {
        schema_version: schema,
        markdown: "Please provide significant details about your early decision plan:\nBinding early decision applicants.\n",
      },
    },
    fallback: null,
    mergedValues: { ...c1, ...c21 },
  };
}

async function render(element: Promise<React.ReactElement>) {
  const page = await element;
  const resolved = await (page.type as (props: unknown) => Promise<React.ReactElement>)(page.props);
  return renderToStaticMarkup(resolved);
}

const params = (school_id: string) => ({ params: Promise.resolve({ school_id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchCanonicalSchoolId.mockImplementation(async (id: string) => id);
  mocks.fetchSchoolYearFacts.mockResolvedValue([]);
  mocks.fetchSchoolBrandColors.mockResolvedValue(null);
  mocks.earlyIndexRowFor.mockResolvedValue(null);
  mocks.fetchExtract.mockImplementation(async (documentId: string) => extractFor(documentId));
  mocks.fetchSchoolDocuments.mockImplementation(async (id: string) => manifest(id, `${id} University`));
});

describe("EA, REA and SCEA-only pages never say early decision", () => {
  it("covers exactly the eleven EA-only schools", () => {
    expect(allEarlyActionOnlySchools().map((school) => school.school_id).sort()).toEqual([...EA_ONLY].sort());
  });

  for (const schoolId of EA_ONLY) {
    it(`${schoolId}: metadata and HTML use the school's own plan`, async () => {
      const metadata = await generateMetadata(params(schoolId));
      const title = String(metadata.title);
      const description = String(metadata.description);
      expect(title).not.toMatch(EARLY_DECISION);
      expect(description).not.toMatch(EARLY_DECISION);
      expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
      expect(description.length).toBeLessThanOrEqual(DESCRIPTION_MAX);
      expect(title).toMatch(/Early Action|\bREA\b|\bSCEA\b/);
      expect(metadata.alternates).toEqual({ canonical: `/schools/${schoolId}/early-action` });

      const markup = await render(EarlyActionPage(params(schoolId)));
      expect(markup).not.toMatch(EARLY_DECISION);
      // Not even as an abbreviation in a table cell, chip or chart label.
      expect(markup).not.toMatch(/\d% ED\b|>ED<|ED rate/);
      const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(markup)?.[1] ?? "";
      expect(h1).toMatch(/early action|Early Action/);
      expect(markup).toContain("section C22");
      // The CDS history below is overall admissions, never "the best guide" to early-round years.
      expect(markup).not.toContain("best guide to past years");
    });
  }

  it("points the EA last-December card to overall admissions history", async () => {
    const markup = await render(EarlyActionPage(params("harvard")));
    expect(markup).toContain("Overall first-year admissions history appears below.");
  });

  it("names REA and SCEA in full where the plan is restrictive", async () => {
    const saved = (["harvard", "yale"] as const).map((id) => {
      const school = getEarlyRoundSchool(id)!;
      const dec = school.dec_2026;
      school.dec_2026 = {
        ...dec,
        status: "Pending",
        scheduled_or_released: null,
        released_date: null,
        applications: null,
        admitted: null,
        calculated_rate: null,
        published_rate: null,
        footnote: null,
        source_name: null,
        source_type: null,
        source_url: null,
      };
      return { school, dec };
    });
    try {
      expect(String((await generateMetadata(params("harvard"))).title)).toContain("Restrictive Early Action (REA)");
      expect(String((await generateMetadata(params("yale"))).title)).toContain("Single-Choice Early Action (SCEA)");
    } finally {
      for (const { school, dec } of saved) {
        school.dec_2026 = dec;
      }
    }
  });
});

describe("every binding-ED page renders inside the length caps", () => {
  for (const school of allBindingEdSchools()) {
    it(`${school.school_id}`, async () => {
      const metadata = await generateEdMetadata(params(school.school_id));
      expect(String(metadata.title).length).toBeLessThanOrEqual(TITLE_MAX);
      expect(String(metadata.description).length).toBeLessThanOrEqual(DESCRIPTION_MAX);
      const markup = await render(EarlyDecisionPage(params(school.school_id)));
      expect(markup).toContain("Class of 2031");
      // VOICE.md: at most one em dash in prose. Table cells and the "— =" legend are not prose.
      const prose = markup
        .replace(/<(table|figure|script)[\s\S]*?<\/\1>/g, "")
        .replace(/<dd[^>]*>—<\/dd>/g, "")
        .replace(/— = not reported or not usable/g, "");
      expect((prose.match(/—/g) ?? []).length).toBeLessThanOrEqual(1);
    });
  }
});
