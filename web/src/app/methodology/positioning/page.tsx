import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { API_ORIGIN } from "@/lib/site";

const BASE = API_ORIGIN;
const ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImlzZHV3bXlndm1kb3pocHZ6YWl4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzYxMDk3NTksImV4cCI6MjA5MTY4NTc1OX0.fYZOIHyrOWzidgc-CVxWCY5Fe9pQk12-6YjDIS6y9qs";

export const metadata: Metadata = {
  title: "Academic profile methodology",
  description:
    "How Quadfile compares a student's scores to a school's published Common Data Set score bands for enrolled first-years. Descriptive comparison, not an admission prediction.",
  alternates: { canonical: "/methodology/positioning" },
  openGraph: { url: "/methodology/positioning" },
};

function CodeBlock({ children }: { children: string }) {
  return (
    <pre
      tabIndex={0}
      role="region"
      aria-label="Sample API request"
      className="overflow-x-auto border border-[var(--rule)] bg-[var(--paper-card)] px-4 py-3 text-xs leading-relaxed"
    >
      <code>{children}</code>
    </pre>
  );
}

function FieldUse({
  field,
  title,
  children,
}: {
  field: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-[var(--rule)] py-5">
      <div className="meta">CDS {field}</div>
      <h2 className="serif mt-2 text-2xl leading-tight">{title}</h2>
      <div className="mt-2 text-sm leading-relaxed text-[var(--ink-2)]">{children}</div>
    </section>
  );
}

export default function PositioningMethodologyPage() {
  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <div className="mono meth-breadcrumb">
        <Link href="/methodology">Methodology</Link> / Academic profile
      </div>
      <h1 className="serif mt-3 text-5xl leading-none">
        Academic <span style={{ fontStyle: "italic" }}>profile.</span>
      </h1>
      <p
        className="serif mt-5"
        style={{
          color: "var(--ink-2)",
          fontSize: 18,
          fontStyle: "italic",
          lineHeight: 1.55,
        }}
      >
        Where a student's SAT or ACT would land in the numbers the school
        published for its enrolled first-years — the entering class, not the
        admitted pool. It is a descriptive comparison, and it does not predict an
        admissions decision.
      </p>

      <section className="mt-10">
        <h2 className="serif text-3xl">What we use</h2>
        <div className="mt-4">
          <FieldUse field="C.7" title="Relative importance of admission factors">
            We use C.7 as context only. If a school marks test scores or GPA as not
            considered, the academic profile still shows published bands when available,
            but the methodology treats them as descriptive data rather than decision weights.
          </FieldUse>
          <FieldUse field="C.8" title="Test policies and score-use context">
            We use C.8 to frame whether score bands describe all enrolled
            first-years or only the subset who submitted scores. At test-optional
            schools, Quadfile repeats the submitter-only caveat inline with the SAT
            and ACT ranges.
          </FieldUse>
          <FieldUse field="C.9" title="SAT and ACT score bands">
            C.9 provides the 25th, 50th, and 75th percentile anchors. For Bowdoin College,
            the 2025-26 CDS row in our public API reports SAT composite 1470 / 1510 / 1540,
            with 34.76% of enrolled first-year students submitting SAT scores. A student
            SAT of 1500 is therefore inside the published middle 50%, not a prediction of
            admission.
          </FieldUse>
          <FieldUse field="C.10" title="High-school class rank">
            C.10 can describe class-rank distribution where schools publish it. This methodology
            does not score rank because many schools omit rank or receive it from too small a subset
            of applicants to compare responsibly across institutions.
          </FieldUse>
          <FieldUse field="C.12" title="High-school GPA">
            C.12 provides average high-school GPA and the percent submitting GPA. Each profile
            displays the school average beside the student's entered GPA; GPA never
            contributes to academic fit because weighted and unweighted scales are not
            consistently documented.
          </FieldUse>
          <FieldUse field="C.1" title="Applicant, admitted, and enrolled counts">
            C.1 supplies applicant, admit, and enrolled counts. Our pipeline derives admit
            rate as admitted divided by applied, then stores that rate as a fraction from
            0 to 1 in <code>school_browser_rows</code>.
          </FieldUse>
        </div>
      </section>

      <section className="mt-10">
        <h2 className="serif text-3xl">What we don't use</h2>
        <ul className="mt-4 grid gap-3 text-sm leading-relaxed text-[var(--ink-2)]">
          <li>Legacy status, because CDS does not publish it as a score-band adjustment.</li>
          <li>Athletic recruitment, because recruited-athlete admissions pools are not separated in CDS C.9.</li>
          <li>Geographic balance, because CDS does not publish state or region score bands.</li>
          <li>Demonstrated interest, because C.7 is school-level policy context, not an applicant-level measurement.</li>
          <li>Intended major, because CDS does not publish major-level academic bands.</li>
          <li>In-state and out-of-state stratification, because most CDS files do not split C.9 by residency.</li>
          <li>Essays, recommendations, and timing, because those are not machine-readable CDS percentile fields.</li>
        </ul>
      </section>

      <section className="mt-10 border-t border-[var(--rule-strong)] pt-6">
        <h2 className="serif text-3xl">Why this is not an admission prediction</h2>
        <p className="mt-4 text-sm leading-relaxed text-[var(--ink-2)]">
          A position compares a student's numbers with the bands the school
          published for enrolled first-years. A prediction estimates the probability
          that an applicant with many hidden traits will be admitted. The Common Data
          Set supports the first task and does not support the second.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-[var(--ink-2)]">
          Test-optional reporting makes the distinction sharper. A school can publish a
          high SAT middle 50% while only a minority of enrolled students submitted SAT
          scores. That means the range describes submitters, not the full entering class.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-[var(--ink-2)]">
          Selective admissions also reflect institutional priorities absent from Common
          Data Set tables. Quadfile's{" "}
          <Link href="/match">Match</Link>{" "}
          comparison and school-profile academic analysis separate published test score
          bands (<code>Above the middle 50%</code> strictly above 75th, inclusive{" "}
          <code>Within the middle 50%</code> from 25th through 75th,{" "}
          <code>Below the middle 50%</code> below 25th, and{" "}
          <code>No comparable score range</code>) from historical overall
          whole-college admit rates, with explicit cautions whenever under half of
          enrolled first-years submitted a test or overall admission falls under 15%.
          When a student supplies both SAT and ACT scores, each college is placed in
          the higher comparable group and the row notes which test determined that
          placement. Entered GPA is displayed beside Section C.12 averages as reference
          only because secondary school grading scales vary.
        </p>
        <p className="mt-3 text-sm leading-relaxed text-[var(--ink-2)]">
          If the newest archived CDS for a school is more than three years old, Quadfile
          displays a stale-data caveat.
        </p>
      </section>

      <section id="legacy-fields" className="mt-10 border-t border-[var(--rule-strong)] pt-6">
        <h2 className="serif text-3xl">Legacy CSV, API, and MCP compatibility fields</h2>
        <p className="mt-4 text-sm leading-relaxed text-[var(--ink-2)]">
          Downstream spreadsheet exports (<code>quadfile-match-list.csv</code>),{" "}
          <code>/api/shortlist/positioning-bands</code>, and{" "}
          <code>get_positioning_bands</code> continue to expose three legacy
          compatibility fields without breaking schema changes during the Library
          redesign:
        </p>
        <ul className="mt-3 grid gap-2 text-sm leading-relaxed text-[var(--ink-2)]">
          <li>
            <strong><code>academic_fit</code></strong>: compares a score against p25 and p75 + delta (100 SAT / 2 ACT), producing{" "}
            <code>strong_academic_fit</code> inside <code>[p75, p75 + delta)</code> and <code>above_range</code> at or above{" "}
            <code>p75 + delta</code>, with <code>strong_academic_fit</code> ordered ahead of <code>above_range</code> in legacy outputs. Because higher scores do not diminish fit, user-facing Match views retired this label in favor of inclusive middle-50% groups.
          </li>
          <li>
            <strong><code>admissions_outlook</code></strong>: maps whole-college admit rate alone into coarse thresholds (under 10%{" "}
            <code>high_reach</code>, 10%–25% <code>reach</code>, 25%–50% <code>possible</code>, 50%+ <code>likely</code>). It does not account for individual qualifications, hooks, major caps, or test scores, and must never be presented as personal admission odds.
          </li>
          <li>
            <strong><code>tier</code></strong>: combines interpolated test percentiles with admit-rate thresholds (and sets <code>unknown</code> when admit rate is under 15% and score lies in the 25th–75th band). Retired from user-facing pages in favor of separate score bands and overall admit rates.
          </li>
        </ul>
      </section>

      <section className="mt-10 border-t border-[var(--rule-strong)] pt-6">
        <h2 className="serif text-3xl">Sources and audit trail</h2>
        <p className="mt-4 text-sm leading-relaxed text-[var(--ink-2)]">
          Every school profile links back to the archived CDS source for that school year. The
          worked example above uses{" "}
          <Link href="/schools/bowdoin/2025-26">Bowdoin College's 2025-26 archived CDS</Link>
          {" "}and the public <code>school_browser_rows</code> dataset view.
        </p>
        <CodeBlock>{`curl '${BASE}/rest/v1/school_browser_rows?school_id=eq.bowdoin&select=school_id,school_name,canonical_year,acceptance_rate,sat_submit_rate,act_submit_rate,sat_composite_p25,sat_composite_p50,sat_composite_p75,act_composite_p25,act_composite_p50,act_composite_p75' \\
  -H 'apikey: ${ANON_KEY.slice(0, 24)}...' \\
  -H 'Authorization: Bearer ${ANON_KEY.slice(0, 24)}...'`}</CodeBlock>
        <p className="mt-3 text-sm leading-relaxed text-[var(--ink-2)]">
          This public dataset view is documented on the{" "}
          <Link href="/api">API page</Link>.
        </p>
      </section>
    </div>
  );
}
