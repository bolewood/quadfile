import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { fetchCanonicalSchoolId, fetchSchoolBrandColors, fetchSchoolFederalFacts } from "@/lib/queries";
import { ipedsAdmissions } from "@/lib/c1-hub-gate";
import { ShortlistPinControl } from "@/components/ShortlistPinControl";
import { fetchAcceptanceHistory } from "@/lib/acceptance-history-data";
import { SOURCE_CORRECTED_NOTE, SOURCE_HELD_NOTE } from "@/lib/source-checks";
import {
  acceptancePageDecision,
  acceptanceRatePath,
  acceptanceRobots,
  headerAccentReadable,
  isAcceptancePilotSchool,
} from "@/lib/acceptance-pilot";
import { EARLY_INDEX_PATH, earlyRoundLinkText, earlyRoundPath } from "@/lib/early-rounds";
import { gpaPageDecision, gpaPath } from "@/lib/gpa-pilot";
import {
  KICKER,
  acceptanceDescription,
  acceptanceTitle,
  degradedNote,
  leadSentences,
  possessive,
  relatedLinks,
  sectionHeading,
  sourceNote,
} from "@/lib/acceptance-rate-copy";
import { deriveInks } from "@/lib/derive-inks";
import { SchoolGlyph } from "@/components/SchoolGlyph";
import { AcceptanceRateTable, acceptanceTableRows } from "@/components/AcceptanceRateTable";
import { AcceptanceRateChart } from "@/components/AcceptanceRateChart";
import { SITE_ORIGIN } from "@/lib/site";

export const dynamic = "force-static";
export const revalidate = 604800;

type Params = { school_id: string };

const SITE = SITE_ORIGIN;

async function loadServedPage(schoolId: string) {
  if (!isAcceptancePilotSchool(schoolId)) return null;
  const { schoolName, documents, history, gpa } = await fetchAcceptanceHistory(schoolId);
  const decision = acceptancePageDecision(schoolId, history);
  if (decision.kind === "not-found" || !schoolName) return null;
  return { schoolName, documents, history, gpa, decision };
}

export async function generateMetadata({
  params,
}: {
  params: Promise<Params>;
}): Promise<Metadata> {
  const { school_id } = await params;
  const schoolId = (await fetchCanonicalSchoolId(school_id)) ?? school_id;
  const page = await loadServedPage(schoolId);
  if (!page) return { title: "Page not found", robots: { index: false, follow: true } };

  const path = acceptanceRatePath(schoolId);
  const title = acceptanceTitle(page.schoolName, page.history);
  const description = acceptanceDescription(page.schoolName, page.history);
  return {
    title,
    description,
    alternates: { canonical: path },
    robots: acceptanceRobots(),
    openGraph: { url: path, title, description },
  };
}

export default async function AcceptanceRatePage({ params }: { params: Promise<Params> }) {
  const { school_id } = await params;
  const canonicalSchoolId = await fetchCanonicalSchoolId(school_id);
  if (canonicalSchoolId && canonicalSchoolId !== school_id) {
    permanentRedirect(acceptanceRatePath(canonicalSchoolId));
  }
  const [page, brandColors, federalFacts] = await Promise.all([
    loadServedPage(school_id),
    isAcceptancePilotSchool(school_id) ? fetchSchoolBrandColors(school_id) : null,
    // Every served page checks the administrative-unit guard for the pin control.
    fetchSchoolFederalFacts(school_id),
  ]);
  if (!page) notFound();

  const { schoolName, history, gpa, documents, decision } = page;
  const ipedsId = documents.find((doc) => doc.ipeds_id)?.ipeds_id ?? null;
  const pinnable = !ipedsAdmissions(federalFacts ?? [], ipedsId).administrativeUnit;
  const rows = acceptanceTableRows(history, documents);
  const reportYears = new Set(
    documents.filter((doc) => doc.sub_institutional == null).map((doc) => doc.canonical_year ?? ""),
  );
  const lead = leadSentences(schoolName, history, reportYears).join(" ");
  const latest = history.years[0];
  const hubPath = `/schools/${school_id}`;
  const pageUrl = `${SITE}${acceptanceRatePath(school_id)}`;
  const related = relatedLinks(schoolName, latest?.year ?? null);
  const accentReadable = headerAccentReadable(deriveInks(brandColors));

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Schools", item: `${SITE}/schools` },
      { "@type": "ListItem", position: 2, name: schoolName, item: `${SITE}${hubPath}` },
      { "@type": "ListItem", position: 3, name: "Acceptance rate", item: pageUrl },
    ],
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <header className="cd-school-header" data-accent={accentReadable ? "ink-b" : "paper"}>
        <div>
          <nav
            aria-label="Breadcrumb"
            className="mono"
            style={{ fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase", marginBottom: 12 }}
          >
            <Link href="/schools">Schools</Link>
            {" / "}
            <span className="school-crumb-with-glyph">
              <SchoolGlyph size="lg" brandColors={brandColors} />
              <Link href={hubPath}>{schoolName}</Link>
            </span>
            {" / "}
            <span aria-current="page">Acceptance rate</span>
          </nav>
          <div className="meta" style={{ marginBottom: 12 }}>
            {KICKER}
          </div>
          <h1
            className="serif acc-title"
            style={{
              fontWeight: 400,
              fontSize: "clamp(36px, 5.5vw, 54px)",
              margin: 0,
              letterSpacing: "-0.02em",
              lineHeight: 1.02,
            }}
          >
            <span className="acc-title__name">{schoolName}</span>{" "}
            <span style={{ fontStyle: "italic" }}>acceptance rate</span>
          </h1>
          <div className="cd-archive-lead acc-lead">
            {lead ? <p>{lead}</p> : null}
            {decision.kind === "serve-degraded" ? <p>{degradedNote()}</p> : null}
          </div>
          {pinnable ? (
            <ShortlistPinControl schoolKey={school_id} schoolName={schoolName} surface="acceptance_rate" layout="row" />
          ) : null}
        </div>
      </header>

      <section aria-labelledby="acceptance-by-year" className="acc-section">
        <h2 id="acceptance-by-year" className="serif acc-section__title">
          {sectionHeading(schoolName, history)}
        </h2>
        <AcceptanceRateChart schoolName={schoolName} rows={rows} />
        <AcceptanceRateTable schoolId={school_id} schoolName={schoolName} rows={rows} history={history} />
        <p className="acc-note">{sourceNote(schoolName, history)}</p>
        {[...history.years.map((row) => [row.year, row.sourceNote]), ...history.excluded.map((row) => [row.year, row.reason])]
          .filter(([, note]) => note === SOURCE_CORRECTED_NOTE || note === SOURCE_HELD_NOTE)
          .map(([year, note]) => (
            <p key={year} className="acc-note">{year}: {note}</p>
          ))}
      </section>

      <nav aria-label={`More on ${schoolName}`} className="acc-related">
        <Link href={hubPath}>{related.hub}</Link>
        {earlyRoundLinkText(school_id) ? (
          <Link href={earlyRoundPath(school_id)}>{possessive(schoolName)} {earlyRoundLinkText(school_id)}</Link>
        ) : null}
        {earlyRoundLinkText(school_id) ? <Link href={EARLY_INDEX_PATH}>Quadfile Early Index</Link> : null}
        {gpaPageDecision(school_id, gpa).kind !== "not-found" ? (
          <Link href={gpaPath(school_id)}>{possessive(schoolName)} enrolled first-year GPA</Link>
        ) : null}
        {latest && related.latest ? (
          <Link href={`/schools/${school_id}/${latest.year}`}>{related.latest}</Link>
        ) : null}
      </nav>
    </div>
  );
}
