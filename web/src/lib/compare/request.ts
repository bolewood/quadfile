// PRD 046 Surface A: one request contract for GET /api/compare and MCP
// compare_schools. Everything here runs before any cache or database read.

import type { PublicFactCategory } from "../public-fact-category";

export const SCHOOL_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,120}$/;
export const MAX_SCHOOLS = 25;
export const MAX_FIELDS = 50;

export class CompareRequestError extends Error {
  constructor(
    readonly code: "invalid_view" | "view_conflict" | "invalid_compact" | "invalid_fields",
    message: string,
  ) {
    super(message);
    this.name = "CompareRequestError";
  }
}

export type RequestedSchool = {
  /** The token as the caller sent it, trimmed and lower-cased. */
  requestedId: string;
  /** False when the token fails SCHOOL_ID_PATTERN; it is never looked up. */
  valid: boolean;
};

/**
 * Trim, lower-case, drop empties, de-duplicate in order and keep the first 25.
 * Validity is decided here, before anything touches a cache or Postgres.
 */
export function normalizeRequestedSchools(rawIds: readonly string[]): RequestedSchool[] {
  const seen = new Set<string>();
  const out: RequestedSchool[] = [];
  for (const raw of rawIds) {
    const requestedId = raw.trim().toLowerCase();
    if (!requestedId || seen.has(requestedId)) continue;
    seen.add(requestedId);
    out.push({ requestedId, valid: SCHOOL_ID_PATTERN.test(requestedId) });
    if (out.length === MAX_SCHOOLS) break;
  }
  return out;
}

export const COMPARE_VIEW_NAMES = ["overview", "admissions", "cost_aid", "community_outcomes"] as const;
export type CompareView = (typeof COMPARE_VIEW_NAMES)[number];
const COMPARE_VIEW_SET: ReadonlySet<string> = new Set(COMPARE_VIEW_NAMES);

/** Column presets. Every key must exist in FRIENDLY_FACT_FIELDS (public-data-compare.test.ts checks). */
export const COMPARE_VIEWS: Record<CompareView, readonly string[]> = {
  overview: [
    "control",
    "campus_setting",
    "undergraduate_enrollment",
    "acceptance_rate",
    "sat_composite_p25",
    "sat_composite_p75",
    "act_composite_p25",
    "act_composite_p75",
    "student_faculty_ratio",
    "avg_net_price",
    "graduation_rate_6yr",
    "earnings_10yr_median",
    "first_generation_share",
  ],
  admissions: [
    "acceptance_rate",
    "yield_rate",
    // Score bands always travel with the share of enrollees who submitted them.
    "sat_composite_p25",
    "sat_composite_p75",
    "sat_submit_rate",
    "act_composite_p25",
    "act_composite_p75",
    "act_submit_rate",
    "test_policy_signal",
    "wait_list_admit_rate",
    "ed_offered",
    "ea_offered",
    "early_plan_code",
    "early_index",
    "ed_admit_rate",
    "ed_share_of_class",
    "latest_early_round_rate",
  ],
  cost_aid: [
    "total_price_in_state_on_campus",
    "total_price_out_of_state_on_campus",
    "avg_net_price",
    "net_price_0_30k",
    "net_price_30k_48k",
    "net_price_48k_75k",
    "net_price_75k_110k",
    "net_price_110k_plus",
    "avg_need_grant_first_year_ft",
    "non_need_aid_share_first_year_ft",
    "avg_non_need_grant_first_year_ft",
    "median_debt_pell",
    // Pell completion beside Pell debt: did aid buy a degree?
    "grad_rate_pell",
    "earnings_10yr_median",
  ],
  community_outcomes: [
    "grad_rate_6yr_black",
    "grad_rate_6yr_hispanic",
    "grad_rate_6yr_pell",
    "grad_rate_6yr_asian",
    "grad_gap_black",
    "grad_gap_hispanic",
    "grad_gap_pell",
    "grad_gap_asian",
    "ug_share_black",
    "ug_share_hispanic",
    "ug_share_pell",
    "ug_share_intl",
    "ug_share_asian",
    "ug_share_two_or_more",
    "mission_badges",
    "faculty_share_black",
    "residential_capacity_share",
  ],
};

/**
 * The exact 25 columns GET /api/compare has always returned with no view,
 * categories or fields. Frozen: new fields join categories, never this list,
 * so existing scripts and @quadfile/cli parsers see the same columns.
 */
export const DEFAULT_COMPARE_FIELD_KEYS: readonly string[] = [
  "applied",
  "admitted",
  "enrolled_first_year",
  "acceptance_rate",
  "yield_rate",
  "sat_composite_p50",
  "act_composite_p50",
  "sat_submit_rate",
  "act_submit_rate",
  "ed_offered",
  "ed_applicants",
  "ed_admitted",
  "ea_offered",
  "wait_list_offered",
  "avg_net_price",
  "net_price_0_30k",
  "pell_grant_rate",
  "federal_loan_rate",
  "non_need_aid_share_first_year_ft",
  "avg_non_need_grant_first_year_ft",
  "retention_rate_ft",
  "graduation_rate_6yr",
  "earnings_10yr_median",
  "median_debt_completers",
  "nonpayment_rate",
];

export function parseCompareView(value: unknown): CompareView | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value === "string" && COMPARE_VIEW_SET.has(value)) return value as CompareView;
  throw new CompareRequestError(
    "invalid_view",
    `Unknown view. Valid views: ${COMPARE_VIEW_NAMES.join(", ")}.`,
  );
}

/** HTTP form: absent, "false" or "0" is off; "true" or "1" is on; anything else is an error. */
export function parseCompactParam(value: string | null): boolean {
  if (value == null || value === "" || value === "false" || value === "0") return false;
  if (value === "true" || value === "1") return true;
  throw new CompareRequestError("invalid_compact", "compact must be true or false.");
}

/**
 * MCP form (hosted and stdio alike): a JSON boolean, default true. Strings and
 * numbers are refused rather than guessed at.
 */
export function parseMcpCompact(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === "boolean") return value;
  throw new CompareRequestError("invalid_compact", "compact must be a boolean: true or false.");
}

/**
 * MCP fields: a comma-separated string or an array of field-key strings.
 * Anything else (numbers, objects, empty array items) is refused.
 */
export function parseMcpFields(value: unknown): string[] | undefined {
  if (value === undefined || value === null) return undefined;
  const fail = () => {
    throw new CompareRequestError(
      "invalid_fields",
      "fields must be a comma-separated string or an array of field-key strings, one key per element.",
    );
  };
  let items: string[];
  if (typeof value === "string") items = value.split(",");
  else if (Array.isArray(value)) {
    // One key per element: "a,b" inside an array is a malformed request, not two keys (stdio agrees).
    if (!value.every((item) => typeof item === "string" && item.trim() !== "" && !item.includes(","))) fail();
    items = value as string[];
  } else return fail();
  const fields = items.map((item) => item.trim()).filter(Boolean);
  return fields.length ? fields : undefined;
}

export type CompareSelection = {
  view?: CompareView;
  categories?: PublicFactCategory[];
  fields?: string[];
};

/**
 * The columns for a request. A view is a complete preset, so it cannot be
 * combined with fields or categories (an error, never a silent merge). Without
 * a view, fields win over categories, as before; with neither, the frozen v1
 * default applies.
 */
export function selectFieldKeys(
  selection: CompareSelection,
  known: ReadonlySet<string>,
  fieldsForCategories: (categories: PublicFactCategory[]) => string[],
): string[] {
  const hasFields = Boolean(selection.fields?.length);
  const hasCategories = Boolean(selection.categories?.length);
  if (selection.view) {
    if (hasFields || hasCategories) {
      throw new CompareRequestError(
        "view_conflict",
        "Pass either view or fields/categories, not both: a view is a complete column preset.",
      );
    }
    return [...COMPARE_VIEWS[selection.view]];
  }
  if (hasFields) {
    const keys = Array.from(new Set(selection.fields!.filter((key) => known.has(key)))).slice(0, MAX_FIELDS);
    // Some unknown keys are dropped quietly; none known at all is a caller error, not an empty table.
    if (keys.length === 0) {
      throw new CompareRequestError(
        "invalid_fields",
        "None of the requested fields can be compared. Use get_field_dictionary (GET /api/fields) for compare field keys; finance (endowment) fields are per-school only.",
      );
    }
    return keys;
  }
  if (hasCategories) return fieldsForCategories(selection.categories!);
  return [...DEFAULT_COMPARE_FIELD_KEYS];
}
