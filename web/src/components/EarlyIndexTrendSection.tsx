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
  const leftOut = trend.skipped
    .map((s) => `${s.name} (${s.reason.charAt(0).toLowerCase() + s.reason.slice(1)})`)
    .join("; ");
  const exactNote = exact2025.length
    ? `; in 2025–26 we use the exact count where the school reported it (${exact2025.map((s) => s.name).join(", ")})`
    : "";
  const changedNote = changed.length
    ? `: ${changed.map((s) => `${s.name} (${s.planType2019} to ${s.planType2025})`).join(", ")}`
    : "";
  const planSentence = `A ring marks a college whose early plan changed between the two years${changedNote}. Plans are read from each year’s C21 and C22.`;
  return (
    <section aria-labelledby="ei-trend-heading" className="ei-section ei-section--trend">
      <p className="meta">
        Then and now · <span className="ei-num">n = {facts.n}</span> colleges · CDS C1 · C21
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
            the arrow compares like with like. Every 2019–20 count was also read by hand from the school’s own file, and
            a college whose extracted counts differ from that reading is left out rather than drawn.{" "}
            {leftOut ? `Left out: ${leftOut}.` : ""}
          </li>
          <li>
            <strong>The lines.</strong> Each year’s line is a Theil–Sen fit of class share on the logarithm of the
            multiple: its slope is the median of the slopes between every pair of colleges, so one college far out on
            the right can’t tilt it the way an ordinary least-squares line would.
          </li>
          <li>
            <strong>The medians and the outline.</strong> The diamonds mark the median multiple and the median class
            share for each year; the faint outlines span the middle half of colleges on each axis (25th to 75th
            percentile).
          </li>
          <li>
            <strong>How class share is calculated.</strong> Where a school reports exact ED enrollees in C21, we divide
            that count by C1 first-year enrollment{exactNote}. Otherwise we estimate ED enrollment at 95% of ED admits
            divided by C1 enrollment (including every 2019–20 report, which did not ask for ED enrollees).
          </li>
          <li>
            <strong>Two rounds count as one.</strong> Early decision counts combine the first and second rounds where a
            college runs both.
          </li>
          <li>
            <strong>Pool composition.</strong> Early pools include recruited athletes and legacy applicants, so the
            multiple reflects different applicant pools rather than an advantage for any single unhooked applicant.
          </li>
          <li>
            <strong>Plan changes.</strong> {planSentence}
          </li>
        </ul>
      </details>
    </section>
  );
}
