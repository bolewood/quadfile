"use client";

// PRD 042: the ranked Quadfile Early Index table. Search, year-scope toggle,
// filter pills, native <details> row metrics, and sortable headers; every number
// is rendered on the server too so the page reads with JavaScript off.

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useEarlyIndexLink } from "./EarlyIndexLink";
import {
  EARLY_INDEX_2025_26_CSV_FILENAME,
  EARLY_INDEX_2025_26_CSV_PATH,
  EARLY_INDEX_CSV_FILENAME,
  EARLY_INDEX_CSV_PATH,
  type EarlyIndexCsvScope,
} from "@/lib/early-index-csv";
import type { EarlyIndexRow } from "@/lib/early-index-data";
import { earlyIndexNoteId, earlyIndexRowNotes } from "@/lib/early-index-notes";
import type { C21CohortStatus, QbInC21 } from "@/lib/early-rounds";

type SortKey =
  | "earlyIndex"
  | "name"
  | "planType"
  | "edShareOfClass"
  | "edRate"
  | "nonEdRate"
  | "cdsYear";
type SortDir = "asc" | "desc";
type FilterId = "all" | "national" | "lac" | "released";

const COLLATOR = new Intl.Collator("en-US", { sensitivity: "base", numeric: true });

const COLUMNS: { key: SortKey; label: string; numeric: boolean; defaultDir: SortDir }[] = [
  { key: "name", label: "School", numeric: false, defaultDir: "asc" },
  { key: "planType", label: "Plan", numeric: false, defaultDir: "asc" },
  { key: "earlyIndex", label: "Early Index", numeric: true, defaultDir: "desc" },
  { key: "edShareOfClass", label: "ED share of class", numeric: true, defaultDir: "desc" },
  { key: "edRate", label: "ED admit rate", numeric: true, defaultDir: "desc" },
  { key: "nonEdRate", label: "Non-ED admit rate", numeric: true, defaultDir: "desc" },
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

function formatPpGap(ppGap: number | null): string {
  if (ppGap == null || !Number.isFinite(ppGap)) return "n/a";
  const sign = ppGap >= 0 ? "+" : "";
  return `${sign}${ppGap.toFixed(1)} pp`;
}

function formatCohortLabel(status: C21CohortStatus | null): string {
  switch (status) {
    case "confirmed":
      return "Confirmed";
    case "label_typo_verified":
      return "Verified across years (template label typo)";
    case "unverified":
      return "Unverified (prior C21 missing)";
    default:
      return "Not checked";
  }
}

function formatQbLabel(qb: QbInC21 | null): string {
  switch (qb) {
    case "included":
      return "Included in C21";
    case "excluded":
      return "Excluded from C21";
    case "undisclosed":
      return "Undisclosed (partner)";
    default:
      return "Not a partner";
  }
}

function compareRows(a: EarlyIndexRow, b: EarlyIndexRow, key: SortKey, dir: SortDir): number {
  switch (key) {
    case "name":
      return COLLATOR.compare(a.name, b.name);
    case "planType":
      return COLLATOR.compare(a.planType ?? a.planBadge, b.planType ?? b.planBadge);
    case "cdsYear":
      return COLLATOR.compare(a.cdsYear, b.cdsYear);
    case "edShareOfClass": {
      const av = a.edShareOfClass?.share ?? null;
      const bv = b.edShareOfClass?.share ?? null;
      if (av == null && bv == null) return 0;
      // Keep rows missing class-share at the bottom regardless of sort direction.
      if (av == null) return dir === "desc" ? -1 : 1;
      if (bv == null) return dir === "desc" ? 1 : -1;
      return av - bv;
    }
    default:
      return a[key] - b[key];
  }
}

function sortLabel(key: SortKey, dir: SortDir): string {
  const column = COLUMNS.find((item) => item.key === key)?.label ?? key;
  if (key === "name" || key === "planType") return `Sorted by ${column}, ${dir === "asc" ? "A to Z" : "Z to A"}.`;
  return `Sorted by ${column}, ${dir === "desc" ? "highest first" : "lowest first"}.`;
}

export function EarlyIndexExplorer({
  rows,
  rows2025_26 = [],
}: {
  rows: EarlyIndexRow[];
  rows2025_26?: EarlyIndexRow[];
}) {
  const [scope, setScope] = useState<EarlyIndexCsvScope>("latest");
  // The trend chart shares the search box and picks rows through this link.
  const link = useEarlyIndexLink();
  const [localQuery, setLocalQuery] = useState("");
  const query = link ? link.query : localQuery;
  const setQuery = link ? link.setQuery : setLocalQuery;
  const selectedId = link?.selectedId ?? null;
  const selectionTick = link?.selectionTick ?? 0;
  const [filter, setFilter] = useState<FilterId>("all");
  const [sortKey, setSortKey] = useState<SortKey>("earlyIndex");
  const [sortDir, setSortDir] = useState<SortDir>("desc");
  const [announcement, setAnnouncement] = useState("");

  const activeRows = scope === "2025-26" ? rows2025_26 : rows;

  const rowNotes = useMemo(() => earlyIndexRowNotes(activeRows), [activeRows]);
  const noteNumbers = useMemo(
    () => new Map(rowNotes.map((note) => [note.schoolId, note.number])),
    [rowNotes],
  );

  const counts = useMemo(
    () =>
      Object.fromEntries(FILTERS.map((item) => [item.id, activeRows.filter(item.test).length])) as Record<
        FilterId,
        number
      >,
    [activeRows],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const test = FILTERS.find((item) => item.id === filter)?.test ?? (() => true);
    const matched = activeRows.filter(
      (row) =>
        test(row) &&
        (!needle || row.name.toLowerCase().includes(needle) || row.officialName.toLowerCase().includes(needle)),
    );
    const sign = sortDir === "asc" ? 1 : -1;
    return [...matched].sort((a, b) => sign * compareRows(a, b, sortKey, sortDir) || a.rank - b.rank);
  }, [activeRows, query, filter, sortKey, sortDir]);

  // A dot picked in the chart: make sure its row is showing, then scroll to it.
  useEffect(() => {
    if (!selectedId || selectionTick === 0) return;
    const inScope = activeRows.some((row) => row.schoolId === selectedId);
    if (!inScope) setScope("latest");
    if (!visible.some((row) => row.schoolId === selectedId)) {
      setQuery("");
      setFilter("all");
    }
    const frame = window.requestAnimationFrame(() => {
      const row = document.getElementById(`school-${selectedId}`);
      if (!row) return;
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      row.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "center" });
      row.querySelector<HTMLAnchorElement>("a.ei-school")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
    // Runs once per pick; the row lists are read at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectionTick]);

  function onSort(key: SortKey) {
    const column = COLUMNS.find((item) => item.key === key)!;
    const dir: SortDir = key === sortKey ? (sortDir === "asc" ? "desc" : "asc") : column.defaultDir;
    setSortKey(key);
    setSortDir(dir);
    setAnnouncement(sortLabel(key, dir));
  }

  function onScopeChange(nextScope: EarlyIndexCsvScope) {
    setScope(nextScope);
    const nextList = nextScope === "2025-26" ? rows2025_26 : rows;
    setAnnouncement(
      nextScope === "2025-26"
        ? `Showing ${nextList.length} schools with verified 2025–26 Common Data Set reports.`
        : `Showing ${nextList.length} schools using each school's latest verified Common Data Set.`,
    );
  }

  const csvHref = scope === "2025-26" ? EARLY_INDEX_2025_26_CSV_PATH : EARLY_INDEX_CSV_PATH;
  const csvFilename = scope === "2025-26" ? EARLY_INDEX_2025_26_CSV_FILENAME : EARLY_INDEX_CSV_FILENAME;

  return (
    <div>
      <div className="ei-toolbar">
        <div className="ei-scope" role="group" aria-label="CDS report year scope">
          <button
            type="button"
            className="ei-filter"
            aria-pressed={scope === "latest"}
            onClick={() => onScopeChange("latest")}
          >
            Latest available <span className="ei-num">({rows.length})</span>
          </button>
          <button
            type="button"
            className="ei-filter"
            aria-pressed={scope === "2025-26"}
            onClick={() => onScopeChange("2025-26")}
          >
            2025–26 only <span className="ei-num">({rows2025_26.length})</span>
          </button>
        </div>
        <a className="ei-scope-csv" href={csvHref} download={csvFilename}>
          {scope === "2025-26" ? "Download 2025–26 CSV" : "Download latest CSV"}
        </a>
      </div>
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
        Showing <span className="ei-num">{visible.length}</span> of{" "}
        <span className="ei-num">{activeRows.length}</span> ranked schools. {announcement}
      </p>
      <p className="acc-table-hint" aria-hidden="true">
        Swipe for ED share of class, admit rates, year and Dec 2026 status →
      </p>
      <div className="ei-scroll" role="region" aria-label="Quadfile Early Index table" tabIndex={0}>
        <table className="ei-table">
          <caption className="sr-only">
            Quadfile Early Index: each school’s early decision admit rate divided by its admit rate for everyone else,
            from {scope === "2025-26" ? "its 2025–26" : "its newest usable"} Common Data Set; ED share of class uses
            exact C21 enrollment where reported and estimates 95% ED yield otherwise.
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
              <tr
                key={row.schoolId}
                id={`school-${row.schoolId}`}
                className={row.schoolId === selectedId ? "ei-row--picked" : undefined}
              >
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
                  ) : null}
                  {row.c21CohortStatus === "unverified" ? (
                    <span className="ei-tag ei-tag--unverified">Cohort unverified</span>
                  ) : null}
                  <details className="ei-details">
                    <summary className="ei-details__toggle">
                      Details<span className="sr-only"> for {row.name}</span>
                    </summary>
                    <dl className="ei-details__list">
                      <div>
                        <dt>Rate gap</dt>
                        <dd className="ei-num">{formatPpGap(row.ppGap)}</dd>
                      </div>
                      <div>
                        <dt>Odds ratio</dt>
                        <dd className="ei-num">
                          {row.oddsRatio != null ? `${row.oddsRatio.toFixed(2)}×` : "n/a"}
                        </dd>
                      </div>
                      <div>
                        <dt>ED share of admits</dt>
                        <dd className="ei-num">
                          {pct(row.edShare)} ({row.edAdmitted.toLocaleString("en-US")} of{" "}
                          {row.admitted.toLocaleString("en-US")})
                        </dd>
                      </div>
                      <div>
                        <dt>ED share of class</dt>
                        <dd className="ei-num">
                          {row.edShareOfClass
                            ? row.edShareOfClass.basis === "exact"
                              ? `${pct(row.edShareOfClass.share)} (${row.edShareOfClass.count.toLocaleString("en-US")} of ${row.enrolledFirstYear?.toLocaleString("en-US")} exact in C21)`
                              : `~${pct(row.edShareOfClass.share)} (~${row.edShareOfClass.count.toLocaleString("en-US")} est. at 95% yield of ${row.enrolledFirstYear?.toLocaleString("en-US")})`
                            : "n/a"}
                        </dd>
                      </div>
                      {row.qbInC21 ? (
                        <div>
                          <dt>QuestBridge in C21</dt>
                          <dd>{formatQbLabel(row.qbInC21)}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>C21 cohort</dt>
                        <dd>{formatCohortLabel(row.c21CohortStatus)}</dd>
                      </div>
                      {row.eaInNonEdPool ? (
                        <div>
                          <dt>Pool mix</dt>
                          <dd>Non-ED denominator includes Early Action</dd>
                        </div>
                      ) : null}
                    </dl>
                  </details>
                </th>
                <td>
                  <span className="ei-plan">{row.planType ?? row.planBadge}</span>
                </td>
                <td className="ei-num ei-index">{row.earlyIndex.toFixed(1)}×</td>
                <td className="ei-num">
                  {row.edShareOfClass ? (
                    row.edShareOfClass.basis === "exact" ? (
                      <>
                        {pct(row.edShareOfClass.share)}{" "}
                        <span className="ei-sub">
                          {row.edShareOfClass.count.toLocaleString("en-US")} of{" "}
                          {row.enrolledFirstYear?.toLocaleString("en-US")} exact
                        </span>
                      </>
                    ) : (
                      <>
                        ~{pct(row.edShareOfClass.share)}{" "}
                        <span className="ei-sub">
                          ~{row.edShareOfClass.count.toLocaleString("en-US")} est. of{" "}
                          {row.enrolledFirstYear?.toLocaleString("en-US")}
                        </span>
                      </>
                    )
                  ) : (
                    <span className="ei-sub">n/a</span>
                  )}
                </td>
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
      {rowNotes.length ? (
        <section className="ei-notes" aria-labelledby="row-notes">
          <h3 id="row-notes" className="meta">
            Index row notes
          </h3>
          <ol>
            {rowNotes.map((note) => (
              <li key={note.schoolId} id={earlyIndexNoteId(note.schoolId)} value={note.number}>
                <a href={`#school-${note.schoolId}`}>{note.name}</a>: {note.note}
              </li>
            ))}
          </ol>
        </section>
      ) : null}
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
