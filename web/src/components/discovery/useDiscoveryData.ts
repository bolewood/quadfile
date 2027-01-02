"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { DiscoveryDatasetFile, DiscoverySchool } from "@/lib/discovery-types";

// One fetch per hashed file per page load. The URLs carry the content hash,
// so the browser and CDN cache them immutably; the request reveals nothing
// about what the family selected.
const cache = new Map<string, Promise<DiscoverySchool[]>>();

function load(url: string): Promise<DiscoverySchool[]> {
  let p = cache.get(url);
  if (!p) {
    p = fetch(url)
      .then((res) => {
        if (!res.ok) throw new Error(`dataset ${res.status}`);
        return res.json() as Promise<DiscoveryDatasetFile>;
      })
      .then((file) => file.schools);
    p.catch(() => cache.delete(url));
    cache.set(url, p);
  }
  return p;
}

export type DataStatus = "idle" | "loading" | "ready" | "error";

// Keep the source qualification on display, print and export. Never mutate
// the cached dataset or borrow the year of a different CDS topic.
type Plans = Readonly<Record<string, { septemberEdition?: string }>>;

export function scopeDiscoverySchool(s: DiscoverySchool, plans?: Plans): DiscoverySchool {
  const year = s.slug && plans?.[s.slug]?.septemberEdition;
  if (!year || s.admit.source !== `CDS ${year}` || s.admit.rate_pct == null) return s;
  return { ...s, admit: {
    ...s.admit, septemberOnly: true,
    source: `CDS ${year} · September admits only ÷ all applicants`,
  } };
}

export function useDataset(
  url: string,
  enabled: boolean,
  plans?: Plans,
): { schools: DiscoverySchool[] | null; status: DataStatus; retry: () => void } {
  const [state, setState] = useState<{ url: string; schools: DiscoverySchool[] | null; status: DataStatus }>({
    url,
    schools: null,
    status: "idle",
  });
  // Bumped by "Try again": a failed load has already left the cache, so the
  // effect's next run fetches afresh.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setState((s) => (s.status === "ready" && s.url === url ? s : { url, schools: null, status: "loading" }));
    load(url).then(
      (schools) => live && setState({ url, schools, status: "ready" }),
      () => live && setState({ url, schools: null, status: "error" }),
    );
    return () => {
      live = false;
    };
  }, [url, enabled, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const schools = useMemo(() => state.schools?.map((s) => scopeDiscoverySchool(s, plans)) ?? null,
    [state.schools, plans]);
  return { schools, status: state.status, retry };
}
