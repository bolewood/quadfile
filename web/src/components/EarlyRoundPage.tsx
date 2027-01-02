import { admissionsScope } from "@/lib/admissions-scope";
// PRD 042: one page component for /schools/{id}/early-decision (binding ED)
// and /schools/{id}/early-action (EA, REA and SCEA-only). Four layers, in the
// order a senior checking this week needs them: this December (Class of
// 2031), last December (Class of 2030), the school's multi-year Common Data
// Set history, and the link to the Quadfile Early Index.
//
// The December boxes come from data/early-rounds/ in git, so they render
// even when the database read fails or the school publishes no CDS.

import { storageUrl } from "@/lib/format";
import { annualHref } from "@/lib/annual-links";
import { showAlmanac } from "@/lib/almanac-pilot";
import { approvedEd, cdsHistory } from "@/lib/cds-history";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, permanentRedirect } from "next/navigation";
import { fetchCanonicalSchoolId, fetchSchoolBrandColors } from "@/lib/queries";
import { fetchAcceptanceHistory, type SchoolAcceptanceHistory } from "@/lib/acceptance-history-data";
import {
  buildEdHistory,
  latestOwnEdNote,
  type AcceptanceHistory,
} from "@/lib/acceptance-history";
import { earlyDecisionRobots } from "@/lib/early-decision-pilot";
import { gpaPageDecision, gpaPath } from "@/lib/gpa-pilot";
import { acceptancePageDecision, acceptanceRatePath, headerAccentReadable } from "@/lib/acceptance-pilot";
import {
  dec2025Sentence,
  earlyActionCdsNote,
  earlyDecisionHeading,
  earlyDecisionNoteAttribution,
  earlyDecisionSourceNote,
  earlyRoundCrumb,
  earlyRoundDescription,
  earlyRoundHeadingPhrase,
  earlyRoundKicker,
  earlyRoundLead,
  earlyRoundTitle,
  edMissingNote,
  edNewPlanFact,
  edNewPlanNote,
  historyUnavailableNote,
  scheduleText,
  possessive,
  reportYear,
} from "@/lib/early-decision-copy";
import { pct, relatedLinks, sectionHeading, sourceNote } from "@/lib/acceptance-rate-copy";
import { keepRenderBriefly } from "@/lib/degraded-render";
import { deriveInks } from "@/lib/derive-inks";
import {
  EARLY_INDEX_PATH,
  EARLY_ROUNDS_LAST_VERIFIED,
  dec2025StatusLabel,
  dec2026Figures,
  dec2026ScheduleState,
  dec2026StatusLabel,
  earlyRoundPath,
  earlyRoundPlanBadge,
  earlyRoundPlanLabel,
  formatEarlyIndex,
  getEarlyRoundSchool,
  roundIsApproximate,
  roundRate,
  roundScope,
  type Dec2025Round,
  type Dec2026Round,
  type EarlyRouteKind,
  type EarlyRoundSchool,
  type SourceType,
} from "@/lib/early-rounds";
import {
  ISSUE_651_URL,
  earlyIndexRowFor,
  type EarlyIndexEntry,
  type EarlyIndexHoldout,
  type EarlyIndexRow,
} from "@/lib/early-index-data";
import { SchoolGlyph } from "@/components/SchoolGlyph";
import { AcceptanceRateChart } from "@/components/AcceptanceRateChart";
import { EarlyDecisionChart } from "@/components/EarlyDecisionChart";
import { AcceptanceRateTable, acceptanceTableRows } from "@/components/AcceptanceRateTable";
import { EarlyDecisionTable } from "@/components/EarlyDecisionTable";
import { SITE_ORIGIN } from "@/lib/site";
import { externalLinkRel } from "@/lib/client-info";

type Params = { school_id: string };

/** PRD 042: chart when at least 3 CDS years from the last 5 are usable. */
const EARLY_CHART_MIN_YEARS = 3;
const EARLY_CHART_WINDOW_YEARS = 5;

function count(n: number | null | undefined): string {
  return n == null ? "—" : n.toLocaleString("en-US");
}

/** "2026-12-04" → "Dec 4, 2026". */
export function formatIsoDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(`${iso}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

/** History with C21 counts removed, for EA-only pages: those schools run no binding round. */
function withoutEd(history: AcceptanceHistory): AcceptanceHistory {
  return { ...history, years: history.years.map((row) => ({ ...row, ed: null, edNote: null })) };
}

function lastFive<T extends { kind: string }>(rows: T[], start: (row: T) => number): T[] {
  if (rows.length === 0) return rows;
  const newest = Math.max(...rows.map(start));
  return rows.filter((row) => start(row) > newest - EARLY_CHART_WINDOW_YEARS);
}

type LoadedPage = {
  schoolId: string;
  record: EarlyRoundSchool;
  schoolName: string;
  /** Null only when the read failed; a school with no usable reports has an empty history. */
  data: SchoolAcceptanceHistory | null;
};

async function loadPage(schoolId: string): Promise<LoadedPage | null> {
  const record = getEarlyRoundSchool(schoolId);
  if (!record) return null;
  let data: SchoolAcceptanceHistory | null = null;
  try {
    data = await fetchAcceptanceHistory(schoolId);
  } catch (error) {
    // The December boxes are in git; serve them even when the CDS read fails.
    console.warn(`EarlyRoundPage(${schoolId}): ${String(error)}`);
    await keepRenderBriefly();
  }
  return { schoolId, record, schoolName: data?.schoolName ?? record.official_name, data };
}

/**
 * If the slug lookup fails, a school with a record on this route is served
 * from it. Anything else still fails: an unconfirmed slug must not redirect or 404.
 */
async function canonicalSlug(kind: EarlyRouteKind, requested: string): Promise<string> {
  try {
    return (await fetchCanonicalSchoolId(requested)) ?? requested;
  } catch (error) {
    if (getEarlyRoundSchool(requested)?.route_kind !== kind) throw error;
    console.warn(`canonicalSlug(${requested}): ${String(error)}`);
    await keepRenderBriefly();
    return requested;
  }
}

async function resolveRequest(kind: EarlyRouteKind, requested: string): Promise<string> {
  const canonical = await canonicalSlug(kind, requested);
  const record = getEarlyRoundSchool(canonical);
  if (!record) notFound();
  if (canonical !== requested || record.route_kind !== kind) {
    // Alias slugs and the wrong plan route both land on the one canonical URL.
    permanentRedirect(earlyRoundPath(canonical));
  }
  return canonical;
}

/**
 * True when the Early Index holds this school out: by its audit record in git,
 * or by the Index's own checks. Its old or unconfirmed CDS rate then stays out
 * of the title, description and structured data; the page body shows it with
 * that context. A failed Index read (null) is not a holdout.
 */
function heldOutOfIndex(record: EarlyRoundSchool, entry: EarlyIndexEntry | null): boolean {
  return Boolean(record.index_audit.holdout_reason) || entry?.kind === "holdout";
}

/** For binding-ED schools only. Each is ranked or held out, so null means the Index read failed. */
async function indexEntryOrNull(schoolId: string): Promise<EarlyIndexEntry | null> {
  let entry: EarlyIndexEntry | null = null;
  try {
    entry = await earlyIndexRowFor(schoolId);
  } catch (error) {
    console.warn(`indexEntryOrNull(${schoolId}): ${String(error)}`);
  }
  if (!entry) await keepRenderBriefly();
  return entry;
}

export async function earlyRoundMetadata(kind: EarlyRouteKind, params: Promise<Params>): Promise<Metadata> {
  const { school_id } = await params;
  const schoolId = await canonicalSlug(kind, school_id);
  const record = getEarlyRoundSchool(schoolId);
  if (!record || record.route_kind !== kind) {
    return { title: "Page not found", robots: { index: false, follow: true } };
  }
  const [page, indexEntry] = await Promise.all([
    loadPage(schoolId),
    kind === "early-decision" ? indexEntryOrNull(schoolId) : Promise.resolve(null),
  ]);
  if (!page) return { title: "Page not found", robots: { index: false, follow: true } };
  // A Class of 2031 release still leads a held-out school's title.
  const heldOut = heldOutOfIndex(record, indexEntry);
  const history = kind === "early-action" || heldOut ? null : page.data?.history ?? null;
  const path = earlyRoundPath(schoolId);
  const title = earlyRoundTitle(page.schoolName, record, history);
  const description = earlyRoundDescription(page.schoolName, record, history);
  return {
    title,
    description,
    alternates: { canonical: path },
    robots: earlyDecisionRobots(),
    openGraph: { url: path, title, description },
  };
}

function SourceBadge({ type }: { type: SourceType | null }) {
  if (!type) return null;
  return <span className="cd-chip">{type}</span>;
}

function SourceLink({ name, url, type }: { name: string | null; url: string | null; type: SourceType | null }) {
  if (!url) return <span>No primary source published</span>;
  return (
    <span className="er-source">
      <a href={url} target="_blank" rel={externalLinkRel(url)}>
        {name ?? "Primary source"}
      </a>
      <SourceBadge type={type} />
    </span>
  );
}

function IndexStrip({ row, total, schoolId }: { row: EarlyIndexRow; total: number; schoolId: string }) {
  return (
    <section aria-label="Quadfile Early Index summary" className="er-strip">
      <div className="er-strip__cell">
        <span className="er-strip__label">Early Index</span>
        <span className="er-strip__value er-figure">{formatEarlyIndex(row.earlyIndex)}</span>
        <span className="er-strip__sub">
          {row.ppGap != null ? `${row.ppGap >= 0 ? "+" : ""}${row.ppGap.toFixed(1)} pp gap` : "ED rate ÷ non-ED rate"}
          {row.oddsRatio != null ? ` · ${row.oddsRatio.toFixed(2)}× odds` : ""}
        </span>
      </div>
      <div className="er-strip__cell">
        <span className="er-strip__label">ED share of class</span>
        <span className="er-strip__value er-figure">
          {row.edShareOfClass
            ? `${row.edShareOfClass.basis === "estimated" ? "~" : ""}${pct(row.edShareOfClass.share)}`
            : "n/a"}
        </span>
        <span className="er-strip__sub er-figure">
          {row.edShareOfClass
            ? row.edShareOfClass.basis === "exact"
              ? `${count(row.edShareOfClass.count)} of ${count(row.enrolledFirstYear ?? 0)} enrolled in C21`
              : `~${count(row.edShareOfClass.count)} est. at 95% yield`
            : "Enrollment not reported"}
        </span>
      </div>
      <div className="er-strip__cell">
        <span className="er-strip__label">ED admit rate</span>
        <span className="er-strip__value er-figure">{pct(row.edRate)}</span>
        <span className="er-strip__sub er-figure">
          {count(row.edAdmitted)} of {count(row.edApplicants)}
        </span>
      </div>
      <div className="er-strip__cell">
        <span className="er-strip__label">Non-ED admit rate</span>
        <span className="er-strip__value er-figure">{pct(row.nonEdRate)}</span>
        <span className="er-strip__sub er-figure">
          {count(row.admitted - row.edAdmitted)} of {count(row.applied - row.edApplicants)}
        </span>
      </div>
      <div className="er-strip__cell">
        <span className="er-strip__label">ED share of admits</span>
        <span className="er-strip__value er-figure">{pct(row.edShare)}</span>
        <span className="er-strip__sub">{admissionsScope(schoolId, row.cdsYear) ? "of September admits" : "of everyone admitted"}</span>
      </div>
      <p className="er-strip__foot">
        Ranked <span className="er-figure">#{row.rank}</span> of <span className="er-figure">{total}</span> on the{" "}
        <Link href={`${EARLY_INDEX_PATH}#school-${schoolId}`}>Quadfile Early Index</Link>, from the{" "}
        {reportYear(row.cdsYear)} Common Data Set{row.planType ? ` (${row.planType})` : ""}.{" "}
        {row.c21CohortStatus === "unverified" ? (
          <span className="ei-tag ei-tag--unverified">Cohort unverified</span>
        ) : null}
      </p>
      {row.auditNote ? (
        <p className="er-strip__note">
          <span className="er-strip__label">Note</span>{" "}
          {row.auditNote}
        </p>
      ) : null}
    </section>
  );
}

/** Last year's round notified after December (Northeastern's ED I by Jan 1), so this year's may too. */
function notifiesAfterDecember(record: EarlyRoundSchool): string | null {
  const display = record.dec_2025.released_display;
  return display && /^by jan/i.test(display) ? display.replace(/^By/, "by") : null;
}

function HoldoutNote({ holdout, documents }: {
  holdout: EarlyIndexHoldout;
  documents: SchoolAcceptanceHistory["documents"];
}) {
  const history = cdsHistory(holdout.schoolId, documents);
  const held = history.filter((d) =>
    d.topic === "C21" && approvedEd(history, d.id, d.source.edition) === null
  );
  return (
    <p className="er-holdout">
      <span className="er-strip__label">Not on the Early Index yet</span> {holdout.detail}{" "}
      {held.map((d) => {
        const year = reportYear(d.source.edition);
        const doc = documents.find((doc) => doc.document_id === d.id);
        const source = storageUrl(doc?.source_storage_path ?? null) ?? d.source.source_url;
        const report = showAlmanac(d.school)
          ? annualHref(d)
          : `/schools/${d.school}/${d.source.edition}#library`;
        return (
          <span key={d.id}>
            <a href={report}>{year} §C21</a>{" "}
            {source && (
              <a href={source.split("#")[0] + (d.pages[0] ? `#page=${d.pages[0]}` : "")}>
                (original {year})
              </a>
            )}{" "}
          </span>
        );
      })}{" "}
      <Link href={`${EARLY_INDEX_PATH}#held-out`}>See every held-out school</Link>.
    </p>
  );
}

function Dec2026Card({ record, schoolName }: { record: EarlyRoundSchool; schoolName: string }) {
  const round: Dec2026Round = record.dec_2026;
  const rate = roundRate(round);
  const released = round.status === "Released";
  // Anything public: full counts, admits only (Johns Hopkins), or a rate only (Michigan).
  const figures = dec2026Figures(round) != null;
  const admitted = round.admitted || null;
  const applications = round.applications || null;
  const approximate = roundIsApproximate(round);
  const scope = roundScope(round);
  const when = formatIsoDate(round.released_date);
  const late = notifiesAfterDecember(record);
  const scheduleState = dec2026ScheduleState(round);
  const schedulePassed = scheduleState === "passed" || scheduleState === "partial_passed";
  return (
    <section aria-labelledby="class-of-2031" className="cd-card er-card er-card--live">
      <p className="er-card__kicker">
        <span>December 2026</span>
        <span className={released ? "cd-chip cd-chip--forest" : "cd-chip"}>{dec2026StatusLabel(round)}</span>
      </p>
      <h2 id="class-of-2031" className="er-card__title">
        Class of 2031 early results
      </h2>
      {figures ? (
        <div className="er-headline">
          <span className="er-headline__rate er-figure">
            {approximate ? "~" : ""}
            {rate != null ? pct(rate) : count(admitted ?? applications)}
          </span>
          <span className="er-headline__counts er-figure">
            {admitted && applications
              ? `${approximate ? "about " : ""}${count(admitted)} admitted of ${approximate ? "about " : ""}${count(applications)} applicants`
              : rate == null
                ? admitted
                  ? "admitted; no applicant total released"
                  : "applied; no admit count released"
                : admitted
                  ? `${approximate ? "about " : ""}${count(admitted)} admitted; no applicant total released`
                  : applications
                    ? `${approximate ? "about " : ""}${count(applications)} applicants; no admit count released`
                    : "rate published by the school; no counts released"}
            {scope ? `, ${scope.pool} only` : ""}
          </span>
        </div>
      ) : null}
      {!released ? (
        <p>
          {round.status === "Partial"
            ? `${schoolName} has posted part of this year’s early results${figures ? "; the rest are still to come" : ""}.`
            : round.scheduled_or_released
              ? schedulePassed
                ? scheduleState === "partial_passed"
                  ? "An expected announcement date has passed, and Quadfile hasn’t confirmed public figures yet. We post the figures here once we read the school’s own announcement."
                  : "The expected announcement date has passed, and Quadfile hasn’t confirmed public figures yet. We post the figures here once we read the school’s own announcement."
                : "Not posted yet. We post the figures here once we read the school’s own announcement."
              : record.in_december_tracker
                ? late
                  ? `Not posted yet. We check the school’s news pages every day through December 23; last year its early round notified ${late}, so figures may come after that.`
                  : "Not posted yet. We check the school’s news pages every day through December 23 and post figures here once we confirm them."
                : "Not posted yet."}
        </p>
      ) : null}
      <dl className="er-facts">
        {released || round.status === "Partial" ? (
          <>
            <dt>Released</dt>
            <dd>{round.status === "Partial" ? round.scheduled_or_released ?? when ?? "—" : when ?? round.scheduled_or_released ?? "—"}</dd>
          </>
        ) : null}
        {!released && round.status !== "Partial" && round.scheduled_or_released ? (
          <>
            <dt>{scheduleState === "passed" ? "Expected date passed" : scheduleState === "partial_passed" ? "Scheduled" : "Expected"}</dt>
            <dd>{scheduleText(round.scheduled_or_released)}</dd>
          </>
        ) : null}
        {round.plan_round ? (
          <>
            <dt>Round</dt>
            <dd>{round.plan_round}</dd>
          </>
        ) : null}
        {round.footnote ? (
          <>
            <dt>What’s counted</dt>
            <dd>{round.footnote}</dd>
          </>
        ) : null}
        {round.source_url || released ? (
          <>
            <dt>Source</dt>
            <dd>
              <SourceLink name={round.source_name} url={round.source_url} type={round.source_type} />
            </dd>
          </>
        ) : null}
        <dt>Last checked</dt>
        <dd className="er-figure">
          <time dateTime={round.last_checked}>{round.last_checked}</time>
        </dd>
      </dl>
    </section>
  );
}

function Dec2025Card({ record, historyNote }: { record: EarlyRoundSchool; historyNote: string }) {
  const round: Dec2025Round = record.dec_2025;
  // A new plan has no last December; the New plan box above says so and cites the source.
  if (round.status === "Not tracked" || round.status === "New plan") return null;
  const rate = roundRate(round);
  const published = round.status === "Full figures" || round.status === "Partial figures" || round.status === "Rate only";
  const sentence = dec2025Sentence(record);
  return (
    <section aria-labelledby="class-of-2030" className="cd-card er-card">
      <p className="er-card__kicker">
        <span>December 2025</span>
        <span className="cd-chip">{dec2025StatusLabel(round)}</span>
      </p>
      <h2 id="class-of-2030" className="er-card__title">
        Last year: Class of 2030
      </h2>
      {!published && sentence ? (
        <p>
          {sentence} <a href="#cds-history">{historyNote}</a>
        </p>
      ) : null}
      <dl className="er-facts">
        <dt>Release date</dt>
        <dd>{round.released_display ?? "—"}</dd>
        <dt>Plan</dt>
        <dd>{round.plan_round ?? record.early_plan_label}</dd>
        {published || round.applications || round.admitted ? (
          <>
            <dt>Applications</dt>
            <dd className="er-figure">{count(round.applications)}</dd>
            <dt>Admitted</dt>
            <dd className="er-figure">{count(round.admitted)}</dd>
          </>
        ) : null}
        {rate != null ? (
          <>
            <dt>Early admit rate</dt>
            <dd>
              <span className="er-figure">{pct(rate)}</span>{" "}
              {round.rate_label ? <span className="er-label">{round.rate_label}</span> : null}
            </dd>
          </>
        ) : null}
        {round.footnote ? (
          <>
            <dt>{published ? "What’s counted" : "Notes"}</dt>
            <dd>{round.footnote}</dd>
          </>
        ) : null}
        {round.yoy_change ? (
          <>
            <dt>Change from prior year</dt>
            <dd>{round.yoy_change}</dd>
          </>
        ) : null}
        <dt>Source</dt>
        <dd>
          <SourceLink name={round.source_name} url={round.source_url} type={round.source_type} />
        </dd>
      </dl>
    </section>
  );
}

/** The read failed, so say that; never that the school's reports lack the figures. */
function HistoryUnavailable({
  schoolId,
  schoolName,
  heading,
  planFact = null,
}: {
  schoolId: string;
  schoolName: string;
  heading: string;
  planFact?: string | null;
}) {
  return (
    <section aria-labelledby="cds-history" className="acc-section">
      <h2 id="cds-history" className="serif acc-section__title">
        {heading}
      </h2>
      <div className="cd-card er-card">
        {planFact ? <p>{planFact}</p> : null}
        <p>{historyUnavailableNote(schoolName)}</p>
        <p>
          The <Link href={`/schools/${schoolId}`}>{schoolName} archive</Link> lists the reports we hold.
        </p>
      </div>
    </section>
  );
}

function EarlyDecisionHistory({
  schoolId,
  schoolName,
  record,
  data,
}: {
  schoolId: string;
  schoolName: string;
  record: EarlyRoundSchool;
  data: SchoolAcceptanceHistory | null;
}) {
  if (!data) {
    return (
      <HistoryUnavailable
        schoolId={schoolId}
        schoolName={schoolName}
        heading="Early decision in the Common Data Set"
        planFact={record.ed_first_entry_fall != null ? edNewPlanFact(schoolName, record.ed_first_entry_fall) : null}
      />
    );
  }
  const { history, documents } = data;
  if (buildEdHistory(history).years.length === 0) {
    const acceptanceServed = acceptancePageDecision(schoolId, history).kind !== "not-found";
    if (record.ed_first_entry_fall != null) {
      return (
        <section aria-labelledby="cds-history" className="acc-section">
          <h2 id="cds-history" className="serif acc-section__title">
            Early decision in the Common Data Set
          </h2>
          <div className="cd-card er-card">
            <p>{edNewPlanNote(schoolName, record.ed_first_entry_fall)}</p>
            <p>
              {acceptanceServed ? (
                <>
                  See {possessive(schoolName)}{" "}
                  <Link href={acceptanceRatePath(schoolId)}>overall acceptance rate by year</Link>.
                </>
              ) : (
                <>
                  The <Link href={`/schools/${schoolId}`}>{schoolName} archive</Link> has every report we hold.
                </>
              )}
            </p>
          </div>
        </section>
      );
    }
    return (
      <section aria-labelledby="cds-history" className="acc-section">
        <h2 id="cds-history" className="serif acc-section__title">
          Early decision in the Common Data Set
        </h2>
        <div className="cd-card er-card">
          <p>{edMissingNote(schoolName)}</p>
          <p>
            {acceptanceServed ? (
              <>
                The school’s <Link href={acceptanceRatePath(schoolId)}>overall acceptance rate by year</Link> is
                still available.
              </>
            ) : (
              <>
                The school’s <Link href={`/schools/${schoolId}`}>Common Data Set archive</Link> has every report we
                hold.
              </>
            )}{" "}
            We track missing and suspect early decision counts in a{" "}
            <a href={ISSUE_651_URL} target="_blank" rel={externalLinkRel(ISSUE_651_URL)}>
              public issue on GitHub
            </a>
            .
          </p>
        </div>
      </section>
    );
  }
  const tableRows = acceptanceTableRows(buildEdHistory(history), documents);
  const ownNote = latestOwnEdNote(history);
  return (
    <section aria-labelledby="cds-history" className="acc-section">
      <h2 id="cds-history" className="serif acc-section__title">
        {earlyDecisionHeading(schoolName, history)}
      </h2>
      {tableRows.map((entry) => {
        if (entry.kind !== "year" || !entry.row.ed) return null;
        const scope = admissionsScope(schoolId, entry.row.year);
        return scope && <p className="acc-note" key={entry.row.year}>{entry.row.year} · {scope}</p>;
      })}
      <EarlyDecisionChart schoolId={schoolId} schoolName={schoolName} rows={tableRows} />
      <EarlyDecisionTable schoolId={schoolId} schoolName={schoolName} rows={tableRows} />
      {ownNote ? (
        <div className="acc-ed-note">
          <p className="acc-ed-note__from">{earlyDecisionNoteAttribution(ownNote.year)}</p>
          <p>{ownNote.note}</p>
        </div>
      ) : null}
      <p className="acc-note">
        {earlyDecisionSourceNote(schoolName)} Non-ED admit rate is (all admitted − ED admitted) ÷ (all applicants − ED
        applicants), from section C1 of the same report. The Early Index is the ED rate divided by the non-ED rate.
      </p>
    </section>
  );
}

function EarlyActionHistory({
  schoolId,
  schoolName,
  record,
  data,
}: {
  schoolId: string;
  schoolName: string;
  record: EarlyRoundSchool;
  data: SchoolAcceptanceHistory | null;
}) {
  if (!data) {
    return (
      <HistoryUnavailable
        schoolId={schoolId}
        schoolName={schoolName}
        heading={`${possessive(schoolName)} first-year admissions`}
      />
    );
  }
  const history = withoutEd(data.history);
  const { documents } = data;
  const usable = history.years.length > 0;
  return (
    <section aria-labelledby="cds-history" className="acc-section">
      <h2 id="cds-history" className="serif acc-section__title">
        {usable ? sectionHeading(schoolName, history) : `${possessive(schoolName)} first-year admissions`}
      </h2>
      <div className="cd-card er-card">
        <p>{earlyActionCdsNote(schoolName, record)}</p>
        {!usable ? (
          <p>
            We don’t have usable first-year admission counts for recent years yet. The{" "}
            <Link href={`/schools/${schoolId}`}>{schoolName} archive</Link> has every report we hold.
          </p>
        ) : null}
      </div>
      {usable ? (
        <>
          <div style={{ marginTop: 24 }}>
            <AcceptanceRateChart
              schoolName={schoolName}
              rows={lastFive(acceptanceTableRows(history, documents), (row) =>
                row.kind === "year" ? row.row.yearStart : row.yearStart,
              )}
              minYears={EARLY_CHART_MIN_YEARS}
            />
          </div>
          <AcceptanceRateTable
            schoolId={schoolId}
            schoolName={schoolName}
            rows={acceptanceTableRows(history, documents)}
            history={history}
          />
          <p className="acc-note">{sourceNote(schoolName)}</p>
        </>
      ) : null}
    </section>
  );
}

export async function EarlyRoundRoute({ kind, params }: { kind: EarlyRouteKind; params: Promise<Params> }) {
  const { school_id } = await params;
  const schoolId = await resolveRequest(kind, school_id);
  const [page, brandColors, indexEntry] = await Promise.all([
    loadPage(schoolId),
    fetchSchoolBrandColors(schoolId).catch(() => null),
    kind === "early-decision" ? indexEntryOrNull(schoolId) : Promise.resolve(null),
  ]);
  if (!page) notFound();

  const { record, schoolName, data } = page;
  const eaOnly = kind === "early-action";
  const history = data?.history ?? null;
  const reportYears = new Set(
    (data?.documents ?? []).filter((doc) => doc.sub_institutional == null).map((doc) => doc.canonical_year ?? ""),
  );
  const lead = earlyRoundLead(schoolName, record, eaOnly ? null : history, reportYears).join(" ");
  const hubPath = `/schools/${schoolId}`;
  const pagePath = earlyRoundPath(schoolId);
  const pageUrl = `${SITE_ORIGIN}${pagePath}`;
  const latestYear = history?.years[0]?.year ?? null;
  const related = relatedLinks(schoolName, latestYear);
  const accentReadable = headerAccentReadable(deriveInks(brandColors));
  const crumb = earlyRoundCrumb(record);
  const heldOut = heldOutOfIndex(record, indexEntry);
  const title = earlyRoundTitle(schoolName, record, eaOnly || heldOut ? null : history);
  const acceptanceServed = history ? acceptancePageDecision(schoolId, history).kind !== "not-found" : false;
  const hasEdHistory = history ? buildEdHistory(history).years.length > 0 : false;
  const gpaServed = data ? gpaPageDecision(schoolId, data.gpa).kind !== "not-found" : false;

  const jsonLd = [
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Schools", item: `${SITE_ORIGIN}/schools` },
        { "@type": "ListItem", position: 2, name: schoolName, item: `${SITE_ORIGIN}${hubPath}` },
        { "@type": "ListItem", position: 3, name: crumb, item: pageUrl },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "WebPage",
      name: title,
      url: pageUrl,
      dateModified: EARLY_ROUNDS_LAST_VERIFIED,
      about: { "@type": "CollegeOrUniversity", name: schoolName },
      isPartOf: { "@type": "WebSite", name: "Quadfile", url: SITE_ORIGIN },
    },
  ];

  return (
    <div className="mx-auto max-w-5xl px-4 sm:px-6 qf-school-page-wrap">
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
            <span aria-current="page">{crumb}</span>
          </nav>
          <div className="er-meta-row">
            <span className="meta">{earlyRoundKicker(record)}</span>
            <span className="cd-chip cd-chip--solid" title={earlyRoundPlanLabel(record)}>
              {earlyRoundPlanBadge(record)}
            </span>
            <span className="er-stamp">Last verified: {EARLY_ROUNDS_LAST_VERIFIED}</span>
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
            <span style={{ fontStyle: "italic" }}>{earlyRoundHeadingPhrase(record)}</span>
          </h1>
          <div className="cd-archive-lead acc-lead">{lead ? <p>{lead}</p> : null}</div>
        </div>
      </header>

      {indexEntry?.kind === "ranked" ? (
        <IndexStrip row={indexEntry.row} total={indexEntry.total} schoolId={schoolId} />
      ) : indexEntry?.kind === "holdout" && record.ed_first_entry_fall == null ? (
        <HoldoutNote holdout={indexEntry.holdout} documents={data?.documents ?? []} />
      ) : null}

      {record.plan_change_2026_27 ? (
        <aside aria-labelledby="plan-change" className="cd-card er-card">
          <p className="er-card__kicker">
            <span className="cd-chip cd-chip--forest">New plan</span>
          </p>
          <h2 id="plan-change" className="er-card__title">
            New for the 2026–27 cycle
          </h2>
          <p>{record.plan_change_2026_27}</p>
          {record.dec_2025.status === "New plan" && record.dec_2025.source_url ? (
            <p className="er-source-line">
              Source:{" "}
              <SourceLink
                name={record.dec_2025.source_name}
                url={record.dec_2025.source_url}
                type={record.dec_2025.source_type}
              />
            </p>
          ) : null}
        </aside>
      ) : null}

      <Dec2026Card record={record} schoolName={schoolName} />
      <Dec2025Card
        record={record}
        historyNote={
          !data
            ? "We couldn’t load the Common Data Set history below."
            : eaOnly
              ? "Overall first-year admissions history appears below."
              : hasEdHistory
                ? "The Common Data Set history below is the best guide to past years."
                : "What the Common Data Set shows is below."
        }
      />

      {eaOnly ? (
        <EarlyActionHistory schoolId={schoolId} schoolName={schoolName} record={record} data={data} />
      ) : (
        <EarlyDecisionHistory schoolId={schoolId} schoolName={schoolName} record={record} data={data} />
      )}

      <div className="er-index-link">
        <p>
          {eaOnly
            ? `The Quadfile Early Index ranks colleges with binding early rounds and lists ${schoolName} with the other early action schools.`
            : "The Quadfile Early Index compares each college’s binding early decision admit rate with its non-ED admit rate."}
        </p>
        <Link href={eaOnly ? `${EARLY_INDEX_PATH}#early-action` : EARLY_INDEX_PATH}>
          See all ranked schools on the Quadfile Early Index →
        </Link>
      </div>

      <nav aria-label={`More on ${schoolName}`} className="acc-related">
        <Link href={hubPath}>{related.hub}</Link>
        {acceptanceServed ? (
          <Link href={acceptanceRatePath(schoolId)}>{possessive(schoolName)} acceptance rate</Link>
        ) : null}
        {gpaServed ? <Link href={gpaPath(schoolId)}>{possessive(schoolName)} enrolled first-year GPA</Link> : null}
        {latestYear && related.latest ? (
          <Link href={`/schools/${schoolId}/${latestYear}`}>{related.latest}</Link>
        ) : null}
      </nav>
    </div>
  );
}
