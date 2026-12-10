"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { SchoolBrowser } from "@/components/SchoolBrowser";
import { externalLinkRel } from "@/lib/client-info";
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
  shareLinkNote,
  sourceLabel,
  twoOrMoreNote,
  usd,
  type MoveAction,
} from "@/lib/discovery-ui";
import type { DiscoverySchool, DiscoveryWeights, Subgroup } from "@/lib/discovery-types";
import { AiPromptStudio } from "./AiPromptStudio";
import type { DataStatus } from "./useDiscoveryData";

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

function BriefingTable({
  entries,
  groups,
  bracket,
  onRemove,
  onMove,
}: {
  entries: { key: string; school: DiscoverySchool }[];
  groups: Subgroup[];
  bracket: DiscoveryWeights["netPriceBracket"];
  onRemove: (key: string, name: string) => void;
  onMove: (key: string, name: string, action: MoveAction) => void;
}) {
  const races = groups.some((g) => g !== "pell" && g !== "intl");
  const last = entries.length - 1;
  return (
    <div className="dsc-table-wrap dsc-briefing__wrap" role="region" aria-label="Shortlist figures" tabIndex={0}>
      <table className="dsc-table dsc-briefing__table">
        <caption className="dsc-briefing__caption">
          Figures in your shortlist order; #1 is the school the comparison below is measured against. Graduation rates follow the{" "}
          {COHORT_LABEL}; a dash means fewer than 30 students or no figure.
        </caption>
        <thead>
          <tr>
            <th scope="col">Order</th>
            <th scope="col">School</th>
            <th scope="col">Admit rate</th>
            <th scope="col">Undergrads</th>
            <th scope="col">Overall 6-yr graduation</th>
            {groups.map((g) => (
              <th key={g} scope="col">
                {GROUP_LABEL[g]} students
              </th>
            ))}
            {races ? <th scope="col">Two or more races</th> : null}
            <th scope="col">Net price (average)</th>
            {bracket !== "avg" ? <th scope="col">Net price ({BRACKET_LABEL[bracket]})</th> : null}
            <th scope="col">Grants from the college</th>
            <th scope="col">Median debt</th>
            <th scope="col">Earnings after 10 yrs</th>
            <th scope="col">Housing (federal)</th>
            <th scope="col">Students per faculty</th>
            <th scope="col">Common Data Set</th>
          </tr>
        </thead>
        <tbody>
          {entries.map(({ key, school: s }, i) => {
            const a = s.cds.admissions;
            const stamps = cdsStamps(s);
            const year = cdsYear(s);
            return (
              <tr key={s.unitid} data-row-key={key} className={i === 0 ? "dsc-briefing__anchor" : undefined}>
                <td className="dsc-order">
                  <span className="dsc-order__pos nums">#{i + 1}</span>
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
                  </span>{" "}
                  {i > 0 ? (
                    <button
                      type="button"
                      className="dsc-linkbtn dsc-order__top"
                      data-move-key={key}
                      data-move="top"
                      onClick={() => onMove(key, s.name, "top")}
                    >
                      Make #1<span className="sr-only"> for side-by-side comparison: {s.name}</span>
                    </button>
                  ) : (
                    <span className="dsc-order__anchor">Anchor</span>
                  )}
                </td>
                <th scope="row">
                  {s.slug ? <Link href={`/schools/${s.slug}`}>{s.name}</Link> : s.name}{" "}
                  <span className="dsc-table__place">
                    {s.city}, {s.state} · {s.control === 1 ? "Public" : "Private nonprofit"}
                  </span>
                  <button
                    type="button"
                    className="dsc-linkbtn dsc-remove"
                    data-remove-key={key}
                    onClick={() => onRemove(key, s.name)}
                  >
                    Remove<span className="sr-only"> {s.name} from your shortlist</span>
                  </button>
                </th>
                <td className="nums">
                  {formatAdmitRate(s) ?? "—"}
                  {s.admit.source ? <span className="dsc-table__place dsc-nowrap">{sourceLabel(s.admit.source)}</span> : null}
                </td>
                <td className="nums">{count(s.ug) ?? "—"}</td>
                <td className="nums">{cohortRateText(s.grad.overall)}</td>
                {groups.map((g) => {
                  const o = s.grad[g];
                  const gap = gapText(o);
                  return (
                    <td key={g} className="nums">
                      <span className="dsc-table__line">Graduation: {cohortRateText(o)}</span>{" "}
                      {gap ? <span className="dsc-table__place">{gap}</span> : null}{" "}
                      <span className="dsc-table__line">On campus: {communityText(s, g)}</span>
                    </td>
                  );
                })}
                {races ? (
                  <td className="nums">
                    {count(s.enrollment.two_or_more) ?? "—"}
                    {twoOrMoreNote(s, groups) ? <span className="dsc-table__place">counted separately</span> : null}
                  </td>
                ) : null}
                <td className="nums">{usd(s.cost.net_price.avg) ?? "—"}</td>
                {bracket !== "avg" ? <td className="nums">{usd(s.cost.net_price[bracket]) ?? "—"}</td> : null}
                <td className="nums">
                  {pct(s.cost.inst_grant_pct)}
                  {s.cost.inst_grant_avg ? <span className="dsc-table__place">avg {usd(s.cost.inst_grant_avg)}</span> : null}
                </td>
                <td className="nums">{usd(s.cost.median_debt) ?? "—"}</td>
                <td className="nums">{usd(s.cost.earnings_10yr) ?? "—"}</td>
                <td className="nums dsc-briefing__housing">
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
                <td className="nums">{s.campus.student_faculty_ratio ?? "—"}</td>
                <td>
                  {a && a.sat25 !== null && a.sat75 !== null ? (
                    <span className="dsc-table__line nums">
                      SAT {a.sat25}–{a.sat75}
                    </span>
                  ) : null}
                  {a?.yield_pct !== null && a?.yield_pct !== undefined ? <span className="dsc-table__line nums">Yield {pct(a.yield_pct)}</span> : null}
                  {a?.retention_pct !== null && a?.retention_pct !== undefined ? (
                    <span className="dsc-table__line nums">Retention {pct(a.retention_pct)}</span>
                  ) : null}
                  {stamps.map((st) => (
                    <span key={st.key} className="dsc-table__line">
                      {st.text}
                    </span>
                  ))}
                  {year ? null : <span className="dsc-table__place">No Common Data Set figures on file</span>}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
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
  onBack,
  onSchoolsChange,
  onRemove,
  onMove = () => {},
  onChecklistChange = () => {},
}: {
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
  onBack: () => void;
  onSchoolsChange: (slugs: string[]) => void;
  /** Remove any school, with or without a Quadfile page. */
  onRemove: (key: string, name: string) => void;
  /** Reorder: the studio updates the pins, the URL, the comparison anchor, the CSV and the prompt. */
  onMove?: (key: string, action: MoveAction) => void;
  onChecklistChange?: (next: ChecklistItem[]) => void;
}) {
  const [announce, setAnnounce] = useState<{ text: string; error: boolean }>({ text: "", error: false });
  const [studioOpen, setStudioOpen] = useState(false);
  const studioHeadingRef = useRef<HTMLHeadingElement>(null);
  const focusStudio = useRef(false);
  const timer = useRef<number | null>(null);
  const studioId = useId().replace(/:/g, "");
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
  // After a row's Remove, focus goes to the next row's Remove (or the
  // previous one, or Back to Discovery when the table empties), never <body>.
  const pendingFocus = useRef<string | "back" | null>(null);
  // After a move, focus stays on the moved row: the same control when it is
  // still usable, else the row's nearest enabled order control.
  const pendingMove = useRef<{ key: string; action: MoveAction } | null>(null);
  const rowKeys = inData.map((e) => e.key).join("|");
  // The comparison below anchors on the first school with a Quadfile page.
  const anchorKey = entries.find((e) => isSlugKey(e.key))?.key ?? null;
  const anchorName = anchorKey ? (entries.find((e) => e.key === anchorKey)?.school?.name ?? anchorKey) : null;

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
    say(
      to === 0
        ? `Moved ${name} to #1. Side-by-side comparisons now anchor on ${name}.`
        : `Moved ${name} ${action === "down" ? "down" : "up"} to #${to + 1}.`,
    );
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
      <button type="button" className="dsc-back" onClick={onBack} ref={backRef}>
        ← Back to Discovery
      </button>
      <header className="dsc-briefing__head">
        <p className="meta">Shortlist Briefing · {n} {n === 1 ? "school" : "schools"}</p>
        <h1 className="dsc-briefing__title serif">Your shortlist, side by side</h1>
        <p className="dsc-briefing__deck">
          Federal figures and each school’s own Common Data Set, in your order. No scores and no grades.
        </p>
      </header>

      <div className="dsc-actions" role="group" aria-label="Shortlist actions">
        <button
          type="button"
          className="cd-btn dsc-btn-forest"
          onClick={toggleStudio}
          disabled={schools.length === 0}
          aria-expanded={studioOpen}
          aria-controls={studioId}
        >
          Build custom AI prompt <span aria-hidden="true">→</span>
        </button>
        <button type="button" className="cd-btn" onClick={() => window.print()}>
          Print or save PDF
        </button>
        <button type="button" className="cd-btn cd-btn--ghost" onClick={downloadCsv} disabled={schools.length === 0}>
          Download CSV
        </button>
        <button
          type="button"
          className="cd-btn cd-btn--ghost"
          onClick={copyLink}
          disabled={slugs.length === 0}
          aria-describedby={shareNote ? shareNoteId : undefined}
        >
          Copy shareable link
        </button>
        <p
          className={`dsc-actions__status${announce.error ? " dsc-error" : ""}`}
          role="status"
          aria-live="polite"
        >
          {announce.text}
        </p>
      </div>
      {shareNote ? (
        <p id={shareNoteId} className="dsc-hint dsc-sharenote">
          {shareNote}
        </p>
      ) : null}

      {!studioOpen && schools.length ? (
        <p className="dsc-ai__teaser">
          With <strong>Build custom AI prompt</strong>, your own AI assistant can turn this shortlist into a visual deck with
          charts, interview the student before recommending anything, or research campus life at every school on the list.
        </p>
      ) : null}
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
      />
      {trimmedNotes ? (
        <section className="dsc-notes-print" aria-hidden="true">
          <h2 className="dsc-h3">Personal notes</h2>
          <p>{trimmedNotes}</p>
        </section>
      ) : null}

      <section aria-labelledby="dsc-brief-fed">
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
          <BriefingTable entries={inData} groups={groups} bracket={weights.netPriceBracket} onRemove={removeRow} onMove={moveRow} />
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
      </section>

      <section className="dsc-dontshow" aria-labelledby="dsc-brief-dontshow">
        <h2 id="dsc-brief-dontshow" className="dsc-h2">
          What the numbers don’t show
        </h2>
        <ul>
          <li>Graduation rates describe students who started years ago. A program can change since then.</li>
          <li>Net price is an average for families who got federal aid. Your price comes from each school’s net price calculator.</li>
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
          {anchorName ? (
            <p className="dsc-anchornote" data-testid="dsc-anchor-note">
              Charts and headlines below compare every school against <strong>#1 ({anchorName})</strong>. Use{" "}
              <strong>Make #1</strong> or <strong>↑ / ↓</strong> above to change the anchor school.
            </p>
          ) : null}
          <p className="dsc-hint">
            Opening this briefing asks Quadfile for these schools’ Common Data Set reports, the same request a school page makes.
          </p>
          <SchoolBrowser brandColors={brandColors} schools={[...slugs]} onSchoolsChange={onSchoolsChange} />
        </section>
      ) : null}
    </div>
  );
}
