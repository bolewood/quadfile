"use client";

import { useCallback, useEffect, useState } from "react";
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

export function useDataset(
  url: string,
  enabled: boolean,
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
  return { schools: state.schools, status: state.status, retry };
}
