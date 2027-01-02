"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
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
  type ScoreBandMatchSchool,
  type ScoreBandSort,
  type TestPolicySignal,
} from "@/lib/list-builder";
import { decodeProfileCode, encodeProfileCode, resolveMatchShareCode } from "@/lib/savecode";
import {
  ESTIMATED_PERCENTILE_NOTE,
  scoreBandLabel,
  scoreBandSubtitle,
  type ScoreBand,
  type StudentProfile,
} from "@/lib/positioning";
import { matchSharePath } from "@/lib/share";
import { formatScoreBandSummary, scoreBandCountsFromGroups } from "@/lib/match-share";
import { formatMatchAdmitRate } from "@/lib/match-admit-rate";
import {
  MATCH_PAGE_SIZE,
  clampPage,
  examFigures,
  formatPublishedRange,
  groupMatchRows,
  pageCount,
  pageForIndex,
  pageSections,
  parseMatchViewState,
  rangeUnavailable,
  scoreSkew,
  writeMatchViewState,
  type MatchGrouping,
  type MatchViewGroup,
  type MatchViewState,
} from "@/lib/match-view";
import { ShareButton } from "./ShareButton";
import { SchoolListItem } from "./SchoolListItem";
import { SITE_NAME } from "@/lib/site";
import { trackShortlistOpen, trackShortlistPin } from "@/lib/shortlist-analytics";
import { MAX_PINS, shortlistHref, toggleShortlistKey } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";
import { PRIMARY_NAV_LINKS, secondaryNavLinks } from "@/lib/nav-links";
import { dataQualityLaunched } from "@/lib/data-quality";

/** Two-column layout with the sticky sidebar. Below this, filters live in the Match bar. */
const WIDE_QUERY = "(min-width: 1181px)";
/** Space kept above a landing heading so the sticky Match bar never covers it. */
function barOffset(): number {
  const bar = document.querySelector<HTMLElement>(".match-bar");
  return (bar ? bar.getBoundingClientRect().height : 0) + 16;
}
/** Focuses an element and scrolls it, with its eyebrow label, just below the sticky bar. */
function landAt(el: HTMLElement) {
  el.focus({ preventScroll: true });
  const box = el.closest<HTMLElement>(".match-results-head") ?? el;
  const top = box.getBoundingClientRect().top + window.scrollY - barOffset();
  window.scrollTo({ top: Math.max(0, top) });
}

/** Click counts per nav link, as in the header. */
const navClicked = (href: string) => trackEvent("nav_link_clicked", { href });

const SHARE_NOTICE =
  "Scores stay in this browser unless you share this link. It encodes your entered scores and GPA, so anyone who opens it can view them.";
const STORAGE_KEY = "cdfyi.matchProfile.v1";
/** Where to return after opening a school: the URL's view params and a row id. Never scores. */
const RETURN_KEY = "quadfile.matchReturn.v1";
/** pendingFocus marker: the first group heading on the current page. */
const FIRST_SECTION = "__first-section__";
const FULL_NOTE = `Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`;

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

/** "SAT 1420 · ACT 32 · GPA 3.85 (unweighted 4.0)" for the compact summary. */
export function formatProfileSummary(profile: StudentProfile | null): string[] {
  if (!profile) return [];
  const parts: string[] = [];
  if (profile.sat != null) parts.push(`SAT ${profile.sat}`);
  if (profile.act != null) parts.push(`ACT ${profile.act}`);
  if (profile.gpa != null) parts.push(`GPA ${profile.gpa} (${formatGpaScaleTag(profile.gpaScale)})`);
  return parts;
}

const CONTROL_LABEL: Record<Exclude<MatchFilters["control"], "all">, string> = {
  public: "Public",
  private_nonprofit: "Private nonprofit",
  private_for_profit: "Private for-profit",
  unknown: "Unknown type",
};
const REGION_LABEL: Record<Exclude<MatchFilters["region"], "all">, string> = {
  northeast: "Northeast",
  midwest: "Midwest",
  south: "South",
  west: "West",
  territory: "Territories",
  unknown: "Unknown region",
};
const ADMIT_FILTER_LABEL: Record<Exclude<MatchFilters["admitRate"], "all">, string> = {
  under_25: "Admit rate under 25%",
  "25_50": "Admit rate 25% to under 50%",
  "50_plus": "Admit rate 50%+",
};
const TEST_LABEL: Record<Exclude<MatchFilters["testPolicy"], "all">, string> = {
  effective_optional: "Effective optional",
  high_submit: "High submit",
  mostly_non_submitters: "Mostly non-submitters",
  unknown: "Unknown test policy",
};
const CARNEGIE_LABEL: Record<Exclude<MatchFilters["carnegie"], "all">, string> = {
  doctoral: "Doctoral",
  masters: "Master's",
  baccalaureate: "Baccalaureate",
  associates: "Associates",
  special_focus: "Special focus",
  tribal: "Tribal",
  unknown: "Unknown Carnegie",
};

type ActiveFilter = { key: string; label: string; clear: (f: MatchFilters) => MatchFilters };

function activeFilters(filters: MatchFilters): ActiveFilter[] {
  const out: ActiveFilter[] = [];
  if (filters.control !== "all")
    out.push({ key: "control", label: CONTROL_LABEL[filters.control], clear: (f) => ({ ...f, control: "all" }) });
  if (filters.region !== "all")
    out.push({ key: "region", label: REGION_LABEL[filters.region], clear: (f) => ({ ...f, region: "all" }) });
  if (filters.admitRate !== "all")
    out.push({ key: "admit", label: ADMIT_FILTER_LABEL[filters.admitRate], clear: (f) => ({ ...f, admitRate: "all" }) });
  if (filters.testPolicy !== "all")
    out.push({ key: "tests", label: TEST_LABEL[filters.testPolicy], clear: (f) => ({ ...f, testPolicy: "all" }) });
  if (filters.carnegie !== "all")
    out.push({ key: "carnegie", label: CARNEGIE_LABEL[filters.carnegie], clear: (f) => ({ ...f, carnegie: "all" }) });
  if (filters.currentOnly)
    out.push({ key: "latest", label: "Latest CDS cycle only", clear: (f) => ({ ...f, currentOnly: false }) });
  return out;
}

const BAND_SHORT: Record<ScoreBand, string> = {
  above_middle_50: "above",
  within_middle_50: "within",
  below_middle_50: "below",
  no_comparable_range: "not comparable",
};

/** "12 above · 3 within · 1 below the middle 50% · 2 not comparable" for one admit-rate group. */
export function scoreMixText(rows: ScoreBandMatchSchool[]): string {
  const counts = groupByScoreBand(rows);
  const scored = (["above_middle_50", "within_middle_50", "below_middle_50"] as const)
    .filter((band) => counts[band].length > 0)
    .map((band) => `${counts[band].length} ${BAND_SHORT[band]}`);
  const parts: string[] = [];
  if (scored.length) parts.push(`${scored.join(" · ")} the middle 50%`);
  if (counts.no_comparable_range.length) parts.push(`${counts.no_comparable_range.length} not comparable`);
  return `Your scores: ${parts.join(" · ")}`;
}

export const MATCH_WHOLE_COLLEGE_NOTE =
  "Acceptance rates here are for the whole college. At some colleges, programs such as nursing or engineering admit separately and can be more competitive.";

function Pager({
  page,
  pages,
  total,
  label,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  label: string;
  onPage: (page: number) => void;
}) {
  const selectId = useId();
  if (pages <= 1) return null;
  const from = (page - 1) * MATCH_PAGE_SIZE + 1;
  const to = Math.min(total, page * MATCH_PAGE_SIZE);
  return (
    <nav className="match-pager" aria-label={label}>
      <button type="button" className="cd-btn cd-btn--ghost" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        <span aria-hidden="true">←</span> <span className="match-pager__word">Previous</span><span className="sr-only"> page</span>
      </button>
      <label className="match-pager__jump" htmlFor={selectId}>
        <span>Page</span>
        <select id={selectId} value={page} onChange={(e) => onPage(Number(e.target.value))}>
          {Array.from({ length: pages }, (_, i) => {
            const n = i + 1;
            const lo = i * MATCH_PAGE_SIZE + 1;
            const hi = Math.min(total, n * MATCH_PAGE_SIZE);
            return (
              <option key={n} value={n}>
                {n} of {pages} ({lo}–{hi})
              </option>
            );
          })}
        </select>
      </label>
      <span className="match-pager__range mono nums" aria-hidden="true">
        {from}–{to} of {total}
      </span>
      <button
        type="button"
        className="cd-btn cd-btn--ghost"
        disabled={page >= pages}
        onClick={() => onPage(page + 1)}
      >
        <span className="match-pager__word">Next</span><span className="sr-only"> page</span> <span aria-hidden="true">→</span>
      </button>
    </nav>
  );
}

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
  const [view, setView] = useState<MatchViewState>(() => ({
    filters: DEFAULT_MATCH_FILTERS,
    sortBy: "position",
    grouping: "score",
    page: 1,
  }));
  const { filters, sortBy, grouping } = view;
  const [onlyShortlist, setOnlyShortlist] = useState(false);
  const [scopedFromShortlist, setScopedFromShortlist] = useState(false);
  const [editingScores, setEditingScores] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  /** Wide two-column layout: filters sit in the sticky sidebar. Narrow: in the Match bar. */
  const [isWide, setIsWide] = useState(false);
  /** Which Match bar panel is open. */
  const [barPanel, setBarPanel] = useState<"menu" | "filters" | null>(null);
  const filterFormId = useId();
  const menuPanelId = useId();
  const groupingName = useId();
  const barRef = useRef<HTMLDivElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);
  const resultsHeadingRef = useRef<HTMLHeadingElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const satInputRef = useRef<HTMLInputElement>(null);
  const filterFormRef = useRef<HTMLFormElement>(null);
  /** An element id to focus after the next render (page or group change). */
  const pendingFocus = useRef<string | null>(null);
  const returnChecked = useRef(false);
  // The shared browser-local shortlist: school slugs only. Scores, GPA and
  // comparison results stay in this page's own key and never go into it.
  const shortlist = useShortlist();
  const [pinNotice, setPinNotice] = useState("");
  const [actionNotice, setActionNotice] = useState("");
  const [fullClicks, setFullClicks] = useState(0);
  const shortlistFull = shortlist.length >= MAX_PINS;
  const profile = sharedProfile ?? savedProfile;
  const showScoreForm = !profile || editingScores;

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

  /** Writes view state to the URL. Page turns push a history entry so Back returns to the previous page. */
  const commitView = useCallback((next: MatchViewState, mode: "push" | "replace") => {
    setView(next);
    if (typeof window === "undefined") return;
    const search = writeMatchViewState(window.location.search, next);
    const url = window.location.pathname + search;
    if (url === window.location.pathname + window.location.search) return;
    if (mode === "push") window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("scope") === "shortlist") {
      setOnlyShortlist(true);
      setScopedFromShortlist(true);
    }
    setView(parseMatchViewState(window.location.search));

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
    setHydrated(true);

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

  // Back and Forward between result pages.
  useEffect(() => {
    const onPop = () => setView(parseMatchViewState(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const hasScoreInput = profile?.sat != null || profile?.act != null;
  const hasBothTests = profile?.sat != null && profile?.act != null;
  const enteredExams = useMemo(() => ({ sat: profile?.sat != null, act: profile?.act != null }), [profile]);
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
  const groups = useMemo(() => groupMatchRows(ranked, grouping), [ranked, grouping]);
  const displayOrder = useMemo(() => groups.flatMap((g) => g.rows), [groups]);
  const pages = pageCount(ranked.length);
  const page = clampPage(view.page, ranked.length);
  const sections = useMemo(() => pageSections(groups, page), [groups, page]);
  const skew = useMemo(() => (grouping === "score" ? scoreSkew(ranked) : null), [grouping, ranked]);
  const scoreCounts = useMemo(() => groupByScoreBand(ranked), [ranked]);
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
  const chips = activeFilters(filters);
  const profileParts = formatProfileSummary(profile);
  const from = ranked.length ? (page - 1) * MATCH_PAGE_SIZE + 1 : 0;
  const to = Math.min(ranked.length, page * MATCH_PAGE_SIZE);

  useEffect(() => {
    const mq = window.matchMedia(WIDE_QUERY);
    const sync = () => setIsWide(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);

  // The bar's panels close on Escape (focus returns to their button) and on a click outside the bar.
  useEffect(() => {
    if (!barPanel) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const trigger = barPanel === "menu" ? menuButtonRef.current : filtersButtonRef.current;
      setBarPanel(null);
      trigger?.focus();
    };
    const onPointer = (e: PointerEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setBarPanel(null);
    };
    // Scrolling the page away closes the panel, so it never stays pinned over results.
    // Small shifts (results resizing after a filter change) don't count.
    const openedAt = window.scrollY;
    const onScroll = () => {
      if (Math.abs(window.scrollY - openedAt) < 160) return;
      const trigger = barPanel === "menu" ? menuButtonRef.current : filtersButtonRef.current;
      const hadFocus = barRef.current?.querySelector(".match-bar__panel:not([hidden])")?.contains(document.activeElement);
      setBarPanel(null);
      if (hadFocus) trigger?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("scroll", onScroll);
    };
  }, [barPanel]);

  // A wide layout has its filters in the sidebar, so the bar's filter panel closes.
  useEffect(() => {
    if (isWide) setBarPanel((p) => (p === "filters" ? null : p));
  }, [isWide]);

  // Focus moves only after an action asked for it (page turn, group jump, submit).
  // It lands just below the sticky bar, on the first heading of the content.
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    pendingFocus.current = null;
    const el =
      id === FIRST_SECTION
        ? document.querySelector<HTMLElement>(".match-results-list .match-band-group h3")
        : document.getElementById(id);
    if (el) landAt(el);
  });

  // Back from a school page: return to the row that was opened, at the same
  // height on screen. Under the shortlist scope, wait for the browser's list,
  // which is empty during hydration.
  useEffect(() => {
    if (returnChecked.current || !hydrated || ranked.length === 0) return;
    if (onlyShortlist && shortlist.length === 0) return;
    returnChecked.current = true;
    let saved: { search?: string; id?: string; offset?: number } | null = null;
    try {
      saved = JSON.parse(window.sessionStorage.getItem(RETURN_KEY) ?? "null");
    } catch {
      saved = null;
    }
    window.sessionStorage.removeItem(RETURN_KEY);
    if (!saved?.id || saved.search !== window.location.search) return;
    const id = saved.id;
    const offset = typeof saved.offset === "number" && Number.isFinite(saved.offset) ? saved.offset : null;
    requestAnimationFrame(() => {
      const el = document.getElementById(id);
      if (!el) return;
      const docTop = el.getBoundingClientRect().top + window.scrollY;
      const keep = offset == null ? barOffset() : Math.min(Math.max(offset, barOffset()), window.innerHeight - 80);
      window.scrollTo({ top: Math.max(0, docTop - keep) });
      el.focus({ preventScroll: true });
    });
  }, [hydrated, ranked.length, onlyShortlist, shortlist.length]);

  function rememberReturn(schoolId: string) {
    const id = `match-row-${schoolId}`;
    try {
      const el = document.getElementById(id);
      window.sessionStorage.setItem(
        RETURN_KEY,
        JSON.stringify({
          search: window.location.search,
          id,
          offset: el ? Math.round(el.getBoundingClientRect().top) : null,
        }),
      );
    } catch {
      // Private mode or a full store: Back still works, just without the row.
    }
  }

  function setFilters(update: (current: MatchFilters) => MatchFilters) {
    commitView({ ...view, filters: update(view.filters), page: 1 }, "replace");
  }

  function setSortBy(sort: ScoreBandSort) {
    commitView({ ...view, sortBy: sort, page: 1 }, "replace");
  }

  function setGrouping(next: MatchGrouping) {
    if (next === grouping) return;
    commitView({ ...view, grouping: next, page: 1 }, "replace");
    trackEvent("match_grouping_changed", { grouping: next, ranked_count: ranked.length });
    setActionNotice(
      next === "admit"
        ? "Grouped by historical admit rate. Each college keeps its score position."
        : "Grouped by published score range.",
    );
  }

  function goToPage(next: number) {
    const target = clampPage(next, ranked.length);
    if (target === page) return;
    pendingFocus.current = FIRST_SECTION;
    commitView({ ...view, page: target }, "push");
    trackEvent("match_page_changed", { page: target, pages });
    const lo = (target - 1) * MATCH_PAGE_SIZE + 1;
    setActionNotice(`Page ${target} of ${pages}: colleges ${lo} to ${Math.min(ranked.length, target * MATCH_PAGE_SIZE)} of ${ranked.length}.`);
  }

  function jumpToGroup(group: MatchViewGroup) {
    if (group.rows.length === 0) return;
    const target = pageForIndex(group.start);
    pendingFocus.current = `${group.id}-heading`;
    if (target !== page) commitView({ ...view, page: target }, "push");
    else setView((v) => ({ ...v })); // re-render so the focus effect runs
  }

  function openScoreEditor() {
    setBarPanel(null);
    setEditingScores(true);
    requestAnimationFrame(() => {
      const panel = panelRef.current;
      if (panel && !isWide) panel.scrollIntoView({ block: "start" });
      satInputRef.current?.focus({ preventScroll: !isWide });
    });
  }

  function cancelScoreEdit() {
    setEditingScores(false);
    syncInputs(profile);
    requestAnimationFrame(() => editButtonRef.current?.focus());
  }

  /** Disclosure panels: each follows its button in the tab order, so focus stays put. */
  function toggleBarPanel(panel: "menu" | "filters") {
    // The bar can still be halfway down the viewport before it sticks.
    if (panel === "filters" && barPanel !== panel && barRef.current) {
      const top = barRef.current.getBoundingClientRect().top;
      if (top > 8) window.scrollBy({ top, behavior: "instant" });
    }
    setBarPanel((current) => (current === panel ? null : panel));
  }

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
    if (view.page !== 1) commitView({ ...view, page: 1 }, "replace");
    const hasScores = next.sat != null || next.act != null;
    setEditingScores(!hasScores);
    // Wide: the sidebar stays in view, so focus returns to Edit scores.
    // Narrow: the results sit below the form, so go straight to them.
    if (hasScores && isWide) requestAnimationFrame(() => editButtonRef.current?.focus());
    else if (hasScores) pendingFocus.current = "match-results-heading";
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
    setEditingScores(false);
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

  function setScopeParam(on: boolean) {
    const url = new URL(window.location.href);
    if (on) url.searchParams.set("scope", "shortlist");
    else url.searchParams.delete("scope");
    window.history.replaceState(null, "", url.pathname + url.search + url.hash);
  }

  function clearShortlistScope() {
    setOnlyShortlist(false);
    setScopedFromShortlist(false);
    if (typeof window !== "undefined") setScopeParam(false);
  }

  function resetFilters() {
    clearShortlistScope();
    commitView({ ...view, filters: DEFAULT_MATCH_FILTERS, sortBy: "position", page: 1 }, "replace");
  }

  /** Filters sit in the Match bar on narrow screens once there are results. */
  const inBar = !isWide && hasScoreInput;
  const filtersBlock = (
    <form
      id={filterFormId}
      ref={filterFormRef}
      className={inBar ? "match-filter-form match-filter-form--bar" : "match-filter-form rule"}
      onSubmit={(e) => e.preventDefault()}
      aria-label="Filters and sorting"
    >
      {inBar ? null : <div className="meta">Filters & sorting</div>}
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
      <label className="match-filter-form__wide">
        <span>Sort within groups</span>
        <select name="sort" value={sortBy} onChange={(e) => setSortBy(e.target.value as ScoreBandSort)}>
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
          <option value="masters">Master’s</option>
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
          onChange={(e) => {
            if (e.target.checked) {
              setOnlyShortlist(true);
              setScopeParam(true);
            } else {
              clearShortlistScope();
            }
            if (view.page !== 1) commitView({ ...view, page: 1 }, "replace");
          }}
        />
        <span>Only my saved shortlist{shortlist.length > 0 ? ` (${shortlist.length})` : ""}</span>
      </label>
    </form>
  );

  // Below the results at every width, so export and sharing never push the
  // count and grouping off a phone's first screen.
  const exportBlock = (
    <section className="match-export rule" aria-labelledby="match-export-heading" data-testid="match-export">
      <h3 className="meta" id="match-export-heading">
        Full results
      </h3>
      <p className="match-csv-note">
        CSV and Print include every college that matches your filters, not just this page. The CSV keeps legacy counselor compatibility columns (<Link href="/methodology/positioning#legacy-fields">details</Link>).
      </p>
      <div className="match-actions">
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
          Export CSV{ranked.length ? <span className="sr-only"> of all {ranked.length} colleges</span> : null}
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
      </div>
      {shareCode ? <div className="match-code mono">{shareCode}</div> : null}
      {shareCode ? <p className="match-share-note">{SHARE_NOTICE}</p> : null}
      <p className="match-browse-note">
        Exploring by major, net price, or campus life?{" "}
        <Link href="/browse">
          Explore all{browseCount ? <> <span className="nums">{browseCount.toLocaleString("en-US")}</span></> : null}{" "}
          four-year colleges in Browse <span aria-hidden="true">→</span>
        </Link>
      </p>
    </section>
  );

  return (
    <div className="match-builder">
      <aside className="match-builder__panel" ref={panelRef} aria-label="Scores and filters">
        {profile && !editingScores ? (
          <div className="match-scores-summary" data-testid="match-scores-summary">
            <div className="meta">{sharedProfile ? "Shared scores" : "Your scores"}</div>
            <p className="match-scores-summary__values mono nums">
              {profileParts.length ? profileParts.join(" · ") : "No SAT or ACT entered"}
            </p>
            <div className="match-form__actions">
              <button ref={editButtonRef} className="cd-btn cd-btn--ghost" type="button" onClick={openScoreEditor}>
                Edit scores
              </button>
              <button className="cd-btn cd-btn--ghost" type="button" onClick={onClearScores}>
                Clear scores
              </button>
            </div>
          </div>
        ) : (
          <div className="meta">Your scores</div>
        )}
        {/* Before hydration, native form submission would send scores in the URL. */}
        <noscript>Enable JavaScript to compare scores in this browser.</noscript>
        <form className="match-form" onSubmit={onProfileSubmit} hidden={!showScoreForm}>
          <label>
            <span>SAT composite</span>
            <input
              ref={satInputRef}
              name="sat"
              disabled={!hydrated}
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
              disabled={!hydrated}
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
              disabled={!hydrated}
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
              disabled={!hydrated}
              value={gpaScaleInput}
              onChange={(e) => setGpaScaleInput(e.target.value as NonNullable<StudentProfile["gpaScale"]>)}
            >
              <option value="unknown">Unknown</option>
              <option value="unweighted_4">Unweighted 4.0</option>
              <option value="weighted">Weighted</option>
            </select>
          </label>
          <p className="match-form__gpa-note">
            GPA is for reference only. It appears beside school averages and never changes grouping or order, because school scales vary.
          </p>
          <div className="match-form__actions">
            <button className="cd-btn" type="submit" disabled={!hydrated}>
              Compare scores
            </button>
            {profile && editingScores ? (
              <button className="cd-btn cd-btn--ghost" type="button" onClick={cancelScoreEdit}>
                Cancel
              </button>
            ) : null}
            {profile ? (
              <button className="cd-btn cd-btn--ghost" type="button" onClick={onClearScores}>
                Clear scores
              </button>
            ) : null}
          </div>
          <p className="match-form__privacy">
            Saved locally in this browser only, never stored on Quadfile servers. Shared links encode entered scores so anyone with the link can view them.
          </p>
        </form>
        {inBar ? null : filtersBlock}
      </aside>

      <section className="match-builder__results" aria-labelledby="match-results-heading">
        {hasScoreInput ? (
          <div className="match-bar" ref={barRef} role="region" aria-label="Match controls">
            <button
              ref={menuButtonRef}
              type="button"
              className="match-bar__btn"
              aria-expanded={barPanel === "menu"}
              aria-controls={menuPanelId}
              onClick={() => toggleBarPanel("menu")}
            >
              Menu<span className="sr-only"> (site navigation)</span>
            </button>
            <nav
              id={menuPanelId}
              className="match-bar__panel match-bar__panel--menu"
              aria-label="Site menu"
              hidden={barPanel !== "menu"}
            >
              <ul>
                <li>
                  <Link href="/" onClick={() => navClicked("/")}>
                    Home
                  </Link>
                </li>
                {PRIMARY_NAV_LINKS.map((l) => (
                  <li key={l.href}>
                    <Link
                      href={l.href}
                      aria-current={l.href === "/match" ? "page" : undefined}
                      onClick={() => navClicked(l.href)}
                    >
                      {l.label}
                    </Link>
                  </li>
                ))}
                {shortlist.length > 0 ? (
                  <li>
                    <Link
                      href={shortlistHref(shortlist.length)}
                      onClick={() => trackShortlistOpen("match", shortlist.length)}
                    >
                      Shortlist (<span className="nums">{shortlist.length}</span>)
                    </Link>
                  </li>
                ) : null}
              </ul>
              <div className="meta match-bar__more">More</div>
              <ul>
                {secondaryNavLinks(dataQualityLaunched()).map((l) => (
                  <li key={l.href}>
                    <Link href={l.href} onClick={() => navClicked(l.href)}>
                      {l.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
            {shortlist.length > 0 ? (
              <Link
                href={shortlistHref(shortlist.length)}
                className="match-bar__btn match-bar__shortlist"
                onClick={() => trackShortlistOpen("match", shortlist.length)}
              >
                Shortlist (<span className="nums">{shortlist.length}</span>)
              </Link>
            ) : null}
            {!isWide ? (
              <>
                <button
                  ref={filtersButtonRef}
                  type="button"
                  className="match-bar__btn"
                  aria-expanded={barPanel === "filters"}
                  aria-controls={filterFormId}
                  onClick={() => toggleBarPanel("filters")}
                >
                  Filters<span className="match-bar__long"> & sorting</span>{chips.length || (onlyShortlist && shortlist.length > 0) ? (
                    <span className="nums"> ({chips.length + (onlyShortlist && shortlist.length > 0 ? 1 : 0)})</span>
                  ) : null}
                </button>
                <div className="match-bar__panel match-bar__panel--filters" hidden={barPanel !== "filters"}>
                  {filtersBlock}
                  <button
                    type="button"
                    className="cd-btn match-bar__done"
                    onClick={() => {
                      setBarPanel(null);
                      filtersButtonRef.current?.focus();
                    }}
                  >
                    Done · <span className="nums">{ranked.length}</span> {ranked.length === 1 ? "college" : "colleges"}
                  </button>
                </div>
              </>
            ) : null}
            <button type="button" className="match-bar__btn match-bar__scores" onClick={openScoreEditor}>
              <span className="mono nums match-bar__values">{profileParts.filter((p) => !p.startsWith("GPA")).join(" · ")}</span>{" "}
              <span className="match-bar__edit">
                Edit<span className="match-bar__edit-word"> scores</span>
              </span>
            </button>
            {pages > 1 ? (
              <span className="match-bar__page mono nums">
                Page {page} of {pages}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="match-results-head">
          <div>
            <div className="meta">Score comparison</div>
            <h2 className="serif" id="match-results-heading" ref={resultsHeadingRef} tabIndex={-1}>
              {grouping === "admit"
                ? "Colleges grouped by historical admit rate."
                : "Colleges grouped by published score range."}
            </h2>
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
                    ? "Enter an SAT or ACT score to compare your shortlisted colleges against published score ranges."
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
        <details className="match-scope-note">
          <summary>How grouping works</summary>
          <p style={{ margin: "8px 0 0" }}>
            Each college publishes a 25th to 75th percentile score range for enrolled first-years who submitted scores: the middle 50% of submitters. Scores strictly above the 75th percentile appear in{" "}
            <em>Above the middle 50%</em>; scores from the 25th through the 75th percentile (inclusive) appear in{" "}
            <em>Within the middle 50%</em>. Historical whole-college admit rates are shown beside score ranges, never blended into admission odds. {MATCH_WHOLE_COLLEGE_NOTE}{" "}
            {ESTIMATED_PERCENTILE_NOTE} <Link href="/methodology/positioning">Read positioning methodology</Link>
          </p>
          <p className="match-scope-subnote">
            Grouping by admit rate uses each college’s overall admit rate from the same report, with exact bounds: under 10%, 10% to under 25%, 25% to under 50%, 50% to under 75%, and 75% and up. Colleges keep their score position and order inside each group. A group describes past applicant pools, not your chance of admission.
          </p>
        </details>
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
            <div className="match-toolbar">
              <fieldset className="match-grouping" data-testid="match-grouping">
                <legend>Group results by</legend>
                {(
                  [
                    ["score", "Score position"],
                    ["admit", "Historical admit rate"],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="match-grouping__option">
                    <input
                      type="radio"
                      name={groupingName}
                      value={value}
                      checked={grouping === value}
                      onChange={() => setGrouping(value)}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </fieldset>
              {chips.length > 0 ? (
                <div className="match-active-filters" data-testid="match-active-filters">
                  <span className="meta">Filters</span>
                  {chips.map((chip) => (
                    <button
                      key={chip.key}
                      type="button"
                      className="match-chip"
                      onClick={() => setFilters(chip.clear)}
                    >
                      {chip.label} <span aria-hidden="true">×</span>
                      <span className="sr-only"> (remove filter)</span>
                    </button>
                  ))}
                  <button type="button" className="match-chip match-chip--reset" onClick={resetFilters}>
                    Reset filters
                  </button>
                </div>
              ) : null}
            </div>

            {skew ? (
              <div className="match-nudge" data-testid="match-skew-nudge">
                <p>
                  <strong>
                    <span className="nums">{skew.count}</span> of <span className="nums">{skew.total}</span>
                  </strong>{" "}
                  colleges land in <em>{scoreBandLabel(skew.band)}</em>. Try grouping by historical admit rate above to split them up; admit rates describe past applicants, not your chances.
                </p>
              </div>
            ) : null}
            {grouping === "admit" ? (
              <p className="match-scope-subnote" data-testid="match-admit-grouping-note">
                Groups use each college’s overall admit rate for all applicants, as published in its report. Inside each group, colleges keep the score-comparison order (
                {(["above_middle_50", "within_middle_50", "below_middle_50", "no_comparable_range"] as const)
                  .map((band) => `${scoreCounts[band].length} ${BAND_SHORT[band]}`)
                  .join(", ")}
                ). A group is not a chance of admission.
              </p>
            ) : null}

            <nav className="match-band-summary" aria-label={grouping === "admit" ? "Admit rate groups" : "Score range groups"}>
              {groups.map((group) => {
                const className = `match-band-summary__item match-band-summary__item--${group.key}`;
                const contents = (
                  <>
                    <span className="match-band-summary__count mono nums">{group.rows.length}</span>
                    <span className="match-band-summary__label">{group.shortLabel}</span>
                  </>
                );
                return group.rows.length > 0 ? (
                  <a
                    key={group.key}
                    href={`#${group.id}`}
                    className={className}
                    onClick={(e) => {
                      e.preventDefault();
                      jumpToGroup(group);
                    }}
                  >
                    {contents}
                    {pages > 1 ? (
                      <span className="match-band-summary__page mono nums">
                        {pageForIndex(group.start) === page ? "This page" : `Page ${pageForIndex(group.start)}`}
                      </span>
                    ) : null}
                  </a>
                ) : (
                  <span key={group.key} className={`${className} match-band-summary__item--empty`}>
                    {contents}
                  </span>
                );
              })}
            </nav>

            <Pager page={page} pages={pages} total={ranked.length} label="Results pages, top" onPage={goToPage} />

            <div className="match-results-list" data-testid="match-results-list">
              {sections.map(({ group, rows, from: gFrom, to: gTo, continued }) => {
                // Above-range scores at colleges admitting under 15%: say plainly that this isn't a likely admit.
                const sub15 = group.rows.filter(
                  (r) => r.bandEvaluation.sub15AdmitRate && r.bandEvaluation.band === "above_middle_50",
                ).length;
                return (
                  <section
                    key={group.key}
                    id={group.id}
                    className={`match-band-group match-band-group--${group.key}`}
                    aria-labelledby={`${group.id}-heading`}
                  >
                    <div className="match-band-group__head">
                      <div className="match-band-group__head-text">
                        <h3 className="serif" id={`${group.id}-heading`} tabIndex={-1}>
                          {group.label}
                          {continued ? <span className="match-band-group__cont"> (continued)</span> : null}
                        </h3>
                        <p className="match-band-group__sub">
                          {grouping === "admit"
                            ? `${scoreMixText(group.rows)}.`
                            : scoreBandSubtitle(group.key as ScoreBand)}
                          {sub15 > 0 ? (
                            <span className="match-band-group__caveat">
                              <span className="nums">{sub15}</span> {sub15 === 1 ? "college" : "colleges"} with your score above the middle 50% {sub15 === 1 ? "admits" : "admit"} under 15% of applicants overall. At {sub15 === 1 ? "that college" : "those colleges"}, a high score does not make admission likely.
                            </span>
                          ) : null}
                        </p>
                      </div>
                      <span className="mono nums">
                        {group.rows.length > rows.length
                          ? `${gFrom}–${gTo} of ${group.rows.length}`
                          : `${group.rows.length} ${group.rows.length === 1 ? "college" : "colleges"}`}
                      </span>
                    </div>
                    <div className="match-band-group__rows">
                      {rows.map((school) => (
                        <SchoolListItem
                          key={school.documentId}
                          school={school}
                          enteredGpa={profile?.gpa}
                          enteredGpaScale={profile?.gpaScale}
                          hasBothTests={hasBothTests}
                          enteredExams={enteredExams}
                          brandColors={brandColors?.[school.schoolId]}
                          pinned={shortlistSet.has(school.schoolId)}
                          full={shortlistFull && !shortlistSet.has(school.schoolId)}
                          onTogglePin={() => togglePin(school.schoolId, school.schoolName)}
                          onOpenSchool={() => rememberReturn(school.schoolId)}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>

            <div className="match-results-foot">
              <p className="match-results-foot__range mono nums">
                Colleges {from}–{to} of {ranked.length}
              </p>
              <Pager page={page} pages={pages} total={ranked.length} label="Results pages, bottom" onPage={goToPage} />
            </div>

            <MatchPrintTable rows={displayOrder} grouping={grouping} profileParts={profileParts} />
          </>
        )}
        {exportBlock}
      </section>
    </div>
  );
}

/** Print-only list of every filtered college in display order, so Print never stops at one page. */
function MatchPrintTable({
  rows,
  grouping,
  profileParts,
}: {
  rows: ScoreBandMatchSchool[];
  grouping: MatchGrouping;
  profileParts: string[];
}) {
  const groups = groupMatchRows(rows, grouping).filter((g) => g.rows.length > 0);
  const range = (school: ScoreBandMatchSchool, exam: "sat" | "act") => {
    const figures = examFigures(school, exam);
    const text = formatPublishedRange(figures, exam);
    // Suspect figures in our copy are never printed; the source file column says where to check.
    return rangeUnavailable(figures, exam) ? `${text} (check original)` : text;
  };
  return (
    <div className="match-print" aria-hidden="true">
      <p className="match-print__head">
        {profileParts.join(" · ")} · {rows.length} colleges · Published middle-50% score ranges of enrolled first-years (CDS C9) and historical whole-college admit rates (CDS C1). Admit rates are not admission odds.
      </p>
      {groups.map((group) => (
        <table key={group.key} className="match-print__table">
          <caption>
            {group.label} ({group.rows.length})
          </caption>
          <thead>
            <tr>
              <th scope="col">College</th>
              <th scope="col">Your score</th>
              <th scope="col">SAT 25–75</th>
              <th scope="col">ACT 25–75</th>
              <th scope="col">Avg HS GPA</th>
              <th scope="col">Admit rate</th>
              <th scope="col">Report</th>
              <th scope="col">Source file</th>
            </tr>
          </thead>
          <tbody>
            {group.rows.map((school) => (
              <tr key={school.documentId}>
                <td>
                  {school.schoolName}
                  {school.state ? `, ${school.state}` : ""}
                </td>
                <td>
                  {school.bandEvaluation.bestPositionDisplay?.shortLabel ?? "Not comparable"}
                  {grouping === "admit" ? ` (${scoreBandLabel(school.bandEvaluation.band)})` : ""}
                </td>
                <td>{range(school, "sat")}</td>
                <td>{range(school, "act")}</td>
                <td>
                  {school.avgHsGpa != null && school.avgHsGpa > 0 && school.avgHsGpa <= 5
                    ? school.avgHsGpa.toFixed(2)
                    : "Not reported"}
                </td>
                <td>{school.admissionsNote ? "September admits only" : formatMatchAdmitRate(school.acceptanceRate)}</td>
                <td>{school.cdsYear}</td>
                <td className="match-print__url">{school.archiveUrl ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ))}
    </div>
  );
}
