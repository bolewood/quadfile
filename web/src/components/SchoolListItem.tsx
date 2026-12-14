"use client";

import { ListLink } from "./ListLink";
import { SchoolGlyph } from "./SchoolGlyph";
import { trackEvent, trackSourceOpened } from "@/lib/analytics";
import { scoreBandLabel, type StudentProfile } from "@/lib/positioning";
import type { ScoreBandMatchSchool } from "@/lib/list-builder";
import { externalLinkRel } from "@/lib/client-info";
import { formatSubmitShare } from "@/lib/submit-share";

function formatPercent(value: number | null): string {
  if (value == null) return "Not reported";
  const pct = value * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

function formatScoreRange(p25: number | null, p75: number | null, p50: number | null): string {
  if (p25 != null && p75 != null) return `${Math.round(p25)}–${Math.round(p75)}`;
  if (p50 != null) return `${Math.round(p50)} median`;
  return "Not published";
}

function scoreSubnote(p25: number | null, p75: number | null, p50: number | null, submitRate: number | null): string | null {
  const parts: string[] = [];
  if (p25 != null && p75 != null && p50 != null) parts.push(`median ${Math.round(p50)}`);
  if (submitRate != null && Number.isFinite(submitRate) && submitRate > 0) {
    parts.push(`${formatSubmitShare(submitRate)} submitted`);
  }
  return parts.length ? parts.join(" · ") : null;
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

function formatEnteredGpaNote(gpa: number | undefined, scale: StudentProfile["gpaScale"]): string | null {
  if (gpa == null) return null;
  if (scale === "weighted") return `Your GPA ${gpa} (weighted — scales vary)`;
  if (scale === "unweighted_4") return `Your GPA ${gpa} (unweighted 4.0 — reference only)`;
  return `Your GPA ${gpa} (reference only)`;
}

export function SchoolListItem({
  school,
  enteredGpa,
  enteredGpaScale,
  hasBothTests = false,
  brandColors,
  pinned = false,
  full = false,
  onTogglePin,
}: {
  school: ScoreBandMatchSchool;
  enteredGpa?: number;
  enteredGpaScale?: StudentProfile["gpaScale"];
  hasBothTests?: boolean;
  brandColors?: string[] | null;
  /** On the browser-local shortlist (which stores the slug only, never scores or band results). */
  pinned?: boolean;
  /** The shortlist is at its cap and this school isn't on it: the button is aria-disabled. */
  full?: boolean;
  onTogglePin?: () => void;
}) {
  const ev = school.bandEvaluation;
  const posDisplay = ev.bestPositionDisplay;
  const examNote = determiningExamText(school, hasBothTests);
  const gpaReference = formatEnteredGpaNote(enteredGpa, enteredGpaScale);
  const zeroSat = school.satSubmitRate === 0;
  const zeroAct = school.actSubmitRate === 0;
  const satNote = zeroSat
    ? "0% submitted SAT"
    : scoreSubnote(school.satCompositeP25, school.satCompositeP75, school.satCompositeP50, school.satSubmitRate);
  const actNote = zeroAct
    ? "0% submitted ACT"
    : scoreSubnote(school.actCompositeP25, school.actCompositeP75, school.actCompositeP50, school.actSubmitRate);

  return (
    <article className="match-school-row">
      <div className="match-school-row__head">
        <div>
          <div className="match-school-row__name">
            <ListLink
              href={school.schoolUrl}
              className="school-name-with-glyph"
              onClick={() =>
                trackEvent("match_school_opened", {
                  school_id: school.schoolId,
                  cds_year: school.cdsYear,
                })
              }
            >
              <SchoolGlyph brandColors={brandColors} />
              <span>{school.schoolName}</span>
            </ListLink>
          </div>
          <div className="match-school-row__meta mono">
            {`${school.state ? `${school.state} · ` : ""}${school.cdsYear} Common Data Set${school.control !== "unknown" ? ` · ${school.control.replace(/_/g, " ")}` : ""}`}
          </div>
        </div>
        <div className="match-school-row__top-actions">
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
              onClick={() =>
                trackSourceOpened({
                  surface: "match_builder",
                  schoolId: school.schoolId,
                  cdsYear: school.cdsYear,
                  action: "open_archive",
                })
              }
            >
              Original file ↗<span className="sr-only"> ({school.schoolName})</span>
            </a>
          ) : null}
        </div>
      </div>

      <div className="match-signal-cols">
        <div className="match-signal-col">
          <div className="match-signal-col__label">Published score range · CDS C9</div>
          <div className="match-signal-col__value">
            {posDisplay ? (
              <>
                <span aria-hidden="true">{posDisplay.shortLabel}</span>
                <span className="sr-only">{posDisplay.accessibleLabel}</span>
              </>
            ) : (
              "No comparable range"
            )}
          </div>
          {examNote ? <div className="match-signal-col__exam">{examNote}</div> : null}
          <dl className="match-signal-grid">
            <div>
              <dt>SAT 25–75</dt>
              <dd className="nums">
                <strong>
                  {zeroSat
                    ? "Not applicable"
                    : formatScoreRange(school.satCompositeP25, school.satCompositeP75, school.satCompositeP50)}
                </strong>
                {" "}
                {satNote ? <small>{satNote}</small> : null}
              </dd>
            </div>
            <div>
              <dt>ACT 25–75</dt>
              <dd className="nums">
                <strong>
                  {zeroAct
                    ? "Not applicable"
                    : formatScoreRange(school.actCompositeP25, school.actCompositeP75, school.actCompositeP50)}
                </strong>
                {" "}
                {actNote ? <small>{actNote}</small> : null}
              </dd>
            </div>
            <div>
              <dt>Avg HS GPA</dt>
              <dd className="nums">
                <strong>
                  {school.avgHsGpa != null && school.avgHsGpa > 0 && school.avgHsGpa <= 5
                    ? school.avgHsGpa.toFixed(2)
                    : "Not reported"}
                </strong>
                {" "}
                {school.avgHsGpa != null &&
                school.avgHsGpa > 0 &&
                school.avgHsGpa <= 5 &&
                school.hsGpaSubmitRate != null &&
                school.hsGpaSubmitRate > 0 ? (
                  <small>{formatSubmitShare(school.hsGpaSubmitRate)} submitted</small>
                ) : null}
                {" "}
                {gpaReference ? <small className="match-gpa-ref">{gpaReference}</small> : null}
              </dd>
            </div>
          </dl>
          {ev.lowSatSubmit ? (
            <p className="match-signal-caution">
              Only {formatSubmitShare(school.satSubmitRate ?? 0)} of enrolled first-years submitted SAT scores — published SAT range reflects submitters only.
            </p>
          ) : null}
          {ev.lowActSubmit ? (
            <p className="match-signal-caution">
              Only {formatSubmitShare(school.actSubmitRate ?? 0)} of enrolled first-years submitted ACT scores — published ACT range reflects submitters only.
            </p>
          ) : null}
          {ev.staleCds ? (
            <p className="match-signal-caution">
              Latest structured Common Data Set on file ({school.cdsYear}) is older than 3 years.
            </p>
          ) : null}
        </div>

        <div className="match-signal-col">
          <div className="match-signal-col__label">Historical whole-college admit rate · CDS C1</div>
          <div className="match-signal-col__value nums">{formatPercent(school.acceptanceRate)}</div>
          <div className="match-signal-col__sub">
            {school.cdsYear} overall admit rate for all applicants, separate from score positioning.
          </div>
          {ev.sub15AdmitRate ? (
            <p className="match-signal-caution">
              Admits under 15% of applicants overall — high test scores do not make admission likely.
            </p>
          ) : null}
        </div>
      </div>
    </article>
  );
}
