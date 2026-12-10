// PRD 049 privacy contract: the only analytics /browse Discovery sends.
// Coarse, non-joinable counters. Never a starter id, a community group, a
// major, a combination of controls, a school id or a slug. Each payload
// builder is pure so tests can pin the exact keys. Pins go out as the shared
// `shortlist_pin` event (surface "browse"), the same one school pages and
// /match send, so one click is one event.

import { trackEvent, type AnalyticsProperties } from "./analytics";
import type { AdmitBucket } from "./discovery-ui";
export { sharedViewPayload, shortlistOpenPayload, shortlistPinPayload } from "./shortlist-analytics";

export const DISCOVERY_EVENTS = [
  "discovery_priority_changed",
  "discovery_copy_prompt",
  "discovery_csv_download",
  "discovery_school_opened",
  "shortlist_pin",
  "shortlist_open",
  "shortlist_shared_view",
] as const;
export type DiscoveryEvent = (typeof DISCOVERY_EVENTS)[number];

/** Only how many priorities are on, never which ones. */
export function priorityChangedPayload(activeCount: number): AnalyticsProperties {
  return { active_count: activeCount };
}

export function shortlistSizePayload(schoolCount: number): AnalyticsProperties {
  return { school_count: schoolCount };
}

export function schoolOpenedPayload(bucket: AdmitBucket): AnalyticsProperties {
  return { admit_bucket: bucket };
}

export function trackDiscovery(name: DiscoveryEvent, payload: AnalyticsProperties): void {
  trackEvent(name, payload);
}
