import { Fragment } from "react";
import { NetPriceByIncome } from "@/components/NetPriceByIncome";
import { Almanac, AlmanacToggle } from "@/components/Almanac";
import Library from "@/components/Library";
import { Glance, Populations, Testing, hasTesting } from "@/components/AlmanacDetails";
import { unchartedAdmissions } from "@/lib/almanac";
import { showAlmanac } from "@/lib/almanac-pilot";
import "./almanac.css";
import { cdsHistory, approvedTrends, reviewedStrategy } from "@/lib/cds-history";
import { CommunityLink } from "@/components/CommunityInvitation";
import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import Link from "next/link";
import {
  fetchSchoolDocuments,
  fetchScorecardByIpedsId,
  fetchInstitutionCoverage,
  fetchBrowserRowBySchoolId,
  fetchAvgGpaBySchoolId,
  fetchAdmissionStrategyBySchoolId,
  fetchMeritProfileBySchoolId,
  fetchChangeEventsBySchoolId,
  fetchSchoolFederalFacts,
  fetchFsaNonpaymentBySchoolId,
  fetchCanonicalSchoolId,
  fetchSchoolBrandColors,
  fetchSchoolYearFacts,
  fetchExtract,
  fetchSchoolTrendYears,
  fetchSchoolInsight,
} from "@/lib/queries";
import {
  servedFacts,
  usableFacts,
  type SchoolYearFacts,
} from "@/lib/school-summary";
import { hubMetadataDescription, hubMetadataTitle } from "@/lib/school-seo";
import { OutcomesSection } from "@/components/OutcomesSection";
import { PositioningCard, positioningVisible } from "@/components/PositioningCard";
import { FinanceTeaser } from "@/components/FinanceTeaser";
import { financePilot } from "@/lib/finance-pilot";
import { financePreview } from "@/lib/finance-preview";
import { AdmissionStrategyCard } from "@/components/AdmissionStrategyCard";
import { MeritProfileCard } from "@/components/MeritProfileCard";
import { ScholarshipProgramsCard } from "@/components/ScholarshipProgramsCard";
import { fetchScholarshipsBySchoolId } from "@/lib/scholarships-data";
import { WhatChangedCard } from "@/components/WhatChangedCard";
import { SchoolDocumentsLedger } from "@/components/SchoolDocumentsLedger";
import { ScorecardVintageNote } from "@/components/ScorecardVintageNote";
import { RetainedScorecardNote } from "@/components/RetainedScorecardNote";
import { releaseMonth, retainedReleaseId, withoutRetainedScorecardTrends } from "@/lib/scorecard-release";
import { schoolFeedPath } from "@/lib/school-rss";
import { MetricBand, SectionJump, type SectionJumpLink } from "@/components/MetricBand";
import { outOfStateGap } from "@/lib/out-of-state-gap";
import { TrendCharts } from "@/components/TrendCharts";
import { admissionsChartData, costAidChartData } from "@/lib/trend-charts";
import {
  buildDirectoryFederalBandCells,
  buildFallbackBandCells,
  buildTrendBandCells,
  enrollmentGradFacts,
  schoolControl,
} from "@/lib/metric-band";
import { hubDateModified, hubJsonLd } from "@/lib/school-hub-jsonld";
import { CoverageBadge } from "@/components/CoverageBadge";
import { SubmissionForm } from "@/components/SubmissionForm";
import { FederalBaselineTable } from "@/components/FederalBaselineTable";
import { ListLink } from "@/components/ListLink";
import { isCanonicalCdsYear, storageUrl } from "@/lib/format";
import { archiveLead, directoryOnlyLead } from "@/lib/archive-lead";
import { fetchAcceptancePageServed, fetchEarlyDecisionPageServed, fetchGpaPageServed, gatedYearFacts } from "@/lib/acceptance-history-data";
import { ipedsAdmissions } from "@/lib/c1-hub-gate";
import { acceptanceRatePath } from "@/lib/acceptance-pilot";
import { EARLY_INDEX_PATH, earlyRoundNavLabel, earlyRoundPath } from "@/lib/early-rounds";
import { gpaPath } from "@/lib/gpa-pilot";
import { ArchiveLead } from "@/components/ArchiveLead";
import { oldReportNote, schoolCautions } from "@/lib/cautions";
import { latestValidReport } from "@/lib/latest-report";
import {
  earlyDecisionSpotlightData,
  latestOriginalReportAction,
  researcherIdentifiers,
  schoolCharacteristics,
} from "@/lib/school-profile-meta";
import { SchoolOriginalReportLink } from "@/components/SchoolOriginalReportLink";
import { SchemaFallbackNote } from "@/components/SchemaFallbackNote";
import { SchoolQuadFigure } from "@/components/SchoolQuadFigure";
import { quadForSchool } from "@/lib/featured-quads";
import { SchoolGlyph } from "@/components/SchoolGlyph";
import { schemaFallbackNoteFromArtifact } from "@/lib/schema-fallback";
import { ShareButton } from "@/components/ShareButton";
import { ShortlistPinControl } from "@/components/ShortlistPinControl";
import { combinedFilingNote, notIncludedLead } from "@/lib/campus-filings";
import { toExternalWebsiteLink } from "@/lib/safe-website-url";
import type { ArtifactNotes, ManifestRow, InstitutionCoverage } from "@/lib/types";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site";

export const dynamic = "force-static";
export const revalidate = 604800;

export async function generateMetadata({
  params,
}: {
  params: Promise<{ school_id: string }>;
}): Promise<Metadata> {
  const { school_id } = await params;
  const resolvedSchoolId = (await fetchCanonicalSchoolId(school_id)) ?? school_id;
  const docs = await fetchSchoolDocuments(resolvedSchoolId);
  if (docs.length === 0) {
    // PRD 015 M4 — directory-only schools render a coverage stub.
    // Title reflects the school name (not "Not Found") so the browser
    // tab and OG share match what the user sees.
    const coverage = await fetchInstitutionCoverage(resolvedSchoolId);
    if (coverage) {
      const path = `/schools/${resolvedSchoolId}`;
      const title = `${coverage.school_name} Common Data Set`;
      const description = `We haven’t found a Common Data Set from this school. ${coverage.coverage_summary}`;
      return {
        title,
        description,
        alternates: {
          canonical: path,
          types: {
            "application/json": `/api/schools/${resolvedSchoolId}/facts`,
          },
        },
        robots: { index: false, follow: true },
        openGraph: {
          url: path,
          title,
          description,
        },
      };
    }
    return { title: "School Not Found" };
  }

  const name = docs[0].school_name ?? "Unknown school";
  const years = docs
    .map((d) => d.canonical_year)
    .filter(isCanonicalCdsYear)
    .sort();
  const path = `/schools/${resolvedSchoolId}`;
  const title = hubMetadataTitle(name);
  const description = hubMetadataDescription({ schoolName: name, years });

  return {
    title,
    description,
    alternates: {
      canonical: path,
      types: {
        "application/rss+xml": `/schools/${resolvedSchoolId}/feed.xml`,
        "application/json": `/api/schools/${resolvedSchoolId}/facts`,
      },
    },
    openGraph: { url: path, title, description },
  };
}

function latestUsableFacts(rows: SchoolYearFacts[]): SchoolYearFacts | null {
  return rows.find(usableFacts) ?? null;
}

// Italicize a trailing institution-type word ("University", "College", etc.)
// to give the serif headline a bit of editorial rhythm. Keeps the leading
// proper noun in roman; falls back to roman-only for names without a known
// suffix.
function splitInstitutionalSuffix(name: string): {
  head: string;
  tail: string | null;
} {
  const SUFFIXES = [
    "University",
    "College",
    "Institute",
    "Polytechnic",
    "Academy",
    "School",
    "Seminary",
    "Conservatory",
  ];
  for (const s of SUFFIXES) {
    if (name.endsWith(` ${s}`)) {
      return { head: name.slice(0, -s.length - 1), tail: s };
    }
  }
  return { head: name, tail: null };
}

function formatLocation(
  source: Pick<InstitutionCoverage, "city" | "state"> | null | undefined,
): string | null {
  if (!source) return null;
  const parts = [source.city, source.state].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : null;
}

export default async function SchoolDetailPage({ params }: {
  params: Promise<{ school_id: string }>;
}) {
  const { school_id } = await params;
  const canonicalSchoolId = await fetchCanonicalSchoolId(school_id);
  if (canonicalSchoolId && canonicalSchoolId !== school_id) {
    permanentRedirect(`/schools/${canonicalSchoolId}`);
  }
  const docs = await fetchSchoolDocuments(school_id);

  if (docs.length === 0) {
    // PRD 015 M4 — directory-only stub. Search now returns Title-IV
    // schools that have no archived CDS yet; clicking those slugs
    // would otherwise hit a 404, contradicting the search promise.
    // If we have a coverage row, render the minimal panel; otherwise
    // genuine 404.
    const coverage = await fetchInstitutionCoverage(school_id);
    if (coverage && coverage.coverage_status !== "out_of_scope") {
      return <DirectoryOnlySchoolPage coverage={coverage} school_id={school_id} />;
    }
    notFound();
  }

  // Every cds_documents row for a school carries the same ipeds_id, so we
  // only need the first one. Scorecard data is per-school-per-vintage, not
  // per-document, so one query returns everything.
  const ipedsId = docs.find((d) => d.ipeds_id)?.ipeds_id ?? null;
  const latestExtractedDoc = docs.find(
    (doc) => doc.extraction_status === "extracted" && doc.document_id,
  );
  const [
    scorecard,
    browserRow,
    gpaProfile,
    admissionStrategySchool,
    meritProfile,
    changeEvents,
    coverage,
    federalFacts,
    brandColors,
    nonpayment,
    yearFacts,
    acceptancePageServed,
    earlyDecisionPageServed,
    gpaPageServed,
    latestExtract,
    scholarships,
    trendRows,
    schoolInsight,
  ] = await Promise.all([
    fetchScorecardByIpedsId(ipedsId),
    fetchBrowserRowBySchoolId(school_id),
    fetchAvgGpaBySchoolId(school_id),
    fetchAdmissionStrategyBySchoolId(school_id),
    fetchMeritProfileBySchoolId(school_id),
    fetchChangeEventsBySchoolId(school_id),
    fetchInstitutionCoverage(school_id),
    fetchSchoolFederalFacts(school_id),
    fetchSchoolBrandColors(school_id),
    fetchFsaNonpaymentBySchoolId(school_id),
    fetchSchoolYearFacts(school_id),
    fetchAcceptancePageServed(school_id),
    fetchEarlyDecisionPageServed(school_id),
    fetchGpaPageServed(school_id),
    latestExtractedDoc?.document_id
      ? fetchExtract(latestExtractedDoc.document_id, school_id)
      : Promise.resolve(null),
    // Never throws. A failed read is marked unavailable, and the card says so.
    fetchScholarshipsBySchoolId(school_id),
    // PRD 041: [] until the school_trend_years table exists and has this school.
    fetchSchoolTrendYears(school_id),
    // PRD 041: null unless an approved, public paragraph exists for this school.
    fetchSchoolInsight(school_id),
  ]);
  const schemaFallbackCopy = schemaFallbackNoteFromArtifact(
    (latestExtract?.canonical?.notes as ArtifactNotes | null) ?? null,
    latestExtractedDoc?.canonical_year,
  );
  const combinedCampusCopy = combinedFilingNote(school_id);
  const administrativeUnit = ipedsAdmissions(federalFacts, ipedsId).administrativeUnit;
  const projectedPositioning = browserRow && !administrativeUnit
    ? { ...browserRow, ...gpaProfile }
    : null;

  const name = docs[0].school_name ?? "Unknown school";
  const { head, tail } = splitInstitutionalSuffix(name);
  const location = formatLocation(coverage);
  const years = docs
    .map((d) => d.canonical_year)
    .filter(isCanonicalCdsYear)
    .sort();

  const hasSubs = docs.some((d) => d.sub_institutional != null);
  const groups: { label: string | null; docs: typeof docs }[] = [];
  if (hasSubs) {
    const subMap = new Map<string | null, typeof docs>();
    for (const doc of docs) {
      const key = doc.sub_institutional;
      const group = subMap.get(key) ?? [];
      group.push(doc);
      subMap.set(key, group);
    }
    for (const [label, groupDocs] of subMap) {
      groups.push({ label, docs: groupDocs });
    }
  } else {
    groups.push({ label: null, docs });
  }

  const uniqueYears = Array.from(new Set(years));
  const earliestYear = years.length > 0 ? years[0]?.split("-")[0] : null;
  const latestYear =
    years.length > 0 ? years[years.length - 1]?.split("-")[0] : null;

  const alternateNames = Array.from(
    new Set(
      docs
        .map((doc) => doc.school_name)
        .filter((docName): docName is string => Boolean(docName) && docName !== name),
    ),
  );
  const shownFacts = servedFacts(yearFacts, docs.map((doc) => doc.document_id));
  const latestFacts = await gatedYearFacts(latestUsableFacts(shownFacts), docs, {
    schoolId: school_id,
    ipedsId,
    federalFacts,
  });
  // One number everywhere: the positioning card's admit rate uses the same
  // gated counts as the summary for that year.
  const positioningSchool = projectedPositioning && latestFacts && projectedPositioning.cdsYear === latestFacts.canonical_year
    ? {
        ...projectedPositioning,
        acceptanceRate:
          latestFacts.applied && latestFacts.admitted != null ? latestFacts.admitted / latestFacts.applied : null,
      }
    : projectedPositioning;

  const jsonLd = hubJsonLd({
    schoolId: school_id,
    name,
    alternateNames,
    documentCount: docs.length,
    years,
    // ADR 0009: only extracted years are our licensed structured extract.
    extractedYears: docs
      .filter((doc) => doc.extraction_status === "extracted")
      .map((doc) => doc.canonical_year)
      .filter(isCanonicalCdsYear),
    city: coverage?.city,
    state: coverage?.state,
    dateModified: hubDateModified(docs),
  });

  // PRD 041 metric band: gated trend rows when the table has them, otherwise
  // the latest values from the hub's existing inputs.
  const control = schoolControl(federalFacts);
  // Belt and braces: the builder already suppresses CDS rows for an
  // administrative unit. Filter once so the band and charts read the same rows.
  const history = cdsHistory(school_id, docs);
  // Presentation follows the allowlist. Chapters need approved history: a school
  // without it keeps the Almanac masthead, glance and cost chapter, nothing invented.
  const almanac = showAlmanac(school_id) && !administrativeUnit;
  const pilot = almanac && history.length > 0;
  const hasAdmissions = pilot && history.some(d => d.topic === "C1");
  const hasEarly = pilot && history.some(d => d.topic === "C21");
  // Stored rows can predate a review of the same filing: apply its C1 answer and
  // Early Decision holds to passed rows, as the trend builder does.
  const unitRows = administrativeUnit
    ? trendRows.filter((row) => row.source !== "cds")
    : approvedTrends(trendRows, history.filter((row) => row.topic === "C1" || (row.topic === "C21" && row.withhold?.length)));
  // PRD 050: trend rows stored before a release dropped the school still hold its
  // Scorecard values under that release's label. The next rebuild removes them.
  const shownTrendRows = withoutRetainedScorecardTrends(unitRows, scorecard);
  // A system office or administrative unit never shows campus-level trend prose.
  const shownInsight = administrativeUnit ? null : (schoolInsight?.insight ?? null);
  // PRD 041 Amendment A: notes under the summary, and the old-report note
  // under the school name. Only the finished sentences reach the client.
  const cautions =
    shownInsight
      ? schoolCautions({ schoolName: name, rows: shownTrendRows, taggedText: schoolInsight?.taggedText })
      : [];
  // The shared definition over the listed documents, not coverage's extracted
  // year: a newer file still awaiting extraction is not an old report.
  const latest = latestValidReport(docs);
  const oldReport = oldReportNote(name, latest?.canonical_year);
  const reportYear = latest?.extraction_status === "extracted" ? latest.canonical_year : null;
  const outOfState = outOfStateGap({ control, school: name, trendRows: shownTrendRows, federalFacts });
  const characteristics = schoolCharacteristics({
    location,
    control,
    federalFacts,
    coverage,
    scorecard,
    administrativeUnit,
  });
  const latestOriginalReport = latestOriginalReportAction(docs);
  const earlyDecisionSpotlight = administrativeUnit || hasEarly
    ? null
    : earlyDecisionSpotlightData({
        rows: shownTrendRows,
        earlyDecisionHref: earlyDecisionPageServed ? earlyRoundPath(school_id) : null,
        hasEdCaution: cautions.some((c) => c.id === "early_decision_gap"),
      });
  const trendCells =
    shownTrendRows.length > 0
      ? buildTrendBandCells({
          schoolId: school_id,
          schoolName: name,
          rows: shownTrendRows,
          control,
          outOfState,
          administrativeUnit,
          federalFacts,
          scorecard,
        })
      : [];
  // Fall back whenever the table gives the band nothing: no rows yet, rows all
  // before fall 2022, or only CDS rows filtered out for an administrative unit.
  const bandCells =
    trendCells.length > 0
      ? trendCells
      : buildFallbackBandCells({
          schoolId: school_id,
          schoolName: name,
          latestFacts: administrativeUnit ? null : latestFacts,
          positioningSchool,
          scorecard,
          federalFacts,
          control,
          outOfState,
          administrativeUnit,
        });
  const bandYear =
    (!administrativeUnit && latestFacts?.canonical_year) || positioningSchool?.cdsYear || null;
  const admitCell = bandCells.find((cell) => cell.key === "admit_rate") ?? null;
  const researcherIds = researcherIdentifiers({
    ipedsId,
    carnegieCode: scorecard?.carnegie_basic,
  });

  const acceptanceRateHref = acceptancePageServed ? acceptanceRatePath(school_id) : null;
  // #622: undergraduate enrollment and six-year graduation rate, as one plain
  // sentence in the lead. Same figures as the band; none for an administrative unit.
  const enrollmentGrad = administrativeUnit ? null : enrollmentGradFacts({ federalFacts, scorecard });
  const retainedRelease = retainedReleaseId(scorecard);
  const scorecardName = retainedRelease
    ? `College Scorecard, ${releaseMonth(retainedRelease)} release`
    : "College Scorecard";
  const sourceName = (source: "ipeds" | "scorecard" | null) =>
    source === "ipeds" ? "IPEDS" : source === "scorecard" ? scorecardName : null;

  const schoolLead = archiveLead({
    separateNavigation: true,
    schoolId: school_id,
    schoolName: name,
    ipedsId,
    documents: docs,
    acceptanceRateHref,
    earlyDecisionHref: earlyDecisionPageServed ? earlyRoundPath(school_id) : null,
    earlyRoundLabel: earlyRoundNavLabel(school_id).toLowerCase(),
    gpaHref: gpaPageServed ? gpaPath(school_id) : null,
    hasApprovedInsight: Boolean(shownInsight),
    enrollmentGrad: enrollmentGrad
      ? {
          undergradEnrollment: enrollmentGrad.undergradEnrollment,
          totalEnrollment: enrollmentGrad.totalEnrollment,
          enrollmentFall: enrollmentGrad.enrollmentFall,
          enrollmentSource: sourceName(enrollmentGrad.enrollmentSource),
          gradRate6yr: enrollmentGrad.gradRate6yr,
          gradRateSource: sourceName(enrollmentGrad.gradRateSource),
        }
      : null,
  });
  const sectionLinks: SectionJumpLink[] = [];
  if (!pilot && history.length) sectionLinks.push({ href: "#library", label: "Through the years" });
  if (hasAdmissions || (shownTrendRows.length > 0 && admissionsChartData(shownTrendRows))) {
    sectionLinks.push({ href: "#admissions-trends", label: "Admissions" });
  }
  if (hasEarly || earlyDecisionSpotlight) {
    sectionLinks.push({ href: "#early-decision", label: "Early Decision" });
  } else if (earlyDecisionPageServed) {
    sectionLinks.push({ href: "#admission-links", label: "Early rounds" });
  }
  if (pilot && history.some(d=>d.topic==="C2")) sectionLinks.push({href:"#wait-list",label:"Wait list"});
  if (pilot && history.some(d=>d.topic==="I3")) sectionLinks.push({href:"#class-size",label:"Class size"});
  if (almanac) sectionLinks.push({href:"#al-cost",label:"Cost & aid"});
  else if (shownTrendRows.length > 0 && costAidChartData(shownTrendRows, control)) {
    sectionLinks.push({ href: "#cost-aid-trends", label: "Cost & aid" });
  }
  // Link only a section that renders: the card can return nothing.
  if (positioningSchool && positioningVisible(positioningSchool)) {
    sectionLinks.push({ href: "#positioning-title", label: "Test scores" });
  } else if (almanac && hasTesting(shownTrendRows)) {
    sectionLinks.push({ href: "#testing", label: "Test scores" });
  }
  if (scholarships.programs.length > 0) {
    sectionLinks.push({ href: "#scholarships", label: "Scholarships" });
  }
  if (scorecard || nonpayment) {
    sectionLinks.push({ href: "#outcomes", label: "Outcomes" });
  }
  if (groups.length > 0) {
    sectionLinks.push({ href: "#original-reports", label: almanac ? "Annual reports" : "Original reports" });
  }
  const carnegieCode = scorecard?.carnegie_basic;
  const positioningSourceDoc = positioningSchool
    ? docs.find((doc) => doc.canonical_year === positioningSchool.cdsYear) ?? docs[0]
    : null;
  const positioningSourceHref =
    storageUrl(positioningSourceDoc?.source_storage_path ?? null) ??
    positioningSchool?.archiveUrl ??
    null;
  const admissionStrategySourceDoc = admissionStrategySchool
    ? docs.find((doc) => doc.canonical_year === admissionStrategySchool.cdsYear) ?? docs[0]
    : null;
  const admissionStrategySourceHref =
    storageUrl(admissionStrategySourceDoc?.source_storage_path ?? null) ??
    admissionStrategySchool?.archiveUrl ??
    null;
  const meritProfileSourceDoc = meritProfile
    ? docs.find((doc) => doc.canonical_year === meritProfile.cdsYear) ?? docs[0]
    : null;
  const meritProfileSourceHref =
    storageUrl(meritProfileSourceDoc?.source_storage_path ?? null) ??
    meritProfile?.archiveUrl ??
    null;

  const specialists = (acceptanceRateHref || earlyDecisionPageServed || gpaPageServed) && (
        <nav key="specialists" id="admission-links" aria-label="Admissions links" className="qf-folio__early-nav">
          <span className="meta">Admissions</span>
          {acceptanceRateHref && <Link href={acceptanceRateHref} prefetch={false}>Acceptance rate trend</Link>}
          {gpaPageServed && <Link href={gpaPath(school_id)} prefetch={false}>Entering GPA</Link>}
          {earlyDecisionPageServed && (
            <>
              <Link key="early" href={earlyRoundPath(school_id)} prefetch={false}>{earlyRoundNavLabel(school_id)}, Class of 2031</Link>
              <Link key="index" href={EARLY_INDEX_PATH} prefetch={false}>Quadfile Early Index</Link>
            </>
          )}
        </nav>
      );
  const profile = (
    <Fragment key="profile">
      {positioningSchool && (
        <PositioningCard
          school={positioningSchool}
          sourceHref={positioningSourceHref}
        />
      )}

      {admissionStrategySchool && !administrativeUnit && (
        <AdmissionStrategyCard
          profileOnly={pilot}
          school={reviewedStrategy(admissionStrategySchool, history)}
          sourceHref={admissionStrategySourceHref}
        />
      )}
    </Fragment>
  );
  const overview = (
    <>
      {schoolLead || shownInsight ? (
        <ArchiveLead
          lead={schoolLead}
          insight={
            shownInsight
              ? {
                  paragraph: shownInsight.paragraph_text,
                  sourceSummary: shownInsight.source_summary,
                  acceptanceRateHref,
                  cautions,
                }
              : null
          }
          profile
          showHeading={false}
        />
      ) : null}

      {bandCells.length > 0 ? (
        <div style={{ marginTop: 8, marginBottom: 8 }}>
          <MetricBand
            cells={almanac ? bandCells.map(cell => ({
              ...cell, sparkline:null, lines:cell.lines?.map(line=>({...line, sparkline:null})) ?? null,
            })) : bandCells}
            ariaLabel={`${name} key figures`}
            reportHref={bandYear ? `/schools/${school_id}/${bandYear}` : null}
            reportYear={bandYear}
            acceptanceRateHref={acceptanceRateHref}
            earlyDecision={earlyDecisionSpotlight}
          />
        </div>
      ) : null}
    </>
  );
  const reports = (
    <>
      <SchoolDocumentsLedger groups={groups} feedHref={schoolFeedPath(school_id)} />
      {uniqueYears.length > 0 && (
        <nav
          aria-label={`All ${name} Common Data Set years`}
          className="meta"
          style={{ marginTop: 12, lineHeight: 1.9 }}
        >
          All years:{" "}
          {[...uniqueYears].reverse().map((year, i) => (
            <span key={year}>
              {i > 0 ? " · " : ""}
              <ListLink href={`/schools/${school_id}/${year}`}>{year}</ListLink>
            </span>
          ))}
        </nav>
      )}
    </>
  );

  // The finance page's own readers and gates. Link only when the filing is this
  // page's own federal record, never a system office's.
  const filing = administrativeUnit || ipedsId == null ? null : (financePreview(school_id) ?? financePilot(school_id));
  const finances = filing && String(ipedsId) === filing.unitid && <FinanceTeaser schoolId={school_id} finance={filing} />;

  const quad = quadForSchool(school_id);
  return (
    <div className={"mx-auto max-w-5xl px-4 sm:px-6 qf-school-page-wrap" + (almanac ? " al-school" : "")}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />


      <header className={quad ? "cd-school-header cd-school-header--with-quad" : "cd-school-header cd-school-header--plain"}>
        <div className="cd-school-header__main">
          <div className="qf-folio__kicker mono">
            <Link href="/schools" style={{ textDecoration: "none" }}>
              SCHOOLS
            </Link>{" "}
            /{" "}
            <span className="school-crumb-with-glyph">
              <SchoolGlyph size="lg" brandColors={brandColors} />
            </span>
            <span className="meta">Common Data Set</span>
          </div>
          <h1
            aria-label={almanac ? name : undefined}
            className="serif"
            style={{
              fontWeight: 430,
              fontSize: "clamp(32px, 5vw, 54px)",
              margin: 0,
              letterSpacing: "-0.025em",
              lineHeight: 1.03,
            }}
          >
            {tail ? (
              <>
                {head} <span style={{ fontStyle: "italic" }}>{tail}</span>
              </>
            ) : (
              name
            )}
          </h1>
          {characteristics.length > 0 ? (
            <p className="qf-folio__characteristics" data-testid="school-characteristics">
              {almanac && characteristics.length > 2 ? (
                <>
                  {characteristics.slice(0, 2).join(" · ")}
                  <span className="al-meta-break">
                    <span className="al-wide-lead"> · </span>{characteristics.slice(2).join(" · ")}
                  </span>
                </>
              ) : characteristics.join(" · ")}
            </p>
          ) : null}
          {!almanac && admitCell ? (
            <div className="qf-folio__glance" data-testid="masthead-quick-read">
              <div className="qf-folio__admit" data-testid="masthead-admit-rate">
                <div className="qf-folio__admit-top">
                  <span className="mono qf-folio__admit-label">Acceptance rate</span>
                  {admitCell.sourceHref ? (
                    <Link href={admitCell.sourceHref} prefetch={false} className="mono qf-folio__admit-source">
                      {admitCell.sourceLabel}
                    </Link>
                  ) : (
                    <span className="mono qf-folio__admit-source">{admitCell.sourceLabel}</span>
                  )}
                </div>
                <div className="qf-folio__admit-row">
                  <span className="serif nums qf-folio__admit-value">{admitCell.value}</span>
                  {admitCell.caption ? (
                    <span className="qf-folio__admit-caption">{admitCell.caption}</span>
                  ) : null}
                </div>
              </div>
            </div>
          ) : null}
          {reportYear || latestOriginalReport ? (
            <div className="qf-folio__reports">
              {reportYear && (
                <Link className="cd-btn" href={`/schools/${school_id}/${reportYear}`} prefetch={false}>
                  {almanac ? (
                    <span><span className="al-read-prefix">Read the{" "}</span>{reportYear.replace("-", "–")} Common Data Set →</span>
                  ) : `Explore the ${reportYear.replace("-", "–")} report →`}
                </Link>
              )}
              {latestOriginalReport && (!almanac || !reportYear) && <SchoolOriginalReportLink report={latestOriginalReport} />}
            </div>
          ) : null}
          {oldReport ? (
            <div className="qf-old-report-note">
              <p data-testid="old-report">{oldReport}</p>
            </div>
          ) : null}
          {schemaFallbackCopy ? <SchemaFallbackNote note={schemaFallbackCopy} /> : null}
          {combinedCampusCopy ? <SchemaFallbackNote note={combinedCampusCopy} /> : null}
          {almanac && <AlmanacToggle panel="actions" />}
          <div className="qf-folio__actions" id={almanac ? "al-actions" : undefined}>
            {/* Not for a system office or other administrative unit: no one applies there. */}
            {!administrativeUnit ? (
              <ShortlistPinControl schoolKey={school_id} schoolName={name} surface="school_hub" />
            ) : null}
            <ShareButton
              surface="school"
              shareYearSelection={pilot}
              title={`${name} Common Data Set archive`}
              text={`Source-linked admissions, enrollment, aid, and CDS documents from ${SITE_NAME}.`}
              path={`/schools/${school_id}`}
            />
            {groups.length > 0 && (
              <a href="#original-reports" className="qf-folio__archive">
                {docs.length} {docs.length === 1 ? "report" : "reports"}
                {earliestYear && latestYear && earliestYear !== latestYear && ` · ${earliestYear}–${latestYear}`}
              </a>
            )}
          </div>
        </div>
        {quad && <SchoolQuadFigure quad={quad} />}
        {almanac && <AlmanacToggle panel="sections" />}
      </header>

      <SectionJump links={sectionLinks} id={almanac ? "al-sections" : undefined} />
      <RetainedScorecardNote scorecard={scorecard} />
      {almanac ? (
        <>
          <Glance records={history} cells={bandCells} />
          {finances}
          {pilot ? <Almanac
            records={history}
            latestEdition={latest?.canonical_year ?? null}
            links={specialists}
            admissions={<div key="admissions">
              {latestExtractedDoc && latestExtract && <Populations doc={latestExtractedDoc} extract={latestExtract} history={history} />}
              <Testing rows={shownTrendRows} school={school_id} />
              {profile}
            </div>}
          /> : <>
            {specialists}
            {/* Populations stays with the chapters: it needs an approved C1 fall. */}
            <Testing rows={shownTrendRows} school={school_id} />
            {profile}
          </>}
          <section className="al-chapter" id="al-cost">
            <div className="al-cap">Cost and financial aid</div>
            <h2>What might my family pay?</h2>
            <p>
              The published price is the starting point. Net price subtracts grants and scholarships.
              Use the college’s own net price calculator for a personal estimate.
            </p>
            {scorecard && <NetPriceByIncome scorecard={scorecard} control={control} />}
          </section>
        </>
      ) : <>
        {overview}
        {finances}
        {specialists}
        {history.length > 0 && <Library records={history} />}
        {reports}
      </>}

      {shownTrendRows.length > 0 ? (
        <TrendCharts
          schoolName={name}
          rows={shownTrendRows}
          admissionsRows={hasAdmissions ? unchartedAdmissions(shownTrendRows, history) : shownTrendRows}
          admissionsAnchor={!hasAdmissions}
          control={control}
          acceptanceRateHref={acceptanceRateHref}
        />
      ) : null}

      {!almanac && profile}

      {meritProfile && (
        <MeritProfileCard
          profile={meritProfile}
          control={control}
          outOfState={outOfState}
          sourceHref={meritProfileSourceHref}
        />
      )}

      <ScholarshipProgramsCard
        programs={scholarships.programs}
        names={scholarships.names}
        unavailable={scholarships.unavailable}
        cdsYear={meritProfile && meritProfile.cdsMeritFieldCount > 0 ? meritProfile.cdsYear : null}
        schoolId={school_id}
      />

      <WhatChangedCard events={changeEvents} />
      {almanac && <>
        <details className="al-extra">
          <summary>More key figures and report notes</summary>
          {overview}
        </details>
        {reports}
      </>}

      <FederalBaselineTable facts={federalFacts} collapsible />

      {researcherIds.length > 0 ? (
        <aside className="qf-researcher-ids mono" aria-label="Researcher institutional identifiers">
          <span className="qf-researcher-ids__label">Federal identifiers:</span>
          {researcherIds.map((item) => (
            <span key={item.label} className="qf-researcher-ids__item">
              {item.label}: {item.value}
            </span>
          ))}
        </aside>
      ) : null}

      {scorecard || nonpayment ? (
        <OutcomesSection
          scorecard={scorecard}
          nonpayment={nonpayment}
          includeNetPrice={!almanac}
          omitBandKeys={bandCells.map((cell) => cell.key)}
          control={control}
          outOfState={outOfState}
        />
      ) : ipedsId ? (
        <p
          className="mono"
          style={{
            marginTop: 56,
            fontSize: 12,
            color: "var(--ink-3)",
            letterSpacing: "0.05em",
          }}
        >
          FEDERAL OUTCOMES DATA NOT AVAILABLE FOR THIS INSTITUTION.
        </p>
      ) : null}

      <p className="mt-8 text-sm">
        <CommunityLink surface="school" kind="data_issue" school={school_id}>
          Found a problem? Send feedback
        </CommunityLink>
      </p>
      {scorecard && (
        <div style={{ marginTop: 24 }}>
          <ScorecardVintageNote />
        </div>
      )}
    </div>
  );
}

// PRD 015 M5 — directory-only school page.
//
// Renders for in-scope institution_cds_coverage rows that have no
// cds_documents row yet (typically not_checked, no_public_cds_found,
// source_not_automatically_accessible, verified_absent). The page
// delivers on the search-promised result, gives federal Scorecard
// baseline data so the school still feels first-class, and invites a
// source submission when can_submit_source is true.
//
// M4 originally shipped this as a search-dead-end stub. M5 layers on
// the federal outcomes section + the Formspree-backed submission form.
async function DirectoryOnlySchoolPage({
  coverage,
  school_id,
}: {
  coverage: InstitutionCoverage;
  school_id: string;
}) {
  const [scorecard, federalFacts, nonpayment, scholarships] = await Promise.all([
    fetchScorecardByIpedsId(coverage.ipeds_id),
    fetchSchoolFederalFacts(school_id),
    fetchFsaNonpaymentBySchoolId(school_id),
    // Named programs do not depend on a Common Data Set being on file.
    fetchScholarshipsBySchoolId(school_id),
  ]);

  const { head, tail } = splitInstitutionalSuffix(coverage.school_name);
  const location = formatLocation(coverage);
  const lastChecked = coverage.last_checked_at
    ? new Date(coverage.last_checked_at).toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
      })
    : null;
  const hasFederal = Boolean(scorecard) || federalFacts.length > 0 || Boolean(nonpayment);
  const lead = directoryOnlyLead(hasFederal);
  // A branch whose main campus files a report that does not cover it.
  const campusLead = notIncludedLead(school_id, hasFederal);
  const control = schoolControl(federalFacts);
  const outOfState = outOfStateGap({
    control,
    school: coverage.school_name,
    federalFacts,
  });
  const federalBandCells = buildDirectoryFederalBandCells({
    control,
    federalFacts,
    scorecard,
    outOfState,
  });
  const federalAdmitCell = federalBandCells.find((cell) => cell.key === "admit_rate") ?? null;
  const characteristics = schoolCharacteristics({
    location,
    control,
    federalFacts,
    coverage,
    scorecard,
    administrativeUnit: false,
  });
  const researcherIds = researcherIdentifiers({
    ipedsId: coverage.ipeds_id,
    carnegieCode: scorecard?.carnegie_basic,
  });
  const quad = quadForSchool(school_id);
  const headerActions = (
    <div className={quad ? "cd-school-header__aside cd-school-header__actions" : "cd-school-header__aside"}>
      <ShareButton
        surface="school"
        title={`${coverage.school_name} profile`}
        text={`Source-linked federal admissions, enrollment, cost, and outcome records from ${SITE_NAME}.`}
        path={`/schools/${school_id}`}
      />
    </div>
  );

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "CollegeOrUniversity",
    name: coverage.school_name,
    url: `${SITE_ORIGIN}/schools/${school_id}`,
    description: coverage.coverage_summary,
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 qf-school-page-wrap">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c"),
        }}
      />

      <header className={quad ? "cd-school-header cd-school-header--with-quad" : "cd-school-header"}>
        <div>
        <div className="qf-folio__kicker mono">
          <Link href="/schools" style={{ textDecoration: "none" }}>
            SCHOOLS
          </Link>{" "}
          /{" "}
          <span>{coverage.school_name.toUpperCase()}</span>
          <span aria-hidden="true" className="qf-folio__sep">·</span>
          <span className="meta">Institution profile</span>
        </div>
        <h1
          className="serif"
          style={{
            fontWeight: 430,
            fontSize: "clamp(32px, 5vw, 54px)",
            lineHeight: 1.04,
            margin: 0,
            letterSpacing: "-0.025em",
          }}
        >
          {head}
          {tail && (
            <>
              {" "}
              <span style={{ fontStyle: "italic" }}>{tail}</span>
            </>
          )}
        </h1>
        {characteristics.length > 0 && (
          <p className="qf-folio__characteristics" data-testid="school-characteristics">
            {characteristics.join(" · ")}
          </p>
        )}
        {federalAdmitCell ? (
          <div className="qf-folio__glance" data-testid="masthead-quick-read">
            <div className="qf-folio__admit" data-testid="masthead-admit-rate">
              <div className="qf-folio__admit-top">
                <span className="mono qf-folio__admit-label">Acceptance rate</span>
                {federalAdmitCell.sourceHref ? (
                  <a href={federalAdmitCell.sourceHref} className="mono qf-folio__admit-source">
                    {federalAdmitCell.sourceLabel}
                  </a>
                ) : (
                  <span className="mono qf-folio__admit-source">{federalAdmitCell.sourceLabel}</span>
                )}
              </div>
              <div className="qf-folio__admit-row">
                <span className="serif nums qf-folio__admit-value">{federalAdmitCell.value}</span>
                {federalAdmitCell.caption ? (
                  <span className="qf-folio__admit-caption">{federalAdmitCell.caption}</span>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        {quad ? headerActions : null}
        </div>
        {quad ? <SchoolQuadFigure quad={quad} /> : headerActions}
      </header>

      {federalBandCells.length > 0 ? (
        <div style={{ marginTop: 8, marginBottom: 14 }}>
          <MetricBand
            cells={federalBandCells}
            ariaLabel={`${coverage.school_name} federal baseline figures`}
            eyebrow="Federal baseline figures · IPEDS & College Scorecard"
            testId="federal-snapshot-band"
          />
        </div>
      ) : null}

      <section
        className="cd-card"
        style={{ padding: "28px 32px", marginTop: 8 }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 12,
            flexWrap: "wrap",
            marginBottom: 16,
          }}
        >
          <CoverageBadge
            status={coverage.coverage_status}
            label={coverage.coverage_label}
          />
          {lastChecked && (
            <span
              className="mono"
              style={{ fontSize: 11, color: "var(--ink-3)", letterSpacing: "0.05em" }}
            >
              LAST CHECKED {lastChecked.toUpperCase()}
            </span>
          )}
        </div>
        <p
          style={{
            margin: 0,
            fontSize: 16,
            lineHeight: 1.55,
            color: "var(--ink)",
            maxWidth: 640,
          }}
        >
          {campusLead
            ? campusLead.map((part, i) =>
                part.type === "link" ? (
                  <Link key={i} href={part.href}>
                    {part.text}
                  </Link>
                ) : (
                  <span key={i}>{part.text}</span>
                ),
              )
            : lead}
        </p>
        {(() => {
          const website = toExternalWebsiteLink(coverage.website_url);
          if (!website) return null;
          return (
            <p
              className="mono"
              style={{ marginTop: 20, fontSize: 12, color: "var(--ink-3)" }}
            >
              School website:{" "}
              <a
                href={website.href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {website.label}
              </a>
            </p>
          );
        })()}
        {coverage.can_submit_source && (
          <SubmissionForm
            compact
            school_id={school_id}
            school_name={coverage.school_name}
            coverage_status={coverage.coverage_status}
          />
        )}
      </section>

      <ScholarshipProgramsCard
        programs={scholarships.programs}
        names={scholarships.names}
        unavailable={scholarships.unavailable}
        schoolId={school_id}
      />

      <FederalBaselineTable facts={federalFacts} compact />

      {researcherIds.length > 0 ? (
        <aside className="qf-researcher-ids mono" aria-label="Researcher institutional identifiers">
          <span className="qf-researcher-ids__label">Federal identifiers:</span>
          {researcherIds.map((item) => (
            <span key={item.label} className="qf-researcher-ids__item">
              {item.label}: {item.value}
            </span>
          ))}
        </aside>
      ) : null}

      {scorecard || nonpayment ? (
        <div style={{ marginTop: 56 }}>
          <OutcomesSection
            scorecard={scorecard}
            nonpayment={nonpayment}
            control={schoolControl(federalFacts)}
            outOfState={outOfStateGap({ control: schoolControl(federalFacts), school: coverage.school_name, federalFacts })}
          />
        </div>
      ) : (
        <p
          className="mono"
          style={{
            marginTop: 56,
            fontSize: 12,
            color: "var(--ink-3)",
            letterSpacing: "0.05em",
          }}
        >
          FEDERAL OUTCOMES DATA NOT AVAILABLE FOR THIS INSTITUTION.
        </p>
      )}

      {scorecard && (
        <div style={{ marginTop: 24 }}>
          <ScorecardVintageNote />
        </div>
      )}

      <p
        style={{
          marginTop: 40,
          fontSize: 14,
          color: "var(--ink-3)",
          maxWidth: 640,
        }}
      >
        We look for a public report from every U.S. college that takes
        federal student aid. Federal data above comes from NCES/IPEDS and
        College Scorecard when we have it.{" "}
        <Link href="/about">Read the method</Link>.
      </p>
      <p className="mt-8 text-sm">
        <CommunityLink surface="school" kind="data_issue" school={school_id}>
          Found a problem? Send feedback
        </CommunityLink>
      </p>
    </div>
  );
}
