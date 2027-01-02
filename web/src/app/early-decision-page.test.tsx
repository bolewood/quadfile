import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getSortedRoutes } from "next/dist/shared/lib/router/utils/sorted-routes";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";

const mocks = vi.hoisted(() => ({
  fetchCanonicalSchoolId: vi.fn(),
  fetchSchoolDocuments: vi.fn(),
  fetchSchoolYearFacts: vi.fn(),
  fetchExtract: vi.fn(),
  fetchSchoolBrandColors: vi.fn(),
  earlyIndexRowFor: vi.fn(),
  permanentRedirect: vi.fn(),
  notFound: vi.fn(),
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
  permanentRedirect: mocks.permanentRedirect,
  notFound: mocks.notFound,
}));

import EarlyDecisionPage, { generateMetadata } from "./schools/[school_id]/early-decision/page";
import EarlyActionPage, { generateMetadata as generateEarlyActionMetadata } from "./schools/[school_id]/early-action/page";
import {
  EARLY_ACTION_SCHOOLS,
  EARLY_DECISION_INDEXABLE,
  EARLY_DECISION_SCHOOLS,
  EARLY_DECISION_GONE_PATHS,
  EARLY_DECISION_SUBMITTED_PATHS,
  earlyDecisionPageDecision,
  earlyDecisionPath,
  earlyDecisionSitemapEntries,
  isEarlyDecisionSchool,
} from "@/lib/early-decision-pilot";
import { EARLY_ROUNDS_LAST_VERIFIED, getEarlyRoundSchool, type EarlyRoundSchool } from "@/lib/early-rounds";
import { earlyDecisionSitemap, fetchEarlyDecisionPageServed } from "@/lib/acceptance-history-data";
import { proxy } from "@/proxy";

const redirectSentinel = new Error("NEXT_REDIRECT");
const notFoundSentinel = new Error("NEXT_NOT_FOUND");

function manifest(schoolId: string, name: string, years: string[]) {
  return years.map((year) => ({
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

function extractFor(documentId: string) {
  const year = documentId.slice(-7);
  const start = Number(year.slice(0, 4));
  const applied = 10000;
  const admitted = documentId.endsWith("2025-26") ? 500 : 800;
  const edApplied = 1000;
  const edAdmitted = 200;
  const c1 =
    start >= 2025
      ? { "C.116": { value: String(applied) }, "C.117": { value: String(admitted) } }
      : { "C.117": { value: String(applied) }, "C.118": { value: String(admitted) }, "C.119": { value: "200" } };
  const c21 =
    start >= 2025
      ? { "C.2110": { value: String(edApplied) }, "C.2111": { value: String(edAdmitted) } }
      : { "C.2106": { value: String(edApplied) }, "C.2107": { value: String(edAdmitted) } };
  const schema = start >= 2025 ? "2025-26" : start >= 2024 ? "2024-25" : "2023-24";
  return {
    canonical: {
      producer: "tier4_docling",
      notes: {
        schema_version: schema,
        markdown: `Please provide significant details about your early decision plan:
Applicants must state in writing that they will enroll if admitted.
## C22. Early action
No
`,
      },
    },
    fallback: null,
    mergedValues: { ...c1, ...c21 },
  };
}

const params = (school_id: string) => ({ params: Promise.resolve({ school_id }) });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.fetchCanonicalSchoolId.mockImplementation(async (id: string) => id);
  mocks.fetchSchoolDocuments.mockResolvedValue([]);
  mocks.fetchSchoolYearFacts.mockResolvedValue([]);
  mocks.fetchSchoolBrandColors.mockResolvedValue(null);
  mocks.earlyIndexRowFor.mockResolvedValue(null);
  mocks.fetchExtract.mockImplementation(async (documentId: string) => extractFor(documentId));
  mocks.permanentRedirect.mockImplementation(() => {
    throw redirectSentinel;
  });
  mocks.notFound.mockImplementation(() => {
    throw notFoundSentinel;
  });
});

async function html(element: Promise<React.ReactElement>) {
  // The route returns a server component element; render it the way Next would.
  const page = await element;
  const resolved = await (page.type as (props: unknown) => Promise<React.ReactElement>)(page.props);
  return renderToStaticMarkup(resolved);
}

const PENDING_UNSCHEDULED_DEC_2026: Partial<EarlyRoundSchool["dec_2026"]> = {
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

async function withDec2026<T>(
  schoolId: string,
  patch: Partial<EarlyRoundSchool["dec_2026"]>,
  run: () => Promise<T>,
): Promise<T> {
  const store = getEarlyRoundSchool(schoolId)!;
  const saved = store.dec_2026;
  store.dec_2026 = { ...saved, ...patch };
  try {
    return await run();
  } finally {
    store.dec_2026 = saved;
  }
}

describe("early-round routes", () => {
  it("are static segments that win over the [year] route", () => {
    const dir = resolve(__dirname, "schools/[school_id]");
    expect(existsSync(resolve(dir, "early-decision/page.tsx"))).toBe(true);
    expect(existsSync(resolve(dir, "early-action/page.tsx"))).toBe(true);
    const sorted = getSortedRoutes([
      "/schools/[school_id]/[year]",
      "/schools/[school_id]/early-decision",
      "/schools/[school_id]/early-action",
    ]);
    expect(sorted.indexOf("/schools/[school_id]/[year]")).toBe(2);
  });

  it("404s schools that are not in data/early-rounds without reading their data", async () => {
    await expect(html(EarlyDecisionPage(params("oberlin-college")))).rejects.toBe(notFoundSentinel);
    expect(mocks.fetchSchoolDocuments).not.toHaveBeenCalled();
    const metadata = await generateMetadata(params("oberlin-college"));
    expect(metadata.robots).toEqual({ index: false, follow: true });
  });

  it("sends an EA-only school on /early-decision to /early-action, and back the other way", async () => {
    await expect(html(EarlyDecisionPage(params("harvard")))).rejects.toBe(redirectSentinel);
    expect(mocks.permanentRedirect).toHaveBeenLastCalledWith("/schools/harvard/early-action");
    await expect(html(EarlyActionPage(params("duke")))).rejects.toBe(redirectSentinel);
    expect(mocks.permanentRedirect).toHaveBeenLastCalledWith("/schools/duke/early-decision");
    const wrongRoute = await generateMetadata(params("harvard"));
    expect(wrongRoute.robots).toEqual({ index: false, follow: true });
  });

  it("redirects an alias slug to the canonical school's plan route", async () => {
    mocks.fetchCanonicalSchoolId.mockImplementation(async (id: string) =>
      id === "california-institute-of-technology" ? "caltech" : id,
    );
    await expect(html(EarlyDecisionPage(params("california-institute-of-technology")))).rejects.toBe(redirectSentinel);
    expect(mocks.permanentRedirect).toHaveBeenLastCalledWith("/schools/caltech/early-action");
  });

  it("serves a school with C21 history as indexable with a self canonical", async () => {
    await withDec2026("bowdoin", PENDING_UNSCHEDULED_DEC_2026, async () => {
      mocks.fetchSchoolDocuments.mockResolvedValue(
        manifest("bowdoin", "Bowdoin College", ["2025-26", "2024-25", "2023-24"]),
      );
      const metadata = await generateMetadata(params("bowdoin"));
      expect(metadata.title).toBe("Bowdoin College Early Decision Rate: 20.0% for Fall 2025");
      expect(metadata.robots).toEqual({ index: true, follow: true });
      expect(metadata.alternates).toEqual({ canonical: "/schools/bowdoin/early-decision" });
      const markup = await html(EarlyDecisionPage(params("bowdoin")));
      expect(markup).toContain("Class of 2031");
      expect(markup).toContain(`Last verified: ${EARLY_ROUNDS_LAST_VERIFIED}`);
      expect(markup).toContain("Non-ED rate");
      expect(markup).toContain(`"dateModified":"${EARLY_ROUNDS_LAST_VERIFIED}"`);
    });
  });

  it("renders a past-due awaiting-confirmation state on live scheduled pending schools such as Bowdoin", async () => {
    await withDec2026(
      "bowdoin",
      { ...PENDING_UNSCHEDULED_DEC_2026, scheduled_or_released: "Dec 11, 2026, 7:00 p.m. ET (scheduled)" },
      async () => {
        mocks.fetchSchoolDocuments.mockResolvedValue(
          manifest("bowdoin", "Bowdoin College", ["2025-26", "2024-25", "2023-24"]),
        );
        const markup = await html(EarlyDecisionPage(params("bowdoin")));
        expect(markup).toContain("Awaiting confirmation");
        expect(markup).toContain("Expected date passed");
        expect(markup).toContain("were scheduled on Dec 11, 2026, 7:00 p.m. ET");
        expect(markup).not.toContain("are expected on Dec 11");
      },
    );
  });

  it("serves the December boxes when the school has no CDS data at all", async () => {
    await withDec2026("colby", PENDING_UNSCHEDULED_DEC_2026, async () => {
      const markup = await html(EarlyDecisionPage(params("colby")));
      expect(markup).toContain("Colby College");
      expect(markup).toContain("every day through December 23");
      expect(markup).toContain("issues/651");
      const metadata = await generateMetadata(params("colby"));
      expect(metadata.robots).toEqual({ index: true, follow: true });
    });
  });

  it("explains a brand-new ED plan instead of blaming missing counts (Florida, Michigan)", async () => {
    for (const [id, fall] of [["uf", 2027], ["florida-state-university", 2027], ["usc", 2027], ["umich", 2026]] as const) {
      const markup = await html(EarlyDecisionPage(params(id)));
      expect(markup, id).toContain(`began binding Early Decision with applicants for fall ${fall}`);
      expect(markup, id).not.toContain("issues/651");
      expect(markup, id).not.toContain("missing and suspect");
      expect(markup, id).not.toContain("best guide to past years");
    }
    // Florida's plan change is said once in the New plan box, with its source, not in three boxes.
    const uf = await html(EarlyDecisionPage(params("uf")));
    expect(uf).not.toContain("Last year: Class of 2030");
    expect(uf).toContain("https://admissions.ufl.edu/apply/freshman/early-decision");
    expect(uf.match(/first year with a binding early round/g) ?? []).toHaveLength(0);
  });

  it("explains a held-out school in one line where the Index strip would be", async () => {
    mocks.earlyIndexRowFor.mockResolvedValue({
      kind: "holdout",
      holdout: {
        schoolId: "duke",
        name: "Duke",
        reason: "Missing early decision counts",
        detail: "Its 2025–26 Common Data Set doesn’t give usable early decision applicant and admit counts.",
        pagePath: "/schools/duke/early-decision",
      },
    });
    const markup = await html(EarlyDecisionPage(params("duke")));
    expect(markup).toContain("Not on the Early Index yet");
    expect(markup).toContain("/early-index#held-out");
  });

  describe("titles for held-out schools", () => {
    const dukeHoldout = {
      kind: "holdout",
      holdout: {
        schoolId: "duke",
        name: "Duke",
        reason: "Missing early decision counts",
        detail: "Its 2025–26 Common Data Set doesn’t give usable early decision applicant and admit counts.",
        pagePath: "/schools/duke/early-decision",
      },
    };
    const ranked = (schoolId: string) => ({
      kind: "ranked",
      total: 39,
      row: {
        rank: 2,
        schoolId,
        earlyIndex: 5.73,
        edRate: 768 / 3552,
        nonEdRate: 931 / 24678,
        edShare: 768 / 1699,
        applied: 28230,
        admitted: 1699,
        edApplicants: 3552,
        edAdmitted: 768,
        cdsYear: "2025-26",
        auditNote: null,
      },
    });

    it("leaves the old CDS rate out of a held-out school's title and description, but not its page", async () => {
      await withDec2026("duke", PENDING_UNSCHEDULED_DEC_2026, async () => {
        mocks.earlyIndexRowFor.mockResolvedValue(dukeHoldout);
        mocks.fetchSchoolDocuments.mockResolvedValue(manifest("duke", "Duke University", ["2024-25", "2023-24"]));
        const metadata = await generateMetadata(params("duke"));
        expect(metadata.title).toBe("Duke University Early Decision Acceptance Rate");
        expect(metadata.description).toBe(
          "Duke University Early Decision acceptance rate: Class of 2031 status, last December’s figures, and sources.",
        );
        expect(metadata.openGraph).toMatchObject({ title: metadata.title, description: metadata.description });
        // The page body keeps the multi-year history beside the holdout line.
        const markup = await html(EarlyDecisionPage(params("duke")));
        expect(markup).toContain("for fall 2024");
        expect(markup).toContain("Not on the Early Index yet");
        expect(markup).toContain('"@type":"WebPage","name":"Duke University Early Decision Acceptance Rate"');
      });
    });

    it("titles a held-out school's released Class of 2031 figure", async () => {
      const { getEarlyRoundSchool } = await import("@/lib/early-rounds");
      const store = getEarlyRoundSchool("duke")!;
      const saved = store.dec_2026;
      store.dec_2026 = {
        ...saved,
        status: "Released",
        scheduled_or_released: "Released Dec 11, 2026",
        released_date: "2026-12-11",
        plan_round: "Early Decision",
        applications: 3000,
        admitted: 600,
        calculated_rate: 0.2,
        published_rate: null,
        footnote: null,
        source_name: "News",
        source_type: "Newsroom",
        source_url: "https://news.example.edu/class-of-2031",
      };
      try {
        mocks.earlyIndexRowFor.mockResolvedValue(dukeHoldout);
        mocks.fetchSchoolDocuments.mockResolvedValue(manifest("duke", "Duke University", ["2024-25", "2023-24"]));
        const metadata = await generateMetadata(params("duke"));
        expect(metadata.title).toBe("Duke University Early Decision Rate: 20.0% for Class of 2031");
        expect(String(metadata.description)).toMatch(
          /^Duke University admitted 600 of 3,000 Early Decision applicants \(20\.0%\) for the Class of 2031\./,
        );
      } finally {
        store.dec_2026 = saved;
      }
    });

    it("holds the title plain from the audit record alone, with no Index read", async () => {
      await withDec2026("middlebury-college", PENDING_UNSCHEDULED_DEC_2026, async () => {
        const store = getEarlyRoundSchool("middlebury-college")!;
        const saved = store.index_audit;
        store.index_audit = { ...saved, holdout_reason: "Admit counts are being checked against the original file." };
        try {
          mocks.earlyIndexRowFor.mockResolvedValue(null);
          mocks.fetchSchoolDocuments.mockResolvedValue(
            manifest("middlebury-college", "Middlebury College", ["2025-26", "2024-25", "2023-24"]),
          );
          const metadata = await generateMetadata(params("middlebury-college"));
          expect(metadata.title).toBe("Middlebury College Early Decision Acceptance Rate");
        } finally {
          store.index_audit = saved;
        }
      });
    });

    it("keeps the CDS rate in a ranked school's title and description (Dartmouth, Cornell, Penn, Middlebury)", async () => {
      for (const [id, name] of [
        ["dartmouth", "Dartmouth College"],
        ["cornell", "Cornell University"],
        ["upenn", "University of Pennsylvania"],
        ["middlebury-college", "Middlebury College"],
      ] as const) {
        await withDec2026(id, PENDING_UNSCHEDULED_DEC_2026, async () => {
          mocks.earlyIndexRowFor.mockResolvedValue(ranked(id));
          mocks.fetchSchoolDocuments.mockResolvedValue(manifest(id, name, ["2025-26", "2024-25", "2023-24"]));
          const metadata = await generateMetadata(params(id));
          if (id === "middlebury-college") {
            expect(String(metadata.title)).toMatch(/Early Decision.*20\.0%.*September.*2025/);
            expect(String(metadata.description)).toMatch(/fall 2025.*September.*20\.0% of all early-decision applicants/);
            return;
          }
          // A long official name falls back to the short one to fit; the rate stays.
          expect(String(metadata.title), id).toMatch(/ Early Decision Rate: 20\.0%(?: for|,) Fall 2025(?: \(Class of 2029\))?$/);
          expect(String(metadata.description), id).toMatch(/ admitted 20\.0% of early-decision applicants for fall 2025(?: \(Class of 2029\))?\. Class of 2031 status/);
        });
      }
    });

    it("keeps the CDS rate when the Index read throws", async () => {
      await withDec2026("dartmouth", PENDING_UNSCHEDULED_DEC_2026, async () => {
        mocks.earlyIndexRowFor.mockRejectedValue(new Error("statement timeout"));
        mocks.fetchSchoolDocuments.mockResolvedValue(manifest("dartmouth", "Dartmouth College", ["2025-26", "2024-25"]));
        const metadata = await generateMetadata(params("dartmouth"));
        expect(metadata.title).toBe("Dartmouth College Early Decision Rate: 20.0% for Fall 2025");
      });
    });
  });

  it("serves admits-only and rate-only Class of 2031 releases ahead of CDS history", async () => {
    const { getEarlyRoundSchool } = await import("@/lib/early-rounds");
    const release = {
      status: "Released" as const,
      scheduled_or_released: "Released Dec 11, 2026",
      released_date: "2026-12-11",
      footnote: null,
      source_name: "News",
      source_type: "Newsroom" as const,
      source_url: "https://news.example.edu/class-of-2031",
    };
    const cases = [
      {
        id: "johns-hopkins",
        name: "Johns Hopkins University",
        figures: { applications: null, admitted: 551, calculated_rate: null, published_rate: null },
        lede: "admitted 551 early applicants but hasn’t said how many applied.",
        headline: ["551</span>", "admitted; no applicant total released"],
        description: /admitted 551 Early Decision applicants for the Class of 2031/,
        title: /for Fall 2025$/,
      },
      {
        id: "dartmouth",
        name: "Dartmouth College",
        figures: { applications: null, admitted: null, calculated_rate: null, published_rate: 0.16 },
        lede: "reported an early admit rate of 16.0%.",
        headline: ["16.0%</span>", "rate published by the school; no counts released"],
        description: /Early Decision admit rate for the Class of 2031 is 16\.0%/,
        title: /16\.0% for Class of 2031$/,
      },
    ];
    for (const c of cases) {
      const store = getEarlyRoundSchool(c.id)!;
      const saved = store.dec_2026;
      store.dec_2026 = { ...saved, ...release, ...c.figures };
      try {
        mocks.fetchSchoolDocuments.mockResolvedValue(manifest(c.id, c.name, ["2025-26", "2024-25", "2023-24"]));
        const metadata = await generateMetadata(params(c.id));
        expect(String(metadata.title), c.id).toMatch(c.title);
        expect(String(metadata.description), c.id).toMatch(c.description);
        const markup = await html(EarlyDecisionPage(params(c.id)));
        const card = markup.slice(markup.indexOf('id="class-of-2031"'));
        for (const text of c.headline) expect(card, c.id).toContain(text);
        // The Class of 2031 sentence leads the hero, ahead of the fall 2025 CDS figure.
        const lede = markup.indexOf(c.lede);
        expect(lede, c.id).toBeGreaterThan(-1);
        expect(lede, c.id).toBeLessThan(markup.indexOf("for fall 2025"));
      } finally {
        store.dec_2026 = saved;
      }
    }
  });

  it("tells Northeastern readers its round notified after December last year", async () => {
    await withDec2026("northeastern", PENDING_UNSCHEDULED_DEC_2026, async () => {
      const markup = await html(EarlyDecisionPage(params("northeastern")));
      expect(markup).toContain("notified by Jan 1, 2026");
    });
  });

  it("promises daily checks only for schools the watcher follows", async () => {
    for (const id of ["villanova-university", "colorado-college", "trinity-college"]) {
      const markup = await html(EarlyDecisionPage(params(id)));
      expect(markup).toContain("Class of 2031");
      expect(markup).not.toContain("every day");
    }
  });

  it("still serves when the CDS read throws", async () => {
    mocks.fetchSchoolDocuments.mockRejectedValue(new Error("statement timeout"));
    const markup = await html(EarlyDecisionPage(params("duke")));
    expect(markup).toContain("Duke Today");
  });

  it("shows the Early Index strip for a ranked school", async () => {
    mocks.earlyIndexRowFor.mockResolvedValue({
      kind: "ranked",
      total: 44,
      row: {
        rank: 2,
        schoolId: "dartmouth",
        planType: "ED I only",
        qbInC21: "undisclosed",
        c21CohortStatus: "confirmed",
        earlyIndex: 5.73,
        ppGap: 17.85,
        oddsRatio: 7.04,
        edRate: 768 / 3552,
        nonEdRate: 931 / 24678,
        edShare: 768 / 1699,
        edShareOfClass: { share: (768 * 0.95) / 1200, basis: "estimated", count: Math.round(768 * 0.95) },
        applied: 28230,
        admitted: 1699,
        enrolledFirstYear: 1200,
        edApplicants: 3552,
        edAdmitted: 768,
        cdsYear: "2025-26",
      },
    });
    const markup = await html(EarlyDecisionPage(params("dartmouth")));
    expect(markup).toContain("5.7×");
    expect(markup).toContain("+17.9 pp gap");
    expect(markup).toContain("7.04× odds");
    expect(markup).toContain("ED share of class");
    expect(markup).toContain("~60.8%");
    expect(markup).toContain("21.6%");
    expect(markup).toContain("24,678");
    expect(markup).toContain("(ED I only)");
    expect(markup).not.toContain("Cohort unverified");
    expect(markup).toContain("/early-index#school-dartmouth");
  });

  it("shows Cohort unverified on the Early Index strip when C21 cohort is unverified", async () => {
    mocks.earlyIndexRowFor.mockResolvedValue({
      kind: "ranked",
      total: 44,
      row: {
        rank: 15,
        schoolId: "tufts",
        planType: "ED I+II",
        qbInC21: "undisclosed",
        c21CohortStatus: "unverified",
        earlyIndex: 2.5,
        ppGap: 13.5,
        oddsRatio: 2.94,
        edRate: 900 / 4000,
        nonEdRate: 2700 / 30000,
        edShare: 900 / 3600,
        edShareOfClass: { share: (900 * 0.95) / 1650, basis: "estimated", count: 855 },
        applied: 34000,
        admitted: 3600,
        enrolledFirstYear: 1650,
        edApplicants: 4000,
        edAdmitted: 900,
        cdsYear: "2025-26",
      },
    });
    const markup = await html(EarlyDecisionPage(params("tufts")));
    expect(markup).toContain("Cohort unverified");
    expect(markup).toContain("(ED I+II)");
  });
});

describe("early-round gating (PRD 042)", () => {
  it("serves and indexes every school in data/early-rounds", () => {
    expect(EARLY_DECISION_INDEXABLE).toBe(true);
    expect(EARLY_DECISION_SCHOOLS).toHaveLength(55);
    expect(EARLY_ACTION_SCHOOLS).toHaveLength(11);
    expect(isEarlyDecisionSchool("dartmouth")).toBe(true);
    expect(isEarlyDecisionSchool("harvard")).toBe(true);
    expect(isEarlyDecisionSchool("oberlin-college")).toBe(false);
    expect(earlyDecisionPath("harvard")).toBe("/schools/harvard/early-action");
    expect(earlyDecisionPath("duke")).toBe("/schools/duke/early-decision");
    expect(earlyDecisionPageDecision("colby").kind).toBe("serve");
  });

  it("lists every early-round page in the sitemap without a database read", async () => {
    const entries = await earlyDecisionSitemap();
    expect(entries).toHaveLength(66);
    expect(mocks.fetchSchoolDocuments).not.toHaveBeenCalled();
    expect(mocks.fetchExtract).not.toHaveBeenCalled();
    const urls = entries.map((entry) => entry.url);
    expect(urls).toContain("https://www.quadfile.org/schools/bowdoin/early-decision");
    expect(urls).toContain("https://www.quadfile.org/schools/harvard/early-action");
    expect(urls).not.toContain("https://www.quadfile.org/schools/harvard/early-decision");
    expect(earlyDecisionSitemapEntries(["bowdoin", "oberlin-college"])).toEqual([
      { url: "https://www.quadfile.org/schools/bowdoin/early-decision", changeFrequency: "daily", priority: 0.7 },
    ]);
  });

  it("tells the hub the page is served without reading data", async () => {
    await expect(fetchEarlyDecisionPageServed("oberlin-college")).resolves.toBe(false);
    await expect(fetchEarlyDecisionPageServed("colby")).resolves.toBe(true);
    await expect(fetchEarlyDecisionPageServed("yale")).resolves.toBe(true);
    expect(mocks.fetchSchoolDocuments).not.toHaveBeenCalled();
  });
});

describe("submitted early-decision URLs never silently 404", () => {
  it("every submitted URL is a served page or an explicit 410", () => {
    for (const path of EARLY_DECISION_SUBMITTED_PATHS) {
      const id = path.split("/")[2];
      const gone = EARLY_DECISION_GONE_PATHS.includes(path);
      expect(path).toBe(earlyDecisionPath(id));
      expect(gone || EARLY_DECISION_SCHOOLS.includes(id)).toBe(true);
      if (!gone) expect(earlyDecisionPageDecision(id).kind).not.toBe("not-found");
    }
  });

  it("the proxy answers 410 only for retired URLs, on both routes", () => {
    const event = { waitUntil: vi.fn() } as never;
    for (const url of [
      "https://www.quadfile.org/schools/bowdoin/early-decision",
      "https://www.quadfile.org/schools/harvard/early-action",
    ]) {
      expect(proxy(new NextRequest(url), event).status).not.toBe(410);
    }
  });
});
