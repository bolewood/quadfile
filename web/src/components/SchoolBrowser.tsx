"use client";

import { netPriceShort, type NetPriceDetail } from "@/lib/net-price-copy";
import { NetPriceDetails } from "@/components/NetPriceDetails";
import { formatSubmitShare } from "@/lib/submit-share";
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import Link from "next/link";
import { ListLink } from "./ListLink";
import {
  searchBrowserRows,
  type BrowserField,
  type BrowserFilter,
  type BrowserRow,
  type BrowserSearchMetadata,
  type BrowserSort,
} from "@/lib/browser-search";
import {
  readSchoolsFromSearch,
  rowMatchesFilters,
  sortBrowserRows,
} from "@/lib/browse-schools";
import { trackDownload, trackEvent, trackSourceOpened } from "@/lib/analytics";
import {
  formatCurrency,
  formatPercent,
  isCanonicalCdsYear,
  plainSourceLabel,
} from "@/lib/format";
import { SchoolGlyph } from "./SchoolGlyph";
import { ComparisonDossier } from "./ComparisonDossier";
import { shortComparisonName } from "@/lib/comparison-insights";
import { externalLinkRel } from "@/lib/client-info";
import { csvEscape as neutralizeCsv } from "@/lib/spreadsheet";

type FilterState = {
  undergradMin: string;
  acceptanceMax: string;
  yieldMin: string;
  netPriceMax: string;
  retentionMin: string;
};

export type ColumnPreset = "overview" | "testing" | "cost" | "all";
export type RowDensity = "compact" | "standard";

const PAGE_SIZE = 50;

const DEFAULT_FILTERS: FilterState = {
  undergradMin: "3000",
  acceptanceMax: "10",
  yieldMin: "",
  netPriceMax: "",
  retentionMin: "",
};

const EMPTY_FILTERS: FilterState = {
  undergradMin: "",
  acceptanceMax: "",
  yieldMin: "",
  netPriceMax: "",
  retentionMin: "",
};

const SORT_OPTIONS: { label: string; sort: BrowserSort }[] = [
  { label: "School name", sort: { field: "school_name", direction: "asc" } },
  { label: "Lowest acceptance rate", sort: { field: "acceptance_rate", direction: "asc" } },
  { label: "Highest yield", sort: { field: "yield_rate", direction: "desc" } },
  { label: "Highest retention", sort: { field: "retention_rate", direction: "desc" } },
  { label: "Highest SAT (75th)", sort: { field: "sat_composite_p75", direction: "desc" } },
  { label: "Highest ACT (75th)", sort: { field: "act_composite_p75", direction: "desc" } },
  { label: "Largest enrollment", sort: { field: "undergrad_enrollment_scorecard", direction: "desc" } },
  { label: "Lowest net price", sort: { field: "avg_net_price", direction: "asc" } },
  { label: "Highest Pell share", sort: { field: "pell_rate", direction: "desc" } },
];

const COLUMN_PRESETS: { id: ColumnPreset; label: string }[] = [
  { id: "overview", label: "Overview" },
  { id: "testing", label: "Testing & Academic" },
  { id: "cost", label: "Cost & Aid" },
  { id: "all", label: "All Columns" },
];

function percentInputToFraction(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n / 100 : null;
}

function numericInput(value: string): number | null {
  if (value.trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function buildFilters(filters: FilterState): BrowserFilter[] {
  const out: BrowserFilter[] = [];
  const undergradMin = numericInput(filters.undergradMin);
  const acceptanceMax = percentInputToFraction(filters.acceptanceMax);
  const yieldMin = percentInputToFraction(filters.yieldMin);
  const netPriceMax = numericInput(filters.netPriceMax);
  const retentionMin = percentInputToFraction(filters.retentionMin);

  if (undergradMin != null) {
    out.push({ field: "undergrad_enrollment_scorecard", op: ">=", value: undergradMin });
  }
  if (acceptanceMax != null) {
    out.push({ field: "acceptance_rate", op: "<=", value: acceptanceMax });
  }
  if (yieldMin != null) {
    out.push({ field: "yield_rate", op: ">=", value: yieldMin });
  }
  if (netPriceMax != null) {
    out.push({ field: "avg_net_price", op: "<=", value: netPriceMax });
  }
  if (retentionMin != null) {
    out.push({ field: "retention_rate", op: ">=", value: retentionMin });
  }
  return out;
}

function inputStyle(width: string | number = "100%"): CSSProperties {
  return {
    width,
    border: "1px solid var(--rule-strong)",
    borderRadius: 2,
    background: "var(--paper-card)",
    color: "var(--ink)",
    padding: "9px 10px",
    fontSize: 14,
  };
}

function metricLabel(field: string): string {
  switch (field) {
    case "undergrad_enrollment_scorecard":
      return "undergrad enrollment";
    case "acceptance_rate":
      return "acceptance rate";
    case "yield_rate":
      return "yield";
    case "avg_net_price":
      return "net price";
    case "retention_rate":
      return "retention";
    default:
      return field.replaceAll("_", " ");
  }
}

function formatScoreRange(p25: number | null, p75: number | null): string | null {
  if (p25 == null || p75 == null) return null;
  return `${Math.round(p25)}–${Math.round(p75)}`;
}

function formatSubmitTag(rate: number | null): string {
  if (rate == null) return "sub n/a";
  return `${formatSubmitShare(rate)} sub`;
}

function csvEscape(value: unknown): string {
  return neutralizeCsv(value == null ? null : String(value));
}

export function browserCsv(rows: BrowserRow[]): string {
  const columns: { key: keyof BrowserRow; label: string }[] = [
    { key: "school_name", label: "school_name" },
    { key: "canonical_year", label: "canonical_year" },
    { key: "sub_institutional", label: "sub_institutional" },
    { key: "undergrad_enrollment_scorecard", label: "undergrad_enrollment_scorecard" },
    { key: "scorecard_data_year", label: "scorecard_data_year" },
    { key: "applied", label: "applied" },
    { key: "admitted", label: "admitted" },
    { key: "enrolled_first_year", label: "enrolled_first_year" },
    { key: "acceptance_rate", label: "acceptance_rate_fraction" },
    { key: "yield_rate", label: "yield_rate_fraction" },
    { key: "retention_rate", label: "retention_rate_fraction" },
    { key: "avg_net_price", label: "avg_net_price" },
    { key: "pell_rate", label: "pell_rate_fraction" },
    { key: "sat_submit_rate", label: "sat_submit_rate_fraction" },
    { key: "act_submit_rate", label: "act_submit_rate_fraction" },
    { key: "sat_composite_p25", label: "sat_composite_p25" },
    { key: "sat_composite_p50", label: "sat_composite_p50" },
    { key: "sat_composite_p75", label: "sat_composite_p75" },
    { key: "sat_ebrw_p25", label: "sat_ebrw_p25" },
    { key: "sat_ebrw_p50", label: "sat_ebrw_p50" },
    { key: "sat_ebrw_p75", label: "sat_ebrw_p75" },
    { key: "sat_math_p25", label: "sat_math_p25" },
    { key: "sat_math_p50", label: "sat_math_p50" },
    { key: "sat_math_p75", label: "sat_math_p75" },
    { key: "act_composite_p25", label: "act_composite_p25" },
    { key: "act_composite_p50", label: "act_composite_p50" },
    { key: "act_composite_p75", label: "act_composite_p75" },
    { key: "source_format", label: "source_format" },
    { key: "data_quality_flag", label: "data_quality_flag" },
    { key: "federal_baseline_available", label: "federal_baseline_available" },
    { key: "federal_source_mode", label: "federal_source_mode" },
    { key: "archive_url", label: "archive_url" },
  ];
  const body = rows.map((row) => columns.map((col) => csvEscape(row[col.key])).join(","));
  return [columns.map((col) => col.label).join(","), ...body].join("\n");
}

function downloadCsv(rows: BrowserRow[]) {
  const blob = new Blob([browserCsv(rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "quadfile-compare.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function SchoolBrowser({
  brandColors,
  defaultHero,
  schools: controlledSchools,
  onSchoolsChange,
  onSelectReference,
}: {
  brandColors?: Record<string, string[]>;
  defaultHero?: ReactNode;
  /**
   * PRD 049: when set, the parent (the /browse Discovery studio) owns the
   * selection. The browser then never reads or writes the URL itself and never
   * runs the legacy all-schools search; removals go to onSchoolsChange.
   */
  schools?: string[];
  onSchoolsChange?: (slugs: string[]) => void;
  onSelectReference?: (slug: string) => void;
}) {
  const controlled = controlledSchools !== undefined;
  // Controlled: start from the parent's list so the first render is already
  // the comparison, never a flash of the all-schools workbench.
  const [urlHydrated, setUrlHydrated] = useState(controlled);
  const [selectedSchools, setSelectedSchools] = useState<string[]>(() => controlledSchools ?? []);
  const [lastRows, setSelectedRows] = useState<BrowserRow[]>([]);
  const [retry, setRetry] = useState(0);
  const [comparisonFailed, setComparisonFailed] = useState(false);
  const selectedRows = useMemo(
    () => lastRows.filter(row => selectedSchools.includes(row.school_id)),
    [lastRows, selectedSchools],
  );
  const [missingSchools, setMissingSchools] = useState<string[]>([]);
  const [useUrlOrder, setUseUrlOrder] = useState(controlled);
  const [copiedLink, setCopiedLink] = useState(false);

  const [filters, setFilters] = useState<FilterState>(controlled ? EMPTY_FILTERS : DEFAULT_FILTERS);
  const [sortIndex, setSortIndex] = useState(1);
  const [preset, setPreset] = useState<ColumnPreset>("overview");
  const [density, setDensity] = useState<RowDensity>("compact");
  const [mobileView, setMobileView] = useState<"cards" | "table">("cards");
  const [inspectedDocId, setInspectedDocId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<BrowserRow[]>([]);
  const [metadata, setMetadata] = useState<BrowserSearchMetadata | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState(null as string | null);

  const isSelectedMode = selectedSchools.length > 0;
  const requestFilters = useMemo(() => buildFilters(filters), [filters]);
  const activeSortField = useUrlOrder ? undefined : SORT_OPTIONS[sortIndex]?.sort.field;

  // Hydrate `?schools=slug1,slug2,...` on mount without forcing dynamic SSR on /browse
  useEffect(() => {
    if (controlled) return;
    const slugs = readSchoolsFromSearch(window.location.search);
    if (slugs.length > 0) {
      setSelectedSchools(slugs);
      setFilters(EMPTY_FILTERS);
      setUseUrlOrder(true);
      trackEvent("browser_schools_deep_link", { count: slugs.length });
    }
    setUrlHydrated(true);
  }, []);

  // Controlled (PRD 049): follow the parent's list. Sort and refine settings
  // are kept, as they are when a school is removed in the uncontrolled flow.
  const controlledKey = controlledSchools ? controlledSchools.join(",") : null;
  const prevControlledKey = useRef(controlledKey);
  useEffect(() => {
    if (controlledKey === null) return;
    const prev = prevControlledKey.current;
    prevControlledKey.current = controlledKey;
    // Same schools in a new order (Make #1, Move up or down) is the family
    // choosing the anchor school, so the rows follow that order again even
    // after a column sort. A removal keeps the sort, as before.
    const sameSet = (k: string | null) => (k ?? "").split(",").toSorted().join(",");
    if (prev !== null && prev !== controlledKey && sameSet(prev) === sameSet(controlledKey)) setUseUrlOrder(true);
    // Keep the same array when nothing changed.
    setSelectedSchools((cur) => (cur.join(",") === controlledKey ? cur : controlledKey ? controlledKey.split(",") : []));
  }, [controlledKey]);

  // The fetch depends on which schools are selected, not their order, so a
  // reorder re-sorts the rows already loaded instead of requesting them again.
  const selectedSetKey = useMemo(() => selectedSchools.toSorted().join(","), [selectedSchools]);

  function syncSchoolsUrl(nextSlugs: string[]) {
    if (controlled) {
      onSchoolsChange?.(nextSlugs);
      return;
    }
    const nextUrl = new URL(window.location.href);
    if (nextSlugs.length > 0) {
      nextUrl.searchParams.set("schools", nextSlugs.join(","));
    } else {
      nextUrl.searchParams.delete("schools");
    }
    window.history.replaceState(null, "", `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`);
  }

  function removeSelectedSchool(slug: string) {
    const next = selectedSchools.filter((id) => id !== slug);
    setSelectedSchools(next);
    setPage(1);
    syncSchoolsUrl(next);
    if (next.length === 0) {
      setSelectedRows([]);
      setMissingSchools([]);
      setUseUrlOrder(false);
      setFilters(DEFAULT_FILTERS);
    }
  }

  function clearSelectedSchools() {
    setSelectedSchools([]);
    setSelectedRows([]);
    setMissingSchools([]);
    setUseUrlOrder(false);
    setPage(1);
    setFilters(DEFAULT_FILTERS);
    syncSchoolsUrl([]);
    trackEvent("browser_schools_cleared");
  }

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted contexts
    }
  }

  // Fetch focused comparison cohort when `?schools=` is active
  useEffect(() => {
    if (!urlHydrated || !selectedSetKey) return;

    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
    const query = new URLSearchParams({ schools: selectedSetKey });

    (async () => {
      setLoading(true);
      setError(null);
      setComparisonFailed(false);
      setMissingSchools([]);
      try {
        const res = await fetch(`/api/browse/schools?${query.toString()}`, { signal });
        const payload = await res.json();
        if (!res.ok) {
          throw new Error(payload?.message ?? payload?.error ?? "Unable to load selected schools");
        }
        if (!controller.signal.aborted) {
          if (!Array.isArray(payload.rows) || !Array.isArray(payload.missing)) {
            throw new Error("Incomplete comparison");
          }
          setSelectedRows(payload.rows as BrowserRow[]);
          setMissingSchools((payload.missing ?? []) as string[]);
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setError((e as Error).message);
          setComparisonFailed(true);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [urlHydrated, selectedSetKey, retry]);

  // Apply client-side filters & sorting to focused comparison cohort
  const selectedView = useMemo(() => {
    if (!isSelectedMode) return null;
    const reqFields = Array.from(new Set(requestFilters.map((f) => f.field)));
    let withRequired = 0;
    let missingRequired = 0;
    let failingFilters = 0;
    const matched: BrowserRow[] = [];

    for (const row of selectedRows) {
      const hasAllRequired = reqFields.every((field) => {
        const v = row[field as keyof BrowserRow];
        return v !== null && v !== undefined && v !== "";
      });
      if (!hasAllRequired) {
        missingRequired += 1;
        continue;
      }
      withRequired += 1;
      if (rowMatchesFilters(row, requestFilters)) {
        matched.push(row);
      } else {
        failingFilters += 1;
      }
    }

    const sorted = sortBrowserRows(
      matched,
      useUrlOrder ? null : SORT_OPTIONS[sortIndex]?.sort ?? null,
      selectedSchools,
    );

    const meta: BrowserSearchMetadata = {
      mode: "latest_per_school",
      variant_scope: "primary_only",
      min_year_start: 2024,
      required_fields: reqFields,
      schools_in_scope: selectedRows.length,
      schools_with_required_fields: withRequired,
      schools_missing_required_fields: missingRequired,
      schools_failing_filters: failingFilters,
      total_rows: sorted.length,
      rows_returned: sorted.length,
      page: 1,
      page_size: PAGE_SIZE,
      academic_profile_filters: [],
    };

    return { rows: sorted, metadata: meta };
  }, [isSelectedMode, selectedRows, requestFilters, useUrlOrder, sortIndex, selectedSchools]);

  const effectiveRows = isSelectedMode ? (selectedView?.rows ?? []) : rows;
  const effectiveMetadata = isSelectedMode ? (selectedView?.metadata ?? null) : metadata;
  const requiredLabels = effectiveMetadata?.required_fields.map(metricLabel).join(", ") || "none";
  const hasIpedsFallbackRows = useMemo(
    () => effectiveRows.some((r) => r.federal_source_mode === "ipeds_baseline_only"),
    [effectiveRows],
  );

  const inspectedRow = useMemo(
    () => effectiveRows.find((r) => r.document_id === inspectedDocId) ?? null,
    [effectiveRows, inspectedDocId],
  );

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && inspectedDocId) {
        setInspectedDocId(null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [inspectedDocId]);

  useEffect(() => {
    if (controlled) return;
    if (!urlHydrated || isSelectedMode) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await searchBrowserRows({
          mode: "latest_per_school",
          variant_scope: "primary_only",
          min_year_start: 2024,
          filters: requestFilters,
          sort: SORT_OPTIONS[sortIndex].sort,
          page,
          page_size: PAGE_SIZE,
        });
        if (!controller.signal.aborted) {
          setRows(response.rows);
          setMetadata(response.metadata);
        }
      } catch (e) {
        if (!controller.signal.aborted) {
          setError((e as Error).message);
          setRows([]);
          setMetadata(null);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 180);

    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [urlHydrated, isSelectedMode, page, requestFilters, sortIndex]);

  function updateFilter(key: keyof FilterState, value: string) {
    setPage(1);
    setFilters((current) => ({ ...current, [key]: value }));
  }

  function selectSortByField(field: BrowserField) {
    const idx = SORT_OPTIONS.findIndex((o) => o.sort.field === field);
    if (idx >= 0) {
      setPage(1);
      setUseUrlOrder(false);
      setSortIndex(idx);
      trackEvent("browser_sort_changed", {
        sort: SORT_OPTIONS[idx]?.sort.field,
        direction: SORT_OPTIONS[idx]?.sort.direction,
      });
    }
  }

  async function handleExport() {
    setExporting(true);
    setError(null);
    try {
      if (isSelectedMode) {
        downloadCsv(effectiveRows);
        trackDownload({
          surface: "school_browser",
          fileType: "csv",
          item: "browser_export_selected",
          rowCount: effectiveRows.length,
        });
        return;
      }
      const response = await searchBrowserRows({
        mode: "latest_per_school",
        variant_scope: "primary_only",
        min_year_start: 2024,
        filters: requestFilters,
        sort: SORT_OPTIONS[sortIndex].sort,
        page: 1,
        page_size: 500,
      });
      downloadCsv(response.rows);
      trackDownload({
        surface: "school_browser",
        fileType: "csv",
        item: "browser_export",
        rowCount: response.rows.length,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setExporting(false);
    }
  }

  const totalRows = effectiveMetadata?.total_rows ?? 0;
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_SIZE));
  const visibleStart = totalRows === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const visibleEnd = Math.min(page * PAGE_SIZE, totalRows);

  const isCompact = density === "compact";
  const cellPad = isCompact ? "7px 10px" : "12px 10px";

  const showEnroll = preset === "overview" || preset === "cost" || preset === "all";
  const showRawCounts = preset === "all";
  const showAccept = true;
  const showYield = preset === "overview" || preset === "cost" || preset === "all";
  const showRetention = true;
  const showSatComp = preset === "overview" || preset === "testing" || preset === "all";
  const showSatSplit = preset === "testing";
  const showActComp = preset === "testing" || preset === "all";
  const showNetPrice = preset === "overview" || preset === "cost" || preset === "all";
  const showPell = preset === "cost" || preset === "all";

  const workbenchControls = (
    <>
      <section className="cd-card" style={{ padding: 18, marginBottom: 22 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(5, minmax(130px, 1fr))",
            gap: 12,
          }}
          className="browser-filter-grid"
        >
          <FilterInput
            label="Minimum undergrad enrollment"
            value={filters.undergradMin}
            onChange={(v) => updateFilter("undergradMin", v)}
            suffix="students"
          />
          <FilterInput
            label="Maximum acceptance rate"
            value={filters.acceptanceMax}
            onChange={(v) => updateFilter("acceptanceMax", v)}
            suffix="%"
          />
          <FilterInput
            label="Minimum yield"
            value={filters.yieldMin}
            onChange={(v) => updateFilter("yieldMin", v)}
            suffix="%"
          />
          <FilterInput
            label="Maximum average net price"
            value={filters.netPriceMax}
            onChange={(v) => updateFilter("netPriceMax", v)}
            suffix="$"
          />
          <FilterInput
            label="Minimum retention"
            value={filters.retentionMin}
            onChange={(v) => updateFilter("retentionMin", v)}
            suffix="%"
          />
        </div>

        <div
          className="rule"
          style={{
            marginTop: 16,
            paddingTop: 14,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
            <label style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <span className="meta">Sort</span>
              <select
                value={sortIndex}
                onChange={(e) => {
                  setPage(1);
                  setUseUrlOrder(false);
                  setSortIndex(Number(e.target.value));
                  trackEvent("browser_sort_changed", {
                    sort: SORT_OPTIONS[Number(e.target.value)]?.sort.field,
                    direction: SORT_OPTIONS[Number(e.target.value)]?.sort.direction,
                  });
                }}
                style={inputStyle(220)}
              >
                {SORT_OPTIONS.map((option, index) => (
                  <option key={option.label} value={index}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <div
              role="group"
              aria-label="Column view preset"
              className="cd-segmented"
            >
              {COLUMN_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className="cd-segmented__btn"
                  data-active={preset === p.id ? "true" : "false"}
                  aria-pressed={preset === p.id}
                  onClick={() => {
                    setPreset(p.id);
                    trackEvent("browser_preset_changed", { preset: p.id });
                  }}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div
              role="group"
              aria-label="Row density"
              className="cd-segmented browser-density-toggle"
            >
              <button
                type="button"
                className="cd-segmented__btn"
                data-active={density === "compact" ? "true" : "false"}
                aria-pressed={density === "compact"}
                onClick={() => setDensity("compact")}
              >
                Compact
              </button>
              <button
                type="button"
                className="cd-segmented__btn"
                data-active={density === "standard" ? "true" : "false"}
                aria-pressed={density === "standard"}
                onClick={() => setDensity("standard")}
              >
                Standard
              </button>
            </div>
          </div>

          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              onClick={() => {
                setPage(1);
                setFilters({ undergradMin: "", acceptanceMax: "", yieldMin: "", netPriceMax: "", retentionMin: "" });
                trackEvent("browser_filters_reset");
              }}
            >
              Reset
            </button>
            <button type="button" className="cd-btn" onClick={handleExport} disabled={exporting || loading}>
              {exporting ? "Preparing CSV" : "Export CSV"}
            </button>
          </div>
        </div>
      </section>

      <section className="rule-2" style={{ paddingTop: 18, marginBottom: 20 }}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, 1fr)",
            gap: 18,
          }}
          className="browser-meta-grid"
        >
          <MetaStat label="Schools" value={effectiveMetadata ? effectiveMetadata.schools_in_scope.toLocaleString("en-US") : "..."} />
          <MetaStat label="Match your filters" value={effectiveMetadata ? effectiveMetadata.total_rows.toLocaleString("en-US") : "..."} />
          <MetaStat label="Have every number" value={effectiveMetadata ? effectiveMetadata.schools_with_required_fields.toLocaleString("en-US") : "..."} />
          <MetaStat label="Missing a number" value={effectiveMetadata ? effectiveMetadata.schools_missing_required_fields.toLocaleString("en-US") : "..."} />
        </div>
        <p className="meta" style={{ marginTop: 14, lineHeight: 1.55 }}>
          {isSelectedMode ? (
            <>
              {`Comparing ${selectedSchools.length} selected ${selectedSchools.length === 1 ? "school" : "schools"}.`}
              {hasIpedsFallbackRows
                ? " Schools without a 2024-25+ structured CDS show federal IPEDS and Scorecard baseline figures alongside their archived file."
                : null}
              {` Fields needed: ${requiredLabels}.`}
              {effectiveMetadata
                ? ` Filtered out by your criteria: ${effectiveMetadata.schools_failing_filters.toLocaleString("en-US")}.`
                : null}
            </>
          ) : (
            <>
              {`Latest reports, 2024-25+. Schools missing a number your filters need are counted above. Fields needed: ${requiredLabels}.`}
              {effectiveMetadata ? ` Filtered out by your criteria: ${effectiveMetadata.schools_failing_filters.toLocaleString("en-US")}.` : null}
            </>
          )}
          {" "}
          <Link href="/match">Building a list? Use Match.</Link>
        </p>
      </section>
    </>
  );

  return (
    <div style={{ minWidth: 0, maxWidth: "100%" }}>
      {!isSelectedMode && defaultHero}

      {isSelectedMode ? (
        <>
          <ComparisonDossier
            selectedSchools={selectedSchools}
            rows={effectiveRows}
            missingSchools={missingSchools}
            loading={loading}
            brandColors={brandColors}
            copiedLink={copiedLink}
            exporting={exporting}
            onCopyLink={handleCopyLink}
            onExport={handleExport}
            onRemoveSchool={removeSelectedSchool}
            onClearSelection={clearSelectedSchools}
            onSelectReference={(slug) => {
              if (controlled && onSelectReference) {
                onSelectReference(slug);
                return;
              }
              const next = [slug, ...selectedSchools.filter((s) => s !== slug)];
              setSelectedSchools(next);
              setUseUrlOrder(true);
              syncSchoolsUrl(next);
            }}
            titleAs={controlled ? "h2" : "h1"}
            hideToolbar={controlled}
          />

          <div
            className="rule-2"
            style={{
              paddingTop: 18,
              marginBottom: 14,
              display: "flex",
              alignItems: "baseline",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <div>
              <span className="meta">Full Common Data Set table</span>
              <span style={{ marginLeft: 10, fontSize: 13.5, color: "var(--ink-3)" }}>
                Select Details on any row for full admissions and testing figures.
              </span>
            </div>
          </div>

          <details
            data-testid="comparison-workbench-disclosure"
            style={{ marginBottom: 18 }}
          >
            <summary
              className="meta"
              style={{
                cursor: "pointer",
                padding: "8px 0",
                color: "var(--ink-2)",
                userSelect: "none",
              }}
            >
              Filter, sort, and choose columns
            </summary>
            <div style={{ marginTop: 12 }}>
              {workbenchControls}
            </div>
          </details>
        </>
      ) : (
        workbenchControls
      )}

      {error && (
        <div className="cd-card" style={{ padding: 16, borderColor: "var(--brick)", marginBottom: 18 }}>
          <div className="meta" style={{ color: "var(--brick)", marginBottom: 6 }}>Couldn't load</div>
          <p role="alert" style={{ margin: 0, color: "var(--ink-2)", fontSize: 14 }}>
            {comparisonFailed && isSelectedMode && selectedRows.length
              ? "The comparison couldn’t refresh. Only previously loaded colleges still on your list are shown."
              : "Try again in a moment."}
          </p>
          {comparisonFailed && isSelectedMode && (
            <button type="button" className="cd-btn" style={{ marginTop: 12 }}
              onClick={() => setRetry(n => n + 1)}>Retry comparison</button>
          )}
        </div>
      )}

      <div
        className="browser-results-region"
        data-mobile-view={mobileView}
        aria-busy={loading}
        style={{ cursor: loading ? "progress" : undefined }}
      >
        <div className="browser-mobile-viewbar">
          <span className="meta">View as</span>
          <div className="cd-chips" role="group" aria-label="Mobile comparison view">
            <button
              type="button"
              className={mobileView === "cards" ? "cd-chip cd-chip--solid" : "cd-chip"}
              aria-pressed={mobileView === "cards"}
              onClick={() => setMobileView("cards")}
              style={{ cursor: "pointer" }}
            >
              Cards
            </button>
            <button
              type="button"
              className={mobileView === "table" ? "cd-chip cd-chip--solid" : "cd-chip"}
              aria-pressed={mobileView === "table"}
              onClick={() => setMobileView("table")}
              style={{ cursor: "pointer" }}
            >
              Table
            </button>
          </div>
        </div>

        <div className="browser-mobile-results">
          {effectiveRows.map((row) => (
            <BrowserResultCard
              key={row.document_id}
              row={row}
              useShortName={isSelectedMode}
              brandColors={brandColors?.[row.school_id]}
              onInspect={() =>
                setInspectedDocId((cur) => (cur === row.document_id ? null : row.document_id))
              }
            />
          ))}
        </div>

        {showNetPrice && (
          <p className="browser-table-note" style={{ margin: "0 0 6px", fontSize: 12, color: "var(--ink-3)" }}>
            Average net price: {netPriceShort("unknown")}
          </p>
        )}

        <div
          className="browser-table-wrap"
          tabIndex={0}
          role="region"
          aria-labelledby="browser-table-caption"
          style={{ overflowX: "auto" }}
        >
        <table
          className="browser-table"
          data-density={density}
          style={{
            width: "100%",
            borderCollapse: "separate",
            borderSpacing: 0,
            minWidth: preset === "all" ? 1180 : 920,
            fontSize: isCompact ? 13.5 : 14,
          }}
        >
          <caption id="browser-table-caption" className="sr-only">
            Common Data Set school comparison table ({preset} view)
          </caption>
          <thead>
            <tr className="meta">
              <SortableTh
                label="School"
                field="school_name"
                activeField={activeSortField}
                align="left"
                stickyLeft
                onSelect={selectSortByField}
                style={{ padding: "9px 10px 9px 0", minWidth: 230, maxWidth: 280 }}
              />
              <th style={{ padding: "9px 10px", borderBottom: "1px solid var(--rule-strong)" }}>Year</th>
              {showEnroll && (
                <SortableTh
                  label="Enroll"
                  field="undergrad_enrollment_scorecard"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showRawCounts && (
                <>
                  <th style={{ padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--rule-strong)" }}>Applied</th>
                  <th style={{ padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--rule-strong)" }}>Admitted</th>
                  <th style={{ padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--rule-strong)" }}>First-yrs</th>
                </>
              )}
              {showAccept && (
                <SortableTh
                  label="Accept"
                  field="acceptance_rate"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showYield && (
                <SortableTh
                  label="Yield"
                  field="yield_rate"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showRetention && (
                <SortableTh
                  label="Retain"
                  field="retention_rate"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showSatComp && (
                <SortableTh
                  label="SAT 25–75"
                  field="sat_composite_p75"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showSatSplit && (
                <>
                  <th style={{ padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--rule-strong)" }}>SAT EBRW</th>
                  <th style={{ padding: "9px 10px", textAlign: "right", borderBottom: "1px solid var(--rule-strong)" }}>SAT Math</th>
                </>
              )}
              {showActComp && (
                <SortableTh
                  label="ACT 25–75"
                  field="act_composite_p75"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showNetPrice && (
                <SortableTh
                  label="Average net price"
                  field="avg_net_price"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              {showPell && (
                <SortableTh
                  label="Pell"
                  field="pell_rate"
                  activeField={activeSortField}
                  onSelect={selectSortByField}
                />
              )}
              <th style={{ padding: "9px 0 9px 10px", borderBottom: "1px solid var(--rule-strong)" }}>Source</th>
            </tr>
          </thead>
          <tbody>
            {effectiveRows.map((row) => {
              const isInspected = inspectedDocId === row.document_id;
              const satRange = formatScoreRange(row.sat_composite_p25, row.sat_composite_p75);
              const actRange = formatScoreRange(row.act_composite_p25, row.act_composite_p75);
              const ebrwRange = formatScoreRange(row.sat_ebrw_p25, row.sat_ebrw_p75);
              const mathRange = formatScoreRange(row.sat_math_p25, row.sat_math_p75);
              const tableSchoolName = isSelectedMode
                ? shortComparisonName(row.school_name)
                : row.school_name;
              const isTestBlind = !satRange && row.test_policy === "test_blind";

              return (
                <tr
                  key={row.document_id}
                  className="browser-row"
                  data-inspected={isInspected ? "true" : "false"}
                >
                  <th
                    scope="row"
                    className="browser-row__school"
                    style={{
                      padding: isCompact ? "7px 12px 7px 0" : "12px 12px 12px 0",
                      textAlign: "left",
                      fontWeight: 400,
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 8,
                        flexWrap: isCompact ? "nowrap" : "wrap",
                        minWidth: 0,
                      }}
                    >
                      <ListLink
                        href={`/schools/${row.school_id}`}
                        className="school-name-with-glyph"
                        style={{
                          fontFamily: "var(--serif)",
                          fontSize: isCompact ? 15.5 : 18,
                          lineHeight: 1.2,
                          maxWidth: isCompact ? 230 : undefined,
                          minWidth: 0,
                        }}
                        title={row.school_name}
                        onClick={() =>
                          trackEvent("browser_school_opened", {
                            surface: "table",
                            cds_year: row.canonical_year,
                          })
                        }
                      >
                        <SchoolGlyph size="sm" brandColors={brandColors?.[row.school_id]} />
                        <span
                          style={{
                            minWidth: 0,
                            whiteSpace: isCompact ? "nowrap" : "normal",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                          }}
                        >
                          {tableSchoolName}
                        </span>
                      </ListLink>
                      {isCompact && row.sub_institutional && (
                        <span
                          className="meta"
                          title={row.sub_institutional}
                          style={{
                            fontSize: 9.5,
                            whiteSpace: "nowrap",
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            maxWidth: 90,
                          }}
                        >
                          · {row.sub_institutional}
                        </span>
                      )}
                      {isCompact && row.data_quality_flag && (
                        <span
                          className="cd-chip"
                          title={`Quality note: ${row.data_quality_flag.replaceAll("_", " ")}`}
                          style={{ padding: "0 4px", fontSize: 9 }}
                        >
                          !
                        </span>
                      )}
                    </div>
                    {!isCompact && row.sub_institutional && (
                      <div className="meta" style={{ marginTop: 3 }}>{row.sub_institutional}</div>
                    )}
                    {!isCompact && row.data_quality_flag && (
                      <div className="cd-chip" style={{ marginTop: 7 }}>{row.data_quality_flag.replaceAll("_", " ")}</div>
                    )}
                  </th>

                  <td className="nums" style={{ padding: cellPad, color: "var(--ink-2)", whiteSpace: "nowrap" }}>
                    {row.canonical_year}
                  </td>

                  {showEnroll && (
                    <NumberCell
                      value={row.undergrad_enrollment_scorecard}
                      padding={cellPad}
                      sorted={activeSortField === "undergrad_enrollment_scorecard"}
                    />
                  )}

                  {showRawCounts && (
                    <>
                      <NumberCell value={row.applied} padding={cellPad} />
                      <NumberCell value={row.admitted} padding={cellPad} />
                      <NumberCell value={row.enrolled_first_year} padding={cellPad} />
                    </>
                  )}

                  {showAccept && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "acceptance_rate" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      <div>{formatPercent(row.acceptance_rate, 1) || "-"}</div>
                      {!isCompact && row.applied != null && row.admitted != null && (
                        <div className="mono" style={{ fontSize: 10, color: "var(--ink-3)", marginTop: 2 }}>
                          {Math.round(row.admitted).toLocaleString("en-US")}/{Math.round(row.applied).toLocaleString("en-US")}
                        </div>
                      )}
                    </td>
                  )}

                  {showYield && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "yield_rate" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {formatPercent(row.yield_rate, 1) || "-"}
                    </td>
                  )}

                  {showRetention && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "retention_rate" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {formatPercent(row.retention_rate, 0) || "-"}
                    </td>
                  )}

                  {showSatComp && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "sat_composite_p75" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {satRange ? (
                        <div>
                          <span>{satRange}</span>
                          <span
                            className="mono"
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              color:
                                row.sat_submit_rate != null && row.sat_submit_rate < 0.35
                                  ? "var(--ochre-ink)"
                                  : "var(--ink-3)",
                            }}
                            title="Share of enrolled first-years who submitted SAT scores (§C9)"
                          >
                            {formatSubmitTag(row.sat_submit_rate)}
                          </span>
                        </div>
                      ) : isTestBlind ? (
                        <span
                          className="mono"
                          style={{ fontSize: 11, color: "var(--ink-3)" }}
                          title={
                            row.test_policy_source
                              ? `CDS ${row.test_policy_source.field}${row.test_policy_source.year ? ` (${row.test_policy_source.year})` : ""}: ${row.test_policy_source.value}`
                              : "Standardized test scores not used in admissions"
                          }
                        >
                          Not used
                        </span>
                      ) : (
                        "-"
                      )}
                    </td>
                  )}

                  {showSatSplit && (
                    <>
                      <td className="nums" style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}>
                        {ebrwRange || "-"}
                      </td>
                      <td className="nums" style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}>
                        {mathRange || "-"}
                      </td>
                    </>
                  )}

                  {showActComp && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "act_composite_p75" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {actRange ? (
                        <div>
                          <span>{actRange}</span>
                          <span
                            className="mono"
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              color:
                                row.act_submit_rate != null && row.act_submit_rate < 0.35
                                  ? "var(--ochre-ink)"
                                  : "var(--ink-3)",
                            }}
                            title="Share of enrolled first-years who submitted ACT scores (§C9)"
                          >
                            {formatSubmitTag(row.act_submit_rate)}
                          </span>
                        </div>
                      ) : (
                        "-"
                      )}
                    </td>
                  )}

                  {showNetPrice && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "avg_net_price" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {formatCurrency(row.avg_net_price) || "-"}
                    </td>
                  )}

                  {showPell && (
                    <td
                      className="nums"
                      data-sorted={activeSortField === "pell_rate" ? "true" : undefined}
                      style={{ padding: cellPad, textAlign: "right", whiteSpace: "nowrap" }}
                    >
                      {formatPercent(row.pell_rate, 0) || "-"}
                    </td>
                  )}

                  <td style={{ padding: isCompact ? "7px 0 7px 10px" : "12px 0 12px 10px", whiteSpace: "nowrap" }}>
                    <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <a
                        href={row.archive_url}
                        target="_blank"
                        rel={externalLinkRel(row.archive_url)}
                        className="cd-chip"
                        data-testid="browser-source-link"
                        onClick={() =>
                          trackSourceOpened({
                            surface: "school_browser_table",
                            cdsYear: row.canonical_year,
                            sourceFormat: row.source_format,
                            action: "open_archive",
                          })
                        }
                      >
                        {plainSourceLabel(row.source_format)}
                      </a>
                      <button
                        type="button"
                        className="cd-chip browser-inspect-btn"
                        aria-label={`Details for ${row.school_name}`}
                        aria-expanded={isInspected}
                        data-testid="browser-inspect-btn"
                        onClick={() =>
                          setInspectedDocId((cur) =>
                            cur === row.document_id ? null : row.document_id,
                          )
                        }
                        title="Show full figures for this college"
                      >
                        Details
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </div>

      {!loading && effectiveRows.length === 0 && !error && (
        <p style={{ textAlign: "center", color: "var(--ink-3)", padding: "40px 0" }}>
          No schools match the current filters.
        </p>
      )}

      {(!isSelectedMode || totalPages > 1) && (
        <div
          className="rule"
          style={{
            marginTop: 18,
            paddingTop: 14,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <p className="meta" style={{ margin: 0 }}>
            Showing {visibleStart.toLocaleString("en-US")}-{visibleEnd.toLocaleString("en-US")} of {totalRows.toLocaleString("en-US")}
          </p>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              disabled={page <= 1 || loading}
              onClick={() => {
                trackEvent("browser_page_changed", {
                  direction: "previous",
                  current_page: page,
                  total_pages: totalPages,
                });
                setPage((p) => Math.max(1, p - 1));
              }}
            >
              Previous
            </button>
            <button
              type="button"
              className="cd-btn cd-btn--ghost"
              disabled={page >= totalPages || loading}
              onClick={() => {
                trackEvent("browser_page_changed", {
                  direction: "next",
                  current_page: page,
                  total_pages: totalPages,
                });
                setPage((p) => Math.min(totalPages, p + 1));
              }}
            >
              Next
            </button>
          </div>
        </div>
      )}

      {inspectedRow && (
        <BrowserInspectionDrawer
          row={inspectedRow}
          brandColors={brandColors?.[inspectedRow.school_id]}
          onClose={() => setInspectedDocId(null)}
        />
      )}

      <style>{`
        .cd-theme button:disabled {
          cursor: not-allowed;
          opacity: 0.45;
        }
        @media (max-width: 760px) {
          .browser-hero {
            grid-template-columns: 1fr !important;
            gap: 14px !important;
          }
          .browser-hero-stats {
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          }
        }
        @media (max-width: 520px) {
          .browser-hero-stats {
            grid-template-columns: 1fr !important;
          }
        }
        @media (max-width: 900px) {
          .browser-filter-grid,
          .browser-meta-grid {
            grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
          }
        }
        .browser-mobile-viewbar,
        .browser-mobile-results {
          display: none;
        }
        @media (max-width: 560px) {
          .browser-filter-grid,
          .browser-meta-grid {
            grid-template-columns: 1fr !important;
          }
          .browser-density-toggle {
            display: none !important;
          }
          .browser-mobile-viewbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 10px;
            margin-bottom: 12px;
          }
          .browser-results-region[data-mobile-view="cards"] .browser-table-wrap,
          .browser-results-region[data-mobile-view="cards"] .browser-table-note {
            display: none !important;
          }
          .browser-results-region[data-mobile-view="cards"] .browser-mobile-results {
            display: grid;
            gap: 12px;
          }
          .browser-results-region[data-mobile-view="table"] .browser-mobile-results {
            display: none !important;
          }
          .browser-results-region[data-mobile-view="table"] .browser-table-wrap {
            display: block !important;
          }
          .browser-results-region[data-mobile-view="table"] .browser-table-note {
            display: block !important;
          }
        }
      `}</style>
    </div>
  );
}

function SortableTh({
  label,
  field,
  activeField,
  align = "right",
  stickyLeft = false,
  onSelect,
  style,
}: {
  label: string;
  field: BrowserField;
  activeField?: BrowserField;
  align?: "left" | "right";
  stickyLeft?: boolean;
  onSelect: (field: BrowserField) => void;
  style?: CSSProperties;
}) {
  const isSorted = activeField === field;
  return (
    <th
      scope="col"
      className={stickyLeft ? "browser-th--sticky" : undefined}
      data-sorted={isSorted ? "true" : undefined}
      style={{
        padding: "9px 10px",
        textAlign: align,
        borderBottom: "1px solid var(--rule-strong)",
        whiteSpace: "nowrap",
        ...style,
      }}
    >
      <button
        type="button"
        onClick={() => onSelect(field)}
        className="cd-th-sort"
        style={{
          background: "none",
          border: 0,
          padding: 0,
          font: "inherit",
          letterSpacing: "inherit",
          textTransform: "inherit",
          color: isSorted ? "var(--forest-ink)" : "inherit",
          fontWeight: isSorted ? 600 : 400,
          cursor: "pointer",
          display: "inline-flex",
          alignItems: "center",
          gap: 4,
        }}
      >
        <span>{label}</span>
        {isSorted && <span aria-hidden="true">↓</span>}
      </button>
    </th>
  );
}

export function BrowserInspectionDrawer({
  row,
  brandColors,
  onClose,
}: {
  row: BrowserRow;
  brandColors?: string[] | null;
  onClose: () => void;
}) {
  const satRange = formatScoreRange(row.sat_composite_p25, row.sat_composite_p75);
  const actRange = formatScoreRange(row.act_composite_p25, row.act_composite_p75);
  const ebrwRange = formatScoreRange(row.sat_ebrw_p25, row.sat_ebrw_p75);
  const mathRange = formatScoreRange(row.sat_math_p25, row.sat_math_p75);

  return (
    <aside
      aria-label={`Details for ${row.school_name}`}
      data-testid="browser-inspection-drawer"
      className="cd-browser-drawer cd-card"
    >
      <div className="cd-browser-drawer__head">
        <div style={{ minWidth: 0 }}>
          <div className="meta" style={{ marginBottom: 4 }}>
            School details · {isCanonicalCdsYear(row.canonical_year) ? `${row.canonical_year} CDS` : row.canonical_year}
          </div>
          <ListLink
            href={`/schools/${row.school_id}`}
            className="school-name-with-glyph serif"
            style={{ fontSize: 22, lineHeight: 1.15, textDecoration: "none" }}
          >
            <SchoolGlyph brandColors={brandColors} />
            <span>{row.school_name}</span>
          </ListLink>
          {row.sub_institutional && (
            <div className="meta" style={{ marginTop: 4 }}>{row.sub_institutional}</div>
          )}
        </div>
        <button
          type="button"
          className="cd-chip"
          onClick={onClose}
          aria-label="Close details drawer"
          style={{ cursor: "pointer" }}
        >
          Close <span aria-hidden="true">×</span>
        </button>
      </div>

      <div className="cd-browser-drawer__section rule-2">
        <div className="meta" style={{ marginBottom: 8 }}>First-year admissions (CDS C1)</div>
        <div className="cd-browser-drawer__grid">
          <DrawerStat label="Accept rate" value={formatPercent(row.acceptance_rate, 1) || "—"} />
          <DrawerStat label="Yield" value={formatPercent(row.yield_rate, 1) || "—"} />
          <DrawerStat label="Applied" value={row.applied != null ? Math.round(row.applied).toLocaleString("en-US") : "—"} />
          <DrawerStat label="Admitted" value={row.admitted != null ? Math.round(row.admitted).toLocaleString("en-US") : "—"} />
          <DrawerStat label="Enrolled 1st-yr" value={row.enrolled_first_year != null ? Math.round(row.enrolled_first_year).toLocaleString("en-US") : "—"} />
          <DrawerStat label="Retention" value={formatPercent(row.retention_rate, 0) || "—"} />
        </div>
      </div>

      <div className="cd-browser-drawer__section rule-d">
        <div className="meta" style={{ marginBottom: 8 }}>Enrolled test score ranges (25th–75th · CDS C9)</div>
        <div className="cd-browser-drawer__grid">
          <DrawerStat
            label="SAT composite"
            value={
              satRange ||
              (row.test_policy === "test_blind" ? "Not used" : "—")
            }
            sub={
              !satRange && row.test_policy === "test_blind"
                ? "Not used in admissions"
                : row.sat_composite_p50 != null
                  ? `${formatSubmitTag(row.sat_submit_rate)} · med ${Math.round(row.sat_composite_p50)}`
                  : formatSubmitTag(row.sat_submit_rate)
            }
          />
          <DrawerStat
            label="ACT composite"
            value={
              actRange ||
              (row.test_policy === "test_blind" ? "Not used" : "—")
            }
            sub={
              !actRange && row.test_policy === "test_blind"
                ? "Not used in admissions"
                : row.act_composite_p50 != null
                  ? `${formatSubmitTag(row.act_submit_rate)} · med ${Math.round(row.act_composite_p50)}`
                  : formatSubmitTag(row.act_submit_rate)
            }
          />
          <DrawerStat label="SAT EBRW" value={ebrwRange || "—"} />
          <DrawerStat label="SAT Math" value={mathRange || "—"} />
        </div>
      </div>

      <div className="cd-browser-drawer__section rule-d">
        <div className="meta" style={{ marginBottom: 8 }}>
          Federal context (Scorecard / IPEDS)
        </div>
        <div className="cd-browser-drawer__grid">
          <DrawerStat
            label="Average net price"
            value={formatCurrency(row.avg_net_price) || "—"}
            sub={netPriceShort("unknown")}
            detail={row.avg_net_price == null ? undefined : { control: "unknown" }}
          />
          <DrawerStat label="Pell share" value={formatPercent(row.pell_rate, 0) || "—"} />
          <DrawerStat
            label="Undergrad enroll"
            value={
              row.undergrad_enrollment_scorecard != null
                ? Math.round(row.undergrad_enrollment_scorecard).toLocaleString("en-US")
                : "—"
            }
          />
        </div>
      </div>

      <div className="cd-browser-drawer__actions rule-2">
        <ListLink href={`/schools/${row.school_id}`} className="cd-btn">
          School page →
        </ListLink>
        {isCanonicalCdsYear(row.canonical_year) && (
          <ListLink
            href={`/schools/${row.school_id}/${row.canonical_year}`}
            className="cd-btn cd-btn--ghost"
          >
            {row.canonical_year} report →
          </ListLink>
        )}
        <a
          href={row.archive_url}
          target="_blank"
          rel={externalLinkRel(row.archive_url)}
          className="cd-chip"
          style={{ marginLeft: "auto" }}
        >
          {plainSourceLabel(row.source_format)} ↗
        </a>
      </div>
    </aside>
  );
}

function DrawerStat({
  label,
  value,
  sub,
  detail,
}: {
  label: string;
  value: string;
  sub?: string;
  detail?: NetPriceDetail;
}) {
  return (
    <div>
      {detail ? (
        <NetPriceDetails {...detail}>
          <span className="meta" style={{ fontSize: 10 }}>{label}</span>
        </NetPriceDetails>
      ) : (
        <div className="meta" style={{ fontSize: 10, marginBottom: 2 }}>{label}</div>
      )}
      <div className="nums" style={{ fontFamily: "var(--mono)", fontSize: 15, fontWeight: 500 }}>
        {value}
      </div>
      {sub && (
        <div className="mono" style={{ fontSize: 10, color: "var(--ink-3)", marginTop: 2 }}>
          {sub.toUpperCase()}
        </div>
      )}
    </div>
  );
}

export function BrowserResultCard({
  row,
  useShortName = false,
  brandColors,
  onInspect,
}: {
  row: BrowserRow;
  useShortName?: boolean;
  brandColors?: string[] | null;
  onInspect: () => void;
}) {
  const satRange = formatScoreRange(row.sat_composite_p25, row.sat_composite_p75);
  const displayName = useShortName ? shortComparisonName(row.school_name) : row.school_name;
  return (
    <article className="cd-card" style={{ padding: 14, minWidth: 0, maxWidth: "100%" }}>
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start", justifyContent: "space-between" }}>
        <div style={{ minWidth: 0 }}>
          <ListLink
            href={`/schools/${row.school_id}`}
            className="school-name-with-glyph"
            style={{ fontFamily: "var(--serif)", fontSize: 19, lineHeight: 1.15 }}
            title={row.school_name}
            onClick={() =>
              trackEvent("browser_school_opened", {
                surface: "card",
                cds_year: row.canonical_year,
              })
            }
          >
            <SchoolGlyph brandColors={brandColors} />
            {displayName}
          </ListLink>
          {row.sub_institutional && (
            <div className="meta" style={{ marginTop: 4 }}>{row.sub_institutional}</div>
          )}
        </div>
        <span className="mono" style={{ flexShrink: 0, color: "var(--ink-3)", fontSize: 12 }}>
          {row.canonical_year}
        </span>
      </div>
      {row.data_quality_flag && (
        <div className="cd-chip" style={{ marginTop: 8 }}>{row.data_quality_flag.replaceAll("_", " ")}</div>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: "10px 12px",
          marginTop: 14,
        }}
      >
        <CardMetric label="Enrollment" value={row.undergrad_enrollment_scorecard == null ? "-" : Math.round(row.undergrad_enrollment_scorecard).toLocaleString("en-US")} />
        <CardMetric label="Accept" value={formatPercent(row.acceptance_rate, 1) || "-"} />
        <CardMetric label="Yield" value={formatPercent(row.yield_rate, 1) || "-"} />
        <CardMetric label="Retention" value={formatPercent(row.retention_rate, 0) || "-"} />
        <CardMetric
          label="SAT 25–75"
          value={satRange || (row.test_policy === "test_blind" ? "Not used" : "-")}
        />
        <CardMetric
          label="Average net price"
          value={formatCurrency(row.avg_net_price) || "-"}
          detail={row.avg_net_price == null ? undefined : { control: "unknown" }}
        />
      </div>
      {row.avg_net_price != null && (
        <p style={{ margin: "6px 0 0", fontSize: 11.5, lineHeight: 1.4, color: "var(--ink-3)" }}>
          Average net price: {netPriceShort("unknown")}
        </p>
      )}
      <div className="rule" style={{ marginTop: 12, paddingTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
        <a
          href={row.archive_url}
          target="_blank"
          rel={externalLinkRel(row.archive_url)}
          className="cd-chip"
          data-testid="browser-source-link"
          onClick={() =>
            trackSourceOpened({
              surface: "school_browser_card",
              cdsYear: row.canonical_year,
              sourceFormat: row.source_format,
              action: "open_archive",
            })
          }
        >
          {plainSourceLabel(row.source_format)}
        </a>
        <button
          type="button"
          className="cd-chip"
          aria-label={`Details for ${row.school_name}`}
          onClick={onInspect}
          style={{ cursor: "pointer" }}
        >
          Details
        </button>
      </div>
    </article>
  );
}

function CardMetric({ label, value, detail }: { label: string; value: string; detail?: NetPriceDetail }) {
  return (
    <div style={{ borderTop: "1px solid var(--rule)", paddingTop: 7, minWidth: 0 }}>
      {detail ? (
        <NetPriceDetails {...detail}>
          <span className="meta">{label}</span>
        </NetPriceDetails>
      ) : (
        <div className="meta" style={{ marginBottom: 4 }}>{label}</div>
      )}
      <div className="nums" style={{ fontFamily: "var(--serif)", fontSize: 20, lineHeight: 1 }}>{value}</div>
    </div>
  );
}

function FilterInput({
  label,
  value,
  onChange,
  suffix,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  suffix: string;
}) {
  return (
    <label style={{ display: "block" }}>
      <span className="meta" style={{ display: "block", marginBottom: 6 }}>{label}</span>
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        {suffix === "$" && <span className="mono" style={{ color: "var(--ink-3)" }}>$</span>}
        <input
          inputMode="decimal"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{ ...inputStyle(), flex: 1, minWidth: 0 }}
        />
        {suffix !== "$" && <span className="mono" style={{ color: "var(--ink-3)", minWidth: 18 }}>{suffix}</span>}
      </span>
    </label>
  );
}

function MetaStat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="meta" style={{ marginBottom: 4 }}>{label}</div>
      <div className="stat-num" style={{ fontFamily: "var(--serif)", fontSize: 30, lineHeight: 1 }}>
        {value}
      </div>
    </div>
  );
}

function NumberCell({
  value,
  padding = "12px 10px",
  sorted = false,
}: {
  value: number | null;
  padding?: string;
  sorted?: boolean;
}) {
  return (
    <td
      className="nums"
      data-sorted={sorted ? "true" : undefined}
      style={{ padding, textAlign: "right", whiteSpace: "nowrap" }}
    >
      {value == null ? "-" : Math.round(value).toLocaleString("en-US")}
    </td>
  );
}
