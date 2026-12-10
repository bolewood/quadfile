// Shortlist analytics: coarse counters only. Never a school id, a slug or a
// name; the list size goes out as a bucket. Payload builders are pure so tests
// can pin the exact keys.

import { trackEvent, type AnalyticsProperties } from "./analytics";

export type ShortlistSurface = "school_hub" | "school_year" | "acceptance_rate" | "match" | "browse";
export type ShortlistOpenSurface = ShortlistSurface | "nav";
export type ShortlistCountBucket = "0" | "1" | "2" | "3-5" | "6+";
export type SharedViewAction = "merge" | "replace" | "back" | "save";

export function shortlistCountBucket(n: number): ShortlistCountBucket {
  if (n <= 0) return "0";
  if (n === 1) return "1";
  if (n === 2) return "2";
  if (n <= 5) return "3-5";
  return "6+";
}

export function shortlistPinPayload(
  surface: ShortlistSurface,
  action: "pin" | "unpin" | "full",
  count: number,
): AnalyticsProperties {
  return { surface, action, count_bucket: shortlistCountBucket(count) };
}

export function shortlistOpenPayload(surface: ShortlistOpenSurface, count: number): AnalyticsProperties {
  return { surface, count_bucket: shortlistCountBucket(count) };
}

export function sharedViewPayload(action: SharedViewAction): AnalyticsProperties {
  return { action };
}

export function trackShortlistPin(surface: ShortlistSurface, action: "pin" | "unpin" | "full", count: number): void {
  trackEvent("shortlist_pin", shortlistPinPayload(surface, action, count));
}

export function trackShortlistOpen(surface: ShortlistOpenSurface, count: number): void {
  trackEvent("shortlist_open", shortlistOpenPayload(surface, count));
}
