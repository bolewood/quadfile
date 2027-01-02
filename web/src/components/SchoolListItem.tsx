"use client";

import { formatMatchAdmitRate } from "@/lib/match-admit-rate";
import { ListLink } from "./ListLink";
import { SchoolGlyph } from "./SchoolGlyph";
import { trackEvent, trackSourceOpened } from "@/lib/analytics";
import { formatLowSubmitCaution, scoreBandLabel, type StudentProfile } from "@/lib/positioning";
import type { ScoreBandMatchSchool } from "@/lib/list-builder";
import { externalLinkRel } from "@/lib/client-info";
import { formatSubmitShare } from "@/lib/submit-share";
import {
  compactRangeNote,
  examFigures,
  formatPublishedRange,
  noComparableReason,
  rangeUnavailable,
  scoreFigureNote,
  scoreFigureStatus,
  shareShowable,
  type Exam,
  type ScoreFigures,
} from "@/lib/match-view";

const EXAM_NAME: Record<Exam, string> = { sat: "SAT", act: "ACT" };

/** Full figures for the details panel. Never prints figures from our copy that can't all be right. */
function fullFiguresText(figures: ScoreFigures, exam: Exam): string {
  const status = scoreFigureStatus(figures, exam);
  if (status.kind === "not_submitted") return `0% of enrolled first-years submitted ${EXAM_NAME[exam]} scores.`;
  if (rangeUnavailable(figures, exam)) return "Range unavailable. See the note below.";
  const share = shareShowable(figures, exam) ? `${formatSubmitShare(figures.submitRate as number)} submitted` : null;
  if (status.kind === "missing") {
    return figures.p50 != null && Number.isFinite(figures.p50)
      ? `Median ${Math.round(figures.p50)} published without a 25th–75th range.`
      : "No range published.";
  }
  const r = (v: number | null) => (v != null && Number.isFinite(v) ? String(Math.round(v)) : "not published");
  const parts = [`25th ${r(figures.p25)}`, `median ${r(figures.p50)}`, `75th ${r(figures.p75)}`];
  if (share) parts.push(share);
  return parts.join(" · ");
}

function determiningExamText(school: ScoreBandMatchSchool, hasBothTests: boolean): string | null {
  const ev = school.bandEvaluation;
  if (ev.band === "no_comparable_range") return null;
  if (ev.examsDisagree && ev.determiningExam) {
    return `Grouped by ${ev.determiningExam.toUpperCase()} (${scoreBandLabel(ev.satBand)} on SAT; ${scoreBandLabel(ev.actBand)} on ACT)`;
  }
  if (ev.determiningExam === "both") {
    return `SAT & ACT both fall ${ev.band === "above_middle_50" ? "above the middle 50%" : ev.band === "within_middle_50" ? "within the middle 50%" : "below the middle 50%"}`;
  }
  if (hasBothTests && ev.determiningExam) {
    const missingOther = ev.determiningExam === "sat" ? "ACT" : "SAT";
    return `Grouped by ${ev.determiningExam.toUpperCase()} (${missingOther} range not comparable)`;
  }
  return null;
}

function compactExamTag(school: ScoreBandMatchSchool): string | null {
  const exam = school.bandEvaluation.determiningExam;
  if (exam === "both") return "SAT & ACT";
  if (exam === "sat" || exam === "act") return `by ${exam.toUpperCase()}`;
  return null;
}

function formatEnteredGpaNote(gpa: number | undefined, scale: StudentProfile["gpaScale"]): string | null {
  if (gpa == null) return null;
  if (scale === "weighted") return `Your GPA ${gpa} (weighted, and school scales vary)`;
  if (scale === "unweighted_4") return `Your GPA ${gpa} (unweighted 4.0, reference only)`;
  return `Your GPA ${gpa} (reference only)`;
}

function validAvgGpa(value: number | null): value is number {
  return value != null && value > 0 && value <= 5;
}

/** A share above 100% in our copy can't be right, so it isn't shown. */
function validShare(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0 && value <= 1;
}

export function SchoolListItem({
  school,
  enteredGpa,
  enteredGpaScale,
  hasBothTests = false,
  enteredExams,
  brandColors,
  pinned = false,
  full = false,
  onTogglePin,
  onOpenSchool,
}: {
  school: ScoreBandMatchSchool;
  enteredGpa?: number;
  enteredGpaScale?: StudentProfile["gpaScale"];
  hasBothTests?: boolean;
  /** Which tests the student entered; explains a missing comparison. Defaults to the tests with a position. */
  enteredExams?: { sat: boolean; act: boolean };
  brandColors?: string[] | null;
  /** On the browser-local shortlist (which stores the slug only, never scores or band results). */
  pinned?: boolean;
  /** The shortlist is at its cap and this school isn't on it: the button is aria-disabled. */
  full?: boolean;
  onTogglePin?: () => void;
  /** Called before leaving for the school page or file, so Back can return to this row. */
  onOpenSchool?: () => void;
}) {
  const ev = school.bandEvaluation;
  const posDisplay = ev.bestPositionDisplay;
  const admitRate = school.admissionsNote ? "Not comparable" : formatMatchAdmitRate(school.acceptanceRate);
  const examNote = determiningExamText(school, hasBothTests);
  const gpaReference = formatEnteredGpaNote(enteredGpa, enteredGpaScale);
  const sat = examFigures(school, "sat");
  const act = examFigures(school, "act");
  const entered = enteredExams ?? { sat: ev.satPosition != null || hasBothTests, act: ev.actPosition != null || hasBothTests };
  const lowSubmitCaution = formatLowSubmitCaution({
    lowSat: ev.lowSatSubmit,
    satSubmitRate: school.satSubmitRate,
    lowAct: ev.lowActSubmit,
    actSubmitRate: school.actSubmitRate,
    groupLabel: "enrolled first-years",
  });
  const figureNotes = (["sat", "act"] as const)
    .map((exam) => scoreFigureNote(exam === "sat" ? sat : act, exam))
    .filter((note): note is string => note != null);
  const noteCount =
    figureNotes.length + (lowSubmitCaution ? 1 : 0) + (ev.staleCds ? 1 : 0) + (ev.sub15AdmitRate ? 1 : 0);
  const satNote = compactRangeNote(sat, "sat");
  const actNote = compactRangeNote(act, "act");
  const examTag = compactExamTag(school);
  const otherExam = ev.determiningExam === "sat" ? "ACT" : "SAT";
  const otherPosition = ev.examsDisagree
    ? otherExam === "ACT" ? ev.actPositionDisplay : ev.satPositionDisplay
    : null;
  const meta = [
    school.state,
    school.control !== "unknown" ? school.control.replace(/_/g, " ") : null,
    `${school.cdsYear} report`,
  ]
    .filter(Boolean)
    .join(" · ");
  const rowId = `match-row-${school.schoolId}`;

  const openSource = () => {
    onOpenSchool?.();
    trackSourceOpened({
      surface: "match_builder",
      schoolId: school.schoolId,
      cdsYear: school.cdsYear,
      action: "open_archive",
    });
  };

  return (
    <article className="match-row" id={rowId} aria-labelledby={`${rowId}-name`} tabIndex={-1}>
      <div className="match-row__head">
        <div className="match-row__identity">
          <h4 className="match-row__name" id={`${rowId}-name`}>
            <ListLink
              href={school.schoolUrl}
              className="school-name-with-glyph"
              onClick={() => {
                onOpenSchool?.();
                trackEvent("match_school_opened", {
                  school_id: school.schoolId,
                  cds_year: school.cdsYear,
                });
              }}
            >
              <SchoolGlyph brandColors={brandColors} />
              <span>{school.schoolName}</span>
            </ListLink>
          </h4>
          <div className="match-row__meta mono">{meta}</div>
        </div>
        <div className="match-row__actions">
          {onTogglePin ? (
            <button
              type="button"
              className="match-pin"
              aria-pressed={pinned}
              aria-disabled={full || undefined}
              data-testid="match-pin"
              onClick={onTogglePin}
            >
              {pinned ? (
                <>
                  <span aria-hidden="true">✓</span> Shortlisted
                </>
              ) : (
                <>
                  <span aria-hidden="true">+</span> Shortlist
                </>
              )}
              <span className="sr-only">: {school.schoolName}</span>
            </button>
          ) : null}
          {school.archiveUrl ? (
            <a
              href={school.archiveUrl}
              target="_blank"
              rel={externalLinkRel(school.archiveUrl)}
              className="match-source-link mono"
              onClick={openSource}
            >
              Original file ↗<span className="sr-only"> ({school.schoolName}, opens in a new tab)</span>
            </a>
          ) : null}
        </div>
      </div>

      <dl className="match-facts">
        <div className={`match-fact match-fact--position match-fact--${ev.band}`}>
          <dt>Your score</dt>
          <dd>
            <strong>
              {posDisplay ? (
                <>
                  <span aria-hidden="true">{posDisplay.shortLabel}</span>
                  <span className="sr-only">{posDisplay.accessibleLabel}</span>
                </>
              ) : (
                "Not comparable"
              )}
            </strong>{" "}
            {posDisplay ? (
              examTag ? <small>{examTag}</small> : null
            ) : (
              <small>{noComparableReason(school, entered)}</small>
            )}
            {otherPosition ? (
              <small>
                {otherExam} <span aria-hidden="true">{otherPosition.shortLabel}</span>
                <span className="sr-only">{otherPosition.accessibleLabel}</span>
              </small>
            ) : null}
          </dd>
        </div>
        {(["sat", "act"] as const).map((exam) => {
          const figures = exam === "sat" ? sat : act;
          const note = exam === "sat" ? satNote : actNote;
          return (
            <div key={exam} className="match-fact">
              <dt>{EXAM_NAME[exam]} 25–75</dt>
              <dd className="nums">
                <strong>{formatPublishedRange(figures, exam)}</strong>{" "}
                {note == null ? null : note.flag && school.archiveUrl ? (
                  <a
                    className="match-fact__flag"
                    href={school.archiveUrl}
                    target="_blank"
                    rel={externalLinkRel(school.archiveUrl)}
                    onClick={openSource}
                    data-testid="match-check-original"
                  >
                    {note.text} ↗<span className="sr-only"> {EXAM_NAME[exam]} figures for {school.schoolName} (opens in a new tab)</span>
                  </a>
                ) : (
                  <small className={note.flag ? "match-fact__flag" : undefined}>{note.text}</small>
                )}
              </dd>
            </div>
          );
        })}
        <div className="match-fact">
          <dt>Avg HS GPA</dt>
          <dd className="nums">
            <strong>{validAvgGpa(school.avgHsGpa) ? school.avgHsGpa.toFixed(2) : "Not reported"}</strong>{" "}
            {validAvgGpa(school.avgHsGpa) && validShare(school.hsGpaSubmitRate) ? (
              <small>{formatSubmitShare(school.hsGpaSubmitRate)} submitted</small>
            ) : null}
          </dd>
        </div>
        <div className="match-fact">
          <dt>Admit rate</dt>
          <dd className="nums">
            <strong data-testid="match-admit-rate">{admitRate}</strong>{" "}
            <small>{school.admissionsNote ? "September admits only" : "all applicants"}</small>
          </dd>
        </div>
      </dl>

      <details className="match-row__details">
        <summary>
          Details and sources{noteCount > 0 ? <span className="match-row__notes"> · <span className="nums">{noteCount}</span> {noteCount === 1 ? "note" : "notes"}</span> : null}<span className="sr-only"> for {school.schoolName}</span>
        </summary>
        <div className="match-signal-cols">
          <div className="match-signal-col">
            <div className="match-signal-col__label">Published score range · CDS C9</div>
            <p className="match-signal-col__sub">
              Middle 50% of enrolled first-years who submitted scores.
            </p>
            {examNote ? <div className="match-signal-col__exam">{examNote}</div> : null}
            <dl className="match-detail-list">
              {(["sat", "act"] as const).map((exam) => {
                const display = exam === "sat" ? ev.satPositionDisplay : ev.actPositionDisplay;
                return (
                  <div key={exam}>
                    <dt>{EXAM_NAME[exam]}</dt>
                    <dd className="nums">
                      {display ? (
                        <strong>
                          <span aria-hidden="true">Yours: {display.shortLabel}</span>
                          <span className="sr-only">Your score is {display.accessibleLabel}</span>
                        </strong>
                      ) : null}{" "}
                      <span>{fullFiguresText(exam === "sat" ? sat : act, exam)}</span>
                    </dd>
                  </div>
                );
              })}
              <div>
                <dt>GPA · C12</dt>
                <dd className="nums">
                  <span>
                    {validAvgGpa(school.avgHsGpa)
                      ? `Average ${school.avgHsGpa.toFixed(2)}${
                          validShare(school.hsGpaSubmitRate)
                            ? `, ${formatSubmitShare(school.hsGpaSubmitRate)} of enrolled first-years reported a GPA`
                            : ""
                        }`
                      : "Average high school GPA not reported"}
                  </span>{" "}
                  {gpaReference ? <small className="match-gpa-ref">{gpaReference}</small> : null}
                </dd>
              </div>
            </dl>
            {figureNotes.map((note) => (
              <p key={note} className="match-signal-caution" data-testid="match-figure-conflict">
                {note}{school.archiveUrl ? " " : null}{school.archiveUrl ? <a href={school.archiveUrl} target="_blank" rel={externalLinkRel(school.archiveUrl)} onClick={openSource}>Open the {school.cdsYear} report ↗<span className="sr-only"> (opens in a new tab)</span></a> : null}
              </p>
            ))}
            {lowSubmitCaution ? <p className="match-signal-caution">{lowSubmitCaution}</p> : null}
            {ev.staleCds ? (
              <p className="match-signal-caution">
                Latest structured Common Data Set on file ({school.cdsYear}) is older than 3 years.
              </p>
            ) : null}
          </div>

          <div className="match-signal-col">
            <div className="match-signal-col__label">{school.admissionsNote ? "Admit rate" : "Historical whole-college admit rate"} · CDS C1</div>
            <div className="match-signal-col__value nums">{admitRate}</div>
            <div className="match-signal-col__sub">
              {school.cdsYear} {school.admissionsNote ?? "overall admit rate for all applicants, separate from score positioning."}
            </div>
            {ev.sub15AdmitRate ? (
              <p className="match-signal-caution">
                Admits under 15% of applicants overall, so high test scores do not make admission likely.
              </p>
            ) : null}
            <ul className="match-row__sources">
              {school.archiveUrl ? (
                <li>
                  <a
                    href={school.archiveUrl}
                    target="_blank"
                    rel={externalLinkRel(school.archiveUrl)}
                    onClick={openSource}
                  >
                    {school.cdsYear} Common Data Set file ↗<span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </li>
              ) : (
                <li>Original file not archived for {school.cdsYear}.</li>
              )}
              <li>
                <ListLink
                  href={school.schoolUrl}
                  onClick={() => {
                    onOpenSchool?.();
                    trackEvent("match_school_opened", { school_id: school.schoolId, cds_year: school.cdsYear });
                  }}
                >
                  {school.schoolName} profile <span aria-hidden="true">→</span>
                </ListLink>
              </li>
            </ul>
          </div>
        </div>
      </details>
    </article>
  );
}
