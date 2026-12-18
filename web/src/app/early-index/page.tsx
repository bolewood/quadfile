import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { CiteThisTable, EarlyIndexExplorer } from "@/components/EarlyIndexExplorer";
import { EarlyIndexLinkProvider } from "@/components/EarlyIndexLink";
import { EarlyIndexTrendSection } from "@/components/EarlyIndexTrendSection";
import { ISSUE_651_URL, loadEarlyIndex, loadEarlyIndexTrend } from "@/lib/early-index-data";
import { TREND_CSV_PATH } from "@/lib/early-index-trend";
import {
  EARLY_INDEX_2025_26_CSV_PATH,
  EARLY_INDEX_CITATION,
  EARLY_INDEX_CSV_FILENAME,
  EARLY_INDEX_CSV_PATH,
} from "@/lib/early-index-csv";
import { DATA_LICENSE_NAME, DATA_LICENSE_URL } from "@/lib/data-license";
import {
  EARLY_INDEX_PATH,
  allEarlyRoundSchools,
  dec2026ScheduleState,
  dec2026ShortFigure,
  roundIsApproximate,
  roundScope,
  type EarlyRoundSchool,
} from "@/lib/early-rounds";
import { SITE_ORIGIN } from "@/lib/site";

// PRD 042 Layer 4. Hourly through decision season; the ranked rows come from
// one cached read of school_browser_rows, the December boxes from git.
export const dynamic = "force-static";
export const revalidate = 3600;

const TITLE = "Quadfile Early Index: ED vs. Non-ED Admit Rates";
const DESCRIPTION =
  "Early Decision vs. non-ED admit rates, estimated class share filled early, and source CDS filings at 66 US colleges with binding early rounds.";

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

/** "29.6%", "~45.2%" when the school's counts are rounded, or "551 admitted" when it posted only admits. */
function watchRate(school: EarlyRoundSchool): string {
  return dec2026ShortFigure(school.dec_2026);
}

const WATCH_PREVIEW_LIMIT = 4;
const MONTH_ORDER: Record<string, number> = {
  nov: 11,
  dec: 12,
  jan: 13,
  feb: 14,
  mar: 15,
  apr: 16,
};

function expectedSortKey(label: string | null): number {
  if (!label) return 9999;
  const match = label.match(/\b(nov|dec|jan|feb|mar|apr)[a-z]*\.?\s+(\d{1,2})\b/i);
  if (!match) return 9999;
  const month = MONTH_ORDER[match[1].toLowerCase().slice(0, 3)] ?? 99;
  return month * 100 + Number(match[2]);
}

const SCHEDULE_STATE_RANK: Record<ReturnType<typeof dec2026ScheduleState>, number> = {
  upcoming: 0,
  partial_passed: 1,
  passed: 2,
  unscheduled: 3,
};

function compareExpected(a: EarlyRoundSchool, b: EarlyRoundSchool): number {
  const stateA = dec2026ScheduleState(a.dec_2026);
  const stateB = dec2026ScheduleState(b.dec_2026);
  const rankDiff = SCHEDULE_STATE_RANK[stateA] - SCHEDULE_STATE_RANK[stateB];
  if (rankDiff !== 0) return rankDiff;
  const keyA = expectedSortKey(a.dec_2026.scheduled_or_released);
  const keyB = expectedSortKey(b.dec_2026.scheduled_or_released);
  // Upcoming dates sort soonest-first; past dates sort most-recently-passed-first.
  const dateDiff = stateA === "passed" ? keyB - keyA : keyA - keyB;
  return dateDiff !== 0 ? dateDiff : a.display_name.localeCompare(b.display_name);
}

function compareReleased(a: EarlyRoundSchool, b: EarlyRoundSchool): number {
  const dateDiff = (b.dec_2026.released_date ?? "").localeCompare(a.dec_2026.released_date ?? "");
  return dateDiff !== 0 ? dateDiff : a.display_name.localeCompare(b.display_name);
}

function renderWatchList(items: readonly EarlyRoundSchool[], renderItem: (school: EarlyRoundSchool) => ReactNode) {
  const preview = items.slice(0, WATCH_PREVIEW_LIMIT);
  const rest = items.slice(WATCH_PREVIEW_LIMIT);
  return (
    <>
      <ul>{preview.map(renderItem)}</ul>
      {rest.length > 0 ? (
        <details className="ei-watch-more">
          <summary>
            Show {rest.length} more ({items.length} total)
          </summary>
          <ul>{rest.map(renderItem)}</ul>
        </details>
      ) : null}
    </>
  );
}

function WatchStrip({ schools }: { schools: readonly EarlyRoundSchool[] }) {
  const tracked = schools.filter((school) => school.in_december_tracker);
  const released = tracked
    .filter((school) => school.dec_2026.status === "Released" || school.dec_2026.status === "Partial")
    .sort(compareReleased);
  const expected = tracked
    .filter((school) => school.dec_2026.status === "Pending" && school.dec_2026.scheduled_or_released)
    .sort(compareExpected);
  const waiting = tracked.filter(
    (school) => school.dec_2026.status === "Pending" && !school.dec_2026.scheduled_or_released,
  ).length;
  const notReleasing = tracked.filter((school) => school.dec_2026.status === "Not announced").length;
  const notReleasingNote =
    notReleasing > 0
      ? ` ${notReleasing} ${notReleasing === 1 ? "college" : "colleges"} won’t release December figures.`
      : "";
  const renderReleasedItem = (school: EarlyRoundSchool) => {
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
  };
  const renderExpectedItem = (school: EarlyRoundSchool) => {
    const state = dec2026ScheduleState(school.dec_2026);
    const suffix =
      state === "passed"
        ? " · no public figures yet"
        : state === "partial_passed"
          ? " · awaiting confirmation"
          : "";
    return (
      <li key={school.school_id}>
        <Link href={`/schools/${school.school_id}/${school.route_kind}`}>{school.display_name}</Link>{" "}
        <span className="ei-sub ei-sub--inline">
          {school.dec_2026.scheduled_or_released?.replace(/\s*\(scheduled\)$/i, "")}
          {suffix}
        </span>
      </li>
    );
  };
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
            renderWatchList(released, renderReleasedItem)
          ) : (
            <p>No school has posted early results yet.</p>
          )}
        </div>
        <div className="cd-card">
          <h3>Expected</h3>
          {expected.length ? (
            renderWatchList(expected, renderExpectedItem)
          ) : (
            <p>No release dates announced yet.</p>
          )}
        </div>
        <div className="cd-card">
          <h3>Still waiting</h3>
          <p>
            <span className="ei-num ei-index">{waiting}</span> colleges haven’t said when they will post early
            results.{notReleasingNote} Each school’s page shows its latest status.
          </p>
        </div>
      </div>
    </section>
  );
}

export default async function EarlyIndexPage() {
  const data = await loadEarlyIndex();
  const trend = await loadEarlyIndexTrend(data);
  const schools = allEarlyRoundSchools();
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
      {
        "@type": "DataDownload",
        encodingFormat: "text/csv",
        contentUrl: `${SITE_ORIGIN}${EARLY_INDEX_2025_26_CSV_PATH}`,
      },
      ...(trend?.summary
        ? [{ "@type": "DataDownload", encodingFormat: "text/csv", contentUrl: `${SITE_ORIGIN}${TREND_CSV_PATH}` }]
        : []),
    ],
  };

  return (
    <EarlyIndexLinkProvider>
      <div className="mx-auto max-w-5xl px-4 sm:px-6 py-8">
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, "\\u003c") }}
        />
        <header className="ei-hero">
          <p className="meta">Early rounds · Class of 2031</p>
          <h1 className="serif">Quadfile Early Index</h1>
          <p>
            How do Early Decision admit rates compare with non-ED admit rates at colleges with binding early rounds? The Early Index divides each college’s early decision admit rate by its non-ED admit rate using counts reported in its own Common Data Set.
          </p>
          <p className="ei-hero__qual">
            <strong>Keep in mind:</strong> Early Decision pools include recruited athletes, legacies, and QuestBridge
            matches, so higher ED admit rates compare different applicant pools rather than measuring an individual
            applicant’s chances. <a href="#caveats">Read all 7 caveats ↓</a>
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

        <EarlyIndexTrendSection trend={trend} />

        <WatchStrip schools={schools} />

        <section aria-labelledby="ranked" className="ei-section ei-section--ranked">
          <h2 id="ranked" className="serif">
            Ranked by Early Index
          </h2>
          <p>
            Early Index = ED admit rate ÷ non-ED admit rate. The non-ED rate is (all admitted − ED admitted) ÷ (all
            applicants − ED applicants), from sections C1 and C21 of the same report. A 3.0× school admits early decision
            applicants at three times the rate of everyone else. Where a school reports exact ED enrollees in C21, ED
            share of class uses that count; otherwise it estimates 95% ED yield (~) divided by C1 first-year enrollment.
          </p>
          {data.loadError ? (
            <div className="cd-card er-card">
              <p>
                The ranked table and CSV download couldn’t load just now. They will be back within the hour; every
                school page and the December watch still work.
              </p>
            </div>
          ) : (
            <EarlyIndexExplorer rows={data.rows} rows2025_26={data.rows2025_26} />
          )}
        </section>

        <section aria-labelledby="caveats" className="cd-card ei-caveats" style={{ marginTop: 32 }}>
          <h3 id="caveats">Read this before quoting a number</h3>
          <ol>
            <li>
              <strong>Pool composition.</strong> Early pools include recruited athletes, legacies and QuestBridge matches,
              so the ratio reflects different applicant pools and does not measure an individual applicant’s advantage.
            </li>
            <li>
              <strong>Schools with both ED and EA.</strong> Where a school offers both Early Decision and Early Action
              (such as Babson, Colorado College, Northeastern, Tulane and Villanova), Early Action applicants sit inside the
              non-ED pool, which can pull the Early Index up or down depending on how selective EA is relative to Regular
              Decision.
            </li>
            <li>
              <strong>Waitlist admits in C1.</strong> Section C1 counts students admitted off the waitlist alongside
              Regular Decision admits, lifting the non-ED admit rate slightly and pulling the Early Index down.
            </li>
            <li>
              <strong>C21 cohort labels.</strong> The 2025–26 Common Data Set template printed "Fall 2024 entering class"
              above C21 while C1 reported Fall 2025. We cross-check C21 against each school’s prior report to confirm the
              cohort changed; when no prior C21 exists to verify against (marked Cohort unverified), the row stays ranked
              with a note rather than dropped.
            </li>
            <li>
              <strong>Alternate-start programs.</strong> Some colleges route early admits into spring or off-campus entry
              cohorts (such as Middlebury’s February intake, Northeastern’s N.U.in and Tulane’s Spring Scholars) and do not
              count those offers identically across C1 and C21.
            </li>
            <li>
              <strong>Multiples below 1.0×.</strong> An Early Index under 1.0× means the early decision pool had a lower
              overall admit rate than non-ED rounds (from applicant mix or deferrals), not a penalty for applying early.
            </li>
            <li>
              <strong>Mixed report years and holdouts.</strong> "Latest available" uses each school’s newest usable
              Common Data Set, while "2025–26 only" limits the table to that cycle. Rows with missing or contradictory early
              decision counts are held out below instead of guessed.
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
                      school.dec2026.figure ?? school.dec2026.label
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
                <li key={holdout.schoolId} id={`school-${holdout.schoolId}`} tabIndex={-1}>
                  <Link href={holdout.pagePath}>{holdout.name}</Link>: {holdout.reason}.{" "}
                  <span className="ei-sub">{holdout.detail}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </EarlyIndexLinkProvider>
  );
}
