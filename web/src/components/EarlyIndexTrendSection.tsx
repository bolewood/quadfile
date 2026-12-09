// PRD 042: the "since before COVID" chart at the top of /early-index. Server
// component: every sentence with a number is computed from the same trend
// object the chart and the CSV are built from.

import { DATA_LICENSE_NAME, DATA_LICENSE_URL } from "@/lib/data-license";
import {
  trendFacts,
  trendHeadline,
  trendSummaryText,
  TREND_CSV_FILENAME,
  TREND_CSV_PATH,
  type EarlyIndexTrend,
} from "@/lib/early-index-trend";
import { EarlyIndexTrendChart, EarlyIndexTrendKey } from "./EarlyIndexTrendChart";

export function EarlyIndexTrendSection({ trend }: { trend: EarlyIndexTrend | null }) {
  const facts = trend ? trendFacts(trend) : null;
  // No usable panel (the 2019-20 rows haven't loaded, or too few colleges): show nothing rather than a thin chart.
  if (!trend || !facts) return null;
  const changed = trend.panel.filter((s) => s.planChanged);
  const exact2025 = trend.panel.filter((s) => s.current.classShare.basis === "exact");
  return (
    <section aria-labelledby="ei-trend-heading" className="ei-section ei-section--trend">
      <p className="meta">
        Then and now · <span className="ei-num">n = {facts.n}</span> colleges · §C1 · §C21
      </p>
      <h2 id="ei-trend-heading" className="serif">
        {trendHeadline(facts)}
      </h2>
      <p className="ei-trend__sub">
        Each dot is a college’s 2025–26 Common Data Set. The dashed line shows the same colleges in 2019–20, the last
        class admitted before COVID.
      </p>
      <div className="cd-card eit-card">
        <EarlyIndexTrendKey />
        <EarlyIndexTrendChart trend={trend} />
      </div>
      <p className="ei-trend__summary">{trendSummaryText(facts)}</p>
      <p className="ei-count">
        <a href={TREND_CSV_PATH} download={TREND_CSV_FILENAME}>
          Download both years as CSV
        </a>{" "}
        ·{" "}
        <a href={DATA_LICENSE_URL} target="_blank" rel="noopener noreferrer">
          {DATA_LICENSE_NAME}
        </a>{" "}
        · The ranked table below lists every college’s 2025–26 figures.
      </p>
      <details className="ei-trend__method">
        <summary>How this chart is made</summary>
        <ul>
          <li>
            <strong>Same colleges in both years.</strong> Only the {facts.n} colleges with usable early decision and
            enrollment counts in both their 2019–20 and 2025–26 Common Data Sets are in either line or either median, so
            the arrow compares like with like.
            {trend.skipped.length ? (
              <>
                {" "}
                Left out:{" "}
                {trend.skipped.map((s, i) => (
                  <span key={s.schoolId}>
                    {i ? "; " : ""}
                    {s.name} ({s.reason.charAt(0).toLowerCase() + s.reason.slice(1)})
                  </span>
                ))}
                .
              </>
            ) : null}
          </li>
          <li>
            <strong>The lines.</strong> Each year’s line is a Theil–Sen fit of class share on the logarithm of the
            multiple: its slope is the median of the slopes between every pair of colleges, so one college far out on
            the right (Northeastern) can’t tilt it the way an ordinary least-squares line would.
          </li>
          <li>
            <strong>The medians and the outline.</strong> The diamonds mark the median multiple and the median class
            share for each year; the faint outlines span the middle half of colleges on each axis (25th to 75th
            percentile).
          </li>
          <li>
            <strong>Class share is an estimate.</strong> It assumes 95% of early decision admits enroll, divided by the
            school’s first-year enrollment from C1. The 2019–20 form did not ask how many early decision admits
            enrolled, so every 2019–20 share is estimated
            {exact2025.length
              ? `; in 2025–26 we use the exact count where the school reported it (${exact2025.map((s) => s.name).join(", ")})`
              : ""}
            .
          </li>
          <li>
            <strong>Two rounds count as one.</strong> Early decision counts combine the first and second rounds where a
            college runs both.
          </li>
          <li>
            <strong>Pool composition.</strong> Early pools include recruited athletes and legacy applicants, so the
            multiple overstates the edge for a single unhooked applicant.
          </li>
          <li>
            <strong>Plan changes.</strong> A ring marks a college whose early plan changed between the two years
            {changed.length
              ? `: ${changed.map((s) => `${s.name} (${s.planType2019} to ${s.planType2025})`).join(", ")}`
              : ""}
            . Plans are read from each year’s C21 and C22.
          </li>
        </ul>
      </details>
    </section>
  );
}
