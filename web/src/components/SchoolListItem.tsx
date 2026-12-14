"use client";

import { ListLink } from "./ListLink";
import { SchoolGlyph } from "./SchoolGlyph";
import { trackEvent, trackSourceOpened } from "@/lib/analytics";
import {
  academicFitLabel,
  admissionsOutlookLabel,
  formatScorePosition,
  scorePositionAccessibleLabel,
  type Caveat,
} from "@/lib/positioning";
import type { RankedMatchSchool } from "@/lib/list-builder";
import { externalLinkRel } from "@/lib/client-info";
import { formatSubmitShare } from "@/lib/submit-share";

function formatPercent(value: number | null): string {
  if (value == null) return "n/a";
  const pct = value * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

function formatScoreRange(p25: number | null, p75: number | null, p50: number | null): string {
  if (p25 != null && p75 != null) return `${Math.round(p25)}–${Math.round(p75)}`;
  if (p50 != null) return `${Math.round(p50)} med`;
  return "n/a";
}

function scoreSubnote(p25: number | null, p75: number | null, p50: number | null, submitRate: number | null): string | null {
  const parts: string[] = [];
  if (p25 != null && p75 != null && p50 != null) parts.push(`med ${Math.round(p50)}`);
  if (submitRate != null && Number.isFinite(submitRate) && submitRate > 0) {
    parts.push(`${formatSubmitShare(submitRate)} sub`);
  }
  return parts.length ? parts.join(" · ") : null;
}


function caveatLabel(caveat: Caveat): string {
  switch (caveat) {
    case "low_sat_submit_rate":
      return "low SAT submit rate";
    case "low_act_submit_rate":
      return "low ACT submit rate";
    case "student_not_submitting":
      return "no score entered";
    case "stale_cds":
      return "stale CDS";
    case "sub_15_admit_rate_suppression":
      return "selectivity caution";
    case "no_sat_data":
      return "no SAT";
    case "no_act_data":
      return "no ACT";
    case "no_test_data":
      return "no test data";
    case "data_incomplete":
      return "incomplete data";
    case "no_admit_rate":
      return "no admit rate";
  }
}

export function SchoolListItem({
  school,
  brandColors,
  pinned = false,
  full = false,
  onTogglePin,
}: {
  school: RankedMatchSchool;
  brandColors?: string[] | null;
  /** On the browser-local shortlist (which stores the slug only, never scores or fit labels). */
  pinned?: boolean;
  /** The shortlist is at its cap and this school isn't on it: the button is aria-disabled. */
  full?: boolean;
  onTogglePin?: () => void;
}) {
  const caveats = school.result.caveats
    .filter((caveat) =>
      ["low_sat_submit_rate", "stale_cds", "sub_15_admit_rate_suppression", "data_incomplete", "no_admit_rate"].includes(caveat),
    )
    .slice(0, 2);

  return (
    <article className="match-school-row rule">
      <div className="match-school-row__identity">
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
            {school.schoolName}
          </ListLink>
        </div>
        <div className="match-school-row__meta mono">
          {school.state ? `${school.state} · ` : ""}
          {school.cdsYear} CDS
        </div>
        <div className="match-school-row__fitline mono">
          {academicFitLabel(school.result.academicFit)} · {admissionsOutlookLabel(school.result.admissionsOutlook)}
        </div>
      </div>

      <div className="match-school-row__metrics">
        <div>
          <span className="mono">Vs. enrolled</span>
          <strong>
            {school.bestPosition ? (
              <>
                <span aria-hidden="true">{formatScorePosition(school.bestPosition)}</span>
                <span className="sr-only">{scorePositionAccessibleLabel(school.bestPosition)}</span>
              </>
            ) : (
              "n/a"
            )}
          </strong>
        </div>
        <div>
          <span className="mono">SAT 25–75</span>
          <strong>{formatScoreRange(school.satCompositeP25, school.satCompositeP75, school.satCompositeP50)}</strong>
          {scoreSubnote(school.satCompositeP25, school.satCompositeP75, school.satCompositeP50, school.satSubmitRate) ? (
            <small className="match-metric-sub">
              {scoreSubnote(school.satCompositeP25, school.satCompositeP75, school.satCompositeP50, school.satSubmitRate)}
            </small>
          ) : null}
        </div>
        <div>
          <span className="mono">ACT 25–75</span>
          <strong>{formatScoreRange(school.actCompositeP25, school.actCompositeP75, school.actCompositeP50)}</strong>
          {scoreSubnote(school.actCompositeP25, school.actCompositeP75, school.actCompositeP50, school.actSubmitRate) ? (
            <small className="match-metric-sub">
              {scoreSubnote(school.actCompositeP25, school.actCompositeP75, school.actCompositeP50, school.actSubmitRate)}
            </small>
          ) : null}
        </div>
        <div>
          <span className="mono">Avg HS GPA</span>
          <strong>
            {school.avgHsGpa != null && school.avgHsGpa > 0 && school.avgHsGpa <= 5
              ? school.avgHsGpa.toFixed(2)
              : "n/a"}
          </strong>
          {school.avgHsGpa != null &&
          school.avgHsGpa > 0 &&
          school.avgHsGpa <= 5 &&
          school.hsGpaSubmitRate != null &&
          school.hsGpaSubmitRate > 0 ? (
            <small className="match-metric-sub">{formatSubmitShare(school.hsGpaSubmitRate)} sub</small>
          ) : null}
        </div>
        <div>
          <span className="mono">Admit rate</span>
          <strong>{formatPercent(school.acceptanceRate)}</strong>
        </div>
      </div>

      <div className="match-school-row__actions">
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
        {school.control !== "unknown" ? (
          <span className="cd-chip">{school.control.replace(/_/g, " ")}</span>
        ) : null}
        {caveats.map((caveat) => (
          <span key={caveat} className="cd-chip cd-chip--ochre">
            {caveatLabel(caveat)}
          </span>
        ))}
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
            source
          </a>
        ) : null}
      </div>
    </article>
  );
}
