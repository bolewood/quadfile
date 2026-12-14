"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useState } from "react";
import { trackDownload, trackEvent } from "@/lib/analytics";
import {
  DEFAULT_MATCH_FILTERS,
  groupByScoreBand,
  rankMatchSchoolsByBand,
  rankedSchoolsCsv,
  type CarnegieBucket,
  type MatchBuilderSchool,
  type MatchFilters,
  type Region,
  type SchoolControl,
  type ScoreBandSort,
  type TestPolicySignal,
} from "@/lib/list-builder";
import { decodeProfileCode, encodeProfileCode, resolveMatchShareCode } from "@/lib/savecode";
import {
  ESTIMATED_PERCENTILE_NOTE,
  SCORE_BAND_SEQUENCE,
  scoreBandLabel,
  scoreBandSubtitle,
  type ScoreBand,
  type StudentProfile,
} from "@/lib/positioning";
import { matchSharePath } from "@/lib/share";
import { formatScoreBandSummary, scoreBandCountsFromGroups } from "@/lib/match-share";
import { ShareButton } from "./ShareButton";
import { SchoolListItem } from "./SchoolListItem";
import { SITE_NAME } from "@/lib/site";
import { trackShortlistOpen, trackShortlistPin } from "@/lib/shortlist-analytics";
import { MAX_PINS, shortlistHref, toggleShortlistKey } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

const SHARE_NOTICE =
  "Scores stay in this browser unless you share this link — it encodes your entered scores and GPA so anyone who opens it can view them.";
const STORAGE_KEY = "cdfyi.matchProfile.v1";
const FULL_NOTE = `Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`;

function bandSectionId(band: ScoreBand): string {
  return `match-band-${band.replace(/_/g, "-")}`;
}

type MatchProfile = StudentProfile & {
  // Legacy fields kept optional for passive backward-compatible parsing of
  // previously saved cdfyi.matchProfile.v1 localStorage entries.
  state?: string;
  intendedMajor?: string;
  savedAt?: string;
};

function numberFromInput(value: string): number | undefined {
  if (value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function sameAcademicProfile(a: MatchProfile, b: MatchProfile): boolean {
  return (
    (a.gpa ?? null) === (b.gpa ?? null) &&
    (a.gpaScale ?? "unknown") === (b.gpaScale ?? "unknown") &&
    (a.sat ?? null) === (b.sat ?? null) &&
    (a.act ?? null) === (b.act ?? null)
  );
}

function stripShareCodeFromUrl() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("code")) return;
  url.searchParams.delete("code");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

function downloadCsv(filename: string, contents: string) {
  const blob = new Blob([contents], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function formatGpaScaleTag(scale: StudentProfile["gpaScale"]): string {
  if (scale === "weighted") return "weighted";
  if (scale === "unweighted_4") return "unweighted 4.0";
  return "scale unspecified";
}

export const MATCH_WHOLE_COLLEGE_NOTE =
  "Acceptance rates here are for the whole college. At some colleges, programs such as nursing or engineering admit separately and can be more competitive.";

export function MatchListBuilder({
  schools,
  initialCode,
  brandColors,
  browseCount,
}: {
  schools: MatchBuilderSchool[];
  initialCode?: string;
  brandColors?: Record<string, string[]>;
  /** How many four-year colleges /browse orders (from its dataset manifest). */
  browseCount?: number;
}) {
  const [savedProfile, setSavedProfile] = useState<MatchProfile | null>(null);
  const [sharedProfile, setSharedProfile] = useState<MatchProfile | null>(null);
  const [undoSaved, setUndoSaved] = useState<MatchProfile | null>(null);
  const [gpaInput, setGpaInput] = useState("");
  const [gpaScaleInput, setGpaScaleInput] = useState<NonNullable<StudentProfile["gpaScale"]>>("unknown");
  const [satInput, setSatInput] = useState("");
  const [actInput, setActInput] = useState("");
  const [filters, setFilters] = useState<MatchFilters>(DEFAULT_MATCH_FILTERS);
  const [sortBy, setSortBy] = useState<ScoreBandSort>("position");
  const [onlyShortlist, setOnlyShortlist] = useState(false);
  const [scopedFromShortlist, setScopedFromShortlist] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const filterFormId = useId();
  // The shared browser-local shortlist: school slugs only. Scores, GPA and
  // comparison results stay in this page's own key and never go into it.
  const shortlist = useShortlist();
  const [pinNotice, setPinNotice] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [fullClicks, setFullClicks] = useState(0);
  const shortlistFull = shortlist.length >= MAX_PINS;
  const profile = sharedProfile ?? savedProfile;

  function syncInputs(next: MatchProfile | null) {
    setGpaInput(next?.gpa != null ? String(next.gpa) : "");
    setGpaScaleInput(next?.gpaScale ?? "unknown");
    setSatInput(next?.sat != null ? String(next.sat) : "");
    setActInput(next?.act != null ? String(next.act) : "");
  }

  function togglePin(schoolId: string, schoolName: string) {
    const res = toggleShortlistKey(schoolId);
    trackShortlistPin("match", res.action, res.keys.length);
    if (res.action === "full") {
      const next = fullClicks + 1;
      setFullClicks(next);
      setPinNotice(`${FULL_NOTE}${next % 2 ? "" : "\u00a0"}`);
      return;
    }
    setFullClicks(0);
    setPinNotice(
      res.action === "pin"
        ? `Added ${schoolName}. ${res.keys.length} on your shortlist.`
        : `Removed ${schoolName} from your shortlist.`,
    );
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("scope") === "shortlist") {
      setOnlyShortlist(true);
      setScopedFromShortlist(true);
    }

    let localSaved: MatchProfile | null = null;
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      try {
        localSaved = JSON.parse(raw) as MatchProfile;
      } catch {
        window.localStorage.removeItem(STORAGE_KEY);
      }
    }
    setSavedProfile(localSaved);

    const shareCode = resolveMatchShareCode(initialCode, window.location.search);
    if (shareCode) {
      const decoded = decodeProfileCode(shareCode);
      if (decoded) {
        if (localSaved && sameAcademicProfile(decoded, localSaved)) {
          setSharedProfile(null);
          syncInputs(localSaved);
        } else {
          setSharedProfile(decoded);
          syncInputs(decoded);
        }
        return;
      }
    }

    setSharedProfile(null);
    syncInputs(localSaved);
  }, [initialCode]);

  const hasScoreInput = profile?.sat != null || profile?.act != null;
  const hasBothTests = profile?.sat != null && profile?.act != null;
  const baseRanked = useMemo(
    () => (profile && hasScoreInput ? rankMatchSchoolsByBand(profile, schools, filters, sortBy) : []),
    [filters, hasScoreInput, profile, schools, sortBy],
  );
  const shortlistSet = useMemo(() => new Set(shortlist), [shortlist]);
  const schoolIdSet = useMemo(() => new Set(schools.map((s) => s.schoolId)), [schools]);
  const shortlistedInMatchCount = shortlist.filter((slug) => schoolIdSet.has(slug)).length;
  const ranked = useMemo(
    () => (onlyShortlist && shortlist.length > 0 ? baseRanked.filter((s) => shortlistSet.has(s.schoolId)) : baseRanked),
    [baseRanked, onlyShortlist, shortlist.length, shortlistSet],
  );
  const grouped = useMemo(() => groupByScoreBand(ranked), [ranked]);
  const bandSummaries = useMemo(
    () =>
      SCORE_BAND_SEQUENCE.map((band) => ({
        band,
        count: grouped[band].length,
        id: bandSectionId(band),
      })),
    [grouped],
  );
  const shareCode = profile ? encodeProfileCode(profile) : null;
  const summaryText = useMemo(
    () =>
      formatScoreBandSummary(
        scoreBandCountsFromGroups(
          groupByScoreBand(
            profile && hasScoreInput
              ? rankMatchSchoolsByBand(profile, schools, DEFAULT_MATCH_FILTERS, "position")
              : [],
          ),
        ),
      ),
    [hasScoreInput, profile, schools],
  );

  function onProfileSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: MatchProfile = {
      gpa: numberFromInput(gpaInput),
      sat: numberFromInput(satInput),
      act: numberFromInput(actInput),
      gpaScale: gpaScaleInput,
      savedAt: new Date().toISOString(),
    };
    if (sharedProfile !== null && savedProfile !== null) {
      setUndoSaved(savedProfile);
    } else {
      setUndoSaved(null);
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setSavedProfile(next);
    setSharedProfile(null);
    stripShareCodeFromUrl();
    setActionNotice("Updated your Match scores in this browser.");
    trackEvent("match_profile_entered", {
      has_gpa: next.gpa != null,
      has_sat: next.sat != null,
      has_act: next.act != null,
    });
  }

  function onClearScores() {
    window.localStorage.removeItem(STORAGE_KEY);
    setSavedProfile(null);
    setSharedProfile(null);
    setUndoSaved(null);
    syncInputs(null);
    stripShareCodeFromUrl();
    setActionNotice("Cleared your saved scores from this browser.");
  }

  function onSaveShared() {
    if (!sharedProfile) return;
    const next: MatchProfile = { ...sharedProfile, savedAt: new Date().toISOString() };
    if (savedProfile !== null) {
      setUndoSaved(savedProfile);
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setSavedProfile(next);
    setSharedProfile(null);
    stripShareCodeFromUrl();
    setActionNotice("Saved shared scores to this browser.");
  }

  function onOpenSaved() {
    setSharedProfile(null);
    setUndoSaved(null);
    syncInputs(savedProfile);
    stripShareCodeFromUrl();
    setActionNotice(savedProfile ? "Returned to your saved scores." : "Cleared the shared score link.");
  }

  function onUndoReplace() {
    if (!undoSaved) return;
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(undoSaved));
    setSavedProfile(undoSaved);
    syncInputs(undoSaved);
    setUndoSaved(null);
    setActionNotice("Restored your previous saved scores.");
  }

  function clearShortlistScope() {
    setOnlyShortlist(false);
    setScopedFromShortlist(false);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("scope")) {
        url.searchParams.delete("scope");
        window.history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
    }
  }

  function resetFilters() {
    setFilters(DEFAULT_MATCH_FILTERS);
    setSortBy("position");
    clearShortlistScope();
  }

  return (
    <div className="match-builder">
      <aside className="match-builder__panel">
        <div className="meta">Your scores</div>
        <form className="match-form" onSubmit={onProfileSubmit}>
          <label>
            <span>SAT composite</span>
            <input
              name="sat"
              type="number"
              inputMode="numeric"
              min="400"
              max="1600"
              step="10"
              value={satInput}
              onChange={(e) => setSatInput(e.target.value)}
            />
          </label>
          <label>
            <span>ACT composite</span>
            <input
              name="act"
              type="number"
              inputMode="numeric"
              min="1"
              max="36"
              step="1"
              value={actInput}
              onChange={(e) => setActInput(e.target.value)}
            />
          </label>
          <label>
            <span>GPA (reference only)</span>
            <input
              name="gpa"
              type="number"
              inputMode="decimal"
              min="0"
              max="5"
              step="0.01"
              value={gpaInput}
              onChange={(e) => setGpaInput(e.target.value)}
            />
          </label>
          <label>
            <span>GPA scale</span>
            <select
              name="gpaScale"
              value={gpaScaleInput}
              onChange={(e) => setGpaScaleInput(e.target.value as NonNullable<StudentProfile["gpaScale"]>)}
            >
              <option value="unknown">Unknown</option>
              <option value="unweighted_4">Unweighted 4.0</option>
              <option value="weighted">Weighted</option>
            </select>
          </label>
          <p className="match-form__gpa-note">
            GPA is optional reference only — shown beside school averages and never alters grouping or sort order because school scales vary.
          </p>
          <div className="match-form__actions">
            <button className="cd-btn" type="submit">
              Compare scores
            </button>
            {profile ? (
              <button className="cd-btn cd-btn--ghost" type="button" onClick={onClearScores}>
                Clear scores
              </button>
            ) : null}
          </div>
          <p className="match-form__privacy">
            Saved locally in this browser only — never stored on Quadfile servers. Shared links encode entered scores so anyone with the link can view them.
          </p>
        </form>
        <p className="match-browse-note">
          Exploring by major, net price, or campus life?{" "}
          <Link href="/browse">
            Explore all{browseCount ? <> <span className="nums">{browseCount.toLocaleString("en-US")}</span></> : null}{" "}
            four-year colleges in Browse <span aria-hidden="true">→</span>
          </Link>
        </p>

        <button
          type="button"
          className="cd-btn cd-btn--ghost match-filter-toggle"
          aria-expanded={mobileFiltersOpen}
          aria-controls={filterFormId}
          onClick={() => setMobileFiltersOpen((v) => !v)}
        >
          {mobileFiltersOpen ? "Hide filters & sorting" : "Filters & sorting"}
        </button>

        <form
          id={filterFormId}
          className="match-filter-form rule"
          data-mobile-open={mobileFiltersOpen ? "true" : "false"}
          onSubmit={(e) => e.preventDefault()}
        >
          <div className="meta">Filters & sorting</div>
          <label>
            <span>School type</span>
            <select
              name="control"
              value={filters.control}
              onChange={(e) => setFilters((c) => ({ ...c, control: e.target.value as MatchFilters["control"] }))}
            >
              <option value="all">All</option>
              <option value={"public" as SchoolControl}>Public</option>
              <option value={"private_nonprofit" as SchoolControl}>Private nonprofit</option>
              <option value={"private_for_profit" as SchoolControl}>Private for-profit</option>
            </select>
          </label>
          <label>
            <span>School region</span>
            <select
              name="region"
              value={filters.region}
              onChange={(e) => setFilters((c) => ({ ...c, region: e.target.value as "all" | Region }))}
            >
              <option value="all">All</option>
              <option value="northeast">Northeast</option>
              <option value="midwest">Midwest</option>
              <option value="south">South</option>
              <option value="west">West</option>
            </select>
          </label>
          <label>
            <span>Admit rate</span>
            <select
              name="admitRate"
              value={filters.admitRate}
              onChange={(e) => setFilters((c) => ({ ...c, admitRate: e.target.value as MatchFilters["admitRate"] }))}
            >
              <option value="all">All</option>
              <option value="under_25">Under 25%</option>
              <option value="25_50">25 to under 50%</option>
              <option value="50_plus">50%+</option>
            </select>
          </label>
          <label>
            <span>Tests</span>
            <select
              name="testPolicy"
              value={filters.testPolicy}
              onChange={(e) => setFilters((c) => ({ ...c, testPolicy: e.target.value as "all" | TestPolicySignal }))}
            >
              <option value="all">All</option>
              <option value="effective_optional">Effective optional</option>
              <option value="high_submit">High submit</option>
              <option value="mostly_non_submitters">Mostly non-submitters</option>
            </select>
          </label>
          <label>
            <span>Sort within groups</span>
            <select
              name="sort"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as ScoreBandSort)}
            >
              <option value="position">Score position, then admit rate</option>
              <option value="admit_rate_desc">Admit rate (highest first)</option>
              <option value="admit_rate_asc">Admit rate (lowest first)</option>
              <option value="name">School name (A–Z)</option>
            </select>
          </label>
          <label>
            <span>Carnegie</span>
            <select
              name="carnegie"
              value={filters.carnegie}
              onChange={(e) => setFilters((c) => ({ ...c, carnegie: e.target.value as "all" | CarnegieBucket }))}
            >
              <option value="all">All</option>
              <option value="doctoral">Doctoral</option>
              <option value="masters">Master's</option>
              <option value="baccalaureate">Baccalaureate</option>
              <option value="associates">Associates</option>
              <option value="special_focus">Special focus</option>
            </select>
          </label>
          <label className="match-checkbox">
            <input
              name="currentOnly"
              type="checkbox"
              checked={filters.currentOnly}
              onChange={(e) => setFilters((c) => ({ ...c, currentOnly: e.target.checked }))}
            />
            <span>Latest CDS cycle only</span>
          </label>
          <label className="match-checkbox">
            <input
              name="onlyShortlist"
              type="checkbox"
              checked={onlyShortlist && shortlist.length > 0}
              disabled={shortlist.length === 0}
              onChange={(e) => setOnlyShortlist(e.target.checked)}
            />
            <span>
              Only my saved shortlist{shortlist.length > 0 ? ` (${shortlist.length})` : ""}
            </span>
          </label>
        </form>

        <div className="match-actions rule">
          <button
            className="cd-btn cd-btn--ghost"
            type="button"
            onClick={() => {
              downloadCsv("quadfile-match-list.csv", rankedSchoolsCsv(ranked));
              trackDownload({
                surface: "match_builder",
                fileType: "csv",
                item: "ranked_match_list",
                rowCount: ranked.length,
              });
            }}
            disabled={ranked.length === 0}
          >
            Export CSV
          </button>
          <button
            className="cd-btn cd-btn--ghost"
            type="button"
            onClick={() => {
              trackEvent("match_print_clicked", { ranked_count: ranked.length });
              window.print();
            }}
          >
            Print
          </button>
          <ShareButton
            surface="match"
            title={`${SITE_NAME} Match comparison`}
            path={shareCode ? matchSharePath(shareCode) : undefined}
            onLinkShared={() => trackEvent("match_share_copied", { ranked_count: ranked.length })}
            align="start"
            notice={SHARE_NOTICE}
            summary={hasScoreInput ? { label: "Copy summary", text: summaryText } : undefined}
            disabled={!shareCode}
          />
          {shareCode ? <div className="match-code mono">{shareCode}</div> : null}
          {shareCode ? (
            <p className="match-share-note" style={{ margin: 0, fontSize: 12, color: "var(--ink-2)" }}>
              {SHARE_NOTICE}
            </p>
          ) : null}
          <p className="match-csv-note">
            CSV export keeps legacy counselor compatibility columns (<Link href="/methodology/positioning#legacy-fields">details</Link>).
          </p>
        </div>
      </aside>

      <section className="match-builder__results">
        <div className="match-results-head">
          <div>
            <div className="meta">Score comparison</div>
            <h2 className="serif">Colleges grouped by published score range.</h2>
          </div>
          <div className="match-results-count mono">
            {hasScoreInput ? `${ranked.length} ${ranked.length === 1 ? "school" : "schools"}` : "Enter SAT or ACT"}
          </div>
        </div>
        {sharedProfile ? (
          <div className="match-shared-banner" data-testid="match-shared-banner" role="region" aria-label="Shared score link">
            <p>
              {savedProfile
                ? "You’re viewing a shared score link. Your own saved scores on this browser are untouched."
                : "You’re viewing a shared score link. Nothing has been saved to this browser yet."}
            </p>
            <div className="match-shared-banner__actions">
              <button type="button" className="cd-btn" onClick={onSaveShared}>
                {savedProfile ? "Replace my saved scores" : "Save to this browser"}
              </button>
              <button type="button" className="cd-btn cd-btn--ghost" onClick={onOpenSaved}>
                {savedProfile ? "Open my saved scores" : "Start fresh"}
              </button>
            </div>
          </div>
        ) : undoSaved ? (
          <div className="match-shared-banner" data-testid="match-undo-banner" role="region" aria-label="Replaced saved scores">
            <p>Replaced your previously saved Match scores in this browser.</p>
            <div className="match-shared-banner__actions">
              <button type="button" className="cd-btn cd-btn--ghost" onClick={onUndoReplace}>
                Undo
              </button>
            </div>
          </div>
        ) : null}
        {(onlyShortlist && shortlist.length > 0) || scopedFromShortlist ? (
          <div className="match-scope-banner" data-testid="match-shortlist-scope-banner" role="region" aria-label="Shortlist filter status">
            {onlyShortlist && shortlist.length > 0 ? (
              <>
                <p>
                  <strong>
                    Scoped to your {shortlist.length} saved {shortlist.length === 1 ? "college" : "colleges"}.
                  </strong>{" "}
                  {!hasScoreInput
                    ? "Enter an SAT or ACT score on the left to compare your shortlisted colleges against published score ranges."
                    : shortlistedInMatchCount < shortlist.length
                      ? `${shortlistedInMatchCount} of ${shortlist.length} shortlisted colleges publish Common Data Set score data in Match.`
                      : "Showing only colleges from your saved shortlist."}
                </p>
                <div className="match-shared-banner__actions">
                  <button type="button" className="cd-btn cd-btn--ghost" onClick={clearShortlistScope}>
                    Show all colleges
                  </button>
                  <Link href="/browse?view=shortlist" className="cd-btn cd-btn--ghost">
                    ← Back to Shortlist
                  </Link>
                </div>
              </>
            ) : (
              <>
                <p>
                  No shortlisted colleges are saved in this browser yet, so all colleges in Match will be shown once you enter scores.
                </p>
                <div className="match-shared-banner__actions">
                  <Link href="/browse" className="cd-btn cd-btn--ghost">
                    Explore Browse
                  </Link>
                  <button type="button" className="cd-btn cd-btn--ghost" onClick={clearShortlistScope}>
                    Dismiss
                  </button>
                </div>
              </>
            )}
          </div>
        ) : null}
        <p className="match-shortlist-link mono" data-testid="match-shortlist-link">
          {shortlist.length > 0 ? (
            <Link href={shortlistHref(shortlist.length)} onClick={() => trackShortlistOpen("match", shortlist.length)}>
              Your shortlist (<span className="nums">{shortlist.length}</span>) <span aria-hidden="true">→</span>{" "}
              {shortlist.length === 1
                ? "Open Browse to add more schools"
                : "Compare cost, outcomes and campus life side by side"}
            </Link>
          ) : null}
        </p>
        {fullClicks > 0 && shortlistFull ? (
          <p className="match-full-note" data-testid="match-full-note">
            {FULL_NOTE}
          </p>
        ) : null}
        <p className="sr-only" role="status" aria-live="polite">
          {pinNotice || actionNotice}
        </p>
        <div className="match-scope-note">
          <p style={{ margin: 0 }}>
            <strong>How grouping works:</strong> Each college publishes a 25th to 75th percentile score range for enrolled first-years who submitted scores — the middle 50% of submitters. Scores strictly above the 75th percentile appear in{" "}
            <em>Above the middle 50%</em>; scores from the 25th through the 75th percentile (inclusive) appear in{" "}
            <em>Within the middle 50%</em>. Historical whole-college admit rates are shown beside score ranges, never blended into admission odds. {MATCH_WHOLE_COLLEGE_NOTE}{" "}
            {ESTIMATED_PERCENTILE_NOTE} <Link href="/methodology/positioning">Read positioning methodology</Link>
          </p>
          {hasBothTests ? (
            <p className="match-scope-subnote" data-testid="match-dual-exam-note">
              <strong>Both SAT and ACT entered:</strong> Each college is grouped by whichever comparable exam places your score higher (Above the middle 50%, then Within, then Below), and every row notes which test determined its group.
            </p>
          ) : null}
          {profile?.gpa != null ? (
            <p className="match-scope-subnote" data-testid="match-gpa-note">
              <strong>GPA reference (<span className="nums">{profile.gpa}</span>, {formatGpaScaleTag(profile.gpaScale)}):</strong> Does not score or sort results.
            </p>
          ) : null}
        </div>

        {!hasScoreInput ? (
          <div className="match-empty cd-card cd-card--cut">
            <p>Add an SAT or ACT score to compare colleges against published Common Data Set score bands and view historical admit rates alongside them.</p>
          </div>
        ) : ranked.length === 0 ? (
          <div className="match-empty cd-card cd-card--cut" data-testid="match-empty-filtered">
            <p>No colleges match all of your active filters.</p>
            <button type="button" className="cd-btn cd-btn--ghost" style={{ marginTop: 12 }} onClick={resetFilters}>
              Reset filters
            </button>
          </div>
        ) : (
          <>
            <nav className="match-band-summary" aria-label="Score range groups">
              {bandSummaries.map(({ band, count, id }) => {
                const className = `match-band-summary__item match-band-summary__item--${band}`;
                const contents = (
                  <>
                    <span className="match-band-summary__count mono nums">{count}</span>
                    <span>{scoreBandLabel(band)}</span>
                  </>
                );
                return count > 0 ? (
                  <a key={band} href={`#${id}`} className={className}>
                    {contents}
                  </a>
                ) : (
                  <span key={band} className={`${className} match-band-summary__item--empty`}>
                    {contents}
                  </span>
                );
              })}
            </nav>

            {SCORE_BAND_SEQUENCE.map((band) => {
              const rows = grouped[band];
              if (rows.length === 0) return null;
              return (
                <section
                  key={band}
                  id={bandSectionId(band)}
                  className={`match-band-group match-band-group--${band}`}
                >
                  <div className="match-band-group__head">
                    <div className="match-band-group__head-text">
                      <h3 className="serif">{scoreBandLabel(band)}</h3>
                      <p className="match-band-group__sub">{scoreBandSubtitle(band)}</p>
                    </div>
                    <span className="mono nums">{rows.length} {rows.length === 1 ? "college" : "colleges"}</span>
                  </div>
                  <div className="match-band-group__rows">
                    {rows.map((school) => (
                      <SchoolListItem
                        key={school.documentId}
                        school={school}
                        enteredGpa={profile?.gpa}
                        enteredGpaScale={profile?.gpaScale}
                        hasBothTests={hasBothTests}
                        brandColors={brandColors?.[school.schoolId]}
                        pinned={shortlist.includes(school.schoolId)}
                        full={shortlistFull && !shortlist.includes(school.schoolId)}
                        onTogglePin={() => togglePin(school.schoolId, school.schoolName)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </>
        )}
      </section>
    </div>
  );
}
