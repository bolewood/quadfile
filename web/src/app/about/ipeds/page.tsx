import type { Metadata } from "next";
import Link from "next/link";
import {
  SOURCE_STORY_REVIEWED,
  SourceStoryLayout,
  StoryFigure,
} from "@/components/about/SourceStoryLayout";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site";

const CANONICAL = "/about/ipeds";
const TITLE = "What IPEDS is, and what it cannot replace";
const DESCRIPTION =
  "IPEDS is the federal statistical database filed each year by roughly 6,400 U.S. colleges. Here is what it covers, how we use it on school pages, and why it cannot replace a Common Data Set.";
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
    name: "National Center for Education Statistics IPEDS",
    url: "https://nces.ed.gov/ipeds",
  },
  mainEntityOfPage: `${SITE_ORIGIN}${CANONICAL}`,
};

export default function IpedsPage() {
  return (
    <SourceStoryLayout
      kicker="IPEDS"
      title={<>{TITLE}</>}
      lede="How many students applied, how many enrolled, and what did the college charge? Federal IPEDS tables can help you compare schools even when one of them hasn’t published a Common Data Set."
      lastReviewed={REVIEWED}
      jsonLd={jsonLd}
    >
      <h2>The federal baseline (and UNITID)</h2>
      <p>
        Run by the{" "}
        <a href="https://nces.ed.gov/" target="_blank" rel="noopener noreferrer">
          National Center for Education Statistics
        </a>
        ,{" "}
        <a
          href="https://nces.ed.gov/ipeds"
          target="_blank"
          rel="noopener noreferrer"
        >
          IPEDS
        </a>{" "}
        (the Integrated Postsecondary Education Data System) collects annual
        survey data from roughly 6,400 U.S. institutions that participate in
        federal financial aid. Every institution has a permanent numeric
        identifier called a <code>UNITID</code> (for example,{" "}
        <code>115409</code> for Harvey Mudd and <code>233921</code> for Virginia
        Tech), which is how we reliably match federal records to each
        school's published reports.
      </p>
      <p>
        For official definitions and raw downloads, go to{" "}
        <a
          href="https://nces.ed.gov/ipeds"
          target="_blank"
          rel="noopener noreferrer"
        >
          nces.ed.gov/ipeds
        </a>
        . This guide explains how those federal tables appear on Quadfile
        and where they differ from a college's Common Data Set.
      </p>

      <h2>How IPEDS data is structured</h2>
      <p>
        Instead of one annual document, IPEDS is organized into separate survey
        components: directory information (<code>HD</code>), institutional
        characteristics (<code>IC</code>), admissions (<code>ADM</code>), fall
        enrollment (<code>EF</code>), graduation rates (<code>GR</code>),
        student financial aid (<code>SFA</code>), and finance (<code>F</code>).
        NCES publishes provisional files first (after quality checks and
        imputations for missing responses), followed later by revised final
        files distributed as Microsoft Access databases and codebooks.
      </p>
      <p>
        Each release is named for a collection year, such as 2024–25, and the
        facts inside it describe their own periods. One release can hold
        fall enrollment, finances for a fiscal year that has already ended, and
        graduation rates for students who started six years earlier.
      </p>
      <StoryFigure
        src="/about/ipeds-survey-components.svg"
        alt="IPEDS described as survey components HD, IC, ADM, EF, GR, SFA, and F, released first as provisional then final Access databases."
        caption="IPEDS survey components are released first as provisional files and later as final datasets, keyed by each school’s UNITID."
        href="/schools/virginia-tech"
        hrefLabel="See Virginia Tech’s federal baseline table"
      />

      <h2>How IPEDS appears on a school page</h2>
      <p>
        When a school has IPEDS records, its page includes a federal baseline
        table. Each row shows the value, its release (<code>provisional</code>{" "}
        or <code>final</code>, with the collection year), the data year it
        describes, and the IPEDS table and variable it came from. The source
        note also gives the reporting status, including any NCES imputation,
        and how closely the federal definition matches the Common Data Set.
      </p>
      <p>
        Try opening the federal facts on{" "}
        <Link href="/schools/virginia-tech">Virginia Tech’s page</Link>.
        Here’s how to read three source labels from the provisional 2024–25 release.
      </p>
      <ul>
        <li>
          <strong>Applicants</strong> (<code>ADM2024.APPLCN</code>). Compare
          this count with the college’s first-year applicants for the same fall.
          Check which students each source includes.
        </li>
        <li>
          <strong>Admission rate</strong> (<code>DRVADM2024.DVADM01</code>).
          IPEDS publishes this percentage. A different reporting date or group
          of applicants can affect the comparison with the college’s report.
        </li>
        <li>
          <strong>Locale</strong> (<code>HD2024.LOCALE</code>). This federal
          classification describes the campus setting.
        </li>
      </ul>

      <h2>Why one table can mix years</h2>
      <p>
        We show the most recent year available for each fact on its own, so
        enrollment might come from one year and endowment from an earlier one.
        Read the data year on each row before comparing two figures. When NCES
        has published both a provisional and a final file for the same year,
        the final file takes precedence, and a fact the final file leaves blank
        is never filled in from the provisional one.
      </p>
      <p>
        When a comparison uses IPEDS counts, we divide admits by applicants
        for the acceptance rate and enrolled students by admits for yield.
        Each pair must come from the same year. If a pair is missing, we look
        for a rate published by IPEDS. If neither is available, the rate stays blank.
      </p>

      <h2>What IPEDS cannot replace</h2>
      <p>
        IPEDS is not a substitute for a college's Common Data Set. It does
        not report current-year waitlist numbers, Early Decision vs. Regular
        Decision outcomes, non-need merit aid counts (Section H2A), or the
        school's own published PDF. Common Data Sets also tend to appear
        months before the corresponding IPEDS release. For those school-reported
        details, open a year page such as{" "}
        <Link href="/schools/virginia-tech/2025-26">
          Virginia Tech 2025–26
        </Link>{" "}
        or{" "}
        <Link href="/schools/harvey-mudd/2025-26">
          Harvey Mudd 2025–26
        </Link>
        .
      </p>

      <h2>Why we include it anyway</h2>
      <ul>
        <li>
          <strong>Broader coverage:</strong> When a college doesn't publish
          a Common Data Set, IPEDS still gives you reliable enrollment, cost,
          and admissions context.
        </li>
        <li>
          <strong>Longer history:</strong> Federal tables can help you trace a trend
          across years. Check the definitions if the numbers change abruptly.
        </li>
        <li>
          <strong>Institutional finance:</strong> IPEDS Finance filings include
          endowment and spending figures that the Common Data Set doesn't
          cover (see our{" "}
          <Link href="/recipes/endowment-draw-rate">
            endowment draw-rate analysis
          </Link>
          ).
        </li>
      </ul>

      <h2>Telling the three sources apart on a school page</h2>
      <p>
        Each school page keeps its sources visually separate. Common Data Set
        figures live in the main school-year view alongside the downloadable
        original file. IPEDS figures appear in the federal baseline table with
        their release, data year, table, and variable names. College Scorecard
        outcomes sit in their own section with a note that they describe
        earlier cohorts.
      </p>
      <StoryFigure
        src="/about/virginia-tech-cds-and-ipeds-source-labels.svg"
        alt="Annotated split of a school page: Common Data Set extract with field IDs on one side, IPEDS source_table.source_variable on the other, both circled as separate source layers."
        caption="Virginia Tech’s school page, keeping school-published Common Data Set figures separate from the federal IPEDS baseline."
        href="/schools/virginia-tech"
        hrefLabel="Open Virginia Tech"
      />
      <p>
        Related:{" "}
        <Link href="/about/common-data-set">What is the Common Data Set</Link>
        {" · "}
        <Link href="/about/college-scorecard">
          College Scorecard, and how it differs from the Common Data Set
        </Link>
        .
      </p>
    </SourceStoryLayout>
  );
}
