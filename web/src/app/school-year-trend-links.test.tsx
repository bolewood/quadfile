import { beforeEach, describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";

// SEO audit Move 1: a school's year pages link to its served multi-year stat
// pages (acceptance rate, early decision, entering GPA), and show no link
// block when none is served.

const mocks = vi.hoisted(() => ({
  acceptanceServed: false,
  earlyDecisionServed: false,
  gpaServed: false,
}));

vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: vi.fn(async () => "example-college"),
  fetchInstitutionCoverage: vi.fn(async () => null),
  fetchDocumentsBySchoolAndYear: vi.fn(async () => [
    {
      document_id: "doc-2024",
      school_id: "example-college",
      school_name: "Example College",
      ipeds_id: "100001",
      canonical_year: "2024-25",
      cds_year: "2024-25",
      extraction_status: "extracted",
      sub_institutional: null,
      source_storage_path: null,
      source_format: "pdf_native",
      discovered_at: "2026-10-01T00:00:00Z",
    },
  ]),
  fetchSchoolDocuments: vi.fn(async () => []),
  fetchSchoolYearFacts: vi.fn(async () => []),
  fetchSchoolFederalFacts: vi.fn(async () => []),
  fetchScorecardByIpedsId: vi.fn(async () => null),
  fetchSchoolBrandColors: vi.fn(async () => null),
  fetchFsaNonpaymentBySchoolId: vi.fn(async () => null),
  fetchAdmissionStrategyByDocumentId: vi.fn(async () => null),
  fetchExtract: vi.fn(async () => ({ canonical: null, mergedValues: {} })),
}));

vi.mock("@/lib/acceptance-history-data", () => ({
  fetchAcceptancePageServed: vi.fn(async () => mocks.acceptanceServed),
  fetchEarlyDecisionPageServed: vi.fn(async () => mocks.earlyDecisionServed),
  fetchGpaPageServed: vi.fn(async () => mocks.gpaServed),
  gatedYearFacts: vi.fn(async (facts: unknown) => facts),
}));

vi.mock("next/navigation", () => ({ permanentRedirect: vi.fn(), notFound: vi.fn() }));

import SchoolYearPage from "./schools/[school_id]/[year]/page";
import { YearTrendLinks, yearTrendLinks } from "@/components/YearTrendLinks";

/** The page's YearTrendLinks element (the page tree holds async children, so render only this part). */
function findTrendLinks(node: ReactNode): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findTrendLinks(child);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === YearTrendLinks) return node;
  return findTrendLinks((node.props as { children?: ReactNode }).children);
}

async function renderedTrendLinks(): Promise<string> {
  const page = await SchoolYearPage({
    params: Promise.resolve({ school_id: "example-college", year: "2024-25" }),
  });
  const element = findTrendLinks(page);
  expect(element).not.toBeNull();
  return renderToStaticMarkup(element as ReactElement);
}

describe("year page trend links", () => {
  beforeEach(() => {
    mocks.acceptanceServed = false;
    mocks.earlyDecisionServed = false;
    mocks.gpaServed = false;
  });

  it("links to the acceptance-rate page when it is served", async () => {
    mocks.acceptanceServed = true;
    const html = await renderedTrendLinks();
    expect(html).toContain('data-testid="year-page-trend-links"');
    expect(html).toContain('href="/schools/example-college/acceptance-rate"');
    expect(html).toContain("Acceptance rate");
    expect(html).not.toContain("/early-decision");
    expect(html).not.toContain("/gpa");
  });

  it("links every served trend page in a fixed order", async () => {
    mocks.acceptanceServed = true;
    mocks.earlyDecisionServed = true;
    mocks.gpaServed = true;
    const html = await renderedTrendLinks();
    const order = [
      "/schools/example-college/acceptance-rate",
      "/schools/example-college/early-decision",
      "/schools/example-college/gpa",
    ].map((href) => html.indexOf(`href="${href}"`));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain("Entering GPA");
  });

  it("omits the link block when no trend page is served", async () => {
    const html = await renderedTrendLinks();
    expect(html).toBe("");
  });
});

describe("yearTrendLinks", () => {
  it("keeps only served pages", () => {
    expect(yearTrendLinks({ acceptanceRate: null, earlyDecision: "/ed", gpa: null })).toEqual([
      { href: "/ed", label: "Early decision" },
    ]);
    expect(yearTrendLinks({ acceptanceRate: null, earlyDecision: null, gpa: null })).toEqual([]);
  });
});
