import { OfRecordIrCallout } from "@/components/OfRecordIrCallout";
import { REPO_URL } from "@/lib/repo";
import type { Metadata } from "next";
import Link from "next/link";
import { SOURCE_OWNERSHIP_SENTENCE } from "@/lib/data-license";
import { fetchSiteStats } from "@/lib/queries";
import { ARCHIVE_INVENTORY, archiveScaleFromStats, inventoryDate } from "@/lib/site-scale";
import { isUsageLaunched } from "@/lib/usage";
import { SITE_NAME } from "@/lib/site";
import { buildAboutJsonLd } from "@/lib/json-ld";

export const revalidate = 3600;

type PressOrPartnerEntry = {
  title: string;
  source: string;
  href: string;
  date?: string;
  kind: "press" | "partnership";
};

// Add published stories, podcast appearances, and institutional or counselor
// partnerships here as they go live. When empty, the section is omitted cleanly
// instead of rendering a placeholder heading.
const PRESS_AND_PARTNERS: PressOrPartnerEntry[] = [];

export const metadata: Metadata = {
  title: {
    absolute: "About Quadfile: Free, Open-Source Common Data Set Archive",
  },
  description:
    "About Quadfile: a free, open-source archive of college Common Data Set reports alongside federal IPEDS and College Scorecard data, with original source links and no account.",
  alternates: { canonical: "/about" },
  openGraph: {
    title: "About Quadfile: Free, Open-Source Common Data Set Archive",
    description:
      "About Quadfile: a free, open-source archive of college Common Data Set reports alongside federal IPEDS and College Scorecard data, with original source links and no account.",
    url: "/about",
  },
};

const aboutJsonLd = buildAboutJsonLd();

export default async function AboutPage() {
  const stats = await fetchSiteStats().catch(() => null);
  const scale = archiveScaleFromStats(stats);

  return (
    <div className="mx-auto max-w-2xl px-4 py-12" style={{ color: "var(--ink-2)" }}>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(aboutJsonLd).replace(/</g, "\\u003c"),
        }}
      />

      <h1
        className="serif"
        style={{
          fontWeight: 400,
          fontSize: "clamp(40px, 6vw, 56px)",
          lineHeight: 1.05,
          letterSpacing: "-0.02em",
          color: "var(--ink)",
          margin: 0,
        }}
      >
        The <span style={{ fontStyle: "italic", color: "var(--forest-ink)" }}>Uncommon</span> Data Set
      </h1>

      <p
        className="serif"
        style={{
          fontStyle: "italic",
          fontSize: 18,
          lineHeight: 1.55,
          color: "var(--ink-2)",
          margin: "20px 0 0",
          maxWidth: "40rem",
        }}
      >
        Free college admissions, cost, aid, and outcomes data from published
        school reports and federal records, with source links and no account
        required.
      </p>

      <p className="cd-about-byline">
        By{" "}
        <a href="#founder">Anthony Showalter</a>
        , founder of {SITE_NAME}. {SITE_NAME} is supported by{" "}
        <a href="https://bolewood.com" target="_blank" rel="noopener noreferrer">
          Bolewood Group
        </a>
        , which I run in Tulsa, Oklahoma.
      </p>

      <div className="cd-source-story">
        <h2>How {SITE_NAME} started</h2>
        <p>
          It started with a conversation with a dentist friend. He was
          building a college spreadsheet for his eleventh-grade son and was
          delighted to have found the Common Data Set reports tucked away on
          college websites, full of numbers on admissions, financial aid, class
          sizes, and test scores. He was copying them into his spreadsheet, one
          school at a time.
        </p>
        <p>
          Watching him do that, I wondered how those numbers could be easier
          for other families to find. Most sites I looked at either sat behind a
          subscription or asked families to create an account first. I kept
          wondering: where is the Wikipedia of college data?
        </p>
        <p>
          That is why I built {SITE_NAME}. It brings colleges' published reports
          together with federal data on costs, debt, and earnings so you can
          open the original school files and check the federal sources yourself,
          for free and with no login.
        </p>

        <p id="first-finds">
          Our goal is to build the world’s most comprehensive open library of
          college Common Data Sets.
        </p>
        <p>
          One of our favorite finds is on page 2 of the{" "}
          <a href="https://data-apps.ir.aa.ufl.edu/public/cds/cds1997-98.pdf#page=2">
            University of Florida’s 1997–98 report
          </a>{" "}
          (PDF, 85 KB). Right there among the addresses and phone numbers is
          a line for the “World Wide Web application.”
        </p>
        <p>
          That’s one reason we keep the originals. You might come looking for
          how many students applied last fall and stay to see what applying
          looked like a generation ago.
        </p>
        <p>
          Colleges decide whether and when to publish.{" "}
          <Link href="/coverage">Here’s what we’ve found so far.</Link> If
          you’ve got a report we’re missing,{" "}
          <Link href="/feedback">we’d love to see it</Link>. Reuse terms are
          under <a href="#code-and-data">code and data</a>.
        </p>

        <h2>The three data sources</h2>
        <p>
          By <time dateTime={ARCHIVE_INVENTORY.asOf}>{inventoryDate}</time>, we’d
          collected {scale.documentsPlus} original college reports from {scale.schoolsPlus} schools.{" "}
          {scale.federalPlus ? (
            <>We also have federal records for {scale.federalPlus} U.S. institutions.</>
          ) : null}
        </p>
        <ul>
          <li>
            <strong>
              <Link href="/about/common-data-set">Common Data Set</Link>
            </strong>
            : the annual report colleges publish on admissions, enrollment,
            cost, and financial aid.
          </li>
          <li>
            <strong>
              <Link href="/about/college-scorecard">College Scorecard</Link>
            </strong>
            : federal figures on net price, student debt, and post-college
            earnings.
          </li>
          <li>
            <strong>
              <Link href="/about/ipeds">IPEDS</Link>
            </strong>
            : annual federal data on U.S. colleges that accept federal student
            aid.
          </li>
        </ul>
        <p>
          These are figures as the schools and federal agencies published them.
          Open the source records to check any number, and see our{" "}
          <Link href="/methodology">methodology</Link>{" "}
          and{" "}
          <Link href="/coverage">archive status</Link>{" "}
          pages for details on years and missing reports.
        </p>

        <h2>What you can do here</h2>
        <ul>
          <li>
            <strong>
              <Link href="/browse">Browse schools</Link>
            </strong>{" "}
            by majors, costs, outcomes, and campus life; save a shortlist in
            this browser; export a spreadsheet or copy a source-cited prompt
            for your own AI assistant.
          </li>
          <li>
            <strong>Look up a college</strong> to read its available reports
            alongside federal data. Then open the original PDF or spreadsheet
            the school posted.
          </li>
          <li>
            <strong>
              <Link href="/early-index">Read the {SITE_NAME} Early Index</Link>
            </strong>{" "}
            to see how early decision admission odds and class shares have
            shifted across selective colleges since 2019.
          </li>
          <li>
            <strong>
              <Link href="/match">Explore academic fit</Link>
            </strong>{" "}
            privately in your browser, without creating an account or saving a
            student profile on our servers.
          </li>
          <li>
            <strong>
              <Link href="/api">Use the public API</Link>
            </strong>{" "}
            for research, reporting, or your own tools.
          </li>
        </ul>

        <h2>Why “Quadfile”?</h2>
        <p>
          I grew up in Goshen, Indiana, three houses north of the Goshen
          College campus gate. My parents taught there for 28 years, and my
          mother served as college president. As a kid, I rode my banana-seat
          bike through the gate and across the quad with my friends, headed for
          the soccer field, basketball games, the snack shop, or the arcade.
        </p>
        <p>
          A campus quad can be a magical place, and the name brings together
          that college quad with the source files you can open here.
        </p>

        <figure className="cd-story-figure">
          <picture>
            <source srcSet="/about/goshen-college-gate.webp" type="image/webp" />
            <img
              src="/about/goshen-college-gate.jpg"
              alt="The stone pillars and wrought-iron Goshen College gate framed by green trees, looking down a paved walkway onto the open grass quad."
              width={1200}
              height={800}
              loading="lazy"
              decoding="async"
            />
          </picture>
          <figcaption>
            The gate at Goshen College. Photo:{" "}
            <a
              href="https://commons.wikimedia.org/wiki/File:Goshen_College_Gate_Today.JPG"
              target="_blank"
              rel="noopener noreferrer"
            >
              Wikimedia Commons
            </a>{" "}
            (Public Domain).
          </figcaption>
        </figure>

        <h2 id="founder">Who builds {SITE_NAME}</h2>
        <div className="cd-founder-card">
          <figure className="cd-founder-card__portrait">
            <picture>
              <source srcSet="/about/anthony-showalter.webp" type="image/webp" />
              <img
                src="/about/anthony-showalter.jpg"
                alt="Portrait of Anthony Showalter, founder of Quadfile."
                width={280}
                height={280}
                loading="lazy"
                decoding="async"
              />
            </picture>
          </figure>
          <div className="cd-founder-card__body">
            <p className="cd-founder-card__eyebrow">Founder</p>
            <h3 className="cd-founder-card__name">Anthony Showalter</h3>
            <p>
              I'm also the parent of two teens, and we're just starting the
              college search ourselves. I've spent nearly three decades building
              education tools with teachers, school leaders, and families.
            </p>
            <p>
              I co-founded Pear Deck (acquired by GoGuardian) and worked at
              Haiku Learning. Today my company, Bolewood Group in Tulsa,
              Oklahoma, supports {SITE_NAME}.
            </p>
            <p className="cd-founder-card__links">
              <a
                href="https://www.linkedin.com/in/santhonys/"
                target="_blank"
                rel="noopener noreferrer"
              >
                LinkedIn
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="https://github.com/santhonys"
                target="_blank"
                rel="noopener noreferrer"
              >
                GitHub
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="https://bolewood.com"
                target="_blank"
                rel="noopener noreferrer"
              >
                Bolewood Group
              </a>
            </p>
          </div>
        </div>

        {PRESS_AND_PARTNERS.length > 0 ? (
          <>
            <h2>Press and partnerships</h2>
            <ul className="cd-press-list">
              {PRESS_AND_PARTNERS.map((item) => (
                <li key={item.href}>
                  <a href={item.href} target="_blank" rel="noopener noreferrer">
                    {item.title}
                  </a>
                  <span className="cd-press-list__meta">
                    {item.source}
                    {item.date ? ` · ${item.date}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          </>
        ) : null}

        <h2>Get in touch and corrections</h2>
        <p>
          Questions about the data, a story, or a partnership?{" "}
          <Link href="/feedback">Send feedback</Link>{" "}
          or email{" "}
          <a href="mailto:contact@bolewood.com">contact@bolewood.com</a>. High
          school counselors and education reporters are always welcome to reach
          out.
        </p>
        <p>
          <strong>Found an error?</strong> Report it through the{" "}
          <Link href="/feedback">feedback form</Link>, email{" "}
          <a href="mailto:contact@bolewood.com">contact@bolewood.com</a>, or
          open an issue on{" "}
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          . We check every report against the school's original file, correct
          confirmed mistakes in the public archive, and record fixes in the
          public git history.
        </p>

        <h2 id="code-and-data">Code and data</h2>
        <p>
          {SITE_NAME}'s code is open source under the MIT license on{" "}
          <a href={REPO_URL} target="_blank" rel="noopener noreferrer">
            GitHub
          </a>
          , and the full dataset is available through the{" "}
          <Link href="/api">public API</Link>. The structured extracts we derive
          are licensed CC BY 4.0, so you can reuse them with{" "}
          <Link href="/api#credit">credit</Link>. {SOURCE_OWNERSHIP_SENTENCE}{" "}
          {isUsageLaunched() ? (
            <>
              You can also see how the archive is used on the{" "}
              <Link href="/usage">usage page</Link>.
            </>
          ) : null}
        </p>
        <p>
          Built on{" "}
          <a href="https://supabase.com" target="_blank" rel="noopener noreferrer">
            Supabase
          </a>
          .
        </p>

        <OfRecordIrCallout surface="about" />
      </div>
    </div>
  );
}
