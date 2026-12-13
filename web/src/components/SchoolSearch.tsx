"use client";

import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { supabase } from "@/lib/supabase";
import type { InstitutionSearchResult } from "@/lib/types";
import { trackSchoolSearchSelected } from "@/lib/analytics";
import { CoverageBadge } from "./CoverageBadge";
import { SchoolGlyph } from "./SchoolGlyph";
import { withGlyph, type GlyphInks } from "@/lib/derive-inks";
import { isCanonicalCdsYear } from "@/lib/format";

type SearchHit = InstitutionSearchResult & { glyph: GlyphInks };

// PRD 015 M4 — server-backed autocomplete over institution_cds_coverage.
// Calls the search_institutions RPC with a debounced query so missing-
// CDS and not-yet-checked schools surface as first-class results. The
// RPC ranks exact school_id/alias, then prefix, then name token, with
// CDS year and enrollment as tie-breaks.
//
// Replaces the prior in-memory ILIKE that only knew about CDS-backed
// schools (see git blame for the swap).

const DEBOUNCE_MS = 220;

export function SchoolSearch({
  align = "center",
  inputId = "home-school-search",
  variant = "default",
}: {
  align?: "center" | "left";
  inputId?: string;
  variant?: "default" | "library";
} = {}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchHit[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const blurTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Generation counter so a slow network response can never overwrite
  // a fresher one. Each new query increments; only the latest gen
  // commits to state.
  const genRef = useRef(0);

  useEffect(() => {
    return () => {
      if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    };
  }, []);

  function openDropdown() {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
    setIsOpen(true);
  }

  function scheduleCloseDropdown() {
    if (blurTimerRef.current) clearTimeout(blurTimerRef.current);
    blurTimerRef.current = setTimeout(() => {
      setIsOpen(false);
      blurTimerRef.current = null;
    }, 200);
  }

  const trimmedQuery = query.trim();
  const [hasSearched, setHasSearched] = useState(false);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length === 0) {
      setResults([]);
      setIsLoading(false);
      setHasSearched(false);
      return;
    }
    const gen = ++genRef.current;
    setIsLoading(true);
    setHasSearched(false);
    const timer = setTimeout(async () => {
      // database.types.ts lags new RPCs until regenerated; cast to a
      // permissive shape so the call typechecks. Same pattern queries.ts
      // uses for tables that aren't in the generated type yet.
      const rpcClient = supabase as unknown as {
        rpc: (
          fn: string,
          args: Record<string, unknown>,
        ) => Promise<{
          data: InstitutionSearchResult[] | null;
          error: { message: string } | null;
        }>;
      };
      const { data, error } = await rpcClient.rpc("search_institutions", {
        p_query: trimmed,
        p_limit: 10,
      });
      if (gen !== genRef.current) return; // a newer query has fired
      setIsLoading(false);
      setHasSearched(true);
      if (error) {
        setResults([]);
        return;
      }
      setResults((data ?? []).map(withGlyph));
      setSelectedIndex(0);
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  function handleSelect(schoolId: string, inputMethod: "keyboard" | "mouse") {
    const selected = results.find((result) => result.school_id === schoolId);
    trackSchoolSearchSelected({
      surface: "home",
      schoolId,
      coverageStatus: selected?.coverage_status,
      latestCdsYear: selected?.latest_available_cds_year,
      queryLength: query.trim().length,
      resultCount: results.length,
      inputMethod,
    });
    setIsOpen(false);
    setQuery("");
    setResults([]);
    router.push(`/schools/${schoolId}`);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!isOpen || results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      handleSelect(results[selectedIndex].school_id, "keyboard");
    } else if (e.key === "Escape") {
      setIsOpen(false);
    }
  }

  const showDropdown =
    isOpen && trimmedQuery.length > 0 && (results.length > 0 || isLoading || hasSearched);

  return (
    <div className={align === "left" ? "relative w-full max-w-xl" : "relative w-full max-w-lg mx-auto"}>
      <label htmlFor={inputId} className="sr-only">
        Find a college
      </label>
      {variant === "library" ? (
        <div className="qf-hero__search-frame">
          <svg
            className="qf-hero__search-icon"
            width="19"
            height="19"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            aria-hidden="true"
          >
            <circle cx="10.5" cy="10.5" r="7" />
            <path d="M16 16l5.5 5.5" strokeLinecap="round" />
          </svg>
          <input
            id={inputId}
            ref={inputRef}
            type="search"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              openDropdown();
            }}
            onFocus={openDropdown}
            onBlur={scheduleCloseDropdown}
            onKeyDown={handleKeyDown}
            placeholder="College name or city"
            aria-autocomplete="list"
            className="qf-hero__search-input"
          />
          <button
            type="button"
            className="qf-hero__search-submit"
            onClick={() => {
              if (results.length > 0) {
                handleSelect(results[selectedIndex]?.school_id ?? results[0].school_id, "mouse");
              } else {
                inputRef.current?.focus();
              }
            }}
          >
            Search <span aria-hidden="true">→</span>
          </button>
        </div>
      ) : (
        <input
          id={inputId}
          ref={inputRef}
          type="text"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            openDropdown();
          }}
          onFocus={openDropdown}
          onBlur={scheduleCloseDropdown}
          onKeyDown={handleKeyDown}
          placeholder="College name or city"
          aria-autocomplete="list"
          className="w-full px-4 py-3"
          style={{
            border: "1px solid var(--rule-strong)",
            background: "var(--paper-card)",
            color: "var(--ink)",
            fontFamily: "var(--sans)",
            fontSize: 16,
            borderRadius: 3,
            outline: "none",
          }}
          onFocusCapture={(e) => {
            e.currentTarget.style.borderColor = "var(--forest)";
          }}
          onBlurCapture={(e) => {
            e.currentTarget.style.borderColor = "var(--rule-strong)";
          }}
        />
      )}
      {showDropdown && (
        <ul
          ref={listRef}
          className="qf-search-results"
        >
          {results.length === 0 && isLoading && (
            <li
              className="px-4 py-3 mono"
              style={{ color: "var(--ink-3)", fontSize: 13 }}
            >
              Searching…
            </li>
          )}
          {results.length === 0 && !isLoading && hasSearched && (
            <li
              className="px-4 py-3"
              style={{ color: "var(--ink-2)", fontSize: 13.5, lineHeight: 1.5 }}
            >
              No colleges matched “{trimmedQuery}”. Try a full school name, acronym, or city, or{" "}
              <Link
                href="/schools"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => setIsOpen(false)}
              >
                browse all schools A–Z
              </Link>
              .
            </li>
          )}
          {results.map((r, i) => (
            <li
              key={r.school_id}
              onMouseDown={() => handleSelect(r.school_id, "mouse")}
              style={{
                display: "grid",
                gridTemplateColumns: "17px minmax(0, 1fr) auto",
                columnGap: 14,
                alignItems: "center",
                padding: "10px 14px",
                cursor: "pointer",
                background: i === selectedIndex ? "var(--paper-2)" : "transparent",
                borderTop: i === 0 ? "none" : "1px solid var(--rule)",
              }}
            >
              <SchoolGlyph inks={r.glyph} />
              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontFamily: "var(--serif)",
                    fontSize: 17,
                    color: "var(--ink)",
                    lineHeight: 1.2,
                  }}
                >
                  {r.school_name}
                </div>
                {(r.city || r.state) && (
                  <div
                    className="mono"
                    style={{
                      display: "flex",
                      gap: 8,
                      flexWrap: "wrap",
                      fontSize: 11,
                      color: "var(--ink-3)",
                      marginTop: 2,
                    }}
                  >
                    <span>{[r.city, r.state].filter(Boolean).join(", ")}</span>
                    {isCanonicalCdsYear(r.latest_available_cds_year) && (
                      <span>
                        CDS {r.latest_available_cds_year}
                      </span>
                    )}
                  </div>
                )}
              </div>
              <CoverageBadge status={r.coverage_status} label={r.coverage_label} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
