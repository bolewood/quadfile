// PRD 031 M3, relaxed by PRD 042: which schools get an early-round page.
// Every school in data/early-rounds/ is served and indexed: binding-ED
// schools at /schools/{id}/early-decision, EA/REA/SCEA-only schools at
// /schools/{id}/early-action. The page renders the curated December boxes
// even when the school's Common Data Set has no usable C21 counts, so there
// is no history requirement any more. Retired URLs still answer 410 through
// EARLY_DECISION_GONE_PATHS and proxy.ts.

import type { MetadataRoute } from "next";
import urls from "../data/early-decision-urls.json";
import { SITE_URL } from "./sitemap-static";
import { publicAcceptanceSchoolId } from "./acceptance-pilot";
import {
  allBindingEdSchools,
  allEarlyActionOnlySchools,
  earlyRoundPath,
  isEarlyRoundSchool,
} from "./early-rounds";

export const EARLY_DECISION_INDEXABLE: boolean = true;

/** Binding-ED school ids, in store order. */
export const EARLY_DECISION_SCHOOLS: readonly string[] = allBindingEdSchools().map((school) => school.school_id);
/** EA, REA and SCEA-only school ids, served at /early-action. */
export const EARLY_ACTION_SCHOOLS: readonly string[] = allEarlyActionOnlySchools().map((school) => school.school_id);

export const EARLY_DECISION_SUBMITTED_PATHS: readonly string[] = urls.submitted;
export const EARLY_DECISION_GONE_PATHS: readonly string[] = urls.gone;

/** Kept for callers that predate PRD 042; it returns the plan-aware path. */
export function earlyDecisionPath(schoolId: string): string {
  return earlyRoundPath(schoolId);
}

export function publicEarlyDecisionSchoolId(schoolId: string): string {
  return publicAcceptanceSchoolId(schoolId);
}

/** True for every school with an early-round page (either route). */
export function isEarlyDecisionSchool(schoolId: string): boolean {
  return isEarlyRoundSchool(publicEarlyDecisionSchoolId(schoolId));
}

/** 410 check for both /early-decision and /early-action URLs. */
export function isEarlyDecisionGone(pathname: string): boolean {
  return EARLY_DECISION_GONE_PATHS.includes(pathname.replace(/\/$/, ""));
}

export type EarlyDecisionPageDecision =
  | { kind: "serve" }
  | { kind: "serve-degraded"; reason: string }
  | { kind: "not-found"; reason: string };

/** PRD 042: served for every school in the store; no CDS history is required. */
export function earlyDecisionPageDecision(schoolId: string): EarlyDecisionPageDecision {
  if (!isEarlyDecisionSchool(schoolId)) {
    return { kind: "not-found", reason: "not in data/early-rounds" };
  }
  return { kind: "serve" };
}

export function earlyDecisionRobots(indexable: boolean = EARLY_DECISION_INDEXABLE) {
  return { index: indexable, follow: true };
}

/** Sitemap entries straight from the store: no database reads. */
export function earlyDecisionSitemapEntries(
  schoolIds: readonly string[] = [...EARLY_DECISION_SCHOOLS, ...EARLY_ACTION_SCHOOLS],
  indexable: boolean = EARLY_DECISION_INDEXABLE,
): MetadataRoute.Sitemap {
  if (!indexable) return [];
  return schoolIds
    .filter((id) => isEarlyDecisionSchool(id))
    .map((id) => earlyRoundPath(publicEarlyDecisionSchoolId(id)))
    .filter((path, index, paths) => paths.indexOf(path) === index)
    .filter((path) => !isEarlyDecisionGone(path))
    .map((path) => ({
      url: `${SITE_URL}${path}`,
      // December decision season: the Class of 2031 boxes change daily.
      changeFrequency: "daily" as const,
      priority: 0.7,
    }));
}
