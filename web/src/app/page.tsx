import type { Metadata } from "next";
import Link from "next/link";
import { fetchManifest, fetchSiteStats } from "@/lib/queries";
import { formatShortDate } from "@/lib/format";
import { archiveScaleFromStats, inventoryDate } from "@/lib/site-scale";
import type { ManifestRow } from "@/lib/types";
import { SchoolSearch } from "@/components/SchoolSearch";
import { loadEarlyIndex, loadEarlyIndexTrend } from "@/lib/early-index-data";
import { trendFacts } from "@/lib/early-index-trend";
import { creditedAuthor, pickDailyQuad } from "@/lib/featured-quads";
import { buildHomeJsonLd } from "@/lib/json-ld";
import { SITE_NAME } from "@/lib/site";
import "./home.css";

export const revalidate = 3600; // ISR: revalidate every hour

const HOME_TITLE = `${SITE_NAME} — College Admissions, Costs & Common Data Sets`;
const HOME_DESCRIPTION =
  "Admissions, test scores, financial aid, and graduate outcomes for U.S. colleges, from published school reports and federal records, with original files linked.";

export const metadata: Metadata = {
  title: {
    absolute: HOME_TITLE,
  },
  description: HOME_DESCRIPTION,
  alternates: {
    canonical: "/",
  },
  openGraph: {
    title: HOME_TITLE,
    description: HOME_DESCRIPTION,
    url: "/",
    siteName: SITE_NAME,
    type: "website",
  },
};

const homeJsonLd = buildHomeJsonLd(HOME_DESCRIPTION);

// Verified canonical slugs across diverse school types for one-click exploration.
const STARTER_SCHOOLS: ReadonlyArray<{ slug: string; label: string; extraOnNarrow?: boolean }> = [
  { slug: "umich", label: "Michigan" },
  { slug: "purdue", label: "Purdue" },
  { slug: "unc", label: "UNC" },
  { slug: "howard-university", label: "Howard", extraOnNarrow: true },
  { slug: "bowdoin", label: "Bowdoin", extraOnNarrow: true },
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

function StartCardArt({ kind }: { kind: "browse" | "match" | "scholarships" | "schools" }) {
  const paths: Record<typeof kind, string> = {
    browse:
      "M8 47L5 18Q12 15 24 10L45 17L66 7L73 41L51 51L28 43Z M24 10L28 43 M45 17L51 51 M11 25Q19 18 22 28T39 30T54 35L60 27 M51 24Q42 10 56 9Q70 9 58 28L56 31Z M53 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0 M12 41L22 36M12 44L18 41M32 19L40 22M33 22L41 25",
    match:
      "M7 45L5 12L49 8L52 45L9 49Z M10 14L45 11M10 20L46 16M13 41L12 34L18 33L19 40Z M24 39L23 28L29 27L30 39Z M35 38L34 22L41 21L42 37Z M34 47L43 36L65 6Q68 4 73 11L48 42Z M43 36L48 42M40 41L43 44M46 37L68 10M62 11L69 16 M52 50Q61 45 73 47",
    scholarships:
      "M3 23L39 7L76 21L40 38Z M4 26L40 41L75 24M18 33L18 43Q41 56 61 42L61 32 M39 22L10 33L10 41M8 41L6 51L14 50L12 41Z M36 21q3-4 7 0q-4 4-7 0 M23 38L23 44 M27 40L27 46 M31 41L31 46",
    schools:
      "M5 11L37 15L34 51L2 47Z M14 19L31 21M12 25L29 27M11 31L26 33M10 39L19 40M45 13L74 7L78 44L47 49Z M51 19L68 15M52 25L69 21M53 31L66 28M54 40L61 38 M24 7L31 8L29 16L22 15ZM49 9L56 6L58 14L51 16Z",
  };
  return (
    <svg
      className="qf-way__art"
      width="68"
      height="45"
      viewBox="0 0 80 56"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[kind]} />
    </svg>
  );
}

const START_PATHS: ReadonlyArray<{
  href: string;
  kind: "browse" | "match" | "scholarships" | "schools";
  title: string;
  body: string;
}> = [
  {
    href: "/browse",
    kind: "browse",
    title: "Browse schools",
    body: "Filter about 1,600 four-year colleges by major, net price, and size, then compare a shortlist side by side.",
  },
  {
    href: "/match",
    kind: "match",
    title: "Check my scores",
    body: "Compare your SAT or ACT against ranges colleges report for enrolled first-year students. Stays in this browser.",
  },
  {
    href: "/scholarships",
    kind: "scholarships",
    title: "Find scholarships",
    body: "Search named merit scholarships, award amounts, and deadlines, each linked to the college’s own page.",
  },
  {
    href: "/schools",
    kind: "schools",
    title: "Read college reports",
    body: "Inspect multi-year admissions, cost, and aid with federal data, plus the original PDF or spreadsheet where available.",
  },
];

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
  const coverageSentence = `By ${inventoryDate}, we’d collected ${scale.documentsPlus} original reports from ${scale.schoolsPlus} colleges.`;

  return (
    <div className="qf-home">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(homeJsonLd).replace(/</g, "\\u003c"),
        }}
      />

      {/* Band 1: Welcoming reference front door + Quad of the Day */}
      <section className="qf-hero" aria-labelledby="home-heading">
        <div className="qf-hero__main">
          <p className="qf-home-eyebrow">The reference desk</p>
          <h1 id="home-heading" className="serif">
            Let’s look <em>it up.</em>
          </h1>
          <p className="qf-hero__lead">
            Explore admissions, scholarships and what college costs, straight from
            the reports colleges publish and the federal data behind them.
          </p>

          <div className="qf-hero__search">
            <SchoolSearch align="left" variant="library" />
          </div>

          <p className="qf-hero__examples">
            Try:{" "}
            {STARTER_SCHOOLS.map((s, idx) => (
              <span
                key={s.slug}
                className={s.extraOnNarrow ? "qf-hero__example-extra" : undefined}
              >
                {idx > 0 ? " · " : null}
                <Link href={`/schools/${s.slug}`} prefetch={false}>{s.label}</Link>
              </span>
            ))}
            {" · "}
            <Link href="/schools">All schools A–Z</Link>
          </p>

          <div className="qf-hero__scale">
            <p>
              We may have gotten a little carried away. We’ve collected{" "}
              <span className="nums">{scale.documentsPlus}</span> original
              college reports from <span className="nums">{scale.schoolsPlus}</span>{" "}
              schools.{" "}
              <Link href="/about#first-finds" prefetch={false}>
                Take a peek at Florida’s 1997–98 report.
              </Link>
            </p>
            {scale.federalPlus ? (
              <p>
                We also have federal data for{" "}
                <span className="nums">{scale.federalPlus}</span> institutions.
              </p>
            ) : null}
          </div>

          <p className="qf-hero__trust">
            <svg
              width="16"
              height="18"
              viewBox="0 0 16 18"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.4"
              aria-hidden="true"
            >
              <path d="M8 1L15 4Q15 13 8 17Q1 13 1 4Z M4.5 8l2.5 3 5-5" />
            </svg>
            <span>Free to use. No account required. No paid placement.</span>
          </p>
        </div>

        <figure className="qf-quad">
          <Link href={`/schools/${quad.schoolSlug}`} prefetch={false} className="qf-quad__frame">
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
            <span className="qf-quad__tag">Quad of the day</span>
          </Link>
          <figcaption>
            <span className="qf-quad__place">
              <Link href={`/schools/${quad.schoolSlug}`} prefetch={false}>
                {quad.placeName}, {quad.schoolName}
              </Link>
            </span>
            <span className="qf-quad__credit">
              {quadAuthor ? `Photo: ${quadAuthor} (` : "("}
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

      {/* Band 2: Four clear ways to start */}
      <section className="qf-ways" aria-labelledby="home-ways-heading">
        <h2 id="home-ways-heading" className="qf-section-heading">
          What brings you in today?
        </h2>
        <div className="qf-ways__grid">
          {START_PATHS.map((item) => (
            <Link key={item.href} href={item.href} prefetch={false} className="qf-way">
              <div className="qf-way__top">
                <StartCardArt kind={item.kind} />
                <span className="qf-way__arrow" aria-hidden="true">→</span>
              </div>
              <h3 className="qf-way__title">{item.title}</h3>
              <p className="qf-way__body">{item.body}</p>
            </Link>
          ))}
        </div>
      </section>

      {/* Band 3: From the reference desk — Early Index research question + live table */}
      {earlyFacts ? (
        <section className="qf-feature" aria-labelledby="home-feature-heading">
          <div className="qf-feature__main">
            <p className="qf-feature__eyebrow">
              <svg
                width="34"
                height="16"
                viewBox="0 0 46 22"
                fill="none"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.7" />
                <circle cx="34" cy="12" r="7.5" stroke="currentColor" strokeWidth="1.7" />
                <path d="M19.5 11.5C21 9.5 25 9.5 26.5 11.5" stroke="currentColor" strokeWidth="1.7" />
                <path d="M4.5 11L1 5M41.5 11L45 5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <span>From the reference desk · Early Index</span>
            </p>
            <h2 id="home-feature-heading" className="qf-feature__title">
              How much of the entering class is filled through early decision?
            </h2>
            <p className="qf-feature__body">
              {earlyFacts.shareUp * 2 > earlyFacts.n
                ? `Across ${earlyFacts.n} colleges with comparable reports in both years, ${earlyFacts.shareUp} filled a larger share of their entering class through Early Decision in 2025–26 than in 2019–20. Early applicants are a different group of students—often including recruited athletes and other institutional priorities—so a higher early admission rate does not mean applying early improves an individual student’s chances.`
                : `Across ${earlyFacts.n} colleges with comparable reports in both years, the typical school filled an estimated ${formatWholePct(earlyFacts.medianShare[0])} of its entering class through Early Decision in 2019–20 and ${formatWholePct(earlyFacts.medianShare[1])} in 2025–26. Early applicants are a different group of students—often including recruited athletes and other institutional priorities—so a higher early admission rate does not mean applying early improves an individual student’s chances.`}
            </p>
            <Link href="/early-index" prefetch={false} className="qf-feature__cta">
              Explore the {SITE_NAME} Early Index <span aria-hidden="true">→</span>
            </Link>
          </div>

          <div className="qf-feature__ledger">
            <table className="qf-feature__table nums">
              <thead>
                <tr>
                  <th scope="col">Median across {earlyFacts.n} colleges</th>
                  <th scope="col">2019–20</th>
                  <th scope="col">2025–26</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Estimated Early Decision share of entering class</th>
                  <td>{formatWholePct(earlyFacts.medianShare[0])}</td>
                  <td>{formatWholePct(earlyFacts.medianShare[1])}</td>
                </tr>
              </tbody>
            </table>
            <p className="qf-feature__fine">
              Source: Estimated medians across {earlyFacts.n} comparable Common Data Set reports.{" "}
              <Link href="/early-index" prefetch={false}>Compare all colleges (including admit-rate ratios)</Link>
            </p>
          </div>
        </section>
      ) : null}

      {/* Band 4: Founder story, ownership transparency & calm research destinations */}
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
          <div>
            <p className="qf-story__eyebrow">About {SITE_NAME}</p>
            <h2 id="home-story-heading" className="qf-story__heading">
              It started with a spreadsheet.
            </h2>
          </div>
        </div>

        <div className="qf-story__content">
          <p className="qf-story__body">
            A dentist friend was building a college spreadsheet for his
            eleventh-grade son, copying admissions and aid numbers out of PDFs
            one school at a time. Those numbers were public, just scattered and
            hard to find, so I put them in one place. {SITE_NAME} is free to
            use, open source, and paid for by my company, Bolewood Group in
            Tulsa, Oklahoma. There are no paywalls and no accounts, and we
            never sell your information to colleges or lenders.
          </p>
          <p className="qf-story__byline">Anthony Showalter, founder</p>
          <p className="qf-story__coverage">{coverageSentence}</p>
          <p className="qf-story__links">
            <Link href="/about">Read the full story</Link>
            {" · "}
            <Link href="/methodology">How we check the data</Link>
            {" · "}
            <Link href="/recipes">Research examples</Link>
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
              <Link href={r.href} prefetch={false} className="cd-drain-row">
                {r.school}
              </Link>
            </span>
          ))}
          {stats?.browser_updated_at
            ? `. Browse index updated ${formatShortDate(stats.browser_updated_at)}`
            : "."}
          {" · "}
          <Link href="/coverage">Archive status</Link>
        </p>
      ) : null}
    </div>
  );
}
