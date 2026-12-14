"use client";

import { useEffect, useMemo, useState } from "react";
import { trackEvent } from "@/lib/analytics";
import {
  ESTIMATED_PERCENTILE_NOTE,
  evaluateScoreBands,
  scoreBandLabel,
  type SchoolAcademicProfile,
  type StudentProfile,
} from "@/lib/positioning";
import { formatSubmitShare } from "@/lib/submit-share";

const STORAGE_KEY = "cdfyi.positioningProfile.v1";

type StoredProfile = StudentProfile & {
  savedAt?: string;
};

function numberOrUndefined(value: FormDataEntryValue | null): number | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function formatGpa(value: number | null | undefined): string {
  if (value == null) return "not reported";
  return value.toFixed(2).replace(/0$/, "").replace(/\.0$/, "");
}

function formatAdmitPercent(rate: number | null): string {
  if (rate == null) return "Not reported";
  const pct = rate * 100;
  return pct > 0 && pct < 10 ? `${pct.toFixed(1)}%` : `${Math.round(pct)}%`;
}

function GpaScaleReference({ gpa, scale }: { gpa: number | undefined; scale: StudentProfile["gpaScale"] }) {
  if (gpa == null) return <small>No GPA entered</small>;
  const note =
    scale === "weighted"
      ? "weighted — scales vary"
      : scale === "unweighted_4"
        ? "unweighted 4.0 — reference only"
        : "reference only — scales vary";
  return <small>Your entered GPA {formatGpa(gpa)} ({note})</small>;
}

export function PositioningCardProfile({ school }: { school: SchoolAcademicProfile }) {
  const [profile, setProfile] = useState<StoredProfile | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as StoredProfile;
      setProfile(parsed);
    } catch {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  }, []);

  const bandEval = useMemo(
    () => (profile ? evaluateScoreBands(profile, school) : null),
    [profile, school],
  );

  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const next: StoredProfile = {
      gpa: numberOrUndefined(form.get("gpa")),
      sat: numberOrUndefined(form.get("sat")),
      act: numberOrUndefined(form.get("act")),
      gpaScale: (form.get("gpaScale") as StudentProfile["gpaScale"]) ?? "unknown",
      savedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    setProfile(next);
    setEditing(false);
    trackEvent("positioning_profile_entered", {
      school_id: school.schoolId,
      cds_year: school.cdsYear,
      has_gpa: next.gpa != null,
      has_sat: next.sat != null,
      has_act: next.act != null,
    });
  }

  function clearProfile() {
    window.localStorage.removeItem(STORAGE_KEY);
    trackEvent("positioning_profile_cleared", {
      school_id: school.schoolId,
      cds_year: school.cdsYear,
    });
    setProfile(null);
    setEditing(true);
  }

  if (editing || !profile) {
    return (
      <div className="positioning-profile">
        <p className="positioning-profile__lede">
          Add your GPA and test score to compare against this school's published CDS bands.
        </p>
        <form className="positioning-form" onSubmit={onSubmit}>
          <label>
            <span>GPA (reference only)</span>
            <input
              name="gpa"
              type="number"
              inputMode="decimal"
              min="0"
              max="5"
              step="0.01"
              defaultValue={profile?.gpa ?? ""}
            />
          </label>
          <label>
            <span>SAT composite</span>
            <input
              name="sat"
              type="number"
              inputMode="numeric"
              min="400"
              max="1600"
              step="10"
              defaultValue={profile?.sat ?? ""}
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
              defaultValue={profile?.act ?? ""}
            />
          </label>
          <label>
            <span>GPA scale</span>
            <select name="gpaScale" defaultValue={profile?.gpaScale ?? "unknown"}>
              <option value="unknown">Unknown</option>
              <option value="unweighted_4">Unweighted 4.0</option>
              <option value="weighted">Weighted</option>
            </select>
          </label>
          <div className="positioning-form__actions">
            <button className="cd-btn" type="submit">
              Show my position
            </button>
            {profile && (
              <button className="cd-btn cd-btn--ghost" type="button" onClick={() => setEditing(false)}>
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>
    );
  }

  const satDisplay = bandEval?.satPositionDisplay;
  const actDisplay = bandEval?.actPositionDisplay;
  const hasEstimatedPercentile = Boolean(satDisplay?.isEstimate || actDisplay?.isEstimate);
  const lowSatReported = Boolean(bandEval?.lowSatSubmit);
  const lowActReported = Boolean(bandEval?.lowActSubmit);

  return (
    <div className="positioning-profile">
      {bandEval ? (
        <div className="positioning-profile__signals" data-testid="positioning-separated-signals">
          <div className="positioning-signal-box">
            <span className="mono positioning-signal-box__label">Published score range · CDS C9</span>
            <strong className="serif positioning-signal-box__value">
              {profile.sat != null || profile.act != null ? scoreBandLabel(bandEval.band) : "Enter SAT or ACT"}
            </strong>
            {bandEval.examsDisagree && bandEval.determiningExam ? (
              <p className="positioning-signal-box__note">
                Grouped by {bandEval.determiningExam.toUpperCase()} ({scoreBandLabel(bandEval.satBand)} on SAT;{" "}
                {scoreBandLabel(bandEval.actBand)} on ACT).
              </p>
            ) : null}
          </div>
          <div className="positioning-signal-box">
            <span className="mono positioning-signal-box__label">Historical overall admit rate · CDS C1</span>
            <strong className="serif positioning-signal-box__value nums">
              {formatAdmitPercent(school.acceptanceRate)}
            </strong>
            <p className="positioning-signal-box__note">
              Whole-college {school.cdsYear} figure, separate from score positioning.
            </p>
          </div>
        </div>
      ) : null}

      <div className="positioning-profile__details">
        <div>
          <span className="mono">Your SAT</span>
          <strong>{profile.sat ?? "n/a"}</strong>
          <small>
            {satDisplay ? (
              <>
                <span aria-hidden="true">{satDisplay.shortLabel}</span>
                <span className="sr-only">{satDisplay.accessibleLabel}</span>
              </>
            ) : (
              "n/a"
            )}
          </small>
        </div>
        <div>
          <span className="mono">Your ACT</span>
          <strong>{profile.act ?? "n/a"}</strong>
          <small>
            {actDisplay ? (
              <>
                <span aria-hidden="true">{actDisplay.shortLabel}</span>
                <span className="sr-only">{actDisplay.accessibleLabel}</span>
              </>
            ) : (
              "n/a"
            )}
          </small>
        </div>
        <div>
          <span className="mono">School avg HS GPA</span>
          <strong>{formatGpa(school.avgHsGpa)}</strong>
          <GpaScaleReference gpa={profile.gpa} scale={profile.gpaScale} />
        </div>
      </div>

      {bandEval?.sub15AdmitRate ? (
        <p className="positioning-caution">
          Admits under 15% of applicants overall — high test scores do not make admission likely.
        </p>
      ) : null}
      {lowSatReported ? (
        <p className="positioning-caution">
          Only {formatSubmitShare(school.satSubmitRate ?? 0)} of enrolled students submitted SAT scores — published SAT range reflects submitters only.
        </p>
      ) : null}
      {lowActReported ? (
        <p className="positioning-caution">
          Only {formatSubmitShare(school.actSubmitRate ?? 0)} of enrolled students submitted ACT scores — published ACT range reflects submitters only.
        </p>
      ) : null}
      {bandEval?.staleCds ? (
        <p className="positioning-caution">
          Latest structured Common Data Set on file ({school.cdsYear}) is older than 3 years.
        </p>
      ) : null}

      {hasEstimatedPercentile ? (
        <p style={{ margin: 0, fontSize: 13, color: "var(--ink-2)" }}>{ESTIMATED_PERCENTILE_NOTE}</p>
      ) : null}

      <div className="positioning-profile__actions">
        <button className="cd-btn cd-btn--ghost" type="button" onClick={() => setEditing(true)}>
          Edit scores
        </button>
        <button className="cd-btn cd-btn--ghost" type="button" onClick={clearProfile}>
          Clear
        </button>
      </div>
    </div>
  );
}
