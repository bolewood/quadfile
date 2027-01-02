import { septemberOnly } from "@/lib/annual-links";
import { annualHolds, annualValues, approvedFiling } from "@/lib/cds-history";
import { checkDocument, withheldCells } from "@/lib/acceptance-history-data";
import { fieldNumber, headlineSpecs } from "@/lib/c1-headline-totals";
import { buildReconstructedTables, usesC1Numbering2024 } from "@/lib/reconstructed-tables";
import { type SchoolTrendYearRow, trendSeries } from "@/lib/trend-years";
import type { fetchExtract } from "@/lib/queries";
import type { ArtifactNotes, ManifestRow } from "@/lib/types";
import { number, percent, ratio, observations } from "@/lib/almanac";
import type { Observation } from "@/lib/annual-links";
import type { MetricBandCell } from "@/lib/metric-band";
import { NetPriceDetails } from "./NetPriceDetails";

// "2025-26 CDS", "2024-25 IPEDS" or an edition "2020-21" → 2025, 2024, 2020.
const startYear = (label?: string | null) => Number(label?.match(/\b(\d{4})-\d{2}\b/)?.[1] ?? NaN);

export function Glance({ records, cells }: { records: Observation[]; cells: MetricBandCell[] }) {
  const size = observations(records, "I3").at(-1),
    band = cells.find((v) => v.key === "admit_rate");
  // The glance never leads with an older fall than the acceptance summary the
  // page ordinarily shows. The dated history stays in the admissions chapter.
  const reviewed = observations(records, "C1").at(-1),
    last = reviewed && !(startYear(band?.sourceLabel) > startYear(reviewed.d.source.edition)) ? reviewed : null;
  function metric(key: string, href: string) {
    const c = cells.find((v) => v.key === key);
    return (
      c && (
        <div>
          <a href={href}>{c.value}</a>
          {c.detail ? <NetPriceDetails {...c.detail}>{c.label}</NetPriceDetails> : <span>{c.label}</span>}
          <small>{c.sourceLabel}</small>
        </div>
      )
    );
  }
  if (!last && !size && !["admit_rate", "net_price", "grad_rate_6yr"].some((k) => cells.some((c) => c.key === k)))
    return null;
  return (
    <div className="al-glance">
      {last ? (
        <div>
          <a href="#admissions-trends">{percent(last.rate)}</a>
          <span>{septemberOnly(last.d.note) ? "September admits ÷ all applicants" : "Acceptance rate"}</span>
          <small>Fall {last.year} · §C1</small>
        </div>
      ) : (
        metric("admit_rate", band?.sourceHref ?? "#original-reports")
      )}
      {metric("net_price", "#al-cost")}
      {size ? (
        <div>
          <a href="#class-size">{percent(size.rate)}</a>Sections under 20<small>Fall {size.year} · §I3</small>
        </div>
      ) : null}
      {metric("grad_rate_6yr", "#outcomes")}
    </div>
  );
}

function submitShares(rows: SchoolTrendYearRow[]) {
  return (["sat_submit_rate", "act_submit_rate"] as const).map((key) =>
    trendSeries(rows, key)
      .segments.filter((s) => s.source === "cds")
      .flatMap((s) => s.points),
  );
}
// Testing renders only when this holds; the section jump uses the same check.
export const hasTesting = (rows: SchoolTrendYearRow[]) => submitShares(rows).some((d) => d.length > 0);

export function Testing({ rows, school }: { rows: SchoolTrendYearRow[]; school: string }) {
  const data = submitShares(rows);
  const years = [...new Set(data.flat().map((p) => p.academicYear))].sort();
  if (!years.length) return null;
  const sat = data[0]
    .filter((p) => p.value >= 0 && p.value <= 1)
    .sort((a, b) => a.academicYear.localeCompare(b.academicYear));
  return (
    <section className="al-chapter" id="testing">
      <div className="al-cap">Enrolled first-years · §C9</div>
      <h2>Whose scores are in the range?</h2>
      <p>
        A score range covers the students who sent that test. Look at how many submitted scores before using
        the middle half as a guide. Some students submit both tests.
      </p>
      {sat.length > 1 && (
        <p>
          In the {sat[0].academicYear} report, {percent(sat[0].value)} of enrolled first-years submitted SAT
          scores. In {sat.at(-1)!.academicYear}, the share was {percent(sat.at(-1)!.value)}.
        </p>
      )}
      <div className="al-scroll" tabIndex={0}>
        <table>
          <caption>Share submitting scores, by Common Data Set report</caption>
          <thead>
            <tr>
              <th>Report</th>
              <th>SAT</th>
              <th>ACT</th>
            </tr>
          </thead>
          <tbody>
            {years.map((yr) => (
              <tr key={yr}>
                <th scope="row">
                  <a href={`/schools/${school}/${yr}#sec-C`}>{yr}</a>
                </th>
                {data.map((tests, i) => {
                  const v = tests.find((p) => p.academicYear === yr)?.value;
                  return (
                    <td key={i}>
                      {v != null && v >= 0 && v <= 1 ? (
                        <>
                          <meter min={0} max={1} value={v} aria-hidden="true" /> {percent(v)}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type Amounts = (number | null)[];
function Population({ name, counts }: { name: string; counts: Amounts }) {
  const [a, b, c] = counts;
  return (
    <tr>
      <th scope="row">{name}</th>
      {counts.map((v, i) => (
        <td key={i}>{number(v)}</td>
      ))}
      <td>{percent(ratio(b, a))}</td>
      <td>{percent(ratio(c, b))}</td>
    </tr>
  );
}
const headers = ["Group", "Applied", "Admitted", "Enrolled", "Admit rate", "Yield"];
export async function Populations({
  doc,
  extract,
  history,
}: {
  doc: ManifestRow;
  extract: Awaited<ReturnType<typeof fetchExtract>>;
  history: Observation[];
}) {
  const { document_id: id, school_id: school, canonical_year: edition } = doc;
  if (!id || !school || !edition || extract.sourceMismatch || doc.sub_institutional) return null;
  const ref = "/schools/" + school + "/" + edition;
  const filing = approvedFiling(doc);
  const values = annualValues(doc, extract.mergedValues);
  const schema =
    (extract.canonical?.notes as ArtifactNotes | null)?.schema_version ?? filing?.schema ?? doc.cds_year;
  const held = annualHolds(
    filing,
    withheldCells(await checkDocument(id, school, edition), edition, values, schema),
  );
  const current = observations(history, "C1").find((p) => p.d.id === id);
  const specs = headlineSpecs(usesC1Numbering2024(values, schema) ? "2024-25" : (schema ?? undefined));
  const groups = {
    inState: "In-state",
    outOfState: "Out-of-state",
    nonresidents: "Nonresident",
    unknown: "Unknown residence",
  };
  const rows = (Object.keys(groups) as (keyof typeof groups)[])
    .map((k) => ({
      name: groups[k],
      counts: Object.values(specs).map((stage) => {
        const field = stage.residency?.[k];
        return field && !held?.cells.has(field) ? fieldNumber(values, field) : null;
      }),
    }))
    .filter((r) => r.counts.some((n) => n != null));
  const aligned =
    current &&
    rows.length > 0 &&
    [current.applied, current.admitted, current.enrolled].every(
      (n, i) =>
        n != null &&
        rows.every((r) => r.counts[i] == null || (Number.isSafeInteger(r.counts[i]) && r.counts[i]! >= 0)) &&
        rows.reduce((s, r) => s + (r.counts[i] ?? 0), 0) === n,
    );
  const d2 = buildReconstructedTables(values, schema, held).find((t) => t.key === "d2-transfer-admissions");
  const transfer = d2?.rows.map((row) => {
    const cell = row.cells.at(-1);
    return cell?.fieldId && !cell.missing ? fieldNumber(values, cell.fieldId) : null;
  });
  const available =
    transfer?.length === 3 &&
    transfer.every((v) => v != null && Number.isSafeInteger(v) && v >= 0) &&
    ratio(transfer[1], transfer[0]) != null &&
    transfer[2]! <= transfer[1]!;
  const nr = rows.find((r) => r.name === "Nonresident")?.counts;
  if (!rows.length && !available) return null;
  return (
    <section id="populations" className="al-chapter">
      <div className="al-cap">{edition} Common Data Set · §C1 and §D2</div>
      <h2>
        Who applied? <em>Who arrived?</em>
      </h2>
      {aligned ? (
        <>
          {nr && nr[0] != null && nr[2] != null && current.enrolled != null && current.enrolled > 0 && (
            <p>
              The college classified {percent(ratio(nr[0], current.applied))} of applicants and{" "}
              {percent(ratio(nr[2], current.enrolled))} of entering students as nonresidents. Keep this
              category separate from domestic out-of-state students when researching international admission.
            </p>
          )}
          <div className="al-scroll" tabIndex={0}>
            <table>
              <caption>
                <a href={ref + "#sec-C"}>First-year admission by residence · §C1</a>{" "}
                {septemberOnly(current.d.note) && "· September admits only"}
              </caption>
              <thead>
                <tr>
                  {headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <Population key={r.name} {...r} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : rows.length ? (
        <p>
          We couldn’t reconcile all residence groups with reviewed totals.{" "}
          <a href={ref + "#sec-C"}>Inspect the annual responses →</a>
        </p>
      ) : null}
      {available && transfer && (
        <>
          <h3>What about transferring?</h3>
          <p>
            The college admitted {number(transfer[1])} of {number(transfer[0])} transfer applicants (
            {percent(ratio(transfer[1], transfer[0]))}). Of those admitted, {number(transfer[2])} enrolled{transfer[1] ? " (" + percent(ratio(transfer[2], transfer[1])) + " yield)" : ""}. Transfer
            applicants compete for a different set of places from first-year applicants.{" "}
            <a href={ref + "#sec-D"}>Read transfer admissions · §D2 →</a>
          </p>
        </>
      )}
      <p className="al-note">
        Yield is the share of admitted students who enrolled. Quadfile calculates both rates from reported
        counts. A dash marks an unavailable value.
      </p>
    </section>
  );
}
