"use client";

import Link from "next/link";
import { useState } from "react";
import { formatAdmitRate } from "@/lib/discovery-ranker";
import {
  BRACKET_LABEL,
  cohortRateText,
  count,
  shortlistKey,
  sortTableRows,
  usd,
  whySurfaced,
  type TableSortKey,
} from "@/lib/discovery-ui";
import type { DiscoveryFilters, DiscoveryWeights, MajorConcept, RankedSchool } from "@/lib/discovery-types";
import type { DiscoverySchool } from "@/lib/discovery-types";

type Dir = "asc" | "desc";

const DEFAULT_DIR: Record<TableSortKey, Dir> = {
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
}: {
  label: string;
  sortKey: TableSortKey;
  active: boolean;
  dir: Dir;
  onSort: (k: TableSortKey) => void;
}) {
  return (
    <th scope="col" aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : undefined}>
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

export function ResultsTable({
  rows,
  weights,
  filters,
  concepts,
  ordered,
  pins,
  pinsFull,
  onTogglePin,
  onOpenSchool,
}: {
  rows: readonly RankedSchool[];
  weights: DiscoveryWeights;
  filters: DiscoveryFilters;
  concepts: readonly MajorConcept[];
  ordered: boolean;
  pins: readonly string[];
  pinsFull: boolean;
  onTogglePin: (s: DiscoverySchool) => void;
  onOpenSchool: (s: DiscoverySchool) => void;
}) {
  // Default: the priority order, or A–Z when no priority is on. Never lowest admit rate.
  const [sort, setSort] = useState<{ key: TableSortKey; dir: Dir }>({ key: ordered ? "rank" : "name", dir: "asc" });
  const sorted = sortTableRows(rows, sort.key, sort.dir);
  const priorityCols = rows.length ? whySurfaced(rows[0].school, weights, filters, concepts).map((r) => ({ key: r.key, label: r.label })) : [];
  const onSort = (key: TableSortKey) =>
    setSort((cur) => (cur.key === key ? { key, dir: cur.dir === "asc" ? "desc" : "asc" } : { key, dir: DEFAULT_DIR[key] }));
  const head = (label: string, key: TableSortKey) => (
    <SortHeader label={label} sortKey={key} active={sort.key === key} dir={sort.dir} onSort={onSort} />
  );
  const bracket = weights.netPrice !== "off" ? weights.netPriceBracket : "avg";

  return (
    <div className="dsc-table-wrap" role="region" aria-label="Matching colleges, table view" tabIndex={0}>
      <table className="dsc-table">
        <caption className="sr-only">
          Matching colleges. Column headers sort the table; CDS columns come from each school’s Common Data Set when published.
        </caption>
        <thead>
          <tr>
            {ordered ? head("#", "rank") : null}
            {head("School", "name")}
            {head("Admit", "admit")}
            {head("Undergrads", "ug")}
            {head("Overall 6-yr grad", "overall")}
            {head(`Net price (${BRACKET_LABEL.avg.toLowerCase()})`, "net_price")}
            {head("SAT 25–75 (CDS)", "sat")}
            {head("Yield (CDS)", "yield")}
            {head("Retention (CDS)", "retention")}
            {priorityCols.map((c) => (
              <th key={c.key} scope="col">
                {c.label}
              </th>
            ))}
            <th scope="col">Shortlist</th>
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const s = r.school;
            const key = shortlistKey(s);
            const pinned = pins.includes(key);
            const reasons = whySurfaced(s, weights, filters, concepts);
            return (
              <tr key={s.unitid}>
                {ordered ? <td className="nums">{r.rank}</td> : null}
                <th scope="row">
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
                </th>
                <td className="nums">{formatAdmitRate(s) ?? "—"}</td>
                <td className="nums">{count(s.ug) ?? "—"}</td>
                <td className="nums">{compact(cohortRateText(s.grad.overall))}</td>
                <td className="nums">{usd(s.cost.net_price.avg) ?? "—"}</td>
                <td className="nums">{sat(s)}</td>
                <td className="nums">{pct(s.cds.admissions?.yield_pct)}</td>
                <td className="nums">{pct(s.cds.admissions?.retention_pct)}</td>
                {priorityCols.map((c) => (
                  <td key={c.key} className="nums">
                    {compact(reasons.find((x) => x.key === c.key)?.value ?? "—")}
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="dsc-pin"
                    aria-pressed={pinned}
                    disabled={pinsFull && !pinned}
                    onClick={() => onTogglePin(s)}
                  >
                    {pinned ? <span aria-hidden="true">✓ </span> : null}Pin<span className="sr-only"> {s.name}</span>
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {bracket !== "avg" ? (
        <p className="dsc-hint">The net price column shows the average; your income bracket is in its own column.</p>
      ) : null}
    </div>
  );
}
