"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { trackDownload, trackEvent } from "@/lib/analytics";
import {
  DEFAULT_MATCH_FILTERS,
  groupRankedSchools,
  rankMatchSchools,
  rankedSchoolsCsv,
  type CarnegieBucket,
  type MatchBuilderSchool,
  type MatchFilters,
  type Region,
  type SchoolControl,
  type TestPolicySignal,
} from "@/lib/list-builder";
import { decodeProfileCode, encodeProfileCode, resolveMatchShareCode } from "@/lib/savecode";
import {
  ESTIMATED_PERCENTILE_NOTE,
  academicFitLabel,
  academicFitSubtitle,
  type AcademicFit,
  type StudentProfile,
} from "@/lib/positioning";
import { matchSharePath } from "@/lib/share";
import { countsFromGroups, formatMatchSummary } from "@/lib/match-share";
import { ShareButton } from "./ShareButton";
import { SchoolListItem } from "./SchoolListItem";
import { SITE_NAME } from "@/lib/site";
import { trackShortlistOpen, trackShortlistPin } from "@/lib/shortlist-analytics";
import { MAX_PINS, shortlistHref, toggleShortlistKey } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

const SHARE_NOTICE = "Anyone with this link can open this Match profile.";
const STORAGE_KEY = "cdfyi.matchProfile.v1";
const FULL_NOTE = `Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`;
const ACADEMIC_FIT_SEQUENCE: AcademicFit[] = [
  "strong_academic_fit",
  "above_range",
  "in_range",
  "below_range",
  "unknown",
];

function fitSectionId(fit: AcademicFit): string {
  return `match-fit-${fit.replace(/_/g, "-")}`;
}

type MatchProfile = StudentProfile & {
  // Legacy fields kept optional for passive backward-compatible parsing of
  // previously saved cdfyi.matchProfile.v1 localStorage entries.
  state?: string;
  intendedMajor?: string;
  savedAt?: string;
};

function numberOrUndefined(value: FormDataEntryValue | null): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function selectValue<T extends string>(value: FormDataEntryValue | null, fallback: T): T {
  return typeof value === "string" && value ? (value as T) : fallback;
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
  const [profile, setProfile] = useState<MatchProfile | null>(null);
  const [filters, setFilters] = useState<MatchFilters>(DEFAULT_MATCH_FILTERS);
  // The shared browser-local shortlist: school slugs only. Scores, GPA and fit
  // labels stay in this page's own profile key and never go into it.
  const shortlist = useShortlist();
  const [pinNotice, setPinNotice] = useState("");
  // Clicks on "+ Shortlist" while the list is full. The visible note shows
  // from the first; each repeat changes the live text so it is heard again.
  const [fullClicks, setFullClicks] = useState(0);
  const shortlistFull = shortlist.length >= MAX_PINS;

  function togglePin(schoolId: string, schoolName: string) {
    const res = toggleShortlistKey(schoolId);
    trackShortlistPin("match", res.action, res.keys.length);
    if (res.action === "full") {
      const next = fullClicks + 1;
      setFullClicks(next);
      // A trailing no-break space on alternate clicks: same words, new text.
      setPinNotice(`${FULL_NOTE}${next % 2 ? "" : " "}`);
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
    const shareCode = resolveMatchShareCode(initialCode, window.location.search);
    if (shareCode) {
      const decoded = decodeProfileCode(shareCode);
      if (decoded) {
        const next = { ...decoded, savedAt: new Date().toISOString() };
        setProfile(next);
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        return;
      }
    }

    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    try {
      setProfile(JSON.parse(raw) as MatchProfile);
    } catch {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, [initialCode]);

  const hasScoreInput = profile?.sat != null || profile?.act != null;
  const ranked = useMemo(
    () => (profile && hasScoreInput ? rankMatchSchools(profile, schools, filters) : []),
    [filters, hasScoreInput, profile, schools],
  );
  const grouped = useMemo(() => groupRankedSchools(ranked), [ranked]);
  const fitSummaries = useMemo(
    () =>
      ACADEMIC_FIT_SEQUENCE.map((fit) => ({
        fit,
        count: grouped[fit].length,
        id: fitSectionId(fit),
      })),
    [grouped],
  );
  const shareCode = profile ? encodeProfileCode(profile) : null;
  // The copied summary is computed from default filters only: transient
  // client-side filter state is not reproducible from the shared URL.
  const summaryText = useMemo(
    () =>
      formatMatchSummary(
        countsFromGroups(
          groupRankedSchools(
            profile && hasScoreInput
              ? rankMatchSchools(profile, schools, DEFAULT_MATCH_FILTERS)
              : [],
          ),
        ),
      ),
    [hasScoreInput, profile, schools],
  );

  function onProfileSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: MatchProfile = {
      gpa: numberOrUndefined(form.get("gpa")),
      sat: numberOrUndefined(form.get("sat")),
      act: numberOrUndefined(form.get("act")),
      gpaScale: selectValue<NonNullable<StudentProfile["gpaScale"]>>(form.get("gpaScale"), "unknown"),
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setProfile(next);
    trackEvent("match_profile_entered", {
      has_gpa: next.gpa != null,
      has_sat: next.sat != null,
      has_act: next.act != null,
    });
  }

  function onFilterChange(event: React.ChangeEvent<HTMLFormElement>) {
    const form = new FormData(event.currentTarget);
    setFilters({
      control: selectValue<MatchFilters["control"]>(form.get("control"), "all"),
      region: selectValue<"all" | Region>(form.get("region"), "all"),
      admitRate: selectValue<MatchFilters["admitRate"]>(form.get("admitRate"), "all"),
      testPolicy: selectValue<"all" | TestPolicySignal>(form.get("testPolicy"), "all"),
      currentOnly: form.get("currentOnly") === "on",
      carnegie: selectValue<"all" | CarnegieBucket>(form.get("carnegie"), "all"),
      sort: selectValue<MatchFilters["sort"]>(form.get("sort"), "fit"),
    });
  }

  return (
    <div className="match-builder">
      <aside className="match-builder__panel">
        <div className="meta">Student profile</div>
        <form className="match-form" onSubmit={onProfileSubmit}>
          <label>
            <span>GPA</span>
            <input name="gpa" type="number" inputMode="decimal" min="0" max="5" step="0.01" defaultValue={profile?.gpa ?? ""} />
          </label>
          <label>
            <span>GPA scale</span>
            <select name="gpaScale" defaultValue={profile?.gpaScale ?? "unknown"}>
              <option value="unknown">Unknown</option>
              <option value="unweighted_4">Unweighted 4.0</option>
              <option value="weighted">Weighted</option>
            </select>
          </label>
          <label>
            <span>SAT</span>
            <input name="sat" type="number" inputMode="numeric" min="400" max="1600" step="10" defaultValue={profile?.sat ?? ""} />
          </label>
          <label>
            <span>ACT</span>
            <input name="act" type="number" inputMode="numeric" min="1" max="36" step="1" defaultValue={profile?.act ?? ""} />
          </label>
          <button className="cd-btn" type="submit">
            Rank schools
          </button>
        </form>
        <p className="match-browse-note">
          Looking by major, cost or campus life?{" "}
          <Link href="/browse">
            Explore all{browseCount ? <> <span className="nums">{browseCount.toLocaleString("en-US")}</span></> : null} four-year
            colleges in Browse <span aria-hidden="true">→</span>
          </Link>
        </p>

        <form className="match-filter-form rule" onChange={onFilterChange}>
          <div className="meta">Filters</div>
          <label>
            <span>School type</span>
            <select name="control" defaultValue={filters.control}>
              <option value="all">All</option>
              <option value={"public" as SchoolControl}>Public</option>
              <option value={"private_nonprofit" as SchoolControl}>Private nonprofit</option>
              <option value={"private_for_profit" as SchoolControl}>Private for-profit</option>
            </select>
          </label>
          <label>
            <span>School region</span>
            <select name="region" defaultValue={filters.region}>
              <option value="all">All</option>
              <option value="northeast">Northeast</option>
              <option value="midwest">Midwest</option>
              <option value="south">South</option>
              <option value="west">West</option>
            </select>
          </label>
          <label>
            <span>Admit rate</span>
            <select name="admitRate" defaultValue={filters.admitRate}>
              <option value="all">All</option>
              <option value="under_25">Under 25%</option>
              <option value="25_50">25-50%</option>
              <option value="50_plus">50%+</option>
            </select>
          </label>
          <label>
            <span>Tests</span>
            <select name="testPolicy" defaultValue={filters.testPolicy}>
              <option value="all">All</option>
              <option value="effective_optional">Effective optional</option>
              <option value="high_submit">High submit</option>
              <option value="mostly_non_submitters">Mostly non-submitters</option>
            </select>
          </label>
          <label>
            <span>Sort</span>
            <select name="sort" defaultValue={filters.sort}>
              <option value="fit">Fit strength</option>
              <option value="admit_rate">Admit rate</option>
              <option value="name">Name</option>
            </select>
          </label>
          <label>
            <span>Carnegie</span>
            <select name="carnegie" defaultValue={filters.carnegie}>
              <option value="all">All</option>
              <option value="doctoral">Doctoral</option>
              <option value="masters">Master's</option>
              <option value="baccalaureate">Baccalaureate</option>
              <option value="associates">Associates</option>
              <option value="special_focus">Special focus</option>
            </select>
          </label>
          <label className="match-checkbox">
            <input name="currentOnly" type="checkbox" defaultChecked={filters.currentOnly} />
            <span>Latest CDS cycle only</span>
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
            title={`${SITE_NAME} match list`}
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
        </div>
      </aside>

      <section className="match-builder__results">
        <div className="match-results-head">
          <div>
            <div className="meta">Ranked list</div>
            <h2 className="serif">Schools grouped by academic fit.</h2>
          </div>
          <div className="match-results-count mono">
            {hasScoreInput ? `${ranked.length} schools` : "Enter SAT or ACT"}
          </div>
        </div>
        {/* Always rendered: empty in the server HTML, its line reserved by CSS
            for a returning visitor (<html data-shortlist>), so the link
            arriving after hydration moves nothing below it. */}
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
          {pinNotice}
        </p>
        <p className="match-scope-note">
          Schools are grouped using campus-wide admit rates and test-score ranges for enrolled first-years from each school's Common Data Set. {MATCH_WHOLE_COLLEGE_NOTE}{" "}
          {ESTIMATED_PERCENTILE_NOTE}{" "}
          <Link href="/methodology/positioning">How academic fit works</Link>
        </p>

        {!hasScoreInput ? (
          <div className="match-empty cd-card cd-card--cut">
            <p>Add a SAT or ACT score to rank schools against published CDS score bands.</p>
          </div>
        ) : (
          <>
            <nav className="match-fit-summary" aria-label="Academic fit sections">
              {fitSummaries.map(({ fit, count, id }) => {
                const className = `match-fit-summary__item match-fit-summary__item--${fit}`;
                const contents = (
                  <>
                    <span className="match-fit-summary__count mono">{count}</span>
                    <span>{academicFitLabel(fit)}</span>
                  </>
                );
                return count > 0 ? (
                  <a key={fit} href={`#${id}`} className={className}>
                    {contents}
                  </a>
                ) : (
                  <span key={fit} className={`${className} match-fit-summary__item--empty`}>
                    {contents}
                  </span>
                );
              })}
            </nav>

            {ACADEMIC_FIT_SEQUENCE.map((fit) => {
              const rows = grouped[fit];
              if (rows.length === 0) return null;
              return (
                <section
                  key={fit}
                  id={fitSectionId(fit)}
                  className={`match-tier-group match-tier-group--${fit}`}
                >
                  <div className="match-tier-group__head">
                    <div className="match-tier-group__head-text">
                      <h3 className="serif">{academicFitLabel(fit)}</h3>
                      {academicFitSubtitle(fit) ? (
                        <p className="match-tier-group__sub">{academicFitSubtitle(fit)}</p>
                      ) : null}
                    </div>
                    <span className="mono">{rows.length}</span>
                  </div>
                  <div className="match-tier-group__rows">
                    {rows.map((school) => (
                      <SchoolListItem
                        key={school.documentId}
                        school={school}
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
