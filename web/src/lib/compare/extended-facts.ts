// PRD 046 / PRD 049 Phase 2: facts that are not a single column read.
//
//   derived.*    computed from the projected CDS row behind sanity gates
//   federal.*    one school_facts_unified row (IPEDS), metadata kept
//   early.*      the PRD 042 early-round store and the public Early Index
//   community.*  the PRD 049 Discovery dataset (IPEDS 2016–18 cohorts, fall 2024 enrollment, faculty, housing)
//   discovery.*  other Discovery dataset facts (control, setting, grants, majors)
//
// Every empty result names why it is empty (see PublicFactQualityFlag).

import { formatShare } from "../format";
import { edCountsInconsistent, waitListCountsAreAnomalous } from "../admission-strategy";
import {
  enrollmentShare,
  facultyShare,
  graduationWindowLabel,
  majorDegrees,
  missionBadges,
  residentialCapacity,
  subgroupGraduation,
  type EnrollmentGroup,
  type FacultyGroup,
} from "../discovery-server";
import type { DiscoverySchool, MissionBadge, Subgroup } from "../discovery-types";
import {
  EARLY_ROUNDS_CYCLE,
  dec2026Figures,
  dec2026ShortFigure,
  dec2026StatusLabel,
  earlyRoundPath,
  earlyRoundPlanBadge,
  formatEarlyIndex,
  getEarlyRoundSchool,
  roundIsApproximate,
  roundScope,
} from "../early-rounds";
import { testPolicySignal } from "../list-builder";
import { sanitizeOptionalText } from "../mcp/sanitize";
import { SITE_NAME, SITE_ORIGIN } from "../site";
import type { SchoolFactUnifiedRow } from "../types";
import type { FactDefinitionInput, PublicFactQualityFlag, PublicFactSource, PublicSchoolContext, ResolvedFact } from "./types";
import { formatCount, formatPercent, formatPoints, normalizeNumber, normalizePercent } from "./values";

export const EXTENDED_SCOPES = new Set(["derived", "federal", "early", "community", "discovery"]);

const IPEDS_URL = "https://nces.ed.gov/ipeds/";

function empty(flag: PublicFactQualityFlag, note: string | null = null, source: PublicFactSource | null = null): ResolvedFact {
  return { value: null, flag, note, source };
}

function cdsSource(context: PublicSchoolContext, definition: FactDefinitionInput): PublicFactSource {
  const row = context.browserRow;
  const year = row?.canonical_year ?? null;
  const doc = row?.document_id ? context.docs.find((d) => d.document_id === row.document_id) : undefined;
  return {
    layer: "derived",
    name: "Derived from Common Data Set",
    url: doc?.source_url ?? null,
    archive_url: year ? `${SITE_ORIGIN}/schools/${context.schoolId}/${year}` : null,
    canonical_year: year,
    field_ids: definition.source_fields,
    derivation: definition.derivation_note ?? null,
  };
}

// ---------------------------------------------------------------------------
// derived.*: computed from the projected CDS row
// ---------------------------------------------------------------------------

const TEST_POLICY_DISPLAY: Record<string, string> = {
  high_submit: "Most enrolled first-years submitted scores",
  effective_optional: "Test-optional in practice",
  mostly_non_submitters: "Few enrolled first-years submitted scores",
};

function resolveDerived(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const row = context.browserRow;
  if (!row) return empty("not_available");
  const key = definition.path!.split(".")[1];
  if (key === "wait_list_admit_rate") {
    if (browserWaitListAnomalous(row)) {
      return empty("low_confidence_extract", "The CDS wait-list counts do not add up, so this rate is withheld.");
    }
    const accepted = normalizeNumber(row.wait_list_accepted);
    const admitted = normalizeNumber(row.wait_list_admitted);
    if (accepted == null || admitted == null || accepted <= 0) return empty("not_available");
    const value = admitted / accepted;
    return {
      value,
      // Public fact sanitization strips angle brackets. Keep the bound explicit.
      display: formatShare(value, value * 100 < 10 ? 1 : 0).replace(/^</, "Under "),
      flag: "derived", note: null, source: cdsSource(context, definition),
    };
  }
  if (key === "test_policy_signal") {
    const signal = testPolicySignal(normalizePercent(row.sat_submit_rate), normalizePercent(row.act_submit_rate));
    if (signal === "unknown") return empty("not_available");
    return {
      value: signal,
      display: TEST_POLICY_DISPLAY[signal],
      flag: "derived",
      note: null,
      source: cdsSource(context, definition),
    };
  }
  return empty("not_available");
}

/** Wait-list counts fail the same gate the school page uses (admission-strategy.ts). */
export function browserWaitListAnomalous(row: Record<string, unknown> | null): boolean {
  if (!row) return false;
  return waitListCountsAreAnomalous({
    quality: (row.admission_strategy_card_quality as never) ?? null,
    waitListOffered: normalizeNumber(row.wait_list_offered),
    waitListAccepted: normalizeNumber(row.wait_list_accepted),
    waitListAdmitted: normalizeNumber(row.wait_list_admitted),
  });
}

/** C21 Early Decision counts fail the same bounds as the school page. */
export function browserEdCountsInconsistent(row: Record<string, unknown> | null): boolean {
  if (!row) return false;
  return (
    row.admission_strategy_card_quality === "ed_math_inconsistent" ||
    edCountsInconsistent({
      edApplicants: normalizeNumber(row.ed_applicants),
      edAdmitted: normalizeNumber(row.ed_admitted),
      applied: normalizeNumber(row.applied),
      admitted: normalizeNumber(row.admitted),
    })
  );
}

// ---------------------------------------------------------------------------
// federal.*: one IPEDS row from school_facts_unified
// ---------------------------------------------------------------------------

function federalFlag(row: SchoolFactUnifiedRow): PublicFactQualityFlag {
  if (row.quality_flag === "not_applicable" || row.quality_flag === "missing") return "not_available";
  // An item label can also mean "Reported" or "Implied zero".
  if (row.quality_flag === "imputed") return "imputed";
  if (row.source_variable === "DOCDEGRS" && row.quality_flag === "reported") return "derived";
  if (
    row.definition_alignment === "near" ||
    row.definition_alignment === "context_only" ||
    row.definition_alignment === "not_cds_equivalent"
  ) {
    return "definition_mismatch";
  }
  if (row.release_type === "provisional") return "provisional";
  return row.quality_flag === "reported" ? "reported" : "not_available";
}

export function federalFactSource(row: SchoolFactUnifiedRow): PublicFactSource {
  return {
    layer: "ipeds",
    name: "NCES/IPEDS",
    url: IPEDS_URL,
    data_year: row.data_year,
    release_type: row.release_type,
    source_table: row.source_table,
    source_variable: row.source_variable,
    imputation_label: row.imputation_label,
    definition_alignment: row.definition_alignment,
  };
}

export function federalFactQuality(row: SchoolFactUnifiedRow): { flag: PublicFactQualityFlag; note: string | null } {
  return { flag: federalFlag(row), note: sanitizeOptionalText(row.definition_note ?? row.imputation_label ?? null) };
}

/**
 * Student financial aid tables cover an aid year (SFA2324 is 2023-24); the
 * fall enrollment, cost, staff and directory tables are fall 2024.
 */
function discoveryTableYear(table: string): Pick<PublicFactSource, "data_year" | "academic_year"> {
  const aidYear = /^SFA(\d{2})(\d{2})$/.exec(table);
  if (aidYear) return { data_year: 2000 + Number(aidYear[1]), academic_year: `20${aidYear[1]}-${aidYear[2]}` };
  return { data_year: 2024 };
}

function discoveryIpedsSource(table: string, variable: string, extra: Partial<PublicFactSource> = {}): PublicFactSource {
  return {
    layer: "ipeds",
    name: `NCES/IPEDS (${SITE_NAME} Discovery dataset)`,
    url: IPEDS_URL,
    ...discoveryTableYear(table),
    release_type: "provisional",
    source_table: table,
    source_variable: variable,
    ...extra,
  };
}

function resolveFederal(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const fieldKey = definition.path!.split(".")[1];
  const row = context.federalFacts.find((fact) => fact.field_key === fieldKey);
  const value = row ? normalizeNumber(row.value_numeric) : null;
  if (row && value != null) {
    return { value, ...federalFactQuality(row), source: federalFactSource(row) };
  }
  // Student-faculty ratio: the Discovery build reads the same federal table
  // (EF2024D STUFACR), so fall back to it and say so.
  if (fieldKey === "student_faculty_ratio" && context.discovery?.campus.student_faculty_ratio != null) {
    return {
      value: context.discovery.campus.student_faculty_ratio,
      flag: "provisional",
      note: `From the ${SITE_NAME} Discovery dataset build of the same federal table.`,
      source: discoveryIpedsSource("EF2024D", "STUFACR"),
    };
  }
  return empty("not_available");
}

// ---------------------------------------------------------------------------
// early.*: PRD 042 early-round tracker and the public Early Index
// ---------------------------------------------------------------------------

function earlyStoreSource(schoolId: string, url: string | null = null, name: string | null = null): PublicFactSource {
  return {
    layer: "early_rounds",
    name: sanitizeOptionalText(name) ?? `${SITE_NAME} early-round tracker (${EARLY_ROUNDS_CYCLE})`,
    url: url ?? `${SITE_ORIGIN}${earlyRoundPath(schoolId)}`,
  };
}

const EARLY_INDEX_KEYS = new Set(["early_index", "ed_admit_rate", "non_ed_admit_rate", "ed_share_of_class"]);

function resolveEarly(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const key = definition.path!.split(".")[1];
  const school = getEarlyRoundSchool(context.schoolId);
  if (!school) return empty("not_tracked");

  if (key === "early_plan_code") {
    return {
      value: school.early_plan_code,
      display: earlyRoundPlanBadge(school),
      flag: "reported",
      note: null,
      source: earlyStoreSource(school.school_id),
    };
  }

  if (key === "latest_early_round_rate" || key === "latest_early_round_status") {
    const round = school.dec_2026;
    const source = earlyStoreSource(school.school_id, round.source_url, round.source_name);
    if (key === "latest_early_round_status") {
      return { value: dec2026StatusLabel(round), flag: "reported", note: null, source };
    }
    const figures = dec2026Figures(round);
    if (figures?.rate == null) {
      // The field label already names the class; the note says only where the round stands.
      return empty("not_available", sanitizeOptionalText(dec2026ShortFigure(round)));
    }
    const notes = [
      roundScope(round) ? `Covers ${roundScope(round)!.pool} only.` : null,
      roundIsApproximate(round) ? "Approximate: the school published rounded counts." : null,
    ].filter(Boolean);
    return {
      value: figures.rate,
      display: dec2026ShortFigure(round),
      flag: "reported",
      note: sanitizeOptionalText(notes.join(" ") || null),
      source,
    };
  }

  if (!EARLY_INDEX_KEYS.has(key)) return empty("not_available");
  if (school.route_kind !== "early-decision") {
    return empty("not_available", "No binding Early Decision plan.");
  }
  const index = context.earlyIndex;
  if (!index || index.loadError) return empty("not_available", "The Early Index could not be loaded.");
  const holdout = index.holdouts.find((item) => item.schoolId === school.school_id);
  if (holdout) return empty("suppressed", sanitizeOptionalText(`${holdout.reason}: ${holdout.detail}`));
  const row = index.rows.find((item) => item.schoolId === school.school_id);
  if (!row) return empty("not_available");

  // Cite the school's own file for that year, as every other CDS cell does, so
  // one document has one URL; the index's mirror link is only a fallback (in
  // production rows its archive_url fallback can still name the former domain).
  const yearDoc = context.docs.find((doc) => doc.canonical_year === row.cdsYear && doc.source_url);
  const source: PublicFactSource = {
    layer: "derived",
    name: "Derived from Common Data Set (Early Index)",
    url: yearDoc?.source_url ?? row.sourceUrl,
    archive_url: `${SITE_ORIGIN}${row.yearPagePath}`,
    canonical_year: row.cdsYear,
    field_ids: definition.source_fields,
    derivation: definition.derivation_note ?? null,
  };
  if (key === "early_index") {
    const caveat = row.eaInNonEdPool ? "Early Action admits sit in the non-ED pool." : null;
    return {
      value: row.earlyIndex,
      display: formatEarlyIndex(row.earlyIndex),
      flag: "derived",
      note: sanitizeOptionalText([caveat, row.auditNote].filter(Boolean).join(" ") || null),
      source,
    };
  }
  if (key === "ed_admit_rate") return { value: row.edRate, flag: "derived", note: null, source };
  if (key === "non_ed_admit_rate") return { value: row.nonEdRate, flag: "derived", note: null, source };
  const share = row.edShareOfClass;
  if (!share) return empty("not_available");
  return {
    value: share.share,
    flag: "derived",
    // The method is the field caveat; the cell says only which basis it used.
    note: share.basis === "estimated" ? "Estimated." : null,
    source,
  };
}

// ---------------------------------------------------------------------------
// community.*: PRD 049 Discovery dataset (IPEDS), zero database reads
// ---------------------------------------------------------------------------

function graduationSource(group: Subgroup): PublicFactSource {
  return {
    layer: "ipeds",
    name: "NCES/IPEDS Graduation Rates",
    url: IPEDS_URL,
    release_type: "final and provisional",
    source_table: group === "pell" ? "GR2022–GR2024_PELL_SSL" : "GR2022–GR2024",
    cohort: graduationWindowLabel(),
  };
}

const GAP_SUPPRESSION_NOTES: Record<string, string> = {
  // The field caveat says why (the comparison group is structurally small there).
  hbcu_pbi_mission: "Not shown at HBCUs and PBIs.",
  extreme_majority: "Not shown where this group is 75% or more of the cohort.",
};
const GAP_SIZE_NOTE = "Shown only when both groups have 90+ students.";

function oneDecimalPct(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

function resolveGraduation(school: DiscoverySchool, group: Subgroup): ResolvedFact {
  const outcome = subgroupGraduation(school, group);
  if (!outcome) return empty("not_available");
  const source = graduationSource(group);
  if (outcome.rate == null) {
    return outcome.tier === "TOO_FEW" ? empty("suppressed", "Fewer than 30 students.", source) : empty("not_available");
  }
  const notes = [
    outcome.tier === "SMALL_30_89" ? "Small group (30–89 students)." : null,
    outcome.years < 3 ? `${outcome.years} of 3 entering classes reported.` : null,
  ].filter(Boolean);
  return {
    value: outcome.rate,
    // "of N" names the entering cohort the rate is over (not graduates).
    display: `${oneDecimalPct(outcome.rate)} of ${formatCount(outcome.n)}`,
    flag: "reported",
    note: notes.join(" ") || null,
    source,
  };
}

function resolveGap(school: DiscoverySchool, group: Subgroup): ResolvedFact {
  const outcome = subgroupGraduation(school, group);
  if (!outcome) return empty("not_available");
  const source = graduationSource(group);
  if (outcome.gap == null) {
    return empty("suppressed", GAP_SUPPRESSION_NOTES[outcome.gapStatus] ?? GAP_SIZE_NOTE, source);
  }
  return {
    value: outcome.gap,
    display: formatPoints(outcome.gap),
    flag: "derived",
    note: null,
    source,
  };
}

function resolveEnrollmentShare(school: DiscoverySchool, group: EnrollmentGroup): ResolvedFact {
  const enrollment = enrollmentShare(school, group);
  if (!enrollment) return empty("not_available");
  // Pell is SFA2324 undergraduates awarded Pell with NCES's own percent; the
  // others are fall 2024 headcounts (EF2024A) over all undergraduates.
  const share = group === "pell" && school.enrollment.pell_pct != null ? school.enrollment.pell_pct / 100 : enrollment.share;
  return {
    value: share,
    display: `${formatPercent(share)} (${formatCount(enrollment.count)})`,
    flag: "reported",
    note: null,
    source:
      group === "pell"
        ? discoveryIpedsSource("SFA2324", "UPGRNTN, UPGRNTP")
        : discoveryIpedsSource("EF2024A", "EFTOTLT and race/ethnicity columns"),
  };
}

const BADGE_LABELS: Record<MissionBadge, string> = {
  hbcu: "HBCU",
  hsi: "Hispanic-Serving",
  pbi: "Predominantly Black",
  womens: "Women's college",
  tribal: "Tribal college",
  religious: "Religious affiliation",
};

function resolveCommunity(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const school = context.discovery;
  if (!school) return empty("not_tracked");
  const key = definition.path!.split(".")[1];
  if (key.startsWith("grad_rate_6yr_")) return resolveGraduation(school, key.slice("grad_rate_6yr_".length) as Subgroup);
  if (key.startsWith("grad_gap_")) return resolveGap(school, key.slice("grad_gap_".length) as Subgroup);
  if (key.startsWith("ug_share_")) {
    return resolveEnrollmentShare(school, key.slice("ug_share_".length) as EnrollmentGroup);
  }
  if (key === "mission_badges") {
    const badges = missionBadges(school);
    return {
      value: badges.length ? badges.join(",") : "none",
      display: badges.length ? badges.map((badge) => BADGE_LABELS[badge]).join(", ") : "None",
      flag: "reported",
      note: null,
      source: discoveryIpedsSource("HD2024", "HBCU, PBI, HSI, women's college flags"),
    };
  }
  if (key.startsWith("faculty_share_")) {
    const faculty = facultyShare(school, key.slice("faculty_share_".length) as FacultyGroup);
    if (!faculty || faculty.share == null) return empty("not_available");
    return {
      value: faculty.share,
      flag: "reported",
      note: faculty.medicalNote,
      source: discoveryIpedsSource("S2024_IS", "instructional staff by race/ethnicity", {
        derivation: "Medical-school share from EAP2024.",
      }),
    };
  }
  if (key === "residential_capacity_share") {
    const housing = residentialCapacity(school);
    if (!housing) return empty("not_available");
    const notes = [
      housing.gradHeavy ? "Graduate students are over 35% of enrollment; graduate housing may inflate this." : null,
      housing.diverges && housing.cdsShare != null
        ? `The school's CDS reports ${formatPercent(housing.cdsShare)} of undergraduates in college housing; housing definitions differ.`
        : null,
    ].filter(Boolean);
    return {
      value: housing.share,
      flag: "derived",
      note: notes.join(" ") || null,
      source: discoveryIpedsSource("COST1_2024, EF2024A", "ROOMCAP / undergraduate headcount"),
    };
  }
  return empty("not_available");
}

// ---------------------------------------------------------------------------
// discovery.*: other Discovery dataset facts
// ---------------------------------------------------------------------------

const CONTROL_LABELS: Record<number, [string, string]> = {
  1: ["public", "Public"],
  2: ["private_nonprofit", "Private nonprofit"],
};

/** Census locale buckets as /browse names them (PRD 049). */
function campusSetting(locale: number): [string, string] | null {
  if (locale === 11 || locale === 12) return ["city", "City"];
  if (locale >= 21 && locale <= 23) return ["suburb", "Suburb"];
  if (locale === 13 || (locale >= 31 && locale <= 33)) return ["town", "Small city or town (Census)"];
  if (locale >= 41 && locale <= 43) return ["rural", "Rural"];
  return null;
}

/**
 * Concept caveats for the majors a school lists, labelled by concept and
 * de-duplicated. Sentences that only restate the field caveat (direct entry)
 * are dropped, never the field caveat itself: that one is always shown once.
 */
function conceptCaveatNote(majors: Array<{ concept: { label: string; caveat?: string | null } }>, fieldCaveat: string | null): string | null {
  const restatesField = (sentence: string) =>
    /direct entry/i.test(sentence) && fieldCaveat != null && /direct entry/i.test(fieldCaveat);
  const notes = new Set<string>();
  for (const { concept } of majors) {
    if (!concept.caveat) continue;
    const specific = concept.caveat
      .split(/(?<=\.)\s+/)
      .filter((sentence) => !restatesField(sentence))
      .join(" ")
      .trim();
    if (specific) notes.add(`${concept.label}: ${specific}`);
  }
  return sanitizeOptionalText([...notes].join(" ") || null);
}

function resolveDiscovery(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const school = context.discovery;
  if (!school) return empty("not_tracked");
  const key = definition.path!.split(".")[1];
  if (key === "control") {
    const label = CONTROL_LABELS[school.control];
    if (!label) return empty("not_available");
    return { value: label[0], display: label[1], flag: "reported", note: null, source: discoveryIpedsSource("HD2024", "CONTROL") };
  }
  if (key === "campus_setting") {
    const setting = school.locale == null ? null : campusSetting(school.locale);
    if (!setting) return empty("not_available");
    return { value: setting[0], display: setting[1], flag: "reported", note: null, source: discoveryIpedsSource("HD2024", "LOCALE") };
  }
  if (key === "inst_grant_per_ftft_student") {
    const value = school.cost.inst_grant_per_student;
    if (value == null) return empty("not_available");
    return { value, flag: "derived", note: null, source: discoveryIpedsSource("SFA2324", "IGRNT_T / SCUGFFN") };
  }
  if (key === "bachelors_by_major") {
    const majors = majorDegrees(school).filter((major) => major.degrees > 0);
    if (majors.length === 0) return empty("not_available");
    const text = majors.map((major) => `${major.concept.label} ${formatCount(major.degrees)}`).join("; ");
    return {
      value: text,
      flag: "reported",
      // The field's direct-entry caveat stays on the column (or the fact's
      // caveat); the note adds only what is specific to a listed concept.
      note: conceptCaveatNote(majors, definition.caveat ?? null),
      source: discoveryIpedsSource("C2024_A", "CTOTALT by 6-digit CIP", { derivation: "First and second majors, July 2023–June 2024 awards." }),
    };
  }
  return empty("not_available");
}

const RESOLVERS: Record<string, (definition: FactDefinitionInput, context: PublicSchoolContext) => ResolvedFact> = {
  derived: resolveDerived,
  federal: resolveFederal,
  early: resolveEarly,
  community: resolveCommunity,
  discovery: resolveDiscovery,
};

export function resolveExtendedFact(definition: FactDefinitionInput, context: PublicSchoolContext): ResolvedFact {
  const scope = definition.path?.split(".")[0] ?? "";
  const resolver = RESOLVERS[scope];
  return resolver ? resolver(definition, context) : empty("not_available");
}
