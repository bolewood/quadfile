"use client";

import { netPriceLong, netPriceShort } from "@/lib/net-price-copy";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { SchoolBrowser } from "@/components/SchoolBrowser";
import { externalLinkRel } from "@/lib/client-info";
import { shortComparisonName } from "@/lib/comparison-insights";
import { trackDiscovery, shortlistSizePayload } from "@/lib/discovery-analytics";
import { buildDiscoveryCsv, DISCOVERY_CSV_FILENAME } from "@/lib/discovery-csv";
import { GROUP_LABEL, type ChecklistItem } from "@/lib/discovery-prompt";
import { formatAdmitRate } from "@/lib/discovery-ranker";
import {
  BRACKET_LABEL,
  buildShareUrl,
  cdsStamps,
  cohortRateText,
  communityText,
  count,
  COHORT_LABEL,
  gapText,
  isSlugKey,
  MAX_PINS,
  moveAnnouncement,
  shareLinkNote,
  sourceLabel,
  twoOrMoreNote,
  usd,
  type MoveAction,
} from "@/lib/discovery-ui";
import { buildShortlistObservations, type EarlyPlanInfo } from "@/lib/shortlist-observations";
import type { DiscoverySchool, DiscoveryWeights, Subgroup } from "@/lib/discovery-types";
import { AiPromptStudio } from "./AiPromptStudio";
import { QuickAdd } from "./QuickAdd";
import type { DataStatus } from "./useDiscoveryData";

function GlassesIcon() {
  return (
    <svg className="dsc-shortlist-caution__icon" width="22" height="14" viewBox="0 0 22 14" fill="none" aria-hidden="true">
      <circle cx="5.5" cy="8.5" r="4" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="16.5" cy="8.5" r="4" stroke="currentColor" strokeWidth="1.4" />
      <path d="M9.5 8.5c.8-.9 2.2-.9 3 0M1.5 8.5L3 3.5c.3-1 .9-1.5 1.8-1.5M20.5 8.5L19 3.5c-.3-1-.9-1.5-1.8-1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </svg>
  );
}

export interface BriefingEntry {
  key: string;
  school: DiscoverySchool | null;
}

const VISIT_QUESTIONS = [
  "What share of students in my intended major finish in four years, and how many switch out?",
  "Is my major direct-entry from the first year, or do students apply after a year or two?",
  "Who lives on campus after the first year, and what does housing cost then?",
  "What did families at our income actually pay last year, after all grants?",
  "How large are first-year classes in the courses I would take?",
];

function pct(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : `${Math.round(v)}%`;
}

function cdsYear(s: DiscoverySchool): string | null {
  return s.cds.admissions?.year ?? s.cds.merit?.year ?? s.cds.campus?.year ?? null;
}

/**
 * A table that scrolls sideways only when it must (extra group columns, or a
 * narrow screen). While columns are off to the right, a cue line and a soft
 * right-edge shadow say so; the School column stays pinned at the left.
 */
function ScrollTable({ label, testId, children }: { label: string; testId?: string; children: ReactNode }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  // hasOverflow decides whether the cue line exists at all; moreRight only
  // fades it, so reaching the right edge never makes the table jump up.
  const [hasOverflow, setHasOverflow] = useState(false);
  const [moreRight, setMoreRight] = useState(false);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const check = () => {
      setHasOverflow(el.scrollWidth - el.clientWidth > 4);
      setMoreRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", check);
      ro?.disconnect();
    };
  }, []);
  return (
    <div className="dsc-tablebox">
      {hasOverflow ? (
        <p className="dsc-scrollcue" aria-hidden="true" data-show={moreRight ? "true" : "false"}>
          Scroll sideways for more columns →
        </p>
      ) : null}
      <div
        ref={wrapRef}
        className="dsc-table-wrap dsc-briefing__wrap"
        role="region"
        aria-label={label}
        tabIndex={0}
        data-testid={testId}
        data-more-right={moreRight ? "true" : "false"}
      >
        {children}
      </div>
    </div>
  );
}

function BriefingTable({
  entries,
  positions,
  anchorKey,
  groups,
  bracket,
  onRemove,
  onMove,
  isShared = false,
}: {
  /** A shared link being viewed: "the list's order", not "your shortlist order". */
  isShared?: boolean;
  entries: { key: string; school: DiscoverySchool }[];
  /** 1-based place of each key in the whole shortlist (schools with no row still hold a place). */
  positions: ReadonlyMap<string, number>;
  /** The reference college: comparisons below anchor and spotlight against it. */
  anchorKey: string | null;
  groups: Subgroup[];
  bracket: DiscoveryWeights["netPriceBracket"];
  onRemove: (key: string, name: string) => void;
  onMove: (key: string, name: string, action: MoveAction) => void;
}) {
  const races = groups.some((g) => g !== "pell" && g !== "intl");
  const last = entries.length - 1;
  return (
    <ScrollTable label="Shortlist figures" testId="dsc-briefing-main">
      <table className="dsc-table dsc-briefing__table">
        <caption className="dsc-briefing__caption">
          {isShared ? "Figures in the list’s order." : "Figures in your shortlist order."} Graduation rates follow the {COHORT_LABEL}; a dash means fewer than 30 students or no
          figure. Average net price: {netPriceShort("unknown")}.
        </caption>
        <thead>
          <tr>
            <th scope="col" className="dsc-stick dsc-stick--order">
              Order
            </th>
            <th scope="col" className="dsc-stick dsc-stick--bschool">
              School
            </th>
            <th scope="col">Admit rate</th>
            <th scope="col">Undergrads</th>
            <th scope="col">6-yr grad</th>
            {groups.map((g) => (
              <th key={g} scope="col">
                {GROUP_LABEL[g]} students
              </th>
            ))}
            {races ? <th scope="col">Two or more races</th> : null}
            <th scope="col">Average net price</th>
            <th scope="col">Grants</th>
            <th scope="col">Median debt</th>
            <th scope="col">10-yr earnings</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({ key, school: s }, i) => {
            const isAnchor = key === anchorKey;
            const cds = isSlugKey(key);
            return (
              <tr key={s.unitid} data-row-key={key} className={isAnchor ? "dsc-briefing__anchor" : undefined}>
                <td className="dsc-order dsc-stick dsc-stick--order">
                  <span className="dsc-order__line">
                    <span className="dsc-order__pos nums">#{positions.get(key) ?? i + 1}</span>
                    <span className="dsc-order__btns">
                      <button
                        type="button"
                        className="dsc-order__btn"
                        data-move-key={key}
                        data-move="up"
                        aria-label={`Move ${s.name} up`}
                        disabled={i === 0}
                        onClick={() => onMove(key, s.name, "up")}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="dsc-order__btn"
                        data-move-key={key}
                        data-move="down"
                        aria-label={`Move ${s.name} down`}
                        disabled={i === last}
                        onClick={() => onMove(key, s.name, "down")}
                      >
                        ↓
                      </button>
                    </span>
                  </span>{" "}
                  <span className="dsc-order__line">
                    {i > 0 ? (
                      <button
                        type="button"
                        className="dsc-linkbtn dsc-order__top"
                        data-move-key={key}
                        data-move="top"
                        onClick={() => onMove(key, s.name, "top")}
                      >
                        Make #1<span className="sr-only">
                          {cds ? ` and reference college for comparison: ${s.name}` : ` on your shortlist: ${s.name}`}
                        </span>
                      </button>
                    ) : null}
                    {isAnchor ? (
                      <>
                        {i > 0 ? " " : null}
                        <span className="dsc-order__anchor">Reference</span>
                      </>
                    ) : null}
                  </span>
                </td>
                <th scope="row" className="dsc-stick dsc-stick--bschool">
                  {s.slug ? <Link href={`/schools/${s.slug}`}>{s.name}</Link> : s.name}{" "}
                  <span className="dsc-table__place">
                    {s.city}, {s.state} · {s.control === 1 ? "Public" : "Private nonprofit"} ·{" "}
                    <button
                      type="button"
                      className="dsc-linkbtn dsc-remove"
                      data-remove-key={key}
                      onClick={() => onRemove(key, s.name)}
                    >
                      Remove<span className="sr-only"> {s.name} from your shortlist</span>
                    </button>
                  </span>
                </th>
                <td className="nums" data-label="Admit rate">
                  {formatAdmitRate(s) ?? "—"}{" "}
                  {s.admit.source ? <span className="dsc-table__place">{sourceLabel(s.admit.source)}</span> : null}
                </td>
                <td className="nums" data-label="Undergrads">
                  {count(s.ug) ?? "—"} <span className="dsc-table__place">IPEDS Fall 2024</span>
                </td>
                <td className="nums dsc-cell--wide" data-label="6-yr grad">
                  {cohortRateText(s.grad.overall)}
                </td>
                {groups.map((g) => {
                  const o = s.grad[g];
                  const gap = gapText(o);
                  return (
                    <td key={g} className="nums dsc-cell--wide" data-label={`${GROUP_LABEL[g]} students`}>
                      <span className="dsc-table__line">Graduation: {cohortRateText(o)}</span>{" "}
                      {gap ? <span className="dsc-table__place">{gap}</span> : null}{" "}
                      <span className="dsc-table__line">On campus: {communityText(s, g)}</span>
                    </td>
                  );
                })}
                {races ? (
                  <td className="nums" data-label="Two or more races">
                    {count(s.enrollment.two_or_more) ?? "—"}{" "}
                    {twoOrMoreNote(s, groups) ? <span className="dsc-table__place">counted separately</span> : null}
                  </td>
                ) : null}
                <td className="nums" data-label="Average net price">
                  <span className="dsc-table__line">
                    {usd(s.cost.net_price.avg) ?? "—"} <span className="dsc-table__sub">avg</span>
                  </span>{" "}
                  {bracket !== "avg" ? (
                    <span className="dsc-table__line">
                      {usd(s.cost.net_price[bracket]) ?? "—"} <span className="dsc-table__sub">{BRACKET_LABEL[bracket]}</span>
                    </span>
                  ) : null}
                </td>
                <td className="nums" data-label="Grants">
                  {pct(s.cost.inst_grant_pct)}{" "}
                  {s.cost.inst_grant_avg ? <span className="dsc-table__place dsc-nowrap">avg {usd(s.cost.inst_grant_avg)}</span> : null}
                </td>
                <td className="nums" data-label="Median debt">
                  {usd(s.cost.median_debt) ?? "—"}
                </td>
                <td className="nums" data-label="10-yr earnings">
                  {usd(s.cost.earnings_10yr) ?? "—"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollTable>
  );
}

/** Housing, class size and the school's own Common Data Set highlights: wordy cells, so they get their own table. */
function SnapshotTable({ entries }: { entries: { key: string; school: DiscoverySchool }[] }) {
  return (
    <ScrollTable label="Campus and Common Data Set snapshot" testId="dsc-briefing-snapshot">
      <table className="dsc-table dsc-briefing__table dsc-briefing__snapshot">
        <caption className="dsc-briefing__caption">Campus & Common Data Set snapshot, in the same order.</caption>
        <thead>
          <tr>
            <th scope="col" className="dsc-stick dsc-stick--school">
              School
            </th>
            <th scope="col">Housing (federal)</th>
            <th scope="col">Students per faculty</th>
            <th scope="col">SAT middle 50%</th>
            <th scope="col">Yield</th>
            <th scope="col">Retention</th>
            <th scope="col">From the Common Data Set</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({ key, school: s }) => {
            const a = s.cds.admissions;
            const stamps = cdsStamps(s);
            const year = cdsYear(s);
            return (
              <tr key={s.unitid} data-row-key={key}>
                <th scope="row" className="dsc-stick dsc-stick--school">
                  {s.name}
                </th>
                <td className="nums dsc-cell--wide" data-label="Housing (federal)">
                  {s.campus.residential_pct === null ? "—" : `Beds for ${Math.round(s.campus.residential_pct)}%`}
                  {(s.grad_share_pct ?? 0) > 35 ? (
                    <span className="dsc-table__place">
                      {Math.round(s.grad_share_pct!)}% of campus is graduate students, so beds may include graduate housing
                    </span>
                  ) : null}
                  {s.campus.housing_diverges && s.campus.cds_housing_pct !== null ? (
                    <span className="dsc-table__place">
                      Common Data Set: {Math.round(s.campus.cds_housing_pct)}% of undergraduates in college housing
                    </span>
                  ) : null}
                </td>
                <td className="nums" data-label="Students per faculty">
                  {s.campus.student_faculty_ratio ?? "—"}
                </td>
                <td className="nums" data-label="SAT middle 50%">
                  {a && a.sat25 !== null && a.sat75 !== null ? `${a.sat25}–${a.sat75}` : "—"}
                </td>
                <td className="nums" data-label="Yield">
                  {pct(a?.yield_pct)}
                </td>
                <td className="nums" data-label="Retention">
                  {pct(a?.retention_pct)}
                </td>
                <td className="dsc-cell--wide" data-label="From the Common Data Set">
                  {stamps.map((st) => (
                    <span key={st.key} className="dsc-table__line">
                      {st.text}
                    </span>
                  ))}
                  {year ? (stamps.length ? null : <span className="dsc-table__place">{year}</span>) : (
                    <span className="dsc-table__place">No Common Data Set figures on file</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </ScrollTable>
  );
}

export function ShortlistBriefing({
  entries,
  slugs,
  status,
  onRetry,
  weights,
  checklist,
  notes,
  onNotesChange,
  brandColors,
  earlyRoundPlans = {},
  allSchools = null,
  pins = [],
  onTogglePin,
  onBack,
  onExploreHigherAdmit,
  onSchoolsChange,
  onRemove,
  onMove = () => {},
  onChecklistChange = () => {},
  banner = null,
  onClearDevice,
  isShared = false,
  headingRef,
}: {
  /** Viewing a shared link (not the saved list): the heading and captions say so. */
  isShared?: boolean;
  /** The <h1>, focusable (tabIndex -1) so the studio can move focus there after a banner action. */
  headingRef?: Ref<HTMLHeadingElement>;
  entries: readonly BriefingEntry[];
  /** Slugs for the Common Data Set comparison, in shortlist order (#1 is the anchor). */
  slugs: readonly string[];
  status: DataStatus;
  onRetry: () => void;
  weights: DiscoveryWeights;
  checklist: readonly ChecklistItem[];
  /** Personal notes: owned by the studio so Back and reopen keep them; never persisted or sent. */
  notes: string;
  onNotesChange: (notes: string) => void;
  brandColors?: Record<string, string[]>;
  /** Narrow server-supplied plan labels { kind, label } for Quadfile's 66 Early Index colleges. */
  earlyRoundPlans?: Readonly<Record<string, EarlyPlanInfo>>;
  /** Optional Discovery dataset for inline QuickAdd when a shortlist has 0 or 1 school. */
  allSchools?: readonly DiscoverySchool[] | null;
  pins?: readonly string[];
  onTogglePin?: (school: DiscoverySchool) => void;
  onBack: () => void;
  onExploreHigherAdmit?: () => void;
  onSchoolsChange: (slugs: string[]) => void;
  /** Remove any school, with or without a Quadfile page. */
  onRemove: (key: string, name: string) => void;
  /** Reorder: the studio updates the pins, the URL, the comparison anchor, the CSV and the prompt. */
  onMove?: (key: string, action: MoveAction) => void;
  onChecklistChange?: (next: ChecklistItem[]) => void;
  /** The shared-list banner, shown directly above the toolbar. */
  banner?: ReactNode;
  /** Your own list only: "Clear shortlist on this device" in the footer. */
  onClearDevice?: () => void;
}) {
  const [announce, setAnnounce] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [studioOpen, setStudioOpen] = useState(false);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [showAllSaved, setShowAllSaved] = useState(false);
  const studioHeadingRef = useRef<HTMLHeadingElement>(null);
  const shareMenuRef = useRef<HTMLDivElement>(null);
  const shareToggleRef = useRef<HTMLButtonElement>(null);
  const focusStudio = useRef(false);
  const timer = useRef<number | null>(null);
  const studioId = useId().replace(/:/g, "");
  const shareMenuId = useId();
  const savedListId = useId();
  const shareNoteId = useId();
  const inData = entries.flatMap((e) => (e.school ? [{ key: e.key, school: e.school }] : []));
  const schools = inData.map((e) => e.school);
  const notInData = status === "ready" ? entries.filter((e) => e.school === null).length : 0;
  const groups = weights.groups;
  const n = entries.length;
  const shareNote = shareLinkNote(n, slugs.length);
  const trimmedNotes = notes.trim();
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const observations =
    inData.length >= 2
      ? buildShortlistObservations(schools, n, notInData, weights.netPriceBracket, earlyRoundPlans)
      : null;
  const singleEntry = n === 1 ? entries[0] : null;
  const singleName = singleEntry ? (singleEntry.school?.name ?? singleEntry.key) : null;
  // After a row's Remove, focus goes to the next row's Remove (or the
  // previous one, or Back to Browse when the table empties), never <body>.
  const pendingFocus = useRef<string | "back" | null>(null);
  // After a move, focus stays on the moved row: the same control when it is
  // still usable, else the row's nearest enabled order control.
  const pendingMove = useRef<{ key: string; action: MoveAction } | null>(null);
  const rowKeys = inData.map((e) => e.key).join("|");
  // The comparison below anchors on the first school with a Quadfile page,
  // which is not always #1: a school without a page can sit above it.
  const positions = new Map(entries.map((e, i) => [e.key, i + 1]));
  const anchorIndex = entries.findIndex((e) => isSlugKey(e.key));
  const anchorKey = anchorIndex >= 0 ? entries[anchorIndex].key : null;
  const anchorName = anchorKey ? (entries[anchorIndex].school?.name ?? anchorKey) : null;

  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  useEffect(() => {
    const target = pendingFocus.current;
    if (target !== null) {
      pendingFocus.current = null;
      const btn =
        target === "back"
          ? null
          : rootRef.current?.querySelector<HTMLButtonElement>(`button[data-remove-key="${CSS.escape(target)}"]`);
      (btn ?? backRef.current)?.focus();
    }
    const move = pendingMove.current;
    if (move !== null) {
      pendingMove.current = null;
      const order: MoveAction[] = [move.action, "up", "down", "top"];
      for (const action of order) {
        const btn = rootRef.current?.querySelector<HTMLButtonElement>(
          `button[data-move-key="${CSS.escape(move.key)}"][data-move="${action}"]`,
        );
        if (btn && !btn.disabled) {
          btn.focus();
          break;
        }
      }
    }
  }, [rowKeys]);

  useEffect(() => {
    if (!shareMenuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShareMenuOpen(false);
        shareToggleRef.current?.focus();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (shareMenuRef.current && !shareMenuRef.current.contains(e.target as Node)) {
        setShareMenuOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [shareMenuOpen]);

  useEffect(() => {
    if (!studioOpen || !focusStudio.current) return;
    focusStudio.current = false;
    studioHeadingRef.current?.focus();
    studioHeadingRef.current?.scrollIntoView({ block: "start" });
  }, [studioOpen]);

  function removeRow(key: string, name: string) {
    const keys = inData.map((e) => e.key);
    const i = keys.indexOf(key);
    pendingFocus.current = keys[i + 1] ?? keys[i - 1] ?? "back";
    onRemove(key, name);
  }

  function moveRow(key: string, name: string, action: MoveAction) {
    const keys = inData.map((e) => e.key);
    const i = keys.indexOf(key);
    const to = action === "top" ? 0 : action === "up" ? i - 1 : i + 1;
    if (to < 0 || to >= keys.length || to === i) return;
    pendingMove.current = { key, action };
    onMove(key, action);
    say(moveAnnouncement(key, name, to, action));
  }

  function selectReference(slug: string) {
    if (!slug || slug === anchorKey) return;
    const entry = entries.find((e) => e.key === slug);
    const label = entry?.school?.name ?? slug;
    onMove(slug, "top");
    say(`${label} is now the reference college.`);
  }

  function toggleStudio() {
    focusStudio.current = !studioOpen;
    setStudioOpen((v) => !v);
  }

  // One message at a time: a new action cancels the last one's timer. Success
  // clears itself; an error stays until the next action.
  function say(text: string, error = false) {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    setAnnounce({ text, error });
    if (!error) timer.current = window.setTimeout(() => setAnnounce({ text: "", error: false }), 2500);
  }

  async function copy(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  async function copyLink() {
    const url = buildShareUrl(window.location.origin, slugs);
    if (await copy(url)) {
      say(
        shareNote
          ? `Copied a link to ${slugs.length} of your ${n} schools. It lists school names only.`
          : "Copied! The link lists school names only.",
      );
    } else say("Couldn’t copy. Your browser blocked the clipboard.", true);
  }

  function downloadCsv() {
    const blob = new Blob([buildDiscoveryCsv(schools)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = DISCOVERY_CSV_FILENAME;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    trackDiscovery("discovery_csv_download", shortlistSizePayload(schools.length));
  }

  return (
    <div className="dsc-briefing" ref={rootRef}>
      <div className="dsc-briefing__topbar">
        <button type="button" className="dsc-back" onClick={onBack} ref={backRef}>
          ← Back to Browse
        </button>
        {n > 0 ? (
          <div className="dsc-briefing__topactions" role="group" aria-label="Export and share actions" ref={shareMenuRef}>
            <button
              ref={shareToggleRef}
              type="button"
              className="cd-btn cd-btn--ghost dsc-share-toggle"
              data-testid="dsc-share-toggle"
              aria-expanded={shareMenuOpen}
              aria-controls={shareMenuId}
              onClick={() => setShareMenuOpen((v) => !v)}
            >
              Share & export <span aria-hidden="true">{shareMenuOpen ? "▴" : "▾"}</span>
            </button>
            <div id={shareMenuId} className="dsc-briefing__topactions-list" data-open={shareMenuOpen ? "true" : "false"}>
              <button
                type="button"
                className="cd-btn cd-btn--ghost dsc-btn--compact"
                onClick={() => {
                  setShareMenuOpen(false);
                  void copyLink();
                }}
                disabled={slugs.length === 0}
                aria-describedby={shareNote ? shareNoteId : undefined}
              >
                Copy shareable link
              </button>
              <button
                type="button"
                className="cd-btn cd-btn--ghost dsc-btn--compact"
                onClick={() => {
                  setShareMenuOpen(false);
                  window.print();
                }}
              >
                Print or save PDF
              </button>
              <button
                type="button"
                className="cd-btn cd-btn--ghost dsc-btn--compact"
                onClick={() => {
                  setShareMenuOpen(false);
                  downloadCsv();
                }}
                disabled={schools.length === 0}
              >
                Download CSV
              </button>
            </div>
          </div>
        ) : null}
      </div>
      <p
        className={`dsc-actions__status${announce.error ? " dsc-error" : ""}${announce.text ? "" : " sr-only"}`}
        role="status"
        aria-live="polite"
      >
        {announce.text}
      </p>
      {shareNote && n > 0 ? (
        <p id={shareNoteId} className="dsc-hint dsc-sharenote">
          {shareNote}
        </p>
      ) : null}

      <header className="dsc-briefing__head">
        <p className="meta">
          {isShared ? "Shared list" : "Your shortlist"} · {n} {n === 1 ? "college" : "colleges"}
        </p>
        <h1 className="dsc-briefing__title serif" tabIndex={-1} ref={headingRef}>
          {n === 0
            ? isShared
              ? "This shared list is empty"
              : "Start your college shortlist"
            : n === 1
              ? singleName
              : isShared
                ? "A shared list, side by side"
                : "Your shortlist, side by side"}
        </h1>
        <p className="dsc-briefing__deck">
          {n === 0
            ? isShared
              ? "This shared link does not list any colleges to display."
              : "Save up to 25 colleges in this browser; compare 2 to 10 side by side across Common Data Set reports and federal outcomes."
            : n === 1
              ? isShared
                ? "Common Data Set reporting and federal figures for this shared college."
                : "Common Data Set reporting and federal figures for this saved college."
              : isShared
                ? "Common Data Set reports and federal outcomes across this shared list."
                : "Common Data Set reports and federal outcomes for your saved colleges."}
        </p>
      </header>

      {banner}
      {n === 0 ? (
        <section className="dsc-empty-shortlist" data-testid="dsc-empty-shortlist" aria-labelledby="dsc-empty-heading">
          <h2 id="dsc-empty-heading" className="dsc-h2">
            {isShared ? "No colleges in this shared link" : "Add colleges from Browse or by name"}
          </h2>
          <p className="dsc-hint">
            {isShared
              ? "This shared link does not list any colleges to display."
              : "Find colleges by priorities in Browse, or add specific names below to begin comparing reports and costs."}
          </p>
          <div className="dsc-actions">
            <button type="button" className="cd-btn dsc-btn-forest" onClick={onBack}>
              Browse colleges <span aria-hidden="true">→</span>
            </button>
          </div>
          {!isShared && onTogglePin ? (
            <div className="dsc-shortlist-quickadd">
              <QuickAdd schools={allSchools} pins={pins} full={pins.length >= MAX_PINS} onToggle={onTogglePin} />
            </div>
          ) : null}
          {!isShared ? (
            <p className="dsc-empty-shortlist__privacy">
              Saved only in this browser — no account required and never stored on Quadfile servers.
            </p>
          ) : null}
        </section>
      ) : (
        <>
          <section className="dsc-saved-strip" data-testid="dsc-saved-strip" aria-label="Colleges on this shortlist">
            <div className="dsc-saved-strip__head">
              <span className="meta">
                {isShared ? "Shared colleges" : "Saved colleges"} · {n} of {MAX_PINS}
              </span>
              {n > 10 ? (
                <span className="dsc-hint">Compare 2–10 side by side comfortably; up to {MAX_PINS} saved.</span>
              ) : n > 1 ? (
                <span className="dsc-hint">Order sets the reference college for comparison.</span>
              ) : null}
            </div>
            <ol
              id={savedListId}
              className="dsc-saved-strip__list"
              data-expanded={showAllSaved || n <= 3 ? "true" : "false"}
            >
              {entries.map((e, i) => {
                const label = e.school?.name ?? e.key;
                const displayLabel = e.school ? shortComparisonName(e.school.name) : label;
                const isRef = e.key === anchorKey && slugs.length > 1;
                const overflowClass = i >= 3 ? " dsc-saved-chip--overflow" : "";
                return (
                  <li key={e.key} className={`dsc-saved-chip${isRef ? " dsc-saved-chip--ref" : ""}${overflowClass}`}>
                    <span className="dsc-saved-chip__pos nums">{i + 1}.</span>{" "}
                    {isSlugKey(e.key) ? (
                      <Link href={`/schools/${e.key}`} className="dsc-saved-chip__name" title={label}>
                        {displayLabel}
                      </Link>
                    ) : (
                      <span className="dsc-saved-chip__name" title={label}>{displayLabel}</span>
                    )}
                    {isRef ? <span className="dsc-saved-chip__ref">Reference</span> : null}
                    <button
                      type="button"
                      className="dsc-saved-chip__remove"
                      aria-label={`Remove ${label} from shortlist`}
                      onClick={() => (e.school ? removeRow(e.key, label) : onRemove(e.key, label))}
                    >
                      <span aria-hidden="true">×</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {n > 3 ? (
              <button
                type="button"
                className="dsc-linkbtn dsc-saved-strip__more"
                data-testid="dsc-saved-strip-toggle"
                aria-expanded={showAllSaved}
                aria-controls={savedListId}
                onClick={() => setShowAllSaved((v) => !v)}
              >
                {showAllSaved ? "Show fewer colleges" : `Show all ${n} colleges`}
              </button>
            ) : null}
            {!isShared && onTogglePin && n > 1 && pins.length < MAX_PINS ? (
              <details className="dsc-shortlist-add">
                <summary className="dsc-shortlist-add__toggle">
                  + Add a college ({n} of {MAX_PINS} saved)
                </summary>
                <div className="dsc-shortlist-quickadd">
                  <QuickAdd schools={allSchools} pins={pins} full={pins.length >= MAX_PINS} onToggle={onTogglePin} />
                </div>
              </details>
            ) : null}
          </section>

          {singleEntry && !isShared ? (
            <section className="dsc-single-readiness" data-testid="dsc-single-readiness" aria-labelledby="dsc-single-heading">
              <h2 id="dsc-single-heading" className="dsc-h3">
                Add another college to compare
              </h2>
              <p className="dsc-hint">
                {singleName} is on your list. Add at least one more college below (or return to Browse) to compare admit rates, average net prices, and Common Data Set tables across schools.
              </p>
              {onTogglePin ? (
                <div className="dsc-shortlist-quickadd">
                  <QuickAdd schools={allSchools} pins={pins} full={pins.length >= MAX_PINS} onToggle={onTogglePin} />
                </div>
              ) : null}
            </section>
          ) : null}

          <nav className="dsc-briefing__nav" aria-label="On this shortlist page" data-testid="dsc-briefing-nav">
            {observations ? <a href="#shortlist-overview">Worth noticing</a> : null}
            <a href="#dsc-brief-fed">Outcomes & cost</a>
            <a href="#dsc-brief-dontshow">What numbers miss</a>
            {slugs.length > 0 ? (
              <a href="#shortlist-compare">
                {slugs.length === 1 ? "Common Data Set report" : `Compare ${slugs.length} colleges`}
              </a>
            ) : null}
            {schools.length > 0 ? <a href="#shortlist-ai">AI Prompt Studio</a> : null}
            <Link href={!isShared ? "/match?scope=shortlist" : "/match"} className="dsc-briefing__navmatch">
              Compare scores in Match <span aria-hidden="true">→</span>
            </Link>
          </nav>

          {observations ? (
            <section id="shortlist-overview" className="dsc-shortlist-overview" data-testid="dsc-shortlist-overview" aria-labelledby="dsc-overview-heading">
              <div className="dsc-shortlist-overview__head">
                <p className="meta">Shortlist notes</p>
                <h2 id="dsc-overview-heading" className="dsc-h2">
                  A few things worth noticing.
                </h2>
              </div>
              {observations.cautions.length > 0 ? (
                <div className="dsc-shortlist-cautions" role="note" aria-label="Important cautions">
                  {observations.cautions.map((c) => {
                    const cautionHref =
                      c.action && isShared && c.action.href === "/match?scope=shortlist" ? "/match" : c.action?.href;
                    return (
                      <div key={c.id} className="dsc-shortlist-caution">
                        <GlassesIcon />
                        <p>
                          <strong>{c.headline} —</strong> {c.body}
                          {c.action && cautionHref ? (
                            <>
                              {" "}
                              <Link href={cautionHref} className="dsc-shortlist-caution__link">
                                {c.action.label}
                              </Link>
                            </>
                          ) : null}
                          {c.id === "selectivity_concentration" && onExploreHigherAdmit ? (
                            <>
                              {" · "}
                              <button
                                type="button"
                                className="dsc-linkbtn dsc-shortlist-caution__link"
                                onClick={onExploreHigherAdmit}
                              >
                                Explore colleges admitting 50%+ in Browse →
                              </button>
                            </>
                          ) : null}
                        </p>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              <div className="dsc-shortlist-cards">
                {observations.observations.map((obs) => {
                  const actionHref =
                    obs.action && isShared && obs.action.href === "/match?scope=shortlist" ? "/match" : obs.action?.href;
                  return (
                    <article key={obs.id} className="dsc-shortlist-card">
                      <p className="dsc-shortlist-card__eyebrow meta">{obs.heading}</p>
                      <h3 className="dsc-h3 dsc-shortlist-card__lead">{obs.headline}</h3>
                      <p>{obs.detail}</p>
                      {obs.links && obs.links.length > 0 ? (
                        <ul className="dsc-shortlist-early-links">
                          {obs.links.map((c) => {
                            const labelName = shortComparisonName(c.name);
                            return (
                              <li key={c.slug}>
                                <Link href={c.href} title={labelName !== c.name ? c.name : undefined}>
                                  {labelName} ({c.planLabel}) <span aria-hidden="true">→</span>
                                </Link>
                              </li>
                            );
                          })}
                        </ul>
                      ) : null}
                      <p className="dsc-hint">{obs.qualification}</p>
                      {obs.action && actionHref ? (
                        <p className="dsc-shortlist-card__action">
                          {actionHref.startsWith("#") ? (
                            <a href={actionHref}>{obs.action.label}</a>
                          ) : (
                            <Link href={actionHref}>{obs.action.label}</Link>
                          )}
                        </p>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          {trimmedNotes ? (
            <section className="dsc-notes-print" aria-hidden="true">
              <h2 className="dsc-h3">Personal notes</h2>
              <p>{trimmedNotes}</p>
            </section>
          ) : null}

      <section className="dsc-briefing__fed" aria-labelledby="dsc-brief-fed">
        <p className="meta">Federal records · U.S. Department of Education</p>
        <h2 id="dsc-brief-fed" className="dsc-h2">
          Outcomes, cost and campus
        </h2>
        {status === "loading" || status === "idle" ? <p className="dsc-hint">Loading federal figures…</p> : null}
        {status === "error" ? (
          <p className="dsc-hint dsc-error">
            Couldn’t load the federal figures. The Common Data Set comparison below still works.{" "}
            <button type="button" className="dsc-linkbtn" onClick={onRetry}>
              Try again
            </button>
          </p>
        ) : null}
        {inData.length ? (
          <>
            <BriefingTable
              entries={inData}
              positions={positions}
              anchorKey={anchorKey}
              groups={groups}
              bracket={weights.netPriceBracket}
              onRemove={removeRow}
              onMove={moveRow}
              isShared={isShared}
            />
            <SnapshotTable entries={inData} />
          </>
        ) : null}
        {notInData ? (
          <p className="dsc-hint">
            {notInData === 1 ? "One school on this list isn’t" : `${notInData} schools on this list aren’t`} among the four-year colleges in Discovery, so {notInData === 1 ? "it has" : "they have"} no row here. Any Common Data Set figures we have appear in the comparison below.
          </p>
        ) : null}
        <p className="dsc-hint">
          Federal graduation, cost, debt and earnings figures come from U.S. Department of Education records (IPEDS and the
          College Scorecard). Common Data Set figures are Quadfile extracts licensed under{" "}
          <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel={externalLinkRel("https://creativecommons.org/licenses/by/4.0/")}>
            CC BY 4.0<span className="sr-only"> (opens in new tab)</span>
          </a>
          .
        </p>
        {observations?.routineCoverageNote ? (
          <p className="dsc-hint">{observations.routineCoverageNote}</p>
        ) : null}
        {slugs.length ? (
          <p className="dsc-hint">
            Opening this briefing asks Quadfile for these schools’ Common Data Set reports, the same request a school page makes.
          </p>
        ) : null}
      </section>

      <section className="dsc-dontshow" aria-labelledby="dsc-brief-dontshow">
        <h2 id="dsc-brief-dontshow" className="dsc-h2">
          What the numbers don’t show
        </h2>
        <ul>
          <li>Graduation rates describe students who started years ago. A program can change since then.</li>
          <li>Average net price: {netPriceLong("unknown")}</li>
          <li>Federal records do not measure religious life, LGBTQ+ life, or how a campus feels.</li>
          <li>Small groups move a lot from year to year, so a few students can shift a rate several points.</li>
        </ul>
        <h3 className="dsc-h3">Questions for a campus visit</h3>
        <ol>
          {VISIT_QUESTIONS.map((q) => (
            <li key={q}>{q}</li>
          ))}
        </ol>
      </section>

      {slugs.length ? (
        <section className="dsc-briefing__cds" aria-label="Common Data Set comparison">
          <div id="shortlist-compare" className="dsc-compare-head">
            <div className="dsc-compare-head__row">
              <div>
                <p className="meta">Compare · Common Data Set records</p>
                <h2 className="dsc-h2">
                  {slugs.length === 1 ? "Common Data Set report" : `Compare your ${slugs.length} colleges`}
                </h2>
              </div>
              {slugs.length > 1 ? (
                <label className="dsc-compare-refselect" htmlFor="dsc-reference-select">
                  <span>Reference college</span>
                  <select
                    id="dsc-reference-select"
                    data-testid="dsc-reference-select"
                    value={anchorKey ?? ""}
                    onChange={(e) => selectReference(e.target.value)}
                  >
                    {slugs.map((slug) => {
                      const rawName = entries.find((e) => e.key === slug)?.school?.name ?? slug;
                      return (
                        <option key={slug} value={slug}>
                          {shortComparisonName(rawName)}
                        </option>
                      );
                    })}
                  </select>
                </label>
              ) : null}
            </div>
            <p className="dsc-hint">
              {slugs.length === 1
                ? "Institutional Common Data Set figures across admissions, testing, and financial aid."
                : `Common Data Set admissions, testing, and financial aid figures, ${isShared ? "in the list’s order" : "in your shortlist order"} until sorted.`}
            </p>
          </div>
          {anchorName ? (
            <p className="dsc-anchornote" data-testid="dsc-anchor-note">
              {n <= 1 ? (
                <>
                  Showing Common Data Set reporting for <strong>{shortComparisonName(anchorName)}</strong>.
                </>
              ) : anchorIndex === 0 ? (
                <>
                  Charts and headlines below compare every college against{" "}
                  <strong>#1 ({anchorName})</strong>.
                </>
              ) : (
                <>
                  Charts and headlines below compare every college against{" "}
                  <strong>
                    #{anchorIndex + 1} ({anchorName})
                  </strong>
                  , the first saved college with a Common Data Set report.
                </>
              )}
            </p>
          ) : null}
          <SchoolBrowser
            brandColors={brandColors}
            schools={[...slugs]}
            onSchoolsChange={onSchoolsChange}
            onSelectReference={selectReference}
          />
        </section>
      ) : null}
      {schools.length > 0 ? (
        <div id="shortlist-ai" className="dsc-ai-invite">
          <div className="dsc-ai-invite__head">
            <div>
              <p className="meta">Optional · AI Prompt Studio</p>
              <h2 className="dsc-h2">
                Use this shortlist with your own AI assistant
              </h2>
              <p className="dsc-ai__teaser">
                Turn this shortlist into a structured prompt for ChatGPT, Claude, or Gemini — to examine campus tradeoffs, build a visual overview, or start from your family’s own checklist. Nothing leaves your browser unless you copy it.
              </p>
            </div>
            <div className="dsc-actions">
              <button
                type="button"
                className="cd-btn cd-btn--ghost"
                onClick={toggleStudio}
                aria-expanded={studioOpen}
                aria-controls={studioId}
              >
                Build custom AI prompt <span aria-hidden="true">→</span>
              </button>
            </div>
          </div>
          <AiPromptStudio
            id={studioId}
            ref={studioHeadingRef}
            open={studioOpen}
            schools={schools}
            weights={weights}
            checklist={checklist}
            onChecklistChange={onChecklistChange}
            notes={notes}
            onNotesChange={onNotesChange}
            isShared={isShared}
          />
        </div>
      ) : null}
      {onClearDevice && n > 0 ? (
        <p className="dsc-hint dsc-cleardevice">
          Your shortlist (just the school names) is saved in this browser, not stored by Quadfile. Opening this briefing
          asks Quadfile for these schools’ reports, like any page visit.{" "}
          <button type="button" className="dsc-linkbtn" onClick={onClearDevice}>
            Clear shortlist on this device
          </button>
        </p>
      ) : null}
        </>
      )}
    </div>
  );
}
