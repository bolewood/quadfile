import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { GROUP_LABEL } from "@/lib/discovery-prompt";
import { BALANCED_MAX_SELECTIVE, SELECTIVE_CUTOFF_PCT, TOP_N } from "@/lib/discovery-ranker";
import type { DiscoveryManifest, Subgroup } from "@/lib/discovery-types";
import { SUBGROUPS } from "@/lib/discovery-types";
import manifestJson from "../../../../public/data/discovery/v1/manifest.json";

// Every count and constant below is read from the dataset manifest or the
// ranker, so this page cannot drift from what /browse actually does.
const manifest = manifestJson as unknown as DiscoveryManifest;

export const metadata: Metadata = {
  title: "How Schools Discovery works",
  description:
    "How Quadfile's Schools Discovery orders U.S. four-year colleges: which schools are included, fixed-universe federal percentiles, small-group handling, the Balanced selectivity rule, data sources and the privacy contract.",
  alternates: { canonical: "/methodology/discovery" },
  openGraph: { url: "/methodology/discovery" },
};

function Block({ label, title, children }: { label: string; title: string; children: ReactNode }) {
  return (
    <section className="border-t border-[var(--rule)] py-6">
      <div className="meta">{label}</div>
      <h2 className="serif mt-2 text-2xl leading-tight">{title}</h2>
      <div className="mt-3 space-y-3 text-[15px] leading-relaxed text-[var(--ink-2)]">{children}</div>
    </section>
  );
}

const fmt = (n: number) => n.toLocaleString("en-US");

export default function DiscoveryMethodologyPage() {
  const core = manifest.counts.core;
  const extended = manifest.counts.extended;
  const k = manifest.shrinkage.k;
  const minN = manifest.graduation_window.min_report_n;
  const gapN = manifest.graduation_window.min_gap_n;
  const snapshot = manifest.sources.cds_snapshot.fetched_at_utc?.slice(0, 10) ?? "not recorded";

  return (
    <div className="mx-auto max-w-3xl px-4 py-12 sm:px-6">
      <div className="mono meth-breadcrumb">
        <Link href="/methodology">Methodology</Link> / Schools Discovery
      </div>
      <h1 className="serif mt-3 text-5xl leading-none">
        How Schools Discovery <span style={{ fontStyle: "italic" }}>works.</span>
      </h1>
      <p className="serif mt-5" style={{ color: "var(--ink-2)", fontSize: 18, fontStyle: "italic", lineHeight: 1.55 }}>
        <Link href="/browse">Schools Discovery</Link> puts colleges in order by the priorities a family picks. It never
        gives a school a grade, and it never predicts an admission decision or an aid offer. This page explains the
        rules behind the order.
      </p>

      <Block label="Universe" title="Which colleges are included">
        <p>
          The main list holds {fmt(core)} traditional four-year colleges: public and private nonprofit institutions
          that award bachelor’s degrees and report an entering bachelor’s cohort to the federal Integrated
          Postsecondary Education Data System (IPEDS). For-profit colleges are not included.
        </p>
        <p>
          Another {fmt(extended)} schools load only when a family unticks the box that excludes specialty,
          online-only and tiny campuses: special-focus institutions (Carnegie special-focus classes), schools that teach only
          online, and campuses with fewer than 250 undergraduates. Engineering and technology institutes stay in the
          main list. Extended schools are placed on the same percentile scale as the main list; they never move it.
        </p>
      </Block>

      <Block label="Ordering" title="Fixed-universe percentiles, federal data only">
        <p>
          For every scored measure, each school’s percentile is computed once, when the dataset is built, against
          the same {fmt(manifest.percentiles.reference_count)} main-list colleges. Lower net price, lower debt and fewer
          students per faculty member score higher. Filters only include or exclude schools; they never recompute a
          percentile, so adding a filter cannot reverse two schools’ order.
        </p>
        <p>
          A priority set to Nice counts once and High counts twice. When a family picks community groups, each
          group’s graduation rate and campus community count separately, and every other priority is multiplied
          by the number of groups so the groups cannot drown out cost or major. The order is the weighted average of
          the percentiles the school has.
        </p>
        <p>
          A school missing a figure for a High priority, or missing more than half of the total weight, is marked
          “Missing data” and placed below every school with complete data. Ties fall back to overall
          graduation rate, then to the federal ID.
        </p>
      </Block>

      <Block label="Small groups" title={`Small groups and shrinkage (k = ${k})`}>
        <p>
          Graduation rates pool the {manifest.graduation_window.label} (IPEDS {manifest.graduation_window.tables.slice(0, 3).join(", ")}),
          counting bachelor’s-seeking students who finished within six years. School-years that federal flags mark
          as imputed are dropped, and a school with fewer than three usable years shows a note such as “2 of 3
          yrs”.
        </p>
        <p>
          A group with fewer than {minN} students across the window is removed from the dataset before it is
          published, so the number never reaches a browser. Groups of {minN}–{gapN - 1} students are shown with
          plain wording that a few students either way moves the rate several points.
        </p>
        <p>
          For ordering only, each group rate is pulled toward that group’s median across the main list, with
          weight {k}: (n × rate + {k} × median) ÷ (n + {k}). Result rows, tables and exports always show the
          unadjusted federal rate. The medians are:
        </p>
        <ul className="list-disc pl-6">
          {SUBGROUPS.map((g: Subgroup) => (
            <li key={g}>
              {GROUP_LABEL[g]}: <span className="nums">{manifest.shrinkage.group_median_rate[g].toFixed(2)}%</span>
            </li>
          ))}
        </ul>
      </Block>

      <Block label="Gaps" title="The gap against everyone else is context, never scored">
        <p>
          Beside a group’s rate, each school entry can show how it compares with everyone else in the same entering class.
          The gap is never part of the order: scoring it would favor a school where everyone graduates at 40% over one
          where rates are 85% and 92%.
        </p>
        <p>A gap is shown only when all of these hold:</p>
        <ul className="list-disc pl-6">
          <li>
            The group and the rest of the class each have at least {gapN} students.
          </li>
          <li>
            For Pell Grant recipients, the comparison group is every non-Pell student (IPEDS PSGRTYPE 2: Stafford-only
            plus neither), not one subgroup alone.
          </li>
          <li>For Black students at HBCUs and Predominantly Black Institutions, the mission badge is shown instead.</li>
          <li>
            For race, ethnicity and international students, a group that is 75% or more of the class shows no gap.
            Pell gaps are governed by the {gapN}-student rule alone.
          </li>
        </ul>
      </Block>

      <Block label="Selectivity" title={`Balanced: at most ${BALANCED_MAX_SELECTIVE} under-${SELECTIVE_CUTOFF_PCT}% schools in the top ${TOP_N}`}>
        <p>
          By default, Balanced keeps the order but lets at most {BALANCED_MAX_SELECTIVE} schools that admit under{" "}
          {SELECTIVE_CUTOFF_PCT.toFixed(1)}% into the top {TOP_N}; the rest move just below. The comparison uses the
          same one-decimal rate shown on each college. “Exclude under 15% admit” removes those schools, and
          Unconstrained turns the rule off. Admit rates come from a school’s Common Data Set when one is on file,
          otherwise from IPEDS admissions (ADM2024); open-admission schools count as 100%.
        </p>
      </Block>

      <Block label="CDS" title="Why Common Data Set figures are shown but never scored">
        <p>
          Quadfile’s own Common Data Set extracts (non-need merit aid in H2A, international aid in H6, class sizes
          in I-3, housing in F1) appear as dated notes on college profiles and as opt-in filters. They are not scored, because
          many schools don’t publish a Common Data Set and a missing file must never push a school up or down.
        </p>
        <p>
          A school that published $0 of non-need merit aid says so plainly, which is different from a school with no
          file. International aid under $1,000 is dropped as a likely headcount read as dollars. When the federal
          housing ratio and the school’s own housing figure differ by more than 25 points, both are shown.
          The Common Data Set snapshot was taken {snapshot}.
        </p>
      </Block>

      <Block label="Sources" title="Data sources and vintages">
        <p>
          Federal figures come from NCES IPEDS and the U.S. Department of Education College Scorecard (net price by
          family income, median debt, median earnings 10 years after entry). They are public federal data and not
          covered by Quadfile’s license. {manifest.license.cds}
        </p>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm">
            <caption className="sr-only">Federal tables used to build the dataset</caption>
            <thead>
              <tr className="border-b border-[var(--rule-strong)] text-left">
                <th scope="col" className="py-2 pr-4 font-normal meta">
                  Table
                </th>
                <th scope="col" className="py-2 font-normal meta">
                  Release
                </th>
              </tr>
            </thead>
            <tbody>
              {manifest.sources.ipeds.map((s) => (
                <tr key={s.table} className="border-b border-[var(--rule)]">
                  <td className="py-1.5 pr-4 font-mono text-[13px]">{s.table}</td>
                  <td className="py-1.5">{s.release}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>
          Major depth counts bachelor’s degrees awarded, first and second majors, in NCES completions (C2024_A)
          for {manifest.concepts.length} major groupings. Degree counts can include accelerated second-degree tracks,
          so confirm first-year direct entry with each school.
        </p>
      </Block>

      <Block label="Privacy" title="What stays in your browser">
        <ul className="list-disc pl-6">
          <li>
            /browse loads one public data file that is the same for every visitor. All ordering happens in the
            browser tab, so no request reveals which priorities, groups or majors a family picks.
          </li>
          <li>Priorities, groups and personal notes are never written to the address bar or saved by Quadfile.</li>
          <li>A shareable shortlist link carries school names only.</li>
          <li>
            Your shortlist (school names only) is saved in this browser’s local storage so it follows you to school
            pages and Match. Quadfile doesn’t store it (opening the briefing requests those schools’ reports, like any page visit); it expires after 180 days without a change, and Clear shortlist
            on this device removes it. Opening someone else’s shortlist link never replaces yours unless you choose to.
          </li>
          <li>
            Site analytics record only coarse counters: how many priorities are on, pin and unpin counts with the list
            size as a band (1, 2, 3–5, 6+), copy and
            download clicks, and an admit-rate band (under 15%, 15–50%, 50%+ or open/unknown) when a school page
            is opened. Never a school, a group, a major or a starter goal. The side-by-side comparison in the
            briefing also counts sort changes and clicks on archived source files (with the report year and file
            format), without naming a school.
          </li>
          <li>
            Opening the Shortlist Briefing asks Quadfile for those schools’ Common Data Set reports, the same request a
            school page makes, so that request names the schools on the list.
          </li>
          <li>
            Opening a school page or a shared link is an ordinary page visit. Pasting the copied prompt into an AI
            assistant sends it to that company under its own terms.
          </li>
        </ul>
      </Block>
    </div>
  );
}
