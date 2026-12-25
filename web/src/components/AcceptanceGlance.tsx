import Link from "next/link";
import type { AcceptanceYear } from "@/lib/acceptance-history";
import { classLabel, fallLabel, pct, reportLabel } from "@/lib/acceptance-rate-copy";
import { earlyRoundPath, earlyRouteKind, isEarlyRoundSchool } from "@/lib/early-rounds";

function count(n: number | null): string {
  return n == null ? "—" : n.toLocaleString("en-US");
}

/**
 * The latest usable year as a short definition list. It takes the same row the
 * table prints first, so holds and corrections carry over. Early decision shows
 * only when that same year has counts, never borrowed from an older one.
 */
export function AcceptanceGlance({ schoolId, row }: { schoolId: string; row: AcceptanceYear }) {
  const edServed = isEarlyRoundSchool(schoolId) && earlyRouteKind(schoolId) === "early-decision";
  const missing = row.enrolled == null || row.yieldRate == null;
  return (
    <section aria-labelledby="at-a-glance" className="acc-glance" data-testid="acceptance-glance">
      <h2 id="at-a-glance" className="serif acc-glance__title">
        {fallLabel(row)} ({classLabel(row.yearStart)}) at a glance
      </h2>
      <dl className="acc-glance__list">
        <div>
          <dt>Acceptance rate</dt>
          <dd>{pct(row.rate)}</dd>
        </div>
        <div>
          <dt>Applicants</dt>
          <dd>{count(row.applied)}</dd>
        </div>
        <div>
          <dt>Admitted</dt>
          <dd>{count(row.admitted)}</dd>
        </div>
        <div>
          <dt>Enrolled</dt>
          <dd>{count(row.enrolled)}</dd>
        </div>
        <div>
          <dt>Yield</dt>
          <dd>{row.yieldRate == null ? "—" : pct(row.yieldRate)}</dd>
        </div>
        {row.ed ? (
          <div>
            <dt>Early decision rate</dt>
            <dd>
              {pct(row.ed.rate)}
              {edServed ? (
                <>
                  {" "}
                  <Link href={earlyRoundPath(schoolId)}>Early decision by year</Link>
                </>
              ) : null}
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="acc-glance__note">
        {`First-time, first-year, degree-seeking students, from the ${reportLabel(row.year)}.${missing ? " — = not reported or not usable." : ""}`}
      </p>
    </section>
  );
}
