import { REPO_URL } from "@/lib/repo";
import type { Metadata } from "next";
import Link from "next/link";
import {
  SOURCE_STORY_REVIEWED,
  SourceStoryLayout,
  StoryFigure,
  StoryTable,
} from "@/components/about/SourceStoryLayout";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site";

const CANONICAL = "/about/college-scorecard";
const TITLE = "College Scorecard, and how it differs from the Common Data Set";
const DESCRIPTION =
  "College Scorecard reports federal net price, student debt, and post-college earnings across roughly 6,000 schools. Here is what it covers and why its dates lag a college’s Common Data Set.";
const REVIEWED = "2026-12-14";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: CANONICAL },
  openGraph: { url: CANONICAL, title: TITLE, description: DESCRIPTION },
};

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "Article",
  headline: TITLE,
  description: DESCRIPTION,
  datePublished: SOURCE_STORY_REVIEWED,
  dateModified: REVIEWED,
  author: { "@type": "Organization", name: "Bolewood Group", url: "https://bolewood.com" },
  publisher: { "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN },
  about: {
    "@type": "Organization",
    name: "U.S. Department of Education College Scorecard",
    url: "https://collegescorecard.ed.gov/",
  },
  mainEntityOfPage: `${SITE_ORIGIN}${CANONICAL}`,
};

export default function CollegeScorecardPage() {
  return (
    <SourceStoryLayout
      kicker="College Scorecard"
      title={<>{TITLE}</>}
      lede="What did families pay for a year of college? How much did students borrow, and what did they earn later? College Scorecard puts those questions alongside the admissions figures in a college’s Common Data Set."
      lastReviewed={REVIEWED}
      jsonLd={jsonLd}
    >
      <h2>Where it comes from</h2>
      <p>
        Launched by the U.S. Department of Education,{" "}
        <a
          href="https://collegescorecard.ed.gov/"
          target="_blank"
          rel="noopener noreferrer"
        >
          College Scorecard
        </a>{" "}
        is a public consumer database built from existing federal records rather
        than a survey colleges fill out each fall. Because the government
        compiles it from administrative data, it covers nearly every U.S.
        college that participates in federal financial aid, including thousands
        of schools that never publish a Common Data Set.
      </p>

      <h2>What goes into it</h2>
      <p>
        Each institution's Scorecard record combines several federal
        systems: IPEDS institutional surveys, federal student-aid records
        (NSLDS), Treasury/IRS earnings data, Federal Student Aid operating
        flags, and Census/OPE reference fields. We document the field-level
        comparison in{" "}
        <a
          href={`${REPO_URL}/blob/main/docs/research/cds-vs-college-scorecard.md`}
          target="_blank"
          rel="noopener noreferrer"
        >
          CDS vs College Scorecard
        </a>
        .
      </p>
      <StoryFigure
        src="/about/college-scorecard-source-join.svg"
        alt="Diagram of College Scorecard as a join of IPEDS, NSLDS, Treasury/IRS earnings, FSA, and OPE/ACS, not a school-authored Common Data Set."
        caption="How College Scorecard combines five federal data sources into one institutional record."
        href="/schools/harvey-mudd"
        hrefLabel="See how it appears on Harvey Mudd"
      />

      <StoryTable
        caption="What Scorecard is good at, what CDS is good at, and what neither covers"
        headers={["Scorecard is good at", "CDS is good at", "Neither"]}
        rows={[
          [
            "Net price, debt, repayment, earnings by cohort",
            "Current-year applicants / admits / enrolled (C1)",
            "Student-level records",
          ],
          [
            "Colleges that participate in federal student aid",
            "Wait list, ED/EA, C7 factor matrix, H2A merit",
            "Your family’s exact cost after aid",
          ],
          [
            "Program-level CIP earnings on the .gov tool",
            "Original school-published PDF or spreadsheet you can download and cite",
            "Predicting admission for one applicant",
          ],
        ]}
      />

      <h2>Why a college can have federal figures without a school report</h2>
      <p>
        Colleges that participate in federal student aid report to{" "}
        <Link href="/about/ipeds">IPEDS</Link>. Publishing a{" "}
        <Link href="/about/common-data-set">Common Data Set</Link> is voluntary.
        If you can’t find a school report, check the college’s page for federal
        cost and outcome figures. Our <Link href="/coverage">directory</Link>{" "}
        updates separately from those figures.
      </p>

      <h2>Which students does a figure describe?</h2>
      <p>
        A release date tells you when the file came out. Here are three
        different time periods in the November 2, 2026 Scorecard release.
      </p>
      <ul>
        <li>
          <strong>Average net price</strong> covers first-time, full-time
          undergraduates receiving federal aid in 2024–25. At public colleges,
          this covers in-state students only.
        </li>
        <li>
          <strong>Median debt at graduation</strong> covers borrowers who
          completed their studies and left school in federal fiscal years
          2024 and 2025.
        </li>
        <li>
          <strong>Median earnings ten years after starting college</strong>{" "}
          covers students who received federal aid and started in 2011–12 or
          2012–13. The figures describe those working and no longer enrolled
          in 2022 and 2023, with earnings expressed in 2024 dollars.
        </li>
      </ul>
      <p>
        On <Link href="/schools/harvey-mudd">Harvey Mudd’s page</Link>, for
        example, the earnings figure describes people who started college
        years before the entering class in the latest admissions report.
      </p>
      <p>
        If a new release leaves out a college, we keep the earlier figures
        and name the earlier release in the outcomes section.
      </p>
      <p>
        Sometimes a field is missing for every college. In November 2026,
        the Hispanic-Serving Institution and Predominantly Black Institution
        fields were unavailable. A blank leaves the designation unknown.
        When you use an earlier designation, cite its own release date.
      </p>

      <h2>Where to check a college’s admissions figures</h2>
      <p>
        For waitlists, test policies and merit aid, open the college’s report
        for the year you want. The{" "}
        <Link href="/schools/virginia-tech/2025-26">Virginia Tech 2025–26 page</Link>{" "}
        includes the original file so you can check a figure against the
        college’s own wording.
      </p>

      <h2>When to use the official Scorecard site</h2>
      <p>
        If you want earnings broken down by individual major (CIP code), the
        federal comparison tool, or the full data dictionary, go straight to{" "}
        <a
          href="https://collegescorecard.ed.gov/"
          target="_blank"
          rel="noopener noreferrer"
        >
          collegescorecard.ed.gov
        </a>
        . We bring Scorecard's institutional metrics onto each school page
        so you can read them alongside a college's Common Data Set and{" "}
        <Link href="/about/ipeds">IPEDS baseline</Link> without juggling three
        different sites.
      </p>
    </SourceStoryLayout>
  );
}
