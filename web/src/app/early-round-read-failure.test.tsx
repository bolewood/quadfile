// A failed read must never be published as "the school reported nothing", must
// not hide the December announcements kept in git, and must not be cached long.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolYearFactsUnchecked: vi.fn(),
  fetchExtract: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  earlyIndexRowFor: vi.fn(),
  windows: [] as number[],
}));

// Records the window of every cached read a render makes; Next applies the shortest.
vi.mock("next/cache", () => ({
  unstable_cache: (fn: (...args: unknown[]) => unknown, _key: string[], options: { revalidate: number }) =>
    (...args: unknown[]) => {
      mocks.windows.push(options.revalidate);
      return fn(...args);
    },
}));
vi.mock("@/lib/queries", () => ({
  fetchCanonicalSchoolId: mocks.fetchCanonicalSchoolId,
  fetchSchoolDocuments: mocks.fetchSchoolDocuments,
  fetchSchoolYearFactsUnchecked: mocks.fetchSchoolYearFactsUnchecked,
  fetchExtract: mocks.fetchExtract,
  fetchSchoolBrandColors: mocks.fetchSchoolBrandColors,
}));
vi.mock("@/lib/early-index-data", () => ({ ISSUE_651_URL: "https://example.org/issues/651", earlyIndexRowFor: mocks.earlyIndexRowFor }));
vi.mock("next/navigation", () => ({
  permanentRedirect: () => { throw new Error("NEXT_REDIRECT"); },
  notFound: () => { throw new Error("NEXT_NOT_FOUND"); },
}));

import SchoolRecordLayout from "./schools/[school_id]/layout";
import EarlyActionPage, { generateMetadata as eaMetadata } from "./schools/[school_id]/early-action/page";
import EarlyDecisionPage, { generateMetadata as edMetadata } from "./schools/[school_id]/early-decision/page";
import { ACCEPTANCE_RATE_GONE_PATHS, acceptanceRatePath } from "@/lib/acceptance-pilot";
import { DEGRADED_REVALIDATE_SECONDS } from "@/lib/degraded-render";

const timeout = new Error("statement timeout");
const UNAVAILABLE = "Common Data Set history when this page was last updated";
const FALSE_ABSENCE = /don’t give early decision counts|don’t have usable first-year|no early decision applicants yet|issues\/651|(?:appears|shows is) below|best guide/;
const params = (school_id: string) => ({ params: Promise.resolve({ school_id }) });

async function render(page: (props: ReturnType<typeof params>) => Promise<React.ReactElement>, id: string) {
  const element = await page(params(id));
  return renderToStaticMarkup(await (element.type as (props: unknown) => Promise<React.ReactElement>)(element.props));
}

function documents(id: string) {
  return ["2024-25", "2023-24"].map((year) => ({
    document_id: `${id}-${year}`, school_id: id, school_name: `${id} College`, canonical_year: year,
    extraction_status: "extracted", data_quality_flag: null, sub_institutional: null,
    source_storage_path: `${id}/${year}.pdf`, source_format: "pdf_flat",
  }));
}

const holdout = (schoolId: string) => ({
  kind: "holdout",
  holdout: { schoolId, name: schoolId, reason: "Held for a source check", detail: "Its counts are being checked.", pagePath: "" },
});

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.windows.length = 0;
  mocks.fetchCanonicalSchoolId.mockImplementation(async (id: string) => id);
  mocks.fetchSchoolDocuments.mockResolvedValue([]);
  mocks.fetchSchoolYearFactsUnchecked.mockResolvedValue([]);
  mocks.fetchSchoolBrandColors.mockResolvedValue(null);
  mocks.earlyIndexRowFor.mockImplementation(async (id: string) => holdout(id));
  mocks.fetchExtract.mockImplementation(async (id: string) => ({
    canonical: { producer: "tier4_docling", notes: { schema_version: id.slice(-7), markdown: "" } },
    fallback: null,
    mergedValues: {
      "C.117": { value: "10000" }, "C.118": { value: "800" }, "C.119": { value: "200" },
      "C.2106": { value: "1000" }, "C.2107": { value: "200" },
    },
  }));
});

describe("early-round pages when a read fails", () => {
  it.each([
    ["ED", "bowdoin", EarlyDecisionPage, edMetadata],
    ["EA", "harvard", EarlyActionPage, eaMetadata],
  ] as const)("%s: says the history didn't load, briefly, then recovers", async (_plan, id, page, metadata) => {
    mocks.fetchSchoolDocuments.mockRejectedValue(timeout);
    const failed = await render(page, id);
    expect(failed).toContain(UNAVAILABLE);
    expect(failed).toContain("Class of 2031");
    expect(failed).not.toMatch(FALSE_ABSENCE);
    if (id === "harvard") expect(failed).not.toMatch(/early[\s-]+decision/i);
    expect(Math.min(...mocks.windows)).toBe(DEGRADED_REVALIDATE_SECONDS);

    mocks.windows.length = 0;
    const meta = await metadata(params(id));
    expect(meta.robots).toEqual({ index: true, follow: true });
    expect(`${meta.title} ${meta.description}`).not.toMatch(/fall 20\d\d|unavailable|couldn’t/i);
    expect(Math.min(...mocks.windows)).toBe(DEGRADED_REVALIDATE_SECONDS);

    mocks.windows.length = 0;
    mocks.fetchSchoolDocuments.mockResolvedValue(documents(id));
    const recovered = await render(page, id);
    expect(recovered).not.toContain(UNAVAILABLE);
    expect(recovered).toContain("<table");
    await metadata(params(id));
    expect(mocks.windows).not.toContain(DEGRADED_REVALIDATE_SECONDS);
  });

  it("keeps known absence for a school that loaded with no usable reports", async () => {
    for (const [page, id] of [[EarlyDecisionPage, "colby"], [EarlyActionPage, "harvard"]] as const) {
      const markup = await render(page, id);
      expect(markup).toMatch(FALSE_ABSENCE);
      expect(markup).not.toContain(UNAVAILABLE);
    }
    expect(mocks.windows).not.toContain(DEGRADED_REVALIDATE_SECONDS);
  });

  it("keeps the new-plan fact and the hold when only the history fails", async () => {
    mocks.fetchSchoolDocuments.mockRejectedValue(timeout);
    const newPlan = await render(EarlyDecisionPage, "uf");
    expect(newPlan).toContain("began binding Early Decision with applicants for fall 2027.");
    expect(newPlan).toContain(UNAVAILABLE);
    expect(newPlan).not.toMatch(FALSE_ABSENCE);
    const held = await render(EarlyDecisionPage, "duke");
    expect(held).toContain("Its counts are being checked.");
    expect(held).toContain(UNAVAILABLE);
  });

  it("keeps the page and history briefly when only the Early Index read fails", async () => {
    mocks.fetchSchoolDocuments.mockResolvedValue(documents("bowdoin"));
    for (const fail of [() => mocks.earlyIndexRowFor.mockResolvedValue(null), () => mocks.earlyIndexRowFor.mockRejectedValue(timeout)]) {
      mocks.windows.length = 0;
      fail();
      const markup = await render(EarlyDecisionPage, "bowdoin");
      expect(markup).toContain("<table");
      expect(markup).not.toContain("Not on the Early Index yet");
      expect(mocks.windows).toContain(DEGRADED_REVALIDATE_SECONDS);
    }
  });

  it("serves a known school when the slug lookup fails, and never redirects or 404s on a guess", async () => {
    mocks.fetchCanonicalSchoolId.mockRejectedValue(timeout);
    mocks.fetchSchoolDocuments.mockRejectedValue(timeout);
    expect(await render(EarlyDecisionPage, "duke")).toContain("Class of 2031");
    expect((await edMetadata(params("duke"))).alternates).toEqual({ canonical: "/schools/duke/early-decision" });
    // A wrong-plan route and an unknown slug fail as before.
    for (const id of ["harvard", "california-institute-of-technology"]) {
      await expect(EarlyDecisionPage(params(id)).then((el) => (el.type as (p: unknown) => Promise<unknown>)(el.props))).rejects.toBe(timeout);
      await expect(edMetadata(params(id))).rejects.toBe(timeout);
    }
  });

  it("keeps the shared layout up for early-round schools only", async () => {
    mocks.fetchCanonicalSchoolId.mockRejectedValue(timeout);
    const layout = (id: string) => SchoolRecordLayout({ children: "December boxes", ...params(id) });
    expect(renderToStaticMarkup(await layout("duke"))).toContain("December boxes");
    expect(mocks.windows).toContain(DEGRADED_REVALIDATE_SECONDS);
    await expect(layout("oberlin-college")).rejects.toBe(timeout);
  });
});

it.each([
  ["bowdoin", EarlyDecisionPage],
  ["harvard", EarlyActionPage],
] as const)("%s keeps the hub link when the acceptance-rate page is retired", async (id, page) => {
  mocks.fetchSchoolDocuments.mockResolvedValue(documents(id));
  const path = acceptanceRatePath(id);
  expect(await render(page, id)).toContain(`href="${path}"`);
  const gone = vi.spyOn(ACCEPTANCE_RATE_GONE_PATHS, "includes").mockImplementation((p) => p === path);
  try {
    const html = await render(page, id);
    expect(html).not.toContain(`href="${path}"`);
    expect(html).toContain(`href="/schools/${id}"`);
  } finally {
    gone.mockRestore();
  }
});
