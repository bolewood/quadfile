"use client";

import { netPriceShort } from "@/lib/net-price-copy";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { formatAdmitRate } from "@/lib/discovery-ranker";
import {
  BRACKET_LABEL,
  cohortRateText,
  count,
  shortlistKey,
  tableReasonColumns,
  usd,
  whySurfaced,
  type TableSortKey,
} from "@/lib/discovery-ui";
import type {
  ConceptInfo,
  DiscoveryFilters,
  DiscoverySchool,
  DiscoveryWeights,
  NetPriceBracket,
  RankedSchool,
} from "@/lib/discovery-types";

export type SortDir = "asc" | "desc";

export const DEFAULT_SORT_DIR: Record<TableSortKey, SortDir> = {
  rank: "asc",
  name: "asc",
  admit: "desc",
  ug: "desc",
  overall: "desc",
  net_price: "asc",
  sat: "desc",
  yield: "desc",
  retention: "desc",
};

function SortHeader({
  label,
  sortKey,
  active,
  dir,
  onSort,
  className,
}: {
  label: string;
  sortKey: TableSortKey;
  active: boolean;
  dir: SortDir;
  onSort: (k: TableSortKey) => void;
  className?: string;
}) {
  return (
    <th scope="col" className={className} aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}>
      <button type="button" className="dsc-sort" onClick={() => onSort(sortKey)}>
        {label}
        <span aria-hidden="true" className="dsc-sort__arrow">
          {active ? (dir === "asc" ? "↑" : "↓") : ""}
        </span>
      </button>
    </th>
  );
}

function sat(s: DiscoverySchool): string {
  const a = s.cds.admissions;
  return a && a.sat25 !== null && a.sat75 !== null ? `${a.sat25}–${a.sat75}` : "—";
}

// Tables keep the small-group flag but drop the long explanation the cards carry.
function compact(v: string): string {
  const [head, tail] = v.split(";");
  return tail ? `${head} (small group)` : head;
}

function pct(v: number | null | undefined): string {
  return v === null || v === undefined ? "—" : `${Math.round(v)}%`;
}

function BookmarkSvg({ filled }: { filled: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill={filled ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M4 2.5h8v11l-4-2.8-4 2.8z" strokeLinejoin="round" />
    </svg>
  );
}

/**
 * The Table view. Rows arrive already sorted across the whole matching list
 * and cut to what is shown (the studio owns the sort, so sorting by net price
 * finds the lowest-priced college of all 1,600, not of the first 20). On phones
 * (<= 640px), the dedicated Save column hides and a 36x36px bookmark ribbon
 * sits inside the pinned School column while Rank (#) unsticks to preserve
 * horizontal scroll space.
 */
export function ResultsTable({
  rows,
  weights,
  filters,
  concepts,
  ordered,
  sort,
  onSort,
  bracket,
  pins,
  pinsFull,
  onTogglePin,
  onOpenSchool,
}: {
  rows: readonly RankedSchool[];
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  concepts: readonly ConceptInfo[];
  ordered: boolean;
  sort: { key: TableSortKey; dir: SortDir };
  onSort: (key: TableSortKey) => void;
  /** Income range for the net price column; it shows whether or not Lower net price is on. */
  bracket: NetPriceBracket;
  pins: readonly string[];
  pinsFull: boolean;
  onTogglePin: (s: DiscoverySchool) => void;
  onOpenSchool: (s: DiscoverySchool) => void;
}) {
  const priorityCols = tableReasonColumns(weights, filters, concepts);
  const head = (label: string, key: TableSortKey, className?: string) => (
    <SortHeader label={label} sortKey={key} active={sort.key === key} dir={sort.dir} onSort={onSort} className={className} />
  );
  const wrapRef = useRef<HTMLDivElement>(null);
  const [moreRight, setMoreRight] = useState(false);

  // Say there is more to the right until the reader has scrolled to the end.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const check = () => setMoreRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 4);
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(check);
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", check);
      ro?.disconnect();
    };
  }, [priorityCols.length, ordered]);

  const netLabel = bracket === "avg" ? "Average net price" : `Average net price (${BRACKET_LABEL[bracket]} income)`;

  return (
    <div className="dsc-tablebox">
      <p className="dsc-scrollcue" aria-hidden={!moreRight} data-show={moreRight ? "true" : "false"}>
        Scroll sideways for more columns →
      </p>
      <p className="dsc-hint">Average net price: {netPriceShort("unknown")} · College Scorecard</p>
      <div
        ref={wrapRef}
        className={`dsc-table-wrap dsc-results-table${ordered ? " dsc-results-table--ranked" : ""}`}
        role="region"
        aria-label="Matching colleges, table view"
        tabIndex={0}
        data-more-right={moreRight ? "true" : "false"}
      >
        <table className="dsc-table">
          <caption className="sr-only">
            Matching colleges. Column headers sort the whole list; CDS columns come from each school’s Common Data Set when
            published.
          </caption>
          <thead>
            <tr>
              {ordered ? head("#", "rank", "dsc-stick dsc-stick--rank") : null}
              {head("School", "name", "dsc-stick dsc-stick--school")}
              <th scope="col" className="dsc-col-save">Save</th>
              {head("Admit", "admit")}
              {head("Undergrads", "ug")}
              {head("Overall 6-yr grad", "overall")}
              {head(netLabel, "net_price")}
              {head("SAT 25–75 (CDS)", "sat")}
              {head("Yield (CDS)", "yield")}
              {head("Retention (CDS)", "retention")}
              {priorityCols.map((c) => (
                <th key={c.key} scope="col">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const s = r.school;
              const key = shortlistKey(s);
              const pinned = pins.includes(key);
              const reasons = whySurfaced(s, weights, filters, concepts);
              return (
                <tr key={s.unitid} data-unitid={s.unitid}>
                  {ordered ? <td className="nums dsc-stick dsc-stick--rank">{r.rank}</td> : null}
                  <th scope="row" className="dsc-stick dsc-stick--school">
                    <div className="dsc-table-school-inner">
                      <div className="dsc-table-school-text">
                        {s.slug ? (
                          <Link href={`/schools/${s.slug}`} onClick={() => onOpenSchool(s)}>
                            {s.name}
                          </Link>
                        ) : (
                          s.name
                        )}{" "}
                        <span className="dsc-table__place">
                          {s.city}, {s.state}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="dsc-table-bookmark"
                        aria-pressed={pinned}
                        disabled={pinsFull && !pinned}
                        aria-label={`${pinned ? "Remove saved college" : "Save college"}: ${s.name}`}
                        onClick={() => onTogglePin(s)}
                      >
                        <BookmarkSvg filled={pinned} />
                      </button>
                    </div>
                  </th>
                  <td className="dsc-col-save">
                    <button
                      type="button"
                      className="dsc-pin"
                      aria-pressed={pinned}
                      disabled={pinsFull && !pinned}
                      onClick={() => onTogglePin(s)}
                    >
                      <span aria-hidden="true">{pinned ? "✓ " : "+ "}</span>
                      {pinned ? "Saved" : "Save"}
                      <span className="sr-only">: {s.name}</span>
                    </button>
                  </td>
                  <td className="nums">{formatAdmitRate(s) ?? "—"}{s.admit.septemberOnly && " (September admits only ÷ all applicants)"}</td>
                  <td className="nums">{count(s.ug) ?? "—"}</td>
                  <td className="nums">{compact(cohortRateText(s.grad.overall))}</td>
                  <td className="nums">{usd(s.cost.net_price[bracket]) ?? "—"}</td>
                  <td className="nums">{sat(s)}</td>
                  <td className="nums">{pct(s.cds.admissions?.yield_pct)}</td>
                  <td className="nums">{pct(s.cds.admissions?.retention_pct)}</td>
                  {priorityCols.map((c) => (
                    <td key={c.key} className="nums">
                      {compact(reasons.find((x) => x.key === c.key)?.value ?? "—")}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="dsc-hint">CDS columns come from each school’s own Common Data Set, when it publishes one.</p>
    </div>
  );
}
