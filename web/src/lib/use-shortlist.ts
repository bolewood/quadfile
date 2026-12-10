"use client";

import { useSyncExternalStore } from "react";
import { getShortlistServerSnapshot, getShortlistSnapshot, subscribeShortlist } from "./shortlist-storage";

/**
 * The saved shortlist keys (quadfile.shortlist.v1). Empty on the server and
 * during hydration, then the browser's list; updates on writes in this tab and
 * in other tabs.
 */
export function useShortlist(): readonly string[] {
  return useSyncExternalStore(subscribeShortlist, getShortlistSnapshot, getShortlistServerSnapshot);
}
