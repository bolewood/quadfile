import type { Metadata } from "next";
import Link from "next/link";
import { ScholarshipIndex } from "@/components/ScholarshipIndex";
import { fetchScholarshipIndex } from "@/lib/scholarships-data";
import {
  CONTROL_LABEL,
  SCHOLARSHIP_LICENSE_LINE,
  countProgramsByControl,
  type SchoolControl,
} from "@/lib/scholarships";

export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Scholarship programs",
  description:
    "Named merit scholarships at U.S. colleges: award amounts, eligibility, and deadlines, each linked to the school's own page and dated. Not a ranking or an award estimate.",
  alternates: { canonical: "/scholarships" },
  openGraph: { url: "/scholarships" },
};

export default async function ScholarshipsPage() {
  const { rows, controls, programs } = await fetchScholarshipIndex();
  const today = new Date().toISOString().slice(0, 10);
  const listingCount = rows.length;
  const programCount = new Set(rows.map((r) => r.program_id)).size;
  const schoolCount = new Set(rows.map((r) => r.school_id)).size;
  const byType = countProgramsByControl(programs, (id) => controls[id] ?? "unknown");
  const typeRows = (Object.keys(CONTROL_LABEL) as SchoolControl[]).filter((k) => byType[k] > 0);
  const typeSummaryText = typeRows.map((k) => `${byType[k]} ${CONTROL_LABEL[k].toLowerCase()}`).join(", ");

  return (
    <div className="mx-auto max-w-6xl px-4 sm:px-6 py-8">
      <header style={{ paddingTop: 28, paddingBottom: 22 }}>
        <div className="meta" style={{ marginBottom: 12 }}>Scholarships</div>
        <h1
          style={{
            fontFamily: "var(--serif)",
            fontWeight: 400,
            fontSize: "clamp(36px, 5vw, 56px)",
            lineHeight: 1.05,
            margin: 0,
            letterSpacing: "-0.02em",
          }}
        >
          Named merit scholarships
        </h1>
        <p
          className="serif"
          style={{ marginTop: 18, fontSize: 18, fontStyle: "italic", lineHeight: 1.55, color: "var(--ink-2)", maxWidth: 720 }}
        >
          Award amounts, eligibility rules, and deadlines for named merit
          scholarships, each linked directly to the college’s own page.
          We’re building this index by hand, so a school missing from this
          list simply hasn’t been added yet.
        </p>
        <p className="mono" style={{ marginTop: 14, fontSize: 12, color: "var(--ink-3)" }}>
          {programCount > 0 ? (
            <>
              {programCount} unique {programCount === 1 ? "program" : "programs"} ({listingCount} college{" "}
              {listingCount === 1 ? "listing" : "listings"} across {schoolCount}{" "}
              {schoolCount === 1 ? "school" : "schools"}) ·{" "}
            </>
          ) : null}{" "}
          <Link href="/methodology/scholarships">Method</Link> ·{" "}
          <Link href="/methodology/scholarships#reuse">How to cite</Link>
        </p>
      </header>

      <ScholarshipIndex rows={rows} today={today} />

      {typeRows.length > 0 ? (
        <details className="sch-types sch-types-disclosure cd-card">
          <summary className="sch-types__summary">
            <span className="meta">Index coverage by school type</span>
            <span className="sch-types__summary-counts mono">{typeSummaryText}</span>
          </summary>
          <div className="sch-types__body">
            <ul className="sch-types__list">
              {typeRows.map((k) => (
                <li key={k}>
                  <span className="serif stat-num sch-types__n">{byType[k]}</span>
                  <span className="mono sch-types__label">{CONTROL_LABEL[k]}</span>
                </li>
              ))}
            </ul>
            <p className="sch-fine">
              Counted once per unique program, by its lead school (multi-school programs appear once per college in the
              table above). This index leans toward selective schools and is not a sample of all colleges.
            </p>
          </div>
        </details>
      ) : null}

      <p className="sch-fine mono" style={{ marginTop: 28 }}>
        The data is open to download and query; credit is required by the license. See{" "}
        <Link href="/methodology/scholarships#reuse">Reuse and credit</Link> and <Link href="/api">the API</Link>.{" "}
        {SCHOLARSHIP_LICENSE_LINE.replace(" how to cite", "")}{" "}
        <Link href="/methodology/scholarships#reuse">how to cite</Link>
      </p>
    </div>
  );
}
