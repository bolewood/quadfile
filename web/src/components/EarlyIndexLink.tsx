"use client";

// Ties the trend chart at the top of /early-index to the ranked table below
// it: clicking a dot scrolls to and highlights that school's row, and the
// table's search box highlights the matching dots. Without the provider the
// table keeps its own search state, as it did before the chart existed.

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

type EarlyIndexLinkValue = {
  query: string;
  setQuery: (query: string) => void;
  /** The school whose row was last picked from the chart, or null. */
  selectedId: string | null;
  /** Bumped on every pick, so picking the same school twice scrolls again. */
  selectionTick: number;
  selectSchool: (schoolId: string) => void;
};

const EarlyIndexLinkContext = createContext<EarlyIndexLinkValue | null>(null);

export function EarlyIndexLinkProvider({ children }: { children: ReactNode }) {
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectionTick, setSelectionTick] = useState(0);
  const selectSchool = useCallback((schoolId: string) => {
    setSelectedId(schoolId);
    setSelectionTick((tick) => tick + 1);
  }, []);
  const value = useMemo(
    () => ({ query, setQuery, selectedId, selectionTick, selectSchool }),
    [query, selectedId, selectionTick, selectSchool],
  );
  return <EarlyIndexLinkContext.Provider value={value}>{children}</EarlyIndexLinkContext.Provider>;
}

export function useEarlyIndexLink(): EarlyIndexLinkValue | null {
  return useContext(EarlyIndexLinkContext);
}

/** True when a school name matches the table's search text (the same test the table filters with). */
export function matchesQuery(query: string, ...names: string[]): boolean {
  const needle = query.trim().toLowerCase();
  return needle.length > 0 && names.some((name) => name.toLowerCase().includes(needle));
}
