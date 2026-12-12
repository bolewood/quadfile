import Link from "next/link";
import { fetchManifest, fetchSiteStats } from "@/lib/queries";
import { formatShortDate } from "@/lib/format";
import { archiveScaleFromStats } from "@/lib/site-scale";
import type { ManifestRow } from "@/lib/types";
import { SchoolSearch } from "@/components/SchoolSearch";
import { loadEarlyIndex, loadEarlyIndexTrend } from "@/lib/early-index-data";
import { trendFacts, trendHeadline } from "@/lib/early-index-trend";
import { creditedAuthor, pickDailyQuad } from "@/lib/featured-quads";
import { SITE_NAME, SITE_ORIGIN } from "@/lib/site";
import "./home.css";

export const revalidate = 3600; // ISR: revalidate every hour

const HOME_DESCRIPTION =
  "Admissions, test scores, financial aid, and graduate outcomes for U.S. colleges, from published school reports and federal records, with original files linked.";

const homeJsonLd = {
  "@context": "https://schema.org",
  "@type": "WebSite",
  name: SITE_NAME,
  url: SITE_ORIGIN,
  description: HOME_DESCRIPTION,
};

// Verified canonical slugs across diverse school types for one-click exploration.
const STARTER_SCHOOLS: ReadonlyArray<{ slug: string; label: string }> = [
  { slug: "umich", label: "Michigan" },
  { slug: "purdue", label: "Purdue" },
  { slug: "unc", label: "UNC" },
  { slug: "howard-university", label: "Howard" },
  { slug: "bowdoin", label: "Bowdoin" },
];

type RecentSchool = {
  school: string;
  href: string;
};

function recentlyAddedSchools(rows: ManifestRow[], limit = 3): RecentSchool[] {
  const sorted = rows
    .filter((r) => r.discovered_at && r.school_name && r.school_id)
    .slice()
    .sort((a, b) => (b.discovered_at ?? "").localeCompare(a.discovered_at ?? ""));
  const seen = new Set<string>();
  const out: RecentSchool[] = [];
  for (const r of sorted) {
    if (out.length >= limit) break;
    const sid = r.school_id!;
    if (seen.has(sid)) continue;
    seen.add(sid);
    out.push({
      school: r.school_name ?? sid,
      href: r.canonical_year ? `/schools/${sid}/${r.canonical_year}` : `/schools/${sid}`,
    });
  }
  return out;
}

function formatWholePct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatMultiple(value: number): string {
  return `${value.toFixed(1)} times`;
}

function renderNoBreakFirstYear(text: string) {
  const parts = text.split("first-year");
  if (parts.length === 1) return text;
  return parts.map((part, i) => (
    <span key={i}>
      {i > 0 ? <span style={{ whiteSpace: "nowrap" }}>first-year</span> : null}
      {part}
    </span>
  ));
}

export default async function HomePage() {
  const [manifest, stats, earlyTrend] = await Promise.all([
    fetchManifest(),
    fetchSiteStats(),
    loadEarlyIndex()
      .then((indexData) => loadEarlyIndexTrend(indexData))
      .catch(() => null),
  ]);

  const recentSchools = recentlyAddedSchools(manifest, 3);
  const earlyFacts = earlyTrend ? trendFacts(earlyTrend) : null;
  const quad = pickDailyQuad();
  const quadAuthor = creditedAuthor(quad);

  const scale = archiveScaleFromStats(stats);
  const coverageSentence =
    stats.scorecard_institution_count != null
      ? `The archive currently holds more than ${scale.documents} original Common Data Set files from ${scale.schoolsPlus} colleges, alongside federal records for over ${scale.federal} U.S. institutions with available cost, debt, and earnings figures.`
      : `The archive currently holds more than ${scale.documents} original Common Data Set files from ${scale.schoolsPlus} colleges.`;

  return (
    <div className="qf-home">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(homeJsonLd).replace(/</g, "\\u003c"),
        }}
      />

      {/* Band 1: Search-first front door + Quad of the Day */}
      <section className="qf-hero" aria-labelledby="home-heading">
        <div className="qf-hero__main">
          <h1 id="home-heading" className="serif">
            Real college data, straight from the schools.
          </h1>
          <p className="qf-hero__lead">
            Look up admission rates, test scores, financial aid, and graduate
            outcomes from colleges' annual reports and federal records. Free to
            use, with no account required, and every archived school report
            links back to the original file.
          </p>

          <div className="qf-hero__search">
            <SchoolSearch align="left" />
          </div>

          <p className="qf-hero__examples">
            Try:{" "}
            {STARTER_SCHOOLS.map((s, idx) => (
              <span key={s.slug}>
                {idx > 0 ? " · " : null}
                <Link href={`/schools/${s.slug}`}>{s.label}</Link>
              </span>
            ))}
          </p>

          <p className="qf-hero__routes">
            <Link href="/browse">Browse schools</Link>
            {" · "}
            <Link href="/match">Open Match</Link>
            {" · "}
            <Link href="/schools">All schools A–Z</Link>
          </p>
        </div>

        <figure className="qf-quad">
          <Link href={`/schools/${quad.schoolSlug}`} className="qf-quad__frame">
            <picture>
              <source srcSet={quad.webpSrc} type="image/webp" />
              <img
                src={quad.jpgSrc}
                alt={quad.alt}
                width={quad.width}
                height={quad.height}
                fetchPriority="high"
                decoding="async"
              />
            </picture>
          </Link>
          <figcaption>
            <span className="qf-quad__place">
              <Link href={`/schools/${quad.schoolSlug}`}>
                {quad.placeName}, {quad.schoolName}
              </Link>
            </span>
            <span className="qf-quad__credit">
              {quadAuthor ? `Quad of the day · Photo: ${quadAuthor} (` : "Quad of the day ("}
              <a
                href={quad.commonsUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                Wikimedia Commons
              </a>
              ,{" "}
              <span style={{ whiteSpace: "nowrap" }}>
                {quad.licenseUrl ? (
                  <a href={quad.licenseUrl} target="_blank" rel="noopener noreferrer">
                    {quad.license}
                  </a>
                ) : (
                  quad.license
                )}
                )
              </span>
            </span>
          </figcaption>
        </figure>
      </section>

      {/* Band 2: Three clear ways to start */}
      <section className="qf-ways" aria-labelledby="home-ways-heading">
        <h2 id="home-ways-heading" className="qf-section-heading">
          Three ways to start
        </h2>
        <div className="qf-ways__grid">
          <article className="qf-way">
            <h3 className="qf-way__title">Build a shortlist</h3>
            <p className="qf-way__body">
              Filter about 1,600 four-year colleges by major, net price for your
              family's income, and campus size, then save a shortlist in this
              browser to compare side by side.
            </p>
            <Link href="/browse" className="qf-way__link">
              Browse schools
            </Link>
          </article>

          <article className="qf-way">
            <h3 className="qf-way__title">See how your scores compare</h3>
            <p className="qf-way__body">
              Compare your SAT or ACT score with the ranges colleges report for
              enrolled first-year students (GPA is optional). Your scores stay
              only in this browser.
            </p>
            <Link href="/match" className="qf-way__link">
              Open Match
            </Link>
          </article>

          <article className="qf-way">
            <h3 className="qf-way__title">Read a college's reports</h3>
            <p className="qf-way__body">
              View multi-year admissions, cost, and financial aid figures
              alongside federal outcomes, and open the original PDF or
              spreadsheet where available.
            </p>
            <Link href="/schools" className="qf-way__link">
              All schools A–Z
            </Link>
          </article>
        </div>
      </section>

      {/* Band 3: From the Early Index — live computed, zero KPI duplication */}
      {earlyFacts ? (
        <section className="qf-feature" aria-labelledby="home-feature-heading">
          <p className="qf-feature__eyebrow">From the Early Index</p>
          <h2 id="home-feature-heading" className="qf-feature__title">
            {renderNoBreakFirstYear(trendHeadline(earlyFacts))}
          </h2>
          <p className="qf-feature__body">
            Across {earlyFacts.n} colleges with comparable reports in both
            years, the typical school filled an estimated{" "}
            {formatWholePct(earlyFacts.medianShare[0])} of its first-year class
            through early decision in 2019–20 and{" "}
            {formatWholePct(earlyFacts.medianShare[1])} in 2025–26. Early
            applicants were admitted at{" "}
            {formatMultiple(earlyFacts.medianMultiple[0])} the rate of other
            applicants in 2019–20 and{" "}
            {formatMultiple(earlyFacts.medianMultiple[1])} in 2025–26.
          </p>
          <Link href="/early-index" className="qf-feature__cta">
            Read the {SITE_NAME} Early Index <span aria-hidden="true">→</span>
          </Link>
        </section>
      ) : null}

      {/* Band 4: Named first-person founder note + live archive coverage */}
      <section className="qf-story" aria-labelledby="home-story-heading">
        <div className="qf-story__header-mobile">
          <figure className="qf-story__portrait">
            <picture>
              <source srcSet="/about/anthony-showalter.webp" type="image/webp" />
              <img
                src="/about/anthony-showalter.jpg"
                alt="Anthony Showalter, founder of Quadfile."
                width={96}
                height={96}
                loading="lazy"
                decoding="async"
              />
            </picture>
          </figure>
          <h2 id="home-story-heading" className="qf-story__heading">
            Built by Anthony Showalter
          </h2>
        </div>

        <div className="qf-story__content">
          <p className="qf-story__body">
            A dentist friend was building a college spreadsheet for his
            eleventh-grade son, copying admissions and aid numbers out of PDFs
            one school at a time. The numbers were public, just scattered and
            hard to find, so I put them in one place. {SITE_NAME} is open source
            and paid for by my company, Bolewood Group in Tulsa, Oklahoma. There
            are no paywalls and no accounts, and we never sell your information
            to colleges or lenders.
          </p>
          <p className="qf-story__coverage">{coverageSentence}</p>
          <p className="qf-story__links">
            <Link href="/about">Read the full story</Link>
            {" · "}
            <Link href="/methodology">How we check the data</Link>
            {" · "}
            <Link href="/privacy">Privacy</Link>
            {" · "}
            <Link href="/api">Public API</Link>
          </p>
        </div>
      </section>

      {/* Band 5: Quiet inline freshness line */}
      {recentSchools.length > 0 ? (
        <p className="qf-freshness">
          Recently added:{" "}
          {recentSchools.map((r, i) => (
            <span key={`${r.school}-${i}`}>
              {i > 0
                ? i === recentSchools.length - 1
                  ? ", and "
                  : ", "
                : null}
              <Link href={r.href} className="cd-drain-row">
                {r.school}
              </Link>
            </span>
          ))}
          . Data updated {formatShortDate(stats.browser_updated_at)}
          {" · "}
          <Link href="/coverage">Archive status</Link>
        </p>
      ) : null}
    </div>
  );
}
