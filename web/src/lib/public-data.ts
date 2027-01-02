import { admissionsScope, withAdmissionsScope } from "@/lib/admissions-scope";
import { cdsHistory, historyFacts } from "./cds-history";
import { netPriceLong, netPriceShort } from "@/lib/net-price-copy";
import { STORAGE_BASE_URL } from "./supabase";
import { friendlyApiSupabase as supabase } from "./supabase-friendly-api";
import { dataLicenseFields } from "./data-license";
import { compareCdsYearDesc, isCanonicalCdsYear } from "./format";
import { latestValidReport } from "./latest-report";
import { excludeHiddenQualityDocuments } from "./public-documents";
import {
  fetchCanonicalSchoolId,
  fetchInstitutionCoverage,
  fetchInstitutionCoverageByIpedsId,
  fetchSchoolBrandColors,
  fetchSchoolDocuments,
  fetchSchoolFederalBaselineIndex,
  fetchSchoolFederalFacts,
  fetchScorecardByIpedsId,
  fetchScorecardByIpedsIds,
  fetchFsaNonpaymentBySchoolId,
} from "./queries";
import { glyphSearchFields } from "./derive-inks";
import type { InstitutionCoverage, ManifestRow, SchoolFactUnifiedRow, FsaNonpaymentCurrent, ScorecardSummary } from "./types";
import {
  federalCategory,
  type PublicFactCategory,
} from "./public-fact-category";
import { SITE_NAME, SITE_ORIGIN } from "./site";
import { SUBGROUPS, type Subgroup } from "./discovery-types";
import { discoverySchoolFor, suggestSchools, type SchoolSuggestion } from "./discovery-server";
import { loadEarlyIndex } from "./early-index-data";
import { citableUrl, sanitizeExternalText, sanitizeOptionalText, sanitizeUrl } from "./mcp/sanitize";
import { fetchBrowserFactsRows, fetchMeritFactsRows } from "./compare/batch";
import { withoutMismatched } from "./source-mismatch";
import { buildCompactPayload } from "./compare/compact";
import { retainedNote, retainedReleaseId, withoutRetainedScorecardTrends } from "./scorecard-release";
import {
  EXTENDED_SCOPES,
  browserEdCountsInconsistent,
  browserWaitListAnomalous,
  federalFactQuality,
  federalFactSource,
  resolveExtendedFact,
} from "./compare/extended-facts";
import {
  SCHOOL_ID_PATTERN,
  normalizeRequestedSchools,
  selectFieldKeys,
  type CompareView,
} from "./compare/request";
import type {
  FactDefinitionInput,
  PublicFact,
  PublicFactSource,
  PublicFieldDefinition,
  PublicSchoolContext,
} from "./compare/types";
import { GENERIC_NOTES, formatValue, normalizeNumber, normalizeValue } from "./compare/values";
import {
  isMissingRelationError,
  PUBLIC_INSIGHT_SELECT,
  publicInsightBlock,
  publicTrendsBlock,
  type PublicInsightBlock,
  type PublicInsightRow,
  type PublicTrendsBlock,
} from "./school-insights";
import { SCHOOL_TREND_YEARS_SELECT, type SchoolTrendYearRow } from "./trend-years";

export type { PublicFactCategory } from "./public-fact-category";
export type {
  PublicFact,
  PublicFactQualityFlag,
  PublicFieldDefinition,
  PublicSourceLayer,
} from "./compare/types";
export { CompareRequestError, COMPARE_VIEW_NAMES, type CompareView } from "./compare/request";

const SITE_URL = SITE_ORIGIN;

type UntypedSupabase = {
  from: (table: string) => any;
  rpc: (fn: string, args?: Record<string, unknown>) => any;
};

const H2A_CAVEAT = "CDS H2A excludes some mixed-need merit awards and can understate full merit-aid availability.";

const BASE_FACT_FIELDS: FactDefinitionInput[] = [
  {
    key: "city",
    label: "City",
    category: "identity",
    source_layer: "directory",
    unit: null,
    value_type: "string",
    definition: "Institution city from the public institution directory.",
    path: "coverage.city",
  },
  {
    key: "state",
    label: "State",
    category: "identity",
    source_layer: "directory",
    unit: null,
    value_type: "string",
    definition: "Institution state abbreviation from the public institution directory.",
    path: "coverage.state",
  },
  {
    key: "coverage_status",
    label: "CDS coverage status",
    category: "identity",
    source_layer: "directory",
    unit: null,
    value_type: "string",
    definition: `${SITE_NAME} public coverage status for the school's Common Data Set availability.`,
    path: "coverage.coverage_status",
  },
  {
    key: "undergraduate_enrollment",
    label: "Undergraduate enrollment",
    category: "enrollment",
    source_layer: "directory",
    unit: "students",
    value_type: "number",
    definition: "Directory-level undergraduate enrollment used for coverage and search pages.",
    path: "coverage.undergraduate_enrollment",
  },
  {
    key: "applied",
    label: "Applicants",
    category: "admissions",
    source_layer: "cds",
    unit: "applicants",
    value_type: "number",
    definition: "Total first-time, first-year applicants reported in the Common Data Set.",
    source_fields: ["C.116"],
    path: "browser.applied",
  },
  {
    key: "admitted",
    label: "Admitted",
    category: "admissions",
    source_layer: "cds",
    unit: "students",
    value_type: "number",
    definition: "Total first-time, first-year admitted students reported in the Common Data Set.",
    source_fields: ["C.117"],
    path: "browser.admitted",
  },
  {
    key: "enrolled_first_year",
    label: "Enrolled first-year students",
    category: "admissions",
    source_layer: "cds",
    unit: "students",
    value_type: "number",
    definition: "Total enrolled first-time, first-year students reported in the Common Data Set.",
    source_fields: ["C.120"],
    path: "browser.enrolled_first_year",
  },
  {
    key: "acceptance_rate",
    label: "Acceptance rate",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: "Admitted students divided by applicants.",
    source_fields: ["C.116", "C.117"],
    derivation_note: "Derived from the CDS applicants and admitted counts.",
    path: "browser.acceptance_rate",
  },
  {
    key: "yield_rate",
    label: "Yield rate",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: "Enrolled first-year students divided by admitted students.",
    source_fields: ["C.117", "C.120"],
    derivation_note: "Derived from the CDS admitted and enrolled counts.",
    path: "browser.yield_rate",
  },
  {
    key: "sat_composite_p50",
    label: "SAT composite midpoint",
    category: "admissions",
    source_layer: "cds",
    unit: "score",
    value_type: "number",
    definition: "Midpoint SAT composite score from the CDS testing section.",
    source_fields: ["C.906"],
    path: "browser.sat_composite_p50",
  },
  {
    key: "act_composite_p50",
    label: "ACT composite midpoint",
    category: "admissions",
    source_layer: "cds",
    unit: "score",
    value_type: "number",
    definition: "Midpoint ACT composite score from the CDS testing section.",
    source_fields: ["C.915"],
    path: "browser.act_composite_p50",
  },
  {
    key: "sat_submit_rate",
    label: "SAT submit rate",
    category: "admissions",
    source_layer: "cds",
    unit: "percent",
    value_type: "percent",
    definition: "Share of enrolled first-year students submitting SAT scores.",
    source_fields: ["C.901"],
    path: "browser.sat_submit_rate",
  },
  {
    key: "act_submit_rate",
    label: "ACT submit rate",
    category: "admissions",
    source_layer: "cds",
    unit: "percent",
    value_type: "percent",
    definition: "Share of enrolled first-year students submitting ACT scores.",
    source_fields: ["C.902"],
    path: "browser.act_submit_rate",
  },
  {
    key: "ed_offered",
    label: "Early Decision offered",
    category: "admissions",
    source_layer: "cds",
    unit: null,
    value_type: "boolean",
    definition: "Whether the CDS reports an Early Decision plan.",
    source_fields: ["C.2101"],
    path: "browser.ed_offered",
  },
  {
    key: "ed_applicants",
    label: "Early Decision applicants",
    category: "admissions",
    source_layer: "cds",
    unit: "applicants",
    value_type: "number",
    definition: "Number of Early Decision applicants reported in the CDS.",
    source_fields: ["C.2106", "C.2110"],
    path: "browser.ed_applicants",
  },
  {
    key: "ed_admitted",
    label: "Early Decision admitted",
    category: "admissions",
    source_layer: "cds",
    unit: "students",
    value_type: "number",
    definition: "Number of Early Decision admitted students reported in the CDS.",
    source_fields: ["C.2107", "C.2111"],
    path: "browser.ed_admitted",
  },
  {
    key: "ea_offered",
    label: "Early Action offered",
    category: "admissions",
    source_layer: "cds",
    unit: null,
    value_type: "boolean",
    definition: "Whether the CDS reports an Early Action plan.",
    source_fields: ["C.2201"],
    path: "browser.ea_offered",
  },
  {
    key: "wait_list_offered",
    label: "Wait-list offered",
    category: "admissions",
    source_layer: "cds",
    unit: "students",
    value_type: "number",
    definition: "Number of applicants offered a place on the wait list.",
    source_fields: ["C.202"],
    path: "browser.wait_list_offered",
  },
  {
    key: "avg_net_price",
    label: "Average net price",
    category: "cost",
    source_layer: "scorecard",
    unit: "USD",
    value_type: "money",
    definition: `Average annual net price from the federal College Scorecard. ${netPriceLong("unknown")}`,
    source_fields: ["avg_net_price"],
    path: "scorecard.avg_net_price",
    caveat: netPriceShort("unknown"),
  },
  {
    key: "net_price_0_30k",
    label: "Net price for $0-30k income",
    category: "cost",
    source_layer: "scorecard",
    unit: "USD",
    value_type: "money",
    definition: `Average net price at $0-30k family income from College Scorecard. ${netPriceLong("unknown")}`,
    source_fields: ["net_price_0_30k"],
    path: "scorecard.net_price_0_30k",
    caveat: netPriceShort("unknown"),
  },
  {
    key: "pell_grant_rate",
    label: "Pell Grant share",
    category: "aid",
    source_layer: "scorecard",
    unit: "percent",
    value_type: "percent",
    definition: "Share of undergraduates receiving Pell Grants from College Scorecard.",
    source_fields: ["pell_grant_rate"],
    path: "scorecard.pell_grant_rate",
  },
  {
    key: "federal_loan_rate",
    label: "Federal loan share",
    category: "aid",
    source_layer: "scorecard",
    unit: "percent",
    value_type: "percent",
    definition: "Share of undergraduates taking federal loans from College Scorecard.",
    source_fields: ["federal_loan_rate"],
    path: "scorecard.federal_loan_rate",
  },
  {
    key: "non_need_aid_share_first_year_ft",
    label: "First-year non-need aid share",
    category: "aid",
    source_layer: "cds",
    unit: "percent",
    value_type: "percent",
    definition: "Share of first-year full-time students receiving non-need institutional grant aid.",
    source_fields: ["H.2A"],
    path: "merit.non_need_aid_share_first_year_ft",
    caveat: H2A_CAVEAT,
  },
  {
    key: "avg_non_need_grant_first_year_ft",
    label: "Average first-year non-need grant",
    category: "aid",
    source_layer: "cds",
    unit: "USD",
    value_type: "money",
    definition: "Average institutional non-need scholarship/grant for first-year full-time recipients.",
    source_fields: ["H.2A"],
    path: "merit.avg_non_need_grant_first_year_ft",
  },
  {
    key: "retention_rate_ft",
    label: "First-year retention rate",
    category: "outcomes",
    source_layer: "scorecard",
    unit: "percent",
    value_type: "percent",
    definition: "Full-time student retention rate from College Scorecard.",
    source_fields: ["retention_rate_ft"],
    path: "scorecard.retention_rate_ft",
  },
  {
    key: "graduation_rate_6yr",
    label: "Six-year graduation rate",
    category: "outcomes",
    source_layer: "scorecard",
    unit: "percent",
    value_type: "percent",
    definition: "Six-year graduation rate from College Scorecard.",
    source_fields: ["graduation_rate_6yr"],
    path: "scorecard.graduation_rate_6yr",
  },
  {
    key: "earnings_10yr_median",
    label: "Median earnings after 10 years",
    category: "outcomes",
    source_layer: "scorecard",
    unit: "USD",
    value_type: "money",
    definition: "Median earnings ten years after entry from College Scorecard.",
    source_fields: ["earnings_10yr_median"],
    path: "scorecard.earnings_10yr_median",
  },
  {
    key: "median_debt_completers",
    label: "Median debt for completers",
    category: "outcomes",
    source_layer: "scorecard",
    unit: "USD",
    value_type: "money",
    definition: "Median federal debt for completers from College Scorecard.",
    source_fields: ["median_debt_completers"],
    path: "scorecard.median_debt_completers",
  },
  {
    key: "nonpayment_rate",
    label: "Nonpayment rate",
    category: "outcomes",
    source_layer: "fsa",
    unit: "percent",
    value_type: "percent",
    definition:
      "Share of Direct Loan borrowers who entered repayment January 2020–May 2025 and were 90+ days delinquent at the FSA institutional nonpayment pull. Not the official cohort default rate.",
    source_fields: ["nonpayment_rate"],
    path: "nonpayment.nonpayment_rate",
    caveat: "Not the official cohort default rate (CDR).",
  },
];

const SCORECARD_COHORT_CAVEAT =
  "College Scorecard figures cover students who received federal (Title IV) aid, not every student.";
const EARLY_SCOPE =
  "Covers only the schools in the early-round tracker; any other school is flagged not_tracked.";

function cdsField(
  key: string,
  label: string,
  unit: string | null,
  valueType: PublicFieldDefinition["value_type"],
  sourceFields: string[],
  definition: string,
): FactDefinitionInput {
  return {
    key,
    label,
    category: "admissions",
    source_layer: "cds",
    unit,
    value_type: valueType,
    definition,
    source_fields: sourceFields,
    path: `browser.${key}`,
  };
}

function scorecardField(
  key: string,
  label: string,
  category: PublicFactCategory,
  valueType: "percent" | "money",
  definition: string,
): FactDefinitionInput {
  return {
    key,
    label,
    category,
    source_layer: "scorecard",
    unit: valueType === "money" ? "USD" : "percent",
    value_type: valueType,
    definition: `${definition} from College Scorecard.${key.startsWith("net_price_") ? ` ${netPriceLong("unknown")}` : ""}`,
    source_fields: [key],
    path: `scorecard.${key}`,
    caveat: key.startsWith("net_price_") ? netPriceShort("unknown") : SCORECARD_COHORT_CAVEAT,
  };
}

function meritField(
  key: string,
  label: string,
  unit: string | null,
  valueType: PublicFieldDefinition["value_type"],
  sourceFields: string[],
  definition: string,
): FactDefinitionInput {
  return {
    key,
    label,
    category: "aid",
    source_layer: "cds",
    unit,
    value_type: valueType,
    definition,
    source_fields: sourceFields,
    path: `merit.${key}`,
  };
}

function ipedsCostField(key: string, label: string, variable: string, definition: string): FactDefinitionInput {
  return {
    key,
    label,
    category: "cost",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: `${definition} (NCES/IPEDS). Published sticker price, before any aid.`,
    source_fields: [variable],
    path: `federal.${key}`,
  };
}

const GROUP_LABELS: Record<Subgroup, string> = {
  black: "Black",
  hispanic: "Hispanic or Latino",
  pell: "Pell Grant",
  intl: "international (U.S. nonresident)",
  asian: "Asian",
};

const GRAD_WINDOW = "2016–18 entering classes";

function communityField(
  key: string,
  label: string,
  unit: string | null,
  valueType: PublicFieldDefinition["value_type"],
  definition: string,
  caveat: string | null = null,
): FactDefinitionInput {
  return {
    key,
    label,
    category: "community",
    source_layer: "ipeds",
    unit,
    value_type: valueType,
    definition,
    path: `community.${key}`,
    caveat,
  };
}

// PRD 046 Surface A + PRD 049 Phase 2: columns read from already-clean,
// populated sources only. No unaudited CDS B2/F/I-3/J, no raw endowment, and
// never a third-party ranking (usn_rank stays out of every output).
const SURFACE_A_FACT_FIELDS: FactDefinitionInput[] = [
  {
    key: "control",
    label: "Control",
    category: "identity",
    source_layer: "ipeds",
    unit: null,
    value_type: "string",
    definition: "Public or private nonprofit (IPEDS HD2024 CONTROL), from the Discovery dataset.",
    path: "discovery.control",
  },
  {
    key: "campus_setting",
    label: "Campus setting",
    category: "identity",
    source_layer: "ipeds",
    unit: null,
    value_type: "string",
    definition:
      "Census locale of the campus: city, suburb, small city or town, or rural (IPEDS HD2024 LOCALE). A Census category, not a description of campus life.",
    path: "discovery.campus_setting",
  },
  cdsField("sat_composite_p25", "SAT composite 25th percentile", "score", "number", ["C.905"],
    "25th percentile SAT composite of enrolled first-years who submitted scores (CDS C9)."),
  cdsField("sat_composite_p75", "SAT composite 75th percentile", "score", "number", ["C.907"],
    "75th percentile SAT composite of enrolled first-years who submitted scores (CDS C9)."),
  cdsField("act_composite_p25", "ACT composite 25th percentile", "score", "number", ["C.914"],
    "25th percentile ACT composite of enrolled first-years who submitted scores (CDS C9)."),
  cdsField("act_composite_p75", "ACT composite 75th percentile", "score", "number", ["C.916"],
    "75th percentile ACT composite of enrolled first-years who submitted scores (CDS C9)."),
  {
    key: "test_policy_signal",
    label: "Test submission pattern",
    category: "admissions",
    source_layer: "derived",
    unit: null,
    value_type: "string",
    definition:
      "high_submit (85%+ submitted a score), effective_optional, or mostly_non_submitters (10% or fewer), from the higher of the SAT and ACT submit rates.",
    source_fields: ["C.901", "C.902"],
    derivation_note: "Inferred from CDS C9 submit rates of enrolled first-years; not the school's stated policy.",
    path: "derived.test_policy_signal",
  },
  cdsField("wait_list_accepted", "Wait-list places accepted", "students", "number", ["C.203"],
    "Applicants who accepted a place on the wait list (CDS C2)."),
  cdsField("wait_list_admitted", "Admitted from the wait list", "students", "number", ["C.204"],
    "Wait-listed students who were admitted (CDS C2)."),
  {
    key: "wait_list_admit_rate",
    label: "Wait-list admit rate",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: "Students admitted from the wait list divided by those who accepted a wait-list place.",
    source_fields: ["C.203", "C.204"],
    derivation_note: "Derived from CDS C2; withheld when the wait-list counts do not add up.",
    path: "derived.wait_list_admit_rate",
  },
  cdsField("app_fee_amount", "Application fee", "USD", "money", ["C.1302"], "First-year application fee (CDS C13)."),
  cdsField("app_fee_waiver_offered", "Application fee waiver", null, "boolean", ["C.1305"],
    "Whether the school waives the application fee for applicants with financial need (CDS C13)."),
  cdsField("ed_has_second_deadline", "Second Early Decision deadline", null, "boolean", ["C.2104", "C.2105", "C.2106", "C.2107", "C.2108", "C.2109"],
    "Whether the CDS reports a second Early Decision (ED II) deadline."),
  cdsField("ea_restrictive", "Restrictive Early Action", null, "boolean", ["C.2206"],
    "Whether the school's Early Action plan restricts applying early elsewhere (CDS C22)."),
  {
    key: "early_plan_code",
    label: "Early plan",
    category: "admissions",
    source_layer: "early_rounds",
    unit: null,
    value_type: "string",
    definition: `The school's early plan: ED, ED_I_II, ED_EA, EA, REA or SCEA. ${EARLY_SCOPE}`,
    path: "early.early_plan_code",
  },
  {
    key: "early_index",
    label: "Early Index",
    category: "admissions",
    source_layer: "derived",
    unit: "ratio",
    value_type: "number",
    definition: `Early Decision admit rate divided by the non-ED admit rate, as on the public Early Index. ${EARLY_SCOPE}`,
    source_fields: ["C.116", "C.117", "C.2106", "C.2107", "C.2110", "C.2111"],
    derivation_note: "Same row, year checks and holdouts as the Early Index page.",
    path: "early.early_index",
  },
  {
    key: "ed_admit_rate",
    label: "Early Decision admit rate",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: `Early Decision admits divided by ED applicants (CDS C21). ${EARLY_SCOPE}`,
    source_fields: ["C.2106", "C.2107", "C.2110", "C.2111"],
    path: "early.ed_admit_rate",
  },
  {
    key: "non_ed_admit_rate",
    label: "Non-Early Decision admit rate",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: `Admits outside Early Decision divided by applicants outside Early Decision (CDS C1 minus C21). ${EARLY_SCOPE}`,
    source_fields: ["C.116", "C.117", "C.2106", "C.2107", "C.2110", "C.2111"],
    path: "early.non_ed_admit_rate",
  },
  {
    key: "ed_share_of_class",
    label: "Early Decision share of the class",
    category: "admissions",
    source_layer: "derived",
    unit: "percent",
    value_type: "percent",
    definition: `Share of enrolled first-years admitted through Early Decision: exact when C21 reports ED enrollees, otherwise estimated. ${EARLY_SCOPE}`,
    source_fields: ["C.120", "C.2107", "C.2111"],
    path: "early.ed_share_of_class",
    caveat: "An estimated share assumes 95% of ED admits enroll.",
  },
  {
    key: "latest_early_round_rate",
    label: "Latest early-round admit rate (Class of 2031)",
    category: "admissions",
    source_layer: "early_rounds",
    unit: "percent",
    value_type: "percent",
    definition: `Admit rate the school announced for its December 2026 early round, from its newsroom or admissions office. ${EARLY_SCOPE}`,
    path: "early.latest_early_round_rate",
  },
  {
    key: "latest_early_round_status",
    label: "Latest early-round status (Class of 2031)",
    category: "admissions",
    source_layer: "early_rounds",
    unit: null,
    value_type: "string",
    definition: `Whether the December 2026 early-round figures are released, partly released or still expected. ${EARLY_SCOPE}`,
    path: "early.latest_early_round_status",
  },
  scorecardField("net_price_30k_48k", "Net price for $30-48k income", "cost", "money", "Average net price at $30-48k family income"),
  scorecardField("net_price_48k_75k", "Net price for $48-75k income", "cost", "money", "Average net price at $48-75k family income"),
  scorecardField("net_price_75k_110k", "Net price for $75-110k income", "cost", "money", "Average net price at $75-110k family income"),
  scorecardField("net_price_110k_plus", "Net price for $110k+ income", "cost", "money", "Average net price at $110k or more family income"),
  ipedsCostField("tuition_in_state", "In-state tuition", "TUITION2", "Published in-state tuition"),
  ipedsCostField("tuition_out_of_state", "Out-of-state tuition", "TUITION3", "Published out-of-state tuition"),
  ipedsCostField("room_and_board_on_campus", "On-campus room and board", "RMBRDAMT", "Published on-campus room and board"),
  ipedsCostField("total_price_in_state_on_campus", "Total price, in-state on campus", "CINSON", "Published total cost of attendance for in-state students living on campus"),
  ipedsCostField("total_price_out_of_state_on_campus", "Total price, out-of-state on campus", "COTSON", "Published total cost of attendance for out-of-state students living on campus"),
  meritField("avg_need_grant_first_year_ft", "Average first-year need-based grant", "USD", "money", ["H.211"],
    "Average need-based scholarship or grant for first-year full-time students who received one (CDS H2)."),
  meritField("avg_aid_package_first_year_ft", "Average first-year aid package", "USD", "money", ["H.210"],
    "Average financial aid package for first-year full-time students with need who received aid (CDS H2)."),
  {
    ...meritField("non_need_aid_share_all_ft", "Non-need aid share, all full-time undergraduates", "percent", "percent", ["H.2A05", "H.214"],
      "Share of all full-time undergraduates receiving non-need institutional grant aid (CDS H2A)."),
    caveat: H2A_CAVEAT,
  },
  {
    // Same H2A table, same limit: an average over recipients the table may undercount.
    ...meritField("avg_non_need_grant_all_ft", "Average non-need grant, all full-time undergraduates", "USD", "money", ["H.2A06"],
      "Average institutional non-need grant for full-time undergraduate recipients (CDS H2A)."),
    caveat: H2A_CAVEAT,
  },
  meritField("institutional_need_aid_nonresident", "Need-based aid for international students", null, "boolean", ["H.601"],
    "Whether the school offers institutional need-based aid to nonresident (international) students (CDS H6)."),
  meritField("institutional_non_need_aid_nonresident", "Non-need aid for international students", null, "boolean", ["H.602"],
    "Whether the school offers institutional non-need aid to nonresident (international) students (CDS H6)."),
  {
    key: "inst_grant_per_ftft_student",
    label: "Institutional grant dollars per first-year student",
    category: "aid",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition:
      "Total institutional grant aid to full-time first-time undergraduates divided by the size of that cohort (IPEDS SFA2324 IGRNT_T / SCUGFFN). Averages over every first-year, aided or not.",
    path: "discovery.inst_grant_per_ftft_student",
  },
  scorecardField("grad_rate_pell", "Graduation rate, Pell Grant recipients", "outcomes", "percent", "Completion rate for Pell Grant recipients within 150% of normal time"),
  scorecardField("median_debt_pell", "Median debt, Pell Grant recipients", "outcomes", "money", "Median federal loan debt for Pell Grant recipients"),
  scorecardField("earnings_6yr_median", "Median earnings after 6 years", "outcomes", "money", "Median earnings six years after entry"),
  scorecardField("earnings_8yr_median", "Median earnings after 8 years", "outcomes", "money", "Median earnings eight years after entry"),
  scorecardField("earnings_10yr_p25", "Earnings after 10 years, 25th percentile", "outcomes", "money", "25th percentile of earnings ten years after entry"),
  scorecardField("earnings_10yr_p75", "Earnings after 10 years, 75th percentile", "outcomes", "money", "75th percentile of earnings ten years after entry"),
  scorecardField("first_generation_share", "First-generation share", "outcomes", "percent", "Share of students whose parents did not complete college"),
  {
    key: "student_faculty_ratio",
    label: "Student-faculty ratio",
    category: "academics",
    source_layer: "ipeds",
    unit: "students per faculty",
    value_type: "number",
    definition:
      "Students per instructional faculty member (IPEDS EF2024D STUFACR). Falls back to the Discovery dataset build of the same table, labeled as such.",
    source_fields: ["STUFACR"],
    path: "federal.student_faculty_ratio",
  },
  {
    key: "bachelors_by_major",
    label: "Bachelor's degrees by major",
    category: "academics",
    source_layer: "ipeds",
    unit: null,
    value_type: "string",
    definition:
      "Bachelor's degrees awarded July 2023–June 2024 (first and second majors) in each of the audited Discovery major concepts (IPEDS C2024_A).",
    path: "discovery.bachelors_by_major",
    caveat: "Degrees awarded, not admission to the major: confirm first-year direct entry with the school.",
  },
  ...SUBGROUPS.map((group) =>
    communityField(
      `grad_rate_6yr_${group}`,
      `Six-year graduation rate, ${GROUP_LABELS[group]} students`,
      "percent",
      "percent",
      `Six-year bachelor's graduation rate of ${GROUP_LABELS[group]} students, pooled over the ${GRAD_WINDOW} (IPEDS GR${group === "pell" ? " Pell" : ""}). Groups under 30 students are suppressed; 30–89 is a small group.`,
    ),
  ),
  ...SUBGROUPS.map((group) =>
    communityField(
      `grad_gap_${group}`,
      `Graduation gap, ${GROUP_LABELS[group]} students vs everyone else`,
      "points",
      "number",
      `The group's pooled six-year rate minus everyone else in the same entering bachelor's cohort, in percentage points (${GRAD_WINDOW}).`,
      "Context only, never a score. Shown when both groups number 90 or more; not shown at HBCUs and PBIs (the comparison group is structurally small) or where the group is 75% or more of the cohort.",
    ),
  ),
  ...([...SUBGROUPS, "two_or_more"] as const).map((group) =>
    communityField(
      `ug_share_${group}`,
      group === "two_or_more" ? "Undergraduate share, two or more races" : `Undergraduate share, ${GROUP_LABELS[group]} students`,
      "percent",
      "percent",
      group === "pell"
        ? "Share of undergraduates awarded a Pell Grant (IPEDS SFA2324 UPGRNTP), with the headcount."
        : "Share of fall 2024 undergraduates (IPEDS EF2024A), with the headcount.",
    ),
  ),
  communityField(
    "mission_badges",
    "Mission",
    null,
    "string",
    "Federal mission designations: hbcu, hsi (Hispanic-Serving), pbi (Predominantly Black), womens (women's college), or none.",
  ),
  ...(["black", "hispanic", "asian", "intl"] as const).map((group) =>
    communityField(
      `faculty_share_${group}`,
      `Instructional faculty share, ${GROUP_LABELS[group]}`,
      "percent",
      "percent",
      `Share of instructional staff who are ${GROUP_LABELS[group]} (IPEDS S2024_IS).`,
      "Can include medical-school faculty; the cell note gives their share.",
    ),
  ),
  communityField(
    "residential_capacity_share",
    "Federal housing capacity relative to undergraduates",
    "percent",
    "percent",
    "Dormitory capacity divided by undergraduate headcount, capped at 100% (IPEDS COST1_2024 ROOMCAP / EF2024A). A capacity ratio, not the share who live on campus.",
  ),
];

export const FRIENDLY_FACT_FIELDS: FactDefinitionInput[] = [...BASE_FACT_FIELDS, ...SURFACE_A_FACT_FIELDS];

/**
 * The fields served before PRD 046. /api/schools/{id}/facts with no fields or
 * categories still returns exactly these (plus its IPEDS facts); the new
 * fields are opt-in there, so a default facts call does not grow.
 */
export const LEGACY_FACT_KEYS: ReadonlySet<string> = new Set(BASE_FACT_FIELDS.map((field) => field.key));

const FIELD_BY_KEY = new Map(FRIENDLY_FACT_FIELDS.map((field) => [field.key, field]));
const FIELD_BY_KEY_SET: ReadonlySet<string> = new Set(FIELD_BY_KEY.keys());

// Documentation-only definitions for the federal endowment facts (PRD 027).
// These facts are assembled from school_facts_unified, not from a `path`
// lookup, so they are listed in the field dictionary for discoverability but
// are not addressable via the `fields=` selector — request them with
// `categories=finance`. Available for fiscal years 2020 onward (FASB F2
// filers; the change components do not exist in federal data before FY2020).
export const FEDERAL_ENDOWMENT_FIELD_DOCS: PublicFieldDefinition[] = [
  {
    key: "ipeds.endowment_value_begin",
    label: "Endowment net assets, beginning of fiscal year",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "Value of endowment net assets at the beginning of the fiscal year (IPEDS Finance Part H, F2H01).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
  },
  {
    key: "ipeds.endowment_value_end",
    label: "Endowment net assets, end of fiscal year",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "Value of endowment net assets at the end of the fiscal year (IPEDS Finance Part H, F2H02).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
  },
  {
    key: "ipeds.endowment_new_gifts",
    label: "Endowment new gifts and additions",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "New gifts and additions to endowment net assets during the fiscal year (IPEDS Finance Part H, F2H03A).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
  },
  {
    key: "ipeds.endowment_investment_return",
    label: "Endowment net investment return",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "Net investment return on endowment net assets during the fiscal year (IPEDS Finance Part H, F2H03B).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
  },
  {
    key: "ipeds.endowment_spending_distribution",
    label: "Endowment spending distribution for current use",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "Spending distributed from the endowment for current use during the fiscal year (IPEDS Finance Part H, F2H03C).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
    caveat:
      "Reported as a negative value when funds leave the endowment under the modern convention; fiscal years 2020 and 2021 mix sign conventions.",
  },
  {
    key: "ipeds.endowment_other_change",
    label: "Other changes in endowment net assets",
    category: "finance",
    source_layer: "ipeds",
    unit: "USD",
    value_type: "money",
    definition: "Residual change in endowment net assets not attributed to gifts, investment return, or spending (IPEDS Finance Part H, F2H03D).",
    derivation_note: "Served per fiscal year via categories=finance; not selectable via fields=.",
    caveat:
      "Residual line that absorbs transfers, reclassifications, and reporting noise; it is not a measure of borrowing.",
  },
];

export function publicFieldDefinitions(): PublicFieldDefinition[] {
  return [
    ...FRIENDLY_FACT_FIELDS.map(({ path: _path, ...field }) => field),
    ...FEDERAL_ENDOWMENT_FIELD_DOCS,
  ];
}

// Keys addressable via the `fields=` selector on /api/schools/{id}/facts and
// /api/compare. Documentation-only federal entries are excluded on purpose.
export function selectableFactKeys(): string[] {
  return FRIENDLY_FACT_FIELDS.map((field) => field.key);
}

export function fieldsForCategories(categories: PublicFactCategory[]): string[] {
  const wanted = new Set(categories);
  return FRIENDLY_FACT_FIELDS.filter((field) => wanted.has(field.category)).map((field) => field.key);
}

function storageUrl(storagePath: string | null | undefined): string | null {
  if (!storagePath) return null;
  return `${STORAGE_BASE_URL}/${storagePath}`;
}

/**
 * The school's latest valid report (latest-report.ts). With none, a document
 * to point at anyway: the newest dated whole-institution one, then any. An
 * "unknown" or malformed year never wins over a dated filing (#651).
 */
export function latestPrimaryDoc(docs: ManifestRow[]): ManifestRow | null {
  // A hidden document is never cited, even as a last resort.
  const listed = excludeHiddenQualityDocuments(docs);
  const primary = listed.filter((doc) => doc.sub_institutional == null);
  // Facts are about the whole institution, so its filings come first.
  const valid = latestValidReport(primary) ?? latestValidReport(listed);
  if (valid) return valid;
  const dated = primary
    .filter((doc) => isCanonicalCdsYear(doc.canonical_year))
    .sort((a, b) => compareCdsYearDesc(a.canonical_year, b.canonical_year));
  return dated[0] ?? primary[0] ?? listed[0] ?? null;
}

/**
 * The manifest row a fact was read from. browser.* facts come from the
 * projected row, so they cite its document (then its year); merit.* facts cite
 * the merit profile's year. Anything else cites the newest dated filing.
 */
function docForDefinition(
  definition: FactDefinitionInput,
  context: PublicSchoolContext,
): ManifestRow | null {
  const scope = definition.path?.split(".")[0];
  const primary = context.docs.filter((doc) => doc.sub_institutional == null);
  if (scope === "browser" && context.browserRow) {
    const documentId = context.browserRow.document_id;
    const year = context.browserRow.canonical_year;
    const byId = documentId ? context.docs.find((doc) => doc.document_id === documentId) : undefined;
    const byYear = isCanonicalCdsYear(year) ? primary.find((doc) => doc.canonical_year === year) : undefined;
    return byId ?? byYear ?? latestPrimaryDoc(context.docs);
  }
  if (scope === "merit" && context.meritRow) {
    const year = context.meritRow.canonical_year;
    const byYear = isCanonicalCdsYear(year) ? primary.find((doc) => doc.canonical_year === year) : undefined;
    return byYear ?? latestPrimaryDoc(context.docs);
  }
  return latestPrimaryDoc(context.docs);
}

function sourceForDefinition(
  definition: FactDefinitionInput,
  context: PublicSchoolContext,
): PublicFact["source"] {
  if (definition.source_layer === "directory") {
    return {
      layer: "directory",
      name: `${SITE_NAME} institution directory`,
      url: `${SITE_URL}/schools/${context.schoolId}`,
    };
  }
  if (definition.source_layer === "scorecard") {
    return {
      layer: "scorecard",
      name: "College Scorecard",
      url: "https://collegescorecard.ed.gov/",
      data_year: scorecardYear(context.scorecard),
      ...(retainedReleaseId(context.scorecard)
        ? { release_id: retainedReleaseId(context.scorecard), is_current_release: false }
        : {}),
    };
  }
  if (definition.source_layer === "fsa") {
    return {
      layer: "fsa",
      name: "Federal Student Aid institutional nonpayment",
      url: context.nonpayment?.source_url ?? "https://studentaid.gov/data-center/student/portfolio",
      data_year: context.nonpayment?.as_of_date
        ? Number(context.nonpayment.as_of_date.slice(0, 4))
        : null,
    };
  }
  const doc = docForDefinition(definition, context);
  if (definition.source_layer === "cds" || definition.source_layer === "derived") {
    return {
      layer: definition.source_layer,
      name: definition.source_layer === "derived" ? "Derived from Common Data Set" : "Common Data Set",
      url: doc?.source_url ?? null,
      archive_url: doc?.canonical_year ? `${SITE_URL}/schools/${context.schoolId}/${doc.canonical_year}` : null,
      canonical_year: doc?.canonical_year ?? null,
      field_ids: definition.source_fields,
      derivation: definition.derivation_note ?? null,
    };
  }
  return null;
}

const MERIT_PROFILE_NOTE =
  "This school's CDS Section H aid table is only partly reported; check the source file before relying on it.";

const ZERO_SHARE_NOTE =
  "The school reports that 0% of incoming students submitted this test, so no score range is given.";

/** An SAT or ACT score from a filing whose share for that test is 0. */
function zeroShareScore(definition: FactDefinitionInput, context: PublicSchoolContext): boolean {
  const test = definition.path?.match(/^browser\.(sat|act)_composite_p\d+$/)?.[1];
  const share = test ? context.browserRow?.[`${test}_submit_rate`] : null;
  return share != null && share !== "" && Number(share) === 0;
}

/** Why a projected CDS count is withheld, or null when it passes every gate. */
function gatedNote(definition: FactDefinitionInput, context: PublicSchoolContext): string | null {
  const [scope, key] = definition.path?.split(".") ?? [];
  if (scope !== "browser") return null;
  if (isAdmissionsCountKey(key) && hasIncoherentAdmissionsCounts(context.browserRow)) {
    return "The projected CDS admissions counts are internally inconsistent, so this field is withheld from the friendly API.";
  }
  if (isEdCountKey(key) && browserEdCountsInconsistent(context.browserRow)) {
    return "The CDS Early Decision counts do not add up against the admissions totals, so this field is withheld.";
  }
  if (isWaitListCountKey(key) && browserWaitListAnomalous(context.browserRow)) {
    return "The CDS wait-list counts do not add up, so this field is withheld.";
  }
  return null;
}

function qualityForDefinition(
  definition: FactDefinitionInput,
  value: unknown,
  context: PublicSchoolContext,
): PublicFact["quality"] {
  const gated = gatedNote(definition, context);
  if (gated) return { flag: "low_confidence_extract", note: gated };
  if (zeroShareScore(definition, context)) return { flag: "suppressed", note: ZERO_SHARE_NOTE };
  if (value == null) {
    const note =
      definition.source_layer === "cds" || definition.source_layer === "derived"
        ? GENERIC_NOTES.cdsNotAvailable
        : GENERIC_NOTES.notAvailable;
    return { flag: "not_available", note };
  }
  if (definition.source_layer === "derived") {
    return { flag: "derived", note: definition.derivation_note ?? null };
  }
  if (definition.source_layer === "cds") {
    const doc = docForDefinition(definition, context);
    const limitedMerit =
      definition.path?.startsWith("merit.") &&
      (context.meritRow?.merit_profile_quality === "limited" || context.meritRow?.merit_profile_quality === "missing");
    return {
      flag: doc?.data_quality_flag && doc.data_quality_flag !== "ok" ? "low_confidence_extract" : "reported",
      note: [cellCaveat(definition), limitedMerit ? MERIT_PROFILE_NOTE : null].filter(Boolean).join(" ") || null,
    };
  }
  // PRD 050: a retained value says so first, so a length cap cuts the caveat, not this.
  const retained = definition.source_layer === "scorecard" ? retainedNote(context.scorecard) : null;
  return { flag: "reported", note: [retained, cellCaveat(definition)].filter(Boolean).join(" ") || null };
}

/**
 * The field caveat inside a cell's note: only for the pre-PRD 046 fields,
 * whose v1 notes carried it (frozen v1 output). Newer fields keep their caveat
 * once on the column (compare) or the fact's `caveat` (facts endpoint), and
 * their notes hold only what is specific to that school.
 */
function cellCaveat(definition: FactDefinitionInput): string | null {
  return LEGACY_FACT_KEYS.has(definition.key) ? (definition.caveat ?? null) : null;
}

/** The caveat a reader must see once per field when the cell note does not carry it. */
export function fieldCaveat(definition: FactDefinitionInput): string | null {
  return LEGACY_FACT_KEYS.has(definition.key) ? null : (definition.caveat ?? null);
}

const MAX_VALUE_TEXT_LENGTH = 600;

/**
 * Every string a fact carries out of the API, cleaned once here: values and
 * displays (capped at 600: the longest built list, majors, runs about 520),
 * notes (240), source names and labels, and links (http(s) only, never cut).
 */
function sanitizeFact(fact: PublicFact): PublicFact {
  const text = (value: string) => sanitizeExternalText(value, MAX_VALUE_TEXT_LENGTH);
  let source = fact.source;
  if (source) {
    const clean: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
      if (key === "url") clean[key] = citableUrl(value as string | null);
      else if (key === "archive_url") clean[key] = sanitizeUrl(value as string | null);
      else if (typeof value === "string" && key !== "layer") clean[key] = sanitizeOptionalText(value);
      else if (Array.isArray(value)) clean[key] = value.map((item) => (typeof item === "string" ? sanitizeExternalText(item) : item));
      else clean[key] = value;
    }
    source = clean as PublicFactSource;
  }
  return {
    ...fact,
    label: sanitizeExternalText(fact.label),
    value: typeof fact.value === "string" ? text(fact.value) : fact.value,
    display_value: text(fact.display_value),
    source,
    quality: { flag: fact.quality.flag, note: sanitizeOptionalText(fact.quality.note) },
  };
}

function getByPath(context: PublicSchoolContext, definition: FactDefinitionInput): unknown {
  if (!definition.path || gatedNote(definition, context) || zeroShareScore(definition, context)) return null;
  const [scope, key] = definition.path.split(".");
  if (scope === "coverage") return context.coverage?.[key as keyof InstitutionCoverage] ?? null;
  if (scope === "browser") return context.browserRow?.[key] ?? null;
  if (scope === "scorecard") return context.scorecard?.[key as keyof ScorecardSummary] ?? null;
  if (scope === "nonpayment") return context.nonpayment?.[key as keyof FsaNonpaymentCurrent] ?? null;
  if (scope === "merit") return context.meritRow?.[key] ?? null;
  return null;
}

function isAdmissionsCountKey(key: string | undefined): boolean {
  return key === "applied" || key === "admitted" || key === "enrolled_first_year";
}

function isEdCountKey(key: string | undefined): boolean {
  return key === "ed_applicants" || key === "ed_admitted";
}

function isWaitListCountKey(key: string | undefined): boolean {
  return key === "wait_list_offered" || key === "wait_list_accepted" || key === "wait_list_admitted";
}

function hasIncoherentAdmissionsCounts(row: PublicSchoolContext["browserRow"]): boolean {
  if (!row) return false;
  const applied = normalizeNumber(row.applied);
  const admitted = normalizeNumber(row.admitted);
  const enrolled = normalizeNumber(row.enrolled_first_year);
  return (
    (applied != null && admitted != null && admitted > applied) ||
    (admitted != null && enrolled != null && enrolled > admitted)
  );
}

function scorecardYear(scorecard: PublicSchoolContext["scorecard"]): number | null {
  const raw = scorecard?.scorecard_data_year;
  if (!raw) return null;
  const parsed = Number(String(raw).slice(0, 4));
  return Number.isFinite(parsed) ? parsed : null;
}
// PRD 041: trends and insight blocks. Each read stands alone and returns null
// on any error, so the API and MCP keep working before the
// school_trend_years / school_insights migrations are applied (PGRST205,
// 42P01, 404) and when either read times out.
async function fetchTrendRows(schoolId: string): Promise<SchoolTrendYearRow[] | null> {
  try {
    const { data, error } = await (supabase as unknown as UntypedSupabase)
      .from("school_trend_years")
      .select(SCHOOL_TREND_YEARS_SELECT)
      .eq("school_id", schoolId)
      .eq("gate_status", "passed")
      .order("year_start", { ascending: true })
      .limit(1000);
    if (error) {
      if (!isMissingRelationError(error)) console.warn(`fetchTrendsBlock: ${error.message}`);
      return null;
    }
    // #712: values from a file the document no longer holds are left out.
    const rows = (data ?? []) as SchoolTrendYearRow[];
    return await withoutMismatched(supabase as unknown as UntypedSupabase, rows, "source_document_id");
  } catch (error) {
    console.warn(`fetchTrendsBlock: ${(error as Error).message}`);
    return null;
  }
}

// PRD 050: the retained-school guard at read time, as on the school page. It
// reads the stamp itself, because a fields request may not have loaded the
// Scorecard row. If that read fails, Scorecard points are left out.
async function buildTrendsBlock(
  rows: SchoolTrendYearRow[] | null,
  ipedsId: string | null,
): Promise<{ trends: PublicTrendsBlock | null; warning: string | null }> {
  if (!rows) return { trends: null, warning: null };
  let shown = rows;
  let warning: string | null = null;
  if (rows.some((row) => row.source === "scorecard")) {
    try {
      shown = withoutRetainedScorecardTrends(rows, await fetchScorecardByIpedsId(ipedsId));
    } catch (error) {
      console.warn(`buildTrendsBlock: ${String(error)}`);
      shown = rows.filter((row) => row.source !== "scorecard");
      warning = BATCH_WARNINGS.scorecard;
    }
  }
  return { trends: publicTrendsBlock(shown), warning };
}

async function fetchInsightBlock(schoolId: string): Promise<PublicInsightBlock | null> {
  try {
    const { data, error } = await (supabase as unknown as UntypedSupabase)
      .from("school_insights")
      .select(PUBLIC_INSIGHT_SELECT)
      .eq("school_id", schoolId)
      // RLS already limits the anon key to published rows; ask for them explicitly too.
      .eq("public_visible", true)
      .limit(1)
      .maybeSingle();
    if (error) {
      if (!isMissingRelationError(error)) console.warn(`fetchInsightBlock: ${error.message}`);
      return null;
    }
    return publicInsightBlock(data as PublicInsightRow | null);
  } catch (error) {
    console.warn(`fetchInsightBlock: ${(error as Error).message}`);
    return null;
  }
}

type SchoolBase = {
  docs: ManifestRow[];
  coverage: InstitutionCoverage | null;
  federalFacts: SchoolFactUnifiedRow[];
  nonpayment: FsaNonpaymentCurrent | null;
};

/** The four per-school reads, each in the Data Cache under its own `school:<id>` tag. */
async function fetchSchoolBase(schoolId: string): Promise<SchoolBase> {
  const [docs, coverage, federalFacts, nonpayment] = await Promise.all([
    fetchSchoolDocuments(schoolId),
    fetchInstitutionCoverage(schoolId),
    fetchSchoolFederalFacts(schoolId),
    fetchFsaNonpaymentBySchoolId(schoolId),
  ]);
  return { docs, coverage, federalFacts, nonpayment };
}

/** Coverage first, then a filing, then the IPEDS row: IPEDS-only schools keep their id. */
function baseIpedsId(base: SchoolBase): string | null {
  return (
    base.coverage?.ipeds_id ??
    base.docs.find((doc) => doc.ipeds_id)?.ipeds_id ??
    base.federalFacts[0]?.ipeds_id ??
    null
  );
}

const EARLY_INDEX_PATHS = new Set([
  "early.early_index",
  "early.ed_admit_rate",
  "early.non_ed_admit_rate",
  "early.ed_share_of_class",
]);

type FieldNeeds = { browser: boolean; merit: boolean; scorecard: boolean; earlyIndex: boolean; discovery: boolean };

/** Which reads the requested fields need; anything else is skipped. */
function fieldNeeds(definitions: FactDefinitionInput[]): FieldNeeds {
  const scopes = new Set(definitions.map((definition) => definition.path?.split(".")[0]));
  return {
    browser: scopes.has("browser") || scopes.has("derived"),
    merit: scopes.has("merit"),
    scorecard: scopes.has("scorecard"),
    earlyIndex: definitions.some((definition) => EARLY_INDEX_PATHS.has(definition.path ?? "")),
    discovery:
      scopes.has("community") ||
      scopes.has("discovery") ||
      definitions.some((definition) => definition.path === "federal.student_faculty_ratio"),
  };
}

/**
 * Contexts for a set of schools. Per-school reads stay cached per school; the
 * projected CDS row and the merit profile are one uncached .in() query each,
 * and the Scorecard rows one batched query, each only when a field needs it.
 * A school whose lookups throw is left out (reported as unknown), never
 * failing the batch (#651).
 */
/**
 * Generic on purpose: the raw database error goes to the server log only.
 * A failed read must not pass for "this school published nothing".
 */
export const BATCH_WARNINGS = {
  browser:
    "The Common Data Set read failed or timed out, so CDS-backed fields here may be missing rather than unpublished. Retry shortly.",
  merit:
    "The CDS financial-aid (Section H) read failed or timed out, so aid fields here may be missing rather than unpublished. Retry shortly.",
  scorecard:
    "The College Scorecard read failed or timed out, so Scorecard fields here may be missing rather than unpublished. Retry shortly.",
} as const;

type LoadedContexts = { contexts: Map<string, PublicSchoolContext>; warnings: string[] };

async function loadSchoolContexts(schoolIds: string[], definitions: FactDefinitionInput[]): Promise<LoadedContexts> {
  const needs = fieldNeeds(definitions);
  const bases = await Promise.all(
    schoolIds.map((id) =>
      fetchSchoolBase(id).catch((error) => {
        console.warn(`loadSchoolContexts fetchSchoolBase: ${String(error)}`);
        return null;
      }),
    ),
  );
  const loaded = schoolIds.flatMap((id, i) => (bases[i] ? [{ id, base: bases[i]!, ipedsId: baseIpedsId(bases[i]!) }] : []));
  const loadedIds = loaded.map((school) => school.id);
  const skipped = { rows: new Map<string, Record<string, any>>(), failed: false };
  let scorecardFailed = false;
  const [scorecards, browser, merit, earlyIndex] = await Promise.all([
    needs.scorecard
      ? fetchScorecardByIpedsIds(loaded.map((school) => school.ipedsId)).catch((error) => {
          console.warn(`loadSchoolContexts fetchScorecardByIpedsIds: ${String(error)}`);
          scorecardFailed = true;
          return new Map<string, ScorecardSummary>();
        })
      : new Map<string, ScorecardSummary>(),
    needs.browser ? fetchBrowserFactsRows(loadedIds) : skipped,
    needs.merit ? fetchMeritFactsRows(loadedIds) : skipped,
    needs.earlyIndex ? loadEarlyIndex() : null,
  ]);
  const browserRows = browser.rows;
  const meritRows = merit.rows;
  const warnings = [
    browser.failed ? BATCH_WARNINGS.browser : null,
    merit.failed ? BATCH_WARNINGS.merit : null,
    scorecardFailed ? BATCH_WARNINGS.scorecard : null,
  ].filter((warning): warning is (typeof BATCH_WARNINGS)[keyof typeof BATCH_WARNINGS] => warning != null);

  const out = new Map<string, PublicSchoolContext>();
  for (const { id, base, ipedsId } of loaded) {
    const browserRow = browserRows.get(id) ?? null;
    const { docs, coverage, federalFacts, nonpayment } = base;
    if (docs.length === 0 && !coverage && !browserRow && federalFacts.length === 0 && !nonpayment) continue;
    const rawName =
      coverage?.school_name ?? docs[0]?.school_name ?? browserRow?.school_name ?? federalFacts[0]?.school_name ?? id;
    out.set(id, {
      schoolId: id,
      schoolName: sanitizeExternalText(rawName) || id,
      ipedsId,
      docs,
      coverage,
      browserRow,
      meritRow: meritRows.get(id) ?? null,
      scorecard: ipedsId ? (scorecards.get(ipedsId) ?? null) : null,
      nonpayment,
      federalFacts,
      earlyIndex,
      discovery: needs.discovery ? discoverySchoolFor({ ipedsId, schoolId: id }) : null,
    });
  }
  return { contexts: out, warnings };
}

function makeFact(definition: FactDefinitionInput, context: PublicSchoolContext): PublicFact {
  const fact = buildFact(definition, context);
  if (fact.value != null && ["admitted", "acceptance_rate", "yield_rate", "ed_admitted",
    "ed_admit_rate", "non_ed_admit_rate", "ed_share_of_class"].includes(fact.key)) {
    // Scope follows the projection, never a fallback citation.
    const year = definition.path?.startsWith("browser.") ? context.browserRow?.canonical_year : fact.source?.canonical_year;
    const scope = admissionsScope(context.schoolId, typeof year === "string" ? year : null);
    if (scope) {
      fact.quality.note = [fact.quality.note, scope].filter(Boolean).join(" ");
    }
  }
  return sanitizeFact(fact);
}

function buildFact(definition: FactDefinitionInput, context: PublicSchoolContext): PublicFact {
  const base = {
    key: definition.key,
    label: definition.label,
    unit: definition.unit,
    category: definition.category,
  };
  const scope = definition.path?.split(".")[0] ?? "";
  if (EXTENDED_SCOPES.has(scope)) {
    const resolved = resolveExtendedFact(definition, context);
    const value = resolved.value;
    return {
      ...base,
      value,
      display_value: value == null ? formatValue(null, definition.value_type) : (resolved.display ?? formatValue(value, definition.value_type)),
      source: resolved.source,
      quality: { flag: resolved.flag, note: resolved.note ?? fallbackNote(resolved.flag, definition) },
    };
  }
  const value = normalizeValue(getByPath(context, definition), definition.value_type);
  return {
    key: base.key,
    label: base.label,
    value,
    display_value: formatValue(value, definition.value_type),
    unit: base.unit,
    category: base.category,
    source: value == null ? null : sourceForDefinition(definition, context),
    quality: qualityForDefinition(definition, value, context),
  };
}

function fallbackNote(flag: PublicFact["quality"]["flag"], definition: FactDefinitionInput): string | null {
  if (flag === "not_tracked") return GENERIC_NOTES.notTracked;
  if (flag === "not_available") {
    return definition.source_layer === "cds" || definition.source_layer === "derived"
      ? GENERIC_NOTES.cdsNotAvailable
      : GENERIC_NOTES.notAvailable;
  }
  return cellCaveat(definition);
}

function makeFederalFact(row: SchoolFactUnifiedRow): PublicFact {
  const value = row.value_numeric ?? row.value_label ?? row.value_text ?? null;
  return sanitizeFact({
    key: `ipeds.${row.field_key}`,
    label: row.field_label,
    value,
    display_value: row.display_value ?? formatValue(value, row.unit === "percent" ? "percent" : "string"),
    unit: row.unit,
    category: federalCategory(row),
    source: federalFactSource(row),
    quality: federalFactQuality(row),
  });
}
export async function searchSchools(query: string, limit = 10) {
  const trimmed = query.trim();
  if (!trimmed) return { query, results: [] };
  const safeLimit = Math.min(Math.max(limit, 1), 25);
  const normalized = trimmed.toLowerCase();
  const exactCoverage = await fetchInstitutionCoverage(normalized);
  const { data, error } = await (supabase as unknown as UntypedSupabase).rpc("search_institutions", {
    p_query: trimmed,
    p_limit: safeLimit,
  });
  if (error) throw new Error(`search_institutions failed: ${error.message}`);
  const rows = (data ?? []) as Array<{
    school_id: string;
    school_name: string;
    city: string | null;
    state: string | null;
    coverage_status: string;
    latest_available_cds_year: string | null;
    brand_colors?: string[] | null;
  }>;

  const baselines = await fetchSchoolFederalBaselineIndex([
    ...rows.map((row) => row.school_id),
    ...(exactCoverage ? [exactCoverage.school_id] : []),
  ]);
  const rpcResults = rows.map((row) => {
    const facts = baselines.get(row.school_id);
    return {
      school_id: row.school_id,
      school_name: sanitizeExternalText(row.school_name),
      aliases: [],
      city: sanitizeOptionalText(row.city),
      state: row.state,
      ipeds_id: facts?.ipeds_id ?? null,
      coverage_status: row.coverage_status,
      has_cds: row.latest_available_cds_year != null,
      has_federal_baseline: facts != null,
      school_url: `${SITE_URL}/schools/${row.school_id}`,
      ...glyphSearchFields(row.brand_colors),
    };
  });
  const exactResult =
    exactCoverage && !rpcResults.some((row) => row.school_id === exactCoverage.school_id)
      ? [
          {
            school_id: exactCoverage.school_id,
            school_name: sanitizeExternalText(exactCoverage.school_name),
            aliases: [],
            city: sanitizeOptionalText(exactCoverage.city),
            state: exactCoverage.state,
            ipeds_id: exactCoverage.ipeds_id,
            coverage_status: exactCoverage.coverage_status,
            has_cds: exactCoverage.latest_available_cds_year != null,
            has_federal_baseline: baselines.has(exactCoverage.school_id),
            school_url: `${SITE_URL}/schools/${exactCoverage.school_id}`,
            ...glyphSearchFields(await fetchSchoolBrandColors(exactCoverage.school_id)),
          },
        ]
      : [];
  const results = [...exactResult, ...rpcResults].slice(0, safeLimit);

  return { query: trimmed, results };
}

export async function findSchoolsByIpedsId(ipedsId: string) {
  const rows = await fetchInstitutionCoverageByIpedsId(ipedsId);
  const baselines = await fetchSchoolFederalBaselineIndex(rows.map((row) => row.school_id));
  const results = await Promise.all(
    rows.map(async (row) => ({
      school_id: row.school_id,
      school_name: sanitizeExternalText(row.school_name),
      aliases: [],
      city: sanitizeOptionalText(row.city),
      state: row.state,
      ipeds_id: row.ipeds_id,
      coverage_status: row.coverage_status,
      has_cds: row.latest_available_cds_year != null,
      has_federal_baseline: baselines.has(row.school_id),
      school_url: `${SITE_URL}/schools/${row.school_id}`,
      ...glyphSearchFields(await fetchSchoolBrandColors(row.school_id)),
    })),
  );
  return { ipeds_id: ipedsId, results };
}

export async function getSchoolFacts(
  schoolId: string,
  options: { categories?: PublicFactCategory[]; fields?: string[]; includeSummaries?: boolean } = {},
) {
  const includeSummaries = options.includeSummaries ?? true;
  const categories = options.categories?.length ? new Set(options.categories) : null;
  const fields = options.fields?.length ? new Set(options.fields) : null;
  const keep = (key: string, category: PublicFactCategory) =>
    (!fields || fields.has(key)) && (!categories || categories.has(category));
  // With neither filter, the pre-PRD 046 field set: a default call does not grow.
  const definitions = FRIENDLY_FACT_FIELDS.filter((definition) =>
    fields || categories ? keep(definition.key, definition.category) : LEGACY_FACT_KEYS.has(definition.key),
  );
  const [{ contexts, warnings }, trendRows, insight] = await Promise.all([
    loadSchoolContexts([schoolId], definitions),
    includeSummaries ? fetchTrendRows(schoolId) : Promise.resolve(null),
    includeSummaries ? fetchInsightBlock(schoolId) : Promise.resolve(null),
  ]);
  const context = contexts.get(schoolId);
  if (!context) return null;
  const { trends, warning } = await buildTrendsBlock(trendRows, context.ipedsId);
  if (warning && !warnings.includes(warning)) warnings.push(warning);

  const facts: Array<PublicFact & { caveat?: string }> = [
    ...definitions.map((definition) => {
      const fact = makeFact(definition, context);
      const caveat = fieldCaveat(definition);
      // Newer fields keep their caveat beside the note, not inside it.
      return caveat ? { ...fact, caveat } : fact;
    }),
    ...context.federalFacts.map(makeFederalFact).filter((fact) => keep(fact.key, fact.category)),
  ];

  const history = includeSummaries && !fields && !categories
    ? cdsHistory(context.schoolId, context.docs) : [];
  return {
    school_id: context.schoolId,
    school_name: context.schoolName,
    generated_at: new Date().toISOString(),
    ...dataLicenseFields(),
    ...(warnings.length ? { warnings } : {}),
    facts,
    // PRD 041: gated multi-year series (fall 2022 on) and the reviewed summary paragraph, or null.
    ...(includeSummaries ? { trends, insight } : {}),
    ...(history.length ? { history: historyFacts(withAdmissionsScope(history)) } : {}),
    sources: [
      {
        kind: "school_page",
        url: `${SITE_URL}/schools/${context.schoolId}`,
      },
      ...context.docs.slice(0, 5).map((doc) => ({
        kind: "cds_document",
        canonical_year: doc.canonical_year,
        source_url: sanitizeUrl(doc.source_url),
        archive_url: doc.canonical_year ? `${SITE_URL}/schools/${context.schoolId}/${doc.canonical_year}` : null,
      })),
    ],
  };
}

export async function getSchoolSources(schoolId: string) {
  const [docs, coverage, federalFacts] = await Promise.all([
    fetchSchoolDocuments(schoolId),
    fetchInstitutionCoverage(schoolId),
    fetchSchoolFederalFacts(schoolId),
  ]);
  if (docs.length === 0 && !coverage && federalFacts.length === 0) return null;
  const schoolName =
    sanitizeExternalText(coverage?.school_name ?? docs[0]?.school_name ?? federalFacts[0]?.school_name ?? "") || schoolId;
  return {
    school_id: schoolId,
    school_name: schoolName,
    generated_at: new Date().toISOString(),
    school_page_url: `${SITE_URL}/schools/${schoolId}`,
    coverage: coverage
      ? {
          status: coverage.coverage_status,
          label: coverage.coverage_label,
          latest_available_cds_year: coverage.latest_available_cds_year,
          last_checked_at: coverage.last_checked_at,
        }
      : null,
    cds_documents: docs.map((doc) => ({
      document_id: doc.document_id,
      canonical_year: doc.canonical_year,
      sub_institutional: sanitizeOptionalText(doc.sub_institutional),
      // The ledger keeps the address that was fetched, even a signed one, but never hidden characters.
      source_url: sanitizeUrl(doc.source_url),
      archived_source_url: storageUrl(doc.source_storage_path),
      archive_page_url: doc.canonical_year ? `${SITE_URL}/schools/${schoolId}/${doc.canonical_year}` : null,
      source_format: doc.source_format,
      source_provenance: (doc as ManifestRow & { source_provenance?: string | null }).source_provenance ?? null,
      extraction_status: doc.extraction_status,
      data_quality_flag: doc.data_quality_flag,
      discovered_at: doc.discovered_at,
      last_verified_at: doc.last_verified_at,
      removed_at: doc.removed_at,
    })),
    federal_sources: Array.from(
      new Map(
        federalFacts.map((fact) => [
          `${fact.source_layer}:${fact.source_table}:${fact.source_variable}:${fact.release_type}:${fact.data_year}`,
          {
            layer: fact.source_layer,
            name: "NCES/IPEDS",
            data_year: fact.data_year,
            collection_year: fact.collection_year,
            release_type: fact.release_type,
            source_table: sanitizeOptionalText(fact.source_table),
            source_variable: sanitizeOptionalText(fact.source_variable),
            source_title: sanitizeOptionalText(fact.source_title),
            url: "https://nces.ed.gov/ipeds/",
          },
        ]),
      ).values(),
    ),
  };
}

export type CompareOptions = {
  categories?: PublicFactCategory[];
  fields?: string[];
  /** A complete column preset; cannot be combined with categories or fields. */
  view?: CompareView;
};

export type CompareSchoolEntry = {
  school_id: string;
  school_name: string | null;
  found: boolean;
  /** The id the caller sent, when an alias resolved to a different canonical id. */
  requested_id?: string;
  /** Set when the token is not a valid school_id; it was never looked up. */
  error?: "invalid_school_id";
  /** Up to two likely schools for an unknown id. Suggestions only: never resolved silently. */
  did_you_mean?: SchoolSuggestion[];
};

type ResolvedRequest = { requestedId: string; schoolId: string | null };

const MAX_ECHOED_ID_LENGTH = 121;

/**
 * Validate first, then resolve exact aliases: the reviewed retired-slug
 * manifest, then an unambiguous slug-crosswalk alias (the same resolver that
 * redirects /schools/<alias>). Fuzzy matches are never resolved here. An alias
 * and its canonical id in one request are compared once, at the first position.
 */
async function resolveRequestedSchools(rawIds: readonly string[]): Promise<ResolvedRequest[]> {
  const requested = normalizeRequestedSchools(rawIds);
  const resolved = await Promise.all(
    requested.map(async ({ requestedId, valid }): Promise<ResolvedRequest> => {
      if (!valid) return { requestedId, schoolId: null };
      const canonical = await fetchCanonicalSchoolId(requestedId).catch((error) => {
        console.warn(`compareSchools fetchCanonicalSchoolId: ${String(error)}`);
        return null;
      });
      return { requestedId, schoolId: canonical ?? requestedId };
    }),
  );
  const seen = new Set<string>();
  return resolved.filter((request) => {
    if (!request.schoolId) return true;
    if (seen.has(request.schoolId)) return false;
    seen.add(request.schoolId);
    return true;
  });
}

/**
 * In-memory suggestions only: a request with 25 unknown ids costs no database
 * reads. A valid slug the database did not know cannot be its own suggestion;
 * an invalid token ("Harvard University", "spelman-college!") is slugified
 * first and may well name a real school exactly.
 */
function didYouMean(request: ResolvedRequest): SchoolSuggestion[] {
  const token = request.schoolId
    ? request.requestedId
    : request.requestedId
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, MAX_ECHOED_ID_LENGTH);
  return SCHOOL_ID_PATTERN.test(token) ? suggestSchools(token, { excludeExact: request.schoolId != null }) : [];
}

function schoolEntry(request: ResolvedRequest, context: PublicSchoolContext | null): CompareSchoolEntry {
  const schoolId = request.schoolId ?? sanitizeExternalText(request.requestedId, MAX_ECHOED_ID_LENGTH);
  const entry: CompareSchoolEntry = { school_id: schoolId, school_name: context?.schoolName ?? null, found: context != null };
  if (request.schoolId && request.schoolId !== request.requestedId) entry.requested_id = request.requestedId;
  if (!request.schoolId) entry.error = "invalid_school_id";
  if (!context) {
    const suggestions = didYouMean(request);
    if (suggestions.length) entry.did_you_mean = suggestions;
  }
  return entry;
}

const UNKNOWN_SCHOOL_NOTE = "Unknown school_id. Use search_schools to find a canonical school_id.";
const INVALID_SCHOOL_NOTE =
  "Not a valid school_id (lowercase letters, digits and hyphens). Use search_schools to find a canonical school_id.";

/** Everything both wire formats share: columns, resolved requests and contexts. */
async function prepareComparison(schoolIds: string[], options: CompareOptions) {
  const fieldKeys = selectFieldKeys(options, FIELD_BY_KEY_SET, fieldsForCategories);
  const definitions = fieldKeys.map((key) => FIELD_BY_KEY.get(key)!);
  const requests = await resolveRequestedSchools(schoolIds);
  const { contexts, warnings } = await loadSchoolContexts(
    requests.flatMap((request) => (request.schoolId ? [request.schoolId] : [])),
    definitions,
  );
  const resolved = requests.map((request) => {
    const context = request.schoolId ? (contexts.get(request.schoolId) ?? null) : null;
    return { request, context, entry: schoolEntry(request, context) };
  });
  const schools = resolved.map(({ entry }) => entry);
  return {
    definitions,
    resolved,
    envelope: {
      generated_at: new Date().toISOString(),
      ...dataLicenseFields(),
      ...(options.view ? { view: options.view } : {}),
      // Present only when a batch read failed: the payload is degraded, not authoritative.
      ...(warnings.length ? { warnings } : {}),
      schools,
      unknown_school_ids: schools.filter((school) => !school.found).map((school) => school.school_id),
    },
  };
}

/**
 * The compare pipeline without a wire format, for other shortlist payloads
 * (positioning bands): the same validation, alias resolution, did_you_mean,
 * batched reads, quality gates and warnings as compare_schools.
 */
export async function loadShortlistFacts(schoolIds: string[], fieldKeys: readonly string[]) {
  const definitions = fieldKeys.map((key) => {
    const definition = FIELD_BY_KEY.get(key);
    if (!definition) throw new Error("loadShortlistFacts: unknown field key");
    return definition;
  });
  const requests = await resolveRequestedSchools(schoolIds);
  const { contexts, warnings } = await loadSchoolContexts(
    requests.flatMap((request) => (request.schoolId ? [request.schoolId] : [])),
    definitions,
  );
  const schools = requests.map((request) => {
    const context = request.schoolId ? (contexts.get(request.schoolId) ?? null) : null;
    return {
      entry: schoolEntry(request, context),
      /** The CDS document the browser-row facts came from, for follow-up reads keyed by document. */
      documentId: typeof context?.browserRow?.document_id === "string" ? context.browserRow.document_id : null,
      cdsYear: typeof context?.browserRow?.canonical_year === "string" ? context.browserRow.canonical_year : null,
      facts: context
        ? new Map(definitions.map((definition) => [definition.key, makeFact(definition, context)]))
        : null,
    };
  });
  return { schools, warnings };
}

/**
 * Compare up to 25 schools in the compact wire format (see compare/compact.ts).
 * The default for MCP compare_schools; opt-in on GET /api/compare.
 */
export async function compareSchoolsCompact(schoolIds: string[], options: CompareOptions = {}) {
  const { definitions, resolved, envelope } = await prepareComparison(schoolIds, options);
  return {
    ...envelope,
    format: "compact" as const,
    ...buildCompactPayload(
      definitions,
      resolved.flatMap(({ context }) =>
        context
          ? [
              {
                schoolId: context.schoolId,
                scorecardVintage: context.scorecard?.scorecard_data_year ?? null,
                facts: new Map(definitions.map((definition) => [definition.key, makeFact(definition, context)])),
              },
            ]
          : [],
      ),
    ),
  };
}

/**
 * Compare up to 25 schools in the v1 verbose shape. Shared by GET /api/compare
 * and MCP compare_schools (compact: false). Throws CompareRequestError for an
 * unknown view or a view combined with fields/categories; every per-school
 * problem is reported in the payload.
 */
export async function compareSchools(schoolIds: string[], options: CompareOptions = {}) {
  const { definitions, resolved, envelope } = await prepareComparison(schoolIds, options);
  const columns = definitions.map((definition) => {
    // v1 columns never had a caveat (their cell notes carry it); newer fields state theirs here once.
    const caveat = fieldCaveat(definition);
    return {
      key: definition.key,
      label: definition.label,
      category: definition.category,
      unit: definition.unit,
      ...(caveat ? { caveat } : {}),
    };
  });
  const rows = resolved.map(({ request, context, entry }) => ({
    school_id: entry.school_id,
    school_name: entry.school_name,
    found: entry.found,
    ...(entry.requested_id ? { requested_id: entry.requested_id } : {}),
    values: Object.fromEntries(
      definitions.map((definition) => [
        definition.key,
        context
          ? makeFact(definition, context)
          : {
              key: definition.key,
              label: definition.label,
              value: null,
              display_value: "Not available",
              unit: definition.unit,
              category: definition.category,
              source: null,
              quality: {
                flag: "not_available" as const,
                note: request.schoolId ? UNKNOWN_SCHOOL_NOTE : INVALID_SCHOOL_NOTE,
              },
            },
      ]),
    ),
  }));

  return { ...envelope, columns, rows };
}
