import { admissionsScope } from "@/lib/admissions-scope";
import { FallClassLabel } from "./FallClassLabel";
import { ListLink } from "./ListLink";
import type { AcceptanceYear } from "@/lib/acceptance-history";
import { gapLabel, pct, reportLabel } from "@/lib/acceptance-rate-copy";
import { storageUrl } from "@/lib/format";
import { type AcceptanceTableRow } from "./AcceptanceRateTable";
import { externalLinkRel } from "@/lib/client-info";
import { computeEarlyIndexMetrics, formatEarlyIndex } from "@/lib/early-rounds";

function count(n: number | null): string {
  return n == null ? "—" : n.toLocaleString("en-US");
}

function rate(n: number | null): string {
  return n == null ? "—" : pct(n);
}

function fileLabel(row: AcceptanceYear): string {
  const ext = row.sourceStoragePath?.split(".").pop()?.toLowerCase();
  if (ext === "xlsx" || ext === "xls") return "XLSX";
  if (ext === "docx" || ext === "doc") return "DOCX";
  if (ext === "html" || ext === "htm") return "HTML";
  return "PDF";
}

/**
 * PRD 042 Layer 1: one row per CDS year with C21 early-decision counts beside
 * the C1 totals they are compared with. Rows carry the school's overall C1
 * counts in applied/admitted and the C21 counts in `ed` (buildEdHistory), so
 * the non-ED rate, ED share of admits and Early Index come from the same file.
 */
export function EarlyDecisionTable({
  schoolId,
  schoolName,
  rows,
}: {
  schoolId: string;
  schoolName: string;
  rows: AcceptanceTableRow[];
}) {
  return (
    <>
      <p className="acc-table-hint" aria-hidden="true">
        More columns: non-ED rate, ED share, Early Index, source →
      </p>
      <div className="acc-table-frame">
        <div
          className="acc-table-scroll"
          role="region"
          aria-label={`${schoolName} early decision table, scrolls sideways`}
          tabIndex={0}
        >
          <table className="acc-table acc-table--ed acc-table--edx">
            <caption className="sr-only">
              {schoolName} early decision admit rate, applicants and admits, with the admit rate for everyone
              else, the early decision share of all admits, and the Early Index, by entering class, newest first.
            </caption>
            <colgroup>
              <col className="acc-col acc-col--year" />
              <col className="acc-col acc-col--rate" />
              <col className="acc-col acc-col--applied" />
              <col className="acc-col acc-col--admitted" />
              <col className="acc-col acc-col--nonEd" />
              <col className="acc-col acc-col--share" />
              <col className="acc-col acc-col--index" />
              <col className="acc-col acc-col--source" />
            </colgroup>
            <thead>
              <tr>
                <th scope="col">Year</th>
                <th scope="col" className="acc-num">
                  ED rate
                </th>
                <th scope="col" className="acc-num">
                  ED applied
                </th>
                <th scope="col" className="acc-num">
                  ED admitted
                </th>
                <th scope="col" className="acc-num">
                  Non-ED rate
                </th>
                <th scope="col" className="acc-num">
                  ED share
                </th>
                <th scope="col" className="acc-num">
                  Early Index
                </th>
                <th scope="col" className="acc-table__file">
                  Source
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((item) => {
                if (item.kind === "gap") {
                  return (
                    <tr key={item.year} className="acc-table__gap">
                      <th scope="row">
                        <FallClassLabel yearStart={item.yearStart} />{" "}
                        {item.hasReport ? (
                          <ListLink href={`/schools/${schoolId}/${item.year}`} className="acc-table__report">
                            {reportLabel(item.year)}
                          </ListLink>
                        ) : null}{" "}
                        <span className="acc-table__gap-note" aria-hidden="true">
                          {gapLabel(item.hasReport)}
                        </span>
                      </th>
                      <td className="acc-num acc-table__merged">—</td>
                      <td colSpan={6} className="acc-table__gap-label">
                        {gapLabel(item.hasReport)}
                      </td>
                    </tr>
                  );
                }
                const { row } = item;
                const ed = row.ed;
                const metrics = computeEarlyIndexMetrics({
                  applied: row.applied,
                  admitted: row.admitted,
                  edApplicants: ed?.applied,
                  edAdmitted: ed?.admitted,
                });
                const href = storageUrl(row.sourceStoragePath);
                const label = fileLabel(row);
                return (
                  <tr key={row.year}>
                    <th scope="row">
                      <FallClassLabel yearStart={row.yearStart} />
                      {admissionsScope(schoolId, row.year) && <small>September admits only</small>}{" "}
                      <ListLink href={`/schools/${schoolId}/${row.year}`} className="acc-table__report">
                        {reportLabel(row.year)}
                      </ListLink>
                    </th>
                    <td className="acc-num acc-table__rate">{ed ? pct(ed.rate) : "—"}</td>
                    <td className="acc-num">{count(ed?.applied ?? null)}</td>
                    <td className="acc-num">{count(ed?.admitted ?? null)}</td>
                    <td className="acc-num">{rate(metrics.nonEdRate)}</td>
                    <td className="acc-num">{rate(metrics.edShare)}</td>
                    <td className="acc-num acc-table__index">{formatEarlyIndex(metrics.earlyIndex)}</td>
                    <td className="acc-table__file">
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel={externalLinkRel(href)}
                          aria-label={`${schoolName} ${reportLabel(row.year)}, original ${label} file`}
                        >
                          {label}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
