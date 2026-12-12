// Shared shapes for the friendly facts API (/api/schools/{id}/facts,
// /api/compare, MCP). public-data.ts re-exports the public ones.

import type { DiscoverySchool } from "../discovery-types";
import type { EarlyIndexData } from "../early-index-data";
import type { PublicFactCategory } from "../public-fact-category";
import type { InstitutionCoverage, ManifestRow, SchoolFactUnifiedRow, FsaNonpaymentCurrent, ScorecardSummary } from "../types";
import type { BrowserRow, MeritRow } from "./batch";

export type PublicSourceLayer = "cds" | "ipeds" | "scorecard" | "fsa" | "derived" | "directory" | "early_rounds";

/**
 * Empty states stay distinct: not_available (the source has no value),
 * not_tracked (the school is outside the dataset's scope), suppressed (a value
 * exists but a statistical or mission rule withholds it) and
 * low_confidence_extract (the extract failed a sanity check).
 */
export type PublicFactQualityFlag =
  | "reported"
  | "derived"
  | "imputed"
  | "provisional"
  | "definition_mismatch"
  | "not_reported"
  | "not_available"
  | "not_tracked"
  | "suppressed"
  | "low_confidence_extract";

export type PublicFactSource = {
  layer: PublicSourceLayer;
  name?: string;
  url?: string | null;
  archive_url?: string | null;
  data_year?: number | null;
  /** For data that covers an aid or academic year, e.g. "2023-24" (IPEDS SFA2324). */
  academic_year?: string | null;
  canonical_year?: string | null;
  release_type?: string | null;
  source_table?: string | null;
  source_variable?: string | null;
  field_ids?: string[];
  derivation?: string | null;
  imputation_label?: string | null;
  definition_alignment?: string | null;
  /** Pooled cohort window, e.g. "2016–18 entering classes" (IPEDS graduation rates). */
  cohort?: string | null;
  /** Scorecard only, and only for a school the current release dropped (PRD 050). */
  release_id?: string | null;
  is_current_release?: boolean;
};

export type PublicFact = {
  key: string;
  label: string;
  value: string | number | boolean | null;
  display_value: string;
  unit: string | null;
  category: PublicFactCategory;
  source: PublicFactSource | null;
  quality: {
    flag: PublicFactQualityFlag;
    note: string | null;
  };
};

export type PublicFieldDefinition = {
  key: string;
  label: string;
  category: PublicFactCategory;
  source_layer: PublicSourceLayer | "mixed";
  unit: string | null;
  value_type: "string" | "number" | "boolean" | "percent" | "money";
  definition: string;
  source_fields?: string[];
  derivation_note?: string | null;
  caveat?: string | null;
};

/**
 * `path` is "<scope>.<key>". coverage, browser, scorecard, nonpayment and merit
 * read a column directly; derived, federal, early, community and discovery are
 * resolved by compare/extended-facts.ts.
 */
export type FactDefinitionInput = PublicFieldDefinition & {
  path?: string;
};

export type PublicSchoolContext = {
  schoolId: string;
  schoolName: string;
  ipedsId: string | null;
  docs: ManifestRow[];
  coverage: InstitutionCoverage | null;
  browserRow: BrowserRow | null;
  meritRow: MeritRow | null;
  scorecard: ScorecardSummary | null;
  nonpayment: FsaNonpaymentCurrent | null;
  federalFacts: SchoolFactUnifiedRow[];
  /** Loaded only when an early-round field is requested. */
  earlyIndex: EarlyIndexData | null;
  /** The PRD 049 Discovery record, or null when the school is outside it. */
  discovery: DiscoverySchool | null;
};

/** What a resolver returns; public-data.ts turns it into a PublicFact. */
export type ResolvedFact = {
  value: string | number | boolean | null;
  flag: PublicFactQualityFlag;
  note: string | null;
  source: PublicFactSource | null;
  /** Overrides the formatted value, e.g. "68.8% of 4,083 students". */
  display?: string;
};
