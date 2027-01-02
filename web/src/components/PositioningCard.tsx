import { comparativeAdmission } from "@/lib/admissions-scope";
import { formatMatchAdmitRate } from "@/lib/match-admit-rate";
import Link from "next/link";
import { PositioningCardProfile } from "./PositioningCardProfile";
import type { SchoolAcademicProfile } from "@/lib/positioning";
import { externalLinkRel } from "@/lib/client-info";
import { fallOfCdsYear, formatSubmitShare, submitShareCaption, type TestName } from "@/lib/submit-share";

type PositioningCardProps = {
  school: SchoolAcademicProfile;
  sourceHref: string | null;
};

const HIDDEN_QUALITY_FLAGS = new Set(["wrong_file", "blank_template", "low_coverage"]);

function formatShare(value: number | null): string {
  return value == null ? "n/a" : formatSubmitShare(value).toUpperCase();
}

function formatScore(value: number | null): string {
  return value == null ? "-" : value.toLocaleString();
}

function RangeStrip({
  test,
  school,
  p25,
  p50,
  p75,
  submitRate,
  year,
}: {
  test: TestName;
  school: string;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  submitRate: number | null;
  year: string;
}) {
  const label = `${test} composite`;
  const hasRange = p25 != null && p50 != null && p75 != null;
  const values = [
    { label: "25th", value: p25 },
    { label: "Median", value: p50 },
    { label: "75th", value: p75 },
  ];

  return (
    <div className="positioning-range">
      <div className="positioning-range__head">
        <span>{label}</span>
        <span>
          {hasRange
            ? "Middle 50% of score submitters"
            : submitRate != null
              ? "Composite not reported"
              : "Not reported"}
        </span>
      </div>
      {hasRange && (
        <>
          <div className="positioning-range__track" aria-hidden="true">
            <span style={{ left: "0%" }} />
            <span style={{ left: "50%" }} />
            <span style={{ left: "100%" }} />
          </div>
          <div className="positioning-range__values" aria-label={`${label} percentile scores`}>
            {values.map((item) => (
              <div key={item.label}>
                <span>{item.label}</span>
                <strong>{formatScore(item.value)}</strong>
              </div>
            ))}
          </div>
        </>
      )}
      {hasRange ? (
        <>
          {submitRate != null && (
            <p className="positioning-range__caption positioning-range__caption--sentence">
              {submitShareCaption({ test, school, share: submitRate, fall: fallOfCdsYear(year) })}
            </p>
          )}
          <div className="positioning-range__caption">
            § {submitRate == null ? "SUBMIT RATE NOT REPORTED · " : ""}
            {year} CDS · <Link href="/methodology/positioning">METHOD →</Link>
          </div>
        </>
      ) : (
        <div className="positioning-range__caption">
          {submitRate != null ? (
            // A submit rate with no composite range reads as a contradiction
            // beside "SAT SUBMIT 79%" unless the caption says which part is missing.
            <>{`§ ${formatSubmitShare(submitRate)} SUBMITTED ${test} SCORES · COMBINED COMPOSITE NOT REPORTED IN THIS CDS YEAR`}</>
          ) : (
            <>§ {label} NOT REPORTED IN THIS CDS YEAR</>
          )}
        </div>
      )}
    </div>
  );
}
// A share of 0 means no range: not shown, and not used to place a score.
function shownProfile(reported: SchoolAcademicProfile): SchoolAcademicProfile {
  const noSat = reported.satSubmitRate === 0;
  const noAct = reported.actSubmitRate === 0;
  return {
    ...reported,
    ...(noSat ? { satCompositeP25: null, satCompositeP50: null, satCompositeP75: null } : {}),
    ...(noAct ? { actCompositeP25: null, actCompositeP50: null, actCompositeP75: null } : {}),
  };
}

// The card renders only when this holds. Section links use it too, so a
// "Test scores" jump never points at a card that rendered nothing.
export function positioningVisible(reported: SchoolAcademicProfile) {
  const school = shownProfile(reported);
  if (HIDDEN_QUALITY_FLAGS.has(school.dataQualityFlag ?? "")) return false;
  return school.satCompositeP50 != null || school.actCompositeP50 != null;
}

export function PositioningCard({ school: reported, sourceHref }: PositioningCardProps) {
  const school = shownProfile(reported);
  const noSat = reported.satSubmitRate === 0;
  const noAct = reported.actSubmitRate === 0;
  if (!positioningVisible(reported)) return null;
  const comparison = comparativeAdmission(school.schoolId, school.cdsYear, school.acceptanceRate);

  return (
    <section className="positioning-card rule-2" aria-labelledby="positioning-title">
      <div className="meta">§ Academic profile</div>
      <div className="positioning-card__body cd-card cd-card--cut">
        <div className="positioning-card__grid">
          <div>
            <h2 id="positioning-title" className="serif positioning-card__title">
              How your scores compare at {school.schoolName}.
            </h2>
            <div className="positioning-card__ranges">
              {!noSat && (
                <RangeStrip
                  test="SAT"
                  school={school.schoolName}
                  p25={school.satCompositeP25}
                  p50={school.satCompositeP50}
                  p75={school.satCompositeP75}
                  submitRate={school.satSubmitRate}
                  year={school.cdsYear}
                />
              )}
              {!noAct && (
                <RangeStrip
                  test="ACT"
                  school={school.schoolName}
                  p25={school.actCompositeP25}
                  p50={school.actCompositeP50}
                  p75={school.actCompositeP75}
                  submitRate={school.actSubmitRate}
                  year={school.cdsYear}
                />
              )}
            </div>
            <div className="positioning-card__stats mono">
              <span>
                {comparison.admissionsNote ? "SEPTEMBER ADMITS ÷ ALL APPLICANTS" : "ADMIT RATE"}{" "}
                {formatMatchAdmitRate(school.acceptanceRate, "n/a")}
              </span>
              <span>SAT SUBMIT {formatShare(school.satSubmitRate)}</span>
              <span>ACT SUBMIT {formatShare(school.actSubmitRate)}</span>
            </div>
          </div>

          <PositioningCardProfile school={{ ...school, ...comparison }} />
        </div>

        <div className="positioning-card__source card-source-actions rule mono">
          <span>§ SOURCE: COMMON DATA SET {school.cdsYear} · §C.7 §C.9 §C.11 §C.12</span>
          {sourceHref ? (
            <span>
              <a href={sourceHref} target="_blank" rel={externalLinkRel(sourceHref)}>
                ARCHIVED SOURCE →
              </a>
            </span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
