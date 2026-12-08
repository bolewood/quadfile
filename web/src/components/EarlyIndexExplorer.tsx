"use client";

// PRD 042: the ranked Quadfile Early Index table. Search, filter pills and
// sortable headers; every number is rendered on the server too, so the
// table reads the same with JavaScript off (it just doesn't re-sort).

import Link from "next/link";
import { useMemo, useState } from "react";
import type { EarlyIndexRow } from "@/lib/early-index-data";
import { earlyIndexNoteId, earlyIndexRowNotes } from "@/lib/early-index-notes";

type SortKey = "earlyIndex" | "name" | "edRate" | "nonEdRate" | "edShare" | "cdsYear";
type SortDir = "asc" | "desc";
type FilterId = "all" | "national" | "lac" | "released";

const COLLATOR = new Intl.Collator("en-US", { sensitivity: "base", numeric: true });

const COLUMNS: { key: SortKey; label: string; numeric: boolean; defaultDir: SortDir }[] = [
  { key: "name", label: "School", numeric: false, defaultDir: "asc" },
  { key: "earlyIndex", label: "Early Index", numeric: true, defaultDir: "desc" },
  { key: "edRate", label: "ED admit rate", numeric: true, defaultDir: "desc" },
  { key: "nonEdRate", label: "Non-ED admit rate", numeric: true, defaultDir: "desc" },
  { key: "edShare", label: "ED share of admits", numeric: true, defaultDir: "desc" },
  { key: "cdsYear", label: "CDS year & source", numeric: false, defaultDir: "desc" },
];

const FILTERS: { id: FilterId; label: string; test: (row: EarlyIndexRow) => boolean }[] = [
  { id: "all", label: "All", test: () => true },
  { id: "national", label: "National universities", test: (row) => row.institutionType === "National university" },
  { id: "lac", label: "Liberal arts colleges", test: (row) => row.institutionType === "Liberal arts college" },
  { id: "released", label: "Released this December", test: (row) => row.dec2026.status === "Released" },
];

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function compareRows(a: EarlyIndexRow, b: EarlyIndexRow, key: SortKey): number {
  switch (key) {
    case "name":
      return COLLATOR.compare(a.name, b.name);
    case "cdsYear":
      return COLLATOR.compare(a.cdsYear, b.cdsYear);
    default:
      return a[key] - b[key];
  }
}

function sortLabel(key: SortKey, dir: SortDir): string {
  const column = COLUMNS.find((item) => item.key === key)?.label ?? key;
  if (key === "name") return `Sorted by school, ${dir === "asc" ? "A to Z" : "Z to A"}.`;
  return `Sorted by ${column}, ${dir === "desc" ? "highest first" : "lowest first"}.`;
}

export function EarlyIndexExplorer({ rows }: { rows: EarlyIndexRow[] }) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<FilterId>("all");
  const [sortKey, setSortKey] = useState<SortKey>("earlyIndex");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [announcement, setAnnouncement] = useState("");

  const noteNumbers = useMemo(
    () => new Map(earlyIndexRowNotes(rows).map((note) => [note.schoolId, note.number])),
    [rows],
  );

  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((item) => [item.id, rows.filter(item.test).length])) as Record<FilterId, number>,
    [rows],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const test = FILTERS.find((item) => item.id === filter)?.test ?? (() => true);
    const matched = rows.filter(
      (row) =>
        test(row) &&
        (!needle || row.name.toLowerCase().includes(needle) || row.officialName.toLowerCase().includes(needle)),
    );
    const sign = sortDir === "asc" ? 1 : -1;
    return [...matched].sort((a, b) => sign * compareRows(a, b, sortKey) || a.rank - b.rank);
  }, [rows, query, filter, sortKey, sortDir]);

  function onSort(key: SortKey) {
    const column = COLUMNS.find((item) => item.key === key)!;
    const dir: SortDir = key === sortKey ? (sortDir === "asc" ? "desc" : "asc") : column.defaultDir;
    setSortKey(key);
    setSortDir(dir);
    setAnnouncement(sortLabel(key, dir));
  }

  return (
    <div>
      <div className="ei-toolbar">
        <label htmlFor="ei-search" className="sr-only">
          Search schools
        </label>
        <input
            id="ei-search"
            className="ei-search"
            type="search"
            value={query}
            placeholder="Search schools"
            onChange={(event) => setQuery(event.target.value)}
            autoComplete="off"
          />
        <div className="ei-filters" role="group" aria-label="Filter schools">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              className="ei-filter"
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              {item.label} <span className="ei-num">({counts[item.id]})</span>
            </button>
          ))}
        </div>
      </div>
      <p className="ei-count" role="status" aria-live="polite">
        Showing <span className="ei-num">{visible.length}</span> of <span className="ei-num">{rows.length}</span>{" "}
        ranked schools. {announcement}
      </p>
      <p className="acc-table-hint" aria-hidden="true">
        Swipe for ED rate, non-ED rate, ED share and Dec 2026 status →
      </p>
      <div className="ei-scroll" role="region" aria-label="Quadfile Early Index table" tabIndex={0}>
        <table className="ei-table">
          <caption className="sr-only">
            Quadfile Early Index: each school’s early decision admit rate divided by its admit rate for everyone else,
            from its newest usable Common Data Set.
          </caption>
          <thead>
            <tr>
              {COLUMNS.map((column) => {
                const active = column.key === sortKey;
                return (
                  <th
                    key={column.key}
                    scope="col"
                    className={column.numeric ? "ei-num" : undefined}
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : undefined}
                  >
                    <button
                      type="button"
                      className="ei-sort"
                      onClick={() => onSort(column.key)}
                      {...{ "aria-description": "Sortable" }}
                    >
                      {column.label}
                      <span className="ei-sort__arrow" aria-hidden="true">
                        {active ? (sortDir === "asc" ? "▲" : "▼") : "↕"}
                      </span>
                    </button>
                  </th>
                );
              })}
              <th scope="col">Dec 2026 status</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr key={row.schoolId} id={`school-${row.schoolId}`}>
                <th scope="row">
                  <span className="ei-rank ei-num">{row.rank}</span>{" "}
                  <Link className="ei-school" href={row.pagePath}>
                    {row.name}
                  </Link>{" "}
                  {noteNumbers.has(row.schoolId) ? (
                    <a
                      className="ei-tag ei-note-ref"
                      href={`#${earlyIndexNoteId(row.schoolId)}`}
                      aria-label={`Note ${noteNumbers.get(row.schoolId)} on ${row.name}`}
                    >
                      Note {noteNumbers.get(row.schoolId)}
                    </a>
                  ) : null}{" "}
                  <span className="ei-sub">
                    {row.planBadge}
                    {row.eaInNonEdPool ? " · EA in non-ED pool" : ""}
                  </span>
                </th>
                <td className="ei-num ei-index">{row.earlyIndex.toFixed(1)}×</td>
                <td className="ei-num">
                  {pct(row.edRate)}{" "}
                  <span className="ei-sub">
                    {row.edAdmitted.toLocaleString("en-US")} of {row.edApplicants.toLocaleString("en-US")}
                  </span>
                </td>
                <td className="ei-num">
                  {pct(row.nonEdRate)}{" "}
                  <span className="ei-sub">
                    {(row.admitted - row.edAdmitted).toLocaleString("en-US")} of{" "}
                    {(row.applied - row.edApplicants).toLocaleString("en-US")}
                  </span>
                </td>
                <td className="ei-num">{pct(row.edShare)}</td>
                <td className="ei-num">
                  {row.sourceUrl ? (
                    <a href={row.sourceUrl} target="_blank" rel="noopener noreferrer">
                      {row.cdsYear.replace("-", "–")}
                    </a>
                  ) : (
                    <Link href={row.yearPagePath}>{row.cdsYear.replace("-", "–")}</Link>
                  )}
                </td>
                <td>
                  {row.dec2026.status === "Released" && row.dec2026.rate != null ? (
                    <>
                      Class of 2031 announced{" "}
                      <span className="ei-sub">
                        {row.dec2026.approximate ? "~" : ""}
                        {`${pct(row.dec2026.rate)} admitted early${row.dec2026.pool ? `, ${row.dec2026.pool} only` : ""}`}
                      </span>
                    </>
                  ) : row.dec2026.status === "Released" && row.dec2026.figure ? (
                    <>
                      Class of 2031 announced{" "}
                      <span className="ei-sub">
                        {`${row.dec2026.figure}${row.dec2026.pool ? `, ${row.dec2026.pool} only` : ""}`}
                      </span>
                    </>
                  ) : (
                    <span className="ei-sub">{row.dec2026.label}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {visible.length === 0 ? <p className="ei-count">No ranked school matches that search.</p> : null}
      </div>
    </div>
  );
}

/** "Cite this table": the citation as code, a copy button and a separate status line. */
export function CiteThisTable({ citation }: { citation: string }) {
  const [status, setStatus] = useState(" ");

  async function copy() {
    try {
      await navigator.clipboard.writeText(citation);
      setStatus("Citation copied.");
    } catch {
      setStatus("Couldn’t copy. Select the text above instead.");
    }
    window.setTimeout(() => setStatus(" "), 2400);
  }

  return (
    <div className="ei-cite">
      <p className="meta">Cite this table</p>
      <code>{citation}</code>
      <div>
        <button type="button" className="cd-btn" onClick={copy}>
          Copy citation
        </button>{" "}
        <span role="status" aria-live="polite" className="ei-count">
          {status}
        </span>
      </div>
    </div>
  );
}
