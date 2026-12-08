import type { Metadata } from "next";
import Link from "next/link";
import { CiteThisTable, EarlyIndexExplorer } from "@/components/EarlyIndexExplorer";
import { ISSUE_651_URL, loadEarlyIndex } from "@/lib/early-index-data";
import { earlyIndexNoteId, earlyIndexRowNotes } from "@/lib/early-index-notes";
import { EARLY_INDEX_CITATION, EARLY_INDEX_CSV_FILENAME, EARLY_INDEX_CSV_PATH } from "@/lib/early-index-csv";
import { DATA_LICENSE_NAME, DATA_LICENSE_URL } from "@/lib/data-license";
import {
  EARLY_INDEX_PATH,
  allEarlyRoundSchools,
  dec2026StatusLabel,
  roundIsApproximate,
  roundRate,
  roundScope,
  type EarlyRoundSchool,
} from "@/lib/early-rounds";
import { SITE_ORIGIN } from "@/lib/site";

// PRD 042 Layer 4. Hourly through decision season; the ranked rows come from
// one cached read of school_browser_rows, the December boxes from git.
export const dynamic = "force-static";
export const revalidate = 3600;

const TITLE = "Quadfile Early Index: Where Early Decision Changes the Odds";
const DESCRIPTION =
  "Early decision admit rate divided by the rate for everyone else, at colleges with binding early rounds, from each school's own Common Data Set.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: EARLY_INDEX_PATH },
  openGraph: { url: EARLY_INDEX_PATH, title: TITLE, description: DESCRIPTION },
};

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function displayDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** "29.6%", or "~45.2%" when the school's counts are rounded. */
function watchRate(school: EarlyRoundSchool): string {
  const rate = roundRate(school.dec_2026);
  if (rate == null) return dec2026StatusLabel(school.dec_2026);
  return `${roundIsApproximate(school.dec_2026) ? "~" : ""}${pct(rate)}`;
}

function WatchStrip({ schools }: { schools: readonly EarlyRoundSchool[] }) {
  const tracked = schools.filter((school) => school.in_december_tracker);
  const released = tracked.filter((school) => school.dec_2026.status === "Released" || school.dec_2026.status === "Partial");
  const expected = tracked.filter(
    (school) => school.dec_2026.status === "Pending" && school.dec_2026.scheduled_or_released,
  );
  const waiting = tracked.length - released.length - expected.length;
  return (
    <section aria-labelledby="dec-2026-watch" className="ei-section ei-section--watch">
      <h2 id="dec-2026-watch" className="serif">
        December 2026 watch: Class of 2031
      </h2>
      <p>
        We check {tracked.length} colleges every day through December 23 and post results only after reading each
        school’s own announcement. The table and lists below cover all {schools.length} colleges with early rounds.
      </p>
      <div className="ei-watch">
        <div className="cd-card">
          <h3>Announced</h3>
          {released.length ? (
            <ul>
              {released.map((school) => {
                const scope = roundScope(school.dec_2026);
                const partial = school.dec_2026.status === "Partial";
                const poolNote = scope ? ` (${scope.pool} only${partial ? ", so far" : ""})` : partial ? " (so far)" : "";
                const when = partial
                  ? school.dec_2026.scheduled_or_released
                  : displayDate(school.dec_2026.released_date);
                return (
                  <li key={school.school_id}>
                    <Link href={`/schools/${school.school_id}/${school.route_kind}`}>{school.display_name}</Link>{" "}
                    <span className="ei-num">{watchRate(school)}</span>{poolNote}
                    {when ? <span className="ei-sub">{when}</span> : null}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p>No school has posted early results yet.</p>
          )}
        </div>
        <div className="cd-card">
          <h3>Expected</h3>
          {expected.length ? (
            <ul>
              {expected.map((school) => (
                <li key={school.school_id}>
                  <Link href={`/schools/${school.school_id}/${school.route_kind}`}>{school.display_name}</Link>{" "}
                  <span className="ei-sub ei-sub--inline">
                    {school.dec_2026.scheduled_or_released?.replace(/\s*\(scheduled\)$/i, "")}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p>No release dates announced yet.</p>
          )}
        </div>
        <div className="cd-card">
          <h3>Still waiting</h3>
          <p>
            <span className="ei-num ei-index">{waiting}</span> colleges haven’t said when they will post early
            results. Each school’s page shows its latest status.
          </p>
        </div>
      </div>
    </section>
  );
}

export default async function EarlyIndexPage() {
  const data = await loadEarlyIndex();
  const schools = allEarlyRoundSchools();
  const notes = earlyIndexRowNotes(data.rows);
  const pageUrl = `${SITE_ORIGIN}${EARLY_INDEX_PATH}`;
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Dataset",
    name: "Quadfile Early Index",
    description: DESCRIPTION,
    url: pageUrl,
    dateModified: data.lastVerified,
    license: DATA_LICENSE_URL,
    creator: { "@type": "Organization", name: "Quadfile", url: SITE_ORIGIN },
    distribution: [
      { "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: `${SITE_ORIGIN}${EARLY_INDEX_CSV_PATH}` },
    ],
  };

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8">
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
      />
      <header className="ei-hero">
        <p className="meta">Early rounds · Class of 2031</p>
        <h1 className="serif">Quadfile Early Index</h1>
        <p>
          How much does applying Early Decision change the odds? For each college with a binding early round, the Early
          Index divides its early decision admit rate by its admit rate for everyone else, using the counts the school
          reports in its own Common Data Set.
        </p>
        <div className="ei-actions">
          <a href="#ranked">Jump to the ranked table ↓</a>
          <a href={EARLY_INDEX_CSV_PATH} download={EARLY_INDEX_CSV_FILENAME}>
            Download CSV
          </a>
          <span className="ei-count">
            <a href={DATA_LICENSE_URL} target="_blank" rel="noopener noreferrer">
              {DATA_LICENSE_NAME}
            </a>{" "}
            · Last verified <time dateTime={data.lastVerified}>{data.lastVerified}</time>
          </span>
        </div>
      </header>

      <WatchStrip schools={schools} />

      <section aria-labelledby="ranked" className="ei-section ei-section--ranked">
        <h2 id="ranked" className="serif">
          Ranked by Early Index
        </h2>
        <p>
          Early Index = ED admit rate ÷ non-ED admit rate. The non-ED rate is (all admitted − ED admitted) ÷ (all
          applicants − ED applicants), from sections C1 and C21 of the same report. A 3.0× school admits early decision
          applicants at three times the rate of everyone else.
        </p>
        {data.loadError ? (
          <div className="cd-card er-card">
            <p>
              The ranked table and CSV download couldn’t load just now. They will be back within the hour; every
              school page and the December watch still work.
            </p>
          </div>
        ) : (
          <>
            <EarlyIndexExplorer rows={data.rows} />
            {notes.length ? (
              <section className="ei-notes" aria-labelledby="row-notes">
                <h3 id="row-notes" className="meta">
                  Index row notes
                </h3>
                <ol>
                  {notes.map((note) => (
                    <li key={note.schoolId} id={earlyIndexNoteId(note.schoolId)} value={note.number}>
                      <a href={`#school-${note.schoolId}`}>{note.name}</a>: {note.note}
                    </li>
                  ))}
                </ol>
              </section>
            ) : null}
          </>
        )}
      </section>

      <section aria-labelledby="caveats" className="cd-card ei-caveats" style={{ marginTop: 32 }}>
        <h3 id="caveats">Read this before quoting a number</h3>
        <ol>
          <li>
            <strong>Pool composition.</strong> Early pools include recruited athletes, legacies and QuestBridge
            matches, so the ratio overstates the boost any single unhooked applicant gets.
          </li>
          <li>
            <strong>Schools with both ED and EA.</strong> At Northeastern, Tulane, Villanova and UChicago, the non-ED
            pool mixes Early Action and regular applicants, so the ratio compares early decision with everyone else,
            not with regular decision alone.
          </li>
          <li>
            <strong>Mixed report years.</strong> Each row uses the school’s newest usable Common Data Set, and
            that year differs by school. It is shown on every row.
          </li>
          <li>
            <strong>Held out, not guessed.</strong> Rows with missing or suspect early decision counts are listed
            below instead of ranked.
          </li>
        </ol>
      </section>

      <section aria-label="Download and cite" className="ei-cite-wrap">
        <p className="ei-count">
          <a href={EARLY_INDEX_CSV_PATH} download={EARLY_INDEX_CSV_FILENAME}>
            Download the table as CSV
          </a>
          . Free to reuse under{" "}
          <a href={DATA_LICENSE_URL} target="_blank" rel="noopener noreferrer">
            {DATA_LICENSE_NAME}
          </a>{" "}
          with credit to Quadfile.
        </p>
        <CiteThisTable citation={EARLY_INDEX_CITATION} />
      </section>

      <section aria-labelledby="early-action-heading" id="early-action" className="ei-section">
        <h2 id="early-action-heading" className="serif">
          Early Action and Restrictive Early Action schools
        </h2>
        <p>
          These colleges run nonbinding early rounds, so they are not ranked here: the Common Data Set does not
          collect Early Action applicant or admit counts. Their figures come from each school’s own
          announcements.
        </p>
        <ul className="ei-list">
          {data.earlyActionSchools.map((school) => (
            <li key={school.schoolId}>
              <div>
                <h3>
                  <Link href={school.pagePath}>{school.name}</Link>
                </h3>
                <span className="ei-list__label">{school.planLabel}</span>
              </div>
              <div>
                <span className="ei-list__label">Class of 2030</span>
                <span>
                  {school.dec2025.rate != null ? (
                    <>
                      <span className="ei-num">
                        {roundIsApproximate(school.dec2025) ? "~" : ""}
                        {pct(school.dec2025.rate)}
                      </span>
                      {roundScope(school.dec2025) ? (
                        <span className="ei-sub">{roundScope(school.dec2025)?.pool} only</span>
                      ) : null}
                    </>
                  ) : (
                    school.dec2025.statusLabel
                  )}
                </span>
              </div>
              <div>
                <span className="ei-list__label">Class of 2031</span>
                <span>
                  {school.dec2026.rate != null ? (
                    <>
                      <span className="ei-num">
                        {school.dec2026.approximate ? "~" : ""}
                        {pct(school.dec2026.rate)}
                      </span>
                      {school.dec2026.pool || school.dec2026.status === "Partial" ? (
                        <span className="ei-sub">
                          {school.dec2026.pool ? `${school.dec2026.pool} only` : ""}
                          {school.dec2026.status === "Partial" ? `${school.dec2026.pool ? ", " : ""}so far` : ""}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    school.dec2026.label
                  )}
                </span>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {data.holdouts.length ? (
        <section aria-labelledby="held-out" className="ei-section">
          <h2 id="held-out" className="serif">
            Held out for now
          </h2>
          <p>
            These colleges run binding Early Decision, but their newest Common Data Set doesn’t give counts we can
            rank. We track each one in a{" "}
            <a href={ISSUE_651_URL} target="_blank" rel="noopener noreferrer">
              public issue on GitHub
            </a>
            , and every school page still shows this December’s results.
          </p>
          <ul className="ei-holdouts">
            {data.holdouts.map((holdout) => (
              <li key={holdout.schoolId}>
                <Link href={holdout.pagePath}>{holdout.name}</Link>: {holdout.reason}.{" "}
                <span className="ei-sub">{holdout.detail}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
