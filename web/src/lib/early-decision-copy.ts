// Generated copy for /schools/{id}/early-decision (PRD 031 M3). Deck:
// docs/copy/wave-7-early-decision.md. Same bones as acceptance-rate; the
// numbers are C21, never overall first-year, never "odds".
//
// PRD 042 adds plan-aware copy (below) for /early-decision and /early-action:
// an EA, REA or SCEA-only school's page names its own plan and never says
// "early decision" (src/app/early-action-plan-copy.test.tsx).

import { admissionsScope } from "./admissions-scope";
import {
  asEdSeries,
  latestOwnEdNote,
  type AcceptanceHistory,
} from "./acceptance-history";
import {
  dec2026Figures,
  dec2026ScheduleState,
  earlyRoundPlanLabel,
  earlyRoundPlanNoun,
  roundIsApproximate,
  roundRate,
  roundScope,
  type EarlyRoundSchool,
} from "./early-rounds";
import {
  CLASS_YEAR_NOTE,
  DESCRIPTION_MAX,
  LEDE_MAX_SENTENCES,
  LEDE_MAX_TOTAL_WORDS,
  LEDE_MAX_WORDS,
  TITLE_MAX,
  answerSentence,
  contrastSentence,
  coverageOptions,
  datedTitle,
  fallWithClass,
  fallYear,
  firstYearSentence,
  gapSentence,
  pct,
  possessive,
  reportYear,
  wordCount,
} from "./acceptance-rate-copy";

export { TITLE_MAX, DESCRIPTION_MAX, pct, possessive, reportYear };
export { LEDE_MAX_WORDS, LEDE_MAX_SENTENCES, LEDE_MAX_TOTAL_WORDS };

function fitLead(sentences: string[]): string[] {
  const keep = sentences.filter(Boolean);
  const within = (list: string[]) =>
    list.length <= LEDE_MAX_SENTENCES &&
    list.every((s) => wordCount(s) <= LEDE_MAX_WORDS) &&
    wordCount(list.join(" ")) <= LEDE_MAX_TOTAL_WORDS;
  if (within(keep)) return keep;
  const trimmed = [...keep];
  for (const extra of [...keep].reverse()) {
    if (trimmed.length <= 1) break;
    const at = trimmed.indexOf(extra);
    if (at <= 0) continue;
    trimmed.splice(at, 1);
    if (within(trimmed)) return trimmed;
  }
  return trimmed;
}

export function edAnswerSentence(schoolName: string, history: AcceptanceHistory): string | null {
  const sentence = answerSentence(schoolName, asEdSeries(history));
  return sentence?.replace("first-year applicants", "early-decision applicants") ?? null;
}

export function edLeadSentences(
  schoolName: string,
  history: AcceptanceHistory,
  reportYears?: ReadonlySet<string>,
): string[] {
  const series = asEdSeries(history);
  return fitLead(
    [
      edAnswerSentence(schoolName, history),
      contrastSentence(series),
      firstYearSentence(series),
      gapSentence(series, reportYears),
    ].filter((sentence): sentence is string => Boolean(sentence)),
  );
}

function span(history: AcceptanceHistory): { first: ReturnType<typeof asEdSeries>["years"][0]; last: ReturnType<typeof asEdSeries>["years"][0] } | null {
  const series = asEdSeries(history).years.slice().sort((a, b) => a.yearStart - b.yearStart);
  if (series.length === 0) return null;
  return { first: series[0], last: series[series.length - 1] };
}

export function earlyDecisionTitle(schoolName: string, history: AcceptanceHistory): string {
  const ends = span(history);
  const fallback = `${schoolName} Early Decision by Year`;
  return ends
    ? datedTitle(`${schoolName} Early Decision Rate: ${pct(ends.last.rate)}`, ends.last.yearStart, fallback)
    : fallback;
}

export function earlyDecisionDescription(schoolName: string, history: AcceptanceHistory): string {
  const ends = span(history);
  if (!ends) return `Early decision acceptance rate by year for ${schoolName}, with source files.`;
  const { first, last } = ends;
  const rate = pct(last.rate);
  const fall = fallYear(last.yearStart);
  const core = `${schoolName} admitted ${rate} of early-decision applicants for ${fallWithClass(last.yearStart)}.`;
  const backs = coverageOptions(first.yearStart, first === last, asEdSeries(history).gaps.length > 0);
  const options = [
    ...backs.map((back) => `${core} ${back}`),
    core,
    `${schoolName} early decision rate: ${rate} for fall ${fall}.`,
  ];
  return options.find((option) => option.length <= DESCRIPTION_MAX) ?? options[options.length - 1];
}

export function earlyDecisionHeading(schoolName: string, history: AcceptanceHistory): string {
  const ends = span(history);
  if (!ends) return `${possessive(schoolName)} early decision`;
  const { first, last } = ends;
  const range = first === last
    ? `fall ${fallYear(last.yearStart)}`
    : `fall ${fallYear(first.yearStart)}–${fallYear(last.yearStart)}`;
  return `${possessive(schoolName)} early decision, ${range}`;
}

export const ED_KICKER = "Early decision";

export function earlyDecisionSourceNote(schoolName: string): string {
  return `Source: Common Data Set reports published by ${schoolName}, section C21 (applications received and admitted under the early decision plan). Note: Early decision acceptance rate is admitted ÷ applied. Each year is the class entering that fall; the 2024–25 report covers fall 2024. ${CLASS_YEAR_NOTE} — = not reported or not usable.`;
}

export function earlyDecisionNoteAttribution(year: string): string {
  return `From the ${reportYear(year)} report`;
}

export { latestOwnEdNote };

// ---------------------------------------------------------------------------
// PRD 042: plan-aware copy for /early-decision and /early-action pages.
// Invariant: on an EA, REA or SCEA-only school nothing here says "early
// decision" (early-round-copy.test.ts renders all eleven schools).


function count(n: number): string {
  return n.toLocaleString("en-US");
}

function isEaOnly(record: EarlyRoundSchool): boolean {
  return record.route_kind === "early-action";
}

/** Names to try in titles, longest first, so a long official name falls back to the short one. */
function titleNames(schoolName: string, record: EarlyRoundSchool): string[] {
  return Array.from(new Set([schoolName, record.official_name, record.display_name]));
}

function firstFitting(options: string[], max: number): string {
  return options.find((option) => option.length <= max) ?? options[options.length - 1];
}

/** "Dec 11, 2026 (scheduled)" → "Dec 11, 2026". */
export function scheduleText(value: string): string {
  return value.replace(/\s*\(scheduled\)\s*$/i, "").trim();
}

/**
 * A schedule value as it reads after "expected": "on Dec 11, 2026",
 * "by Dec 23, 2026", "in mid-December 2026".
 */
export function scheduleClause(value: string): string {
  const text = scheduleText(value);
  if (/^by\s/i.test(text)) return `by ${text.slice(3)}`;
  if (/^(mid|early|late)[-\s]/i.test(text)) return `in ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
  if (/^[A-Z][a-z]+\.?\s+\d{1,2}\b/.test(text)) return `on ${text}`;
  if (/^[A-Z][a-z]+\s+\d{4}$/.test(text)) return `in ${text}`;
  return text;
}

/** "counting Georgia residents only (Early Action 1)", or "" for an all-applicant round. */
function scopeClause(round: { plan_round: string | null }): string {
  const scope = roundScope(round);
  return scope ? `, counting ${scope.pool} only (${scope.round})` : "";
}

function titleCase(text: string): string {
  return text.replace(/(^|[\s-])([a-z])/g, (_, lead: string, letter: string) => `${lead}${letter.toUpperCase()}`);
}

/** This December's figures, when the school has posted counts and a rate. */
function releasedCounts(record: EarlyRoundSchool): { rate: number; admitted: number; applications: number } | null {
  const figures = dec2026Figures(record.dec_2026);
  if (!figures || figures.rate == null || figures.admitted == null || figures.applications == null) return null;
  return { rate: figures.rate, admitted: figures.admitted, applications: figures.applications };
}

/**
 * The Class of 2031 figure as a verb phrase, for whatever the school posted:
 * "admitted 600 of 3,000 early applicants (20.0%)", "admitted 551 early
 * applicants but hasn’t said how many applied", "reported an early admit
 * rate of 16.0%". `applicants` names who applied ("early applicants", "Early
 * Decision applicants"). Null before any figure is out.
 */
function dec2026Phrase(record: EarlyRoundSchool, applicants: string): string | null {
  const round = record.dec_2026;
  const figures = dec2026Figures(round);
  if (!figures) return null;
  const about = roundIsApproximate(round) ? "about " : "";
  const { rate, admitted, applications } = figures;
  if (admitted != null && applications != null && rate != null) {
    return about
      ? `admitted about ${count(admitted)} of ${count(applications)} ${applicants} (roughly ${pct(rate)})`
      : `admitted ${count(admitted)} of ${count(applications)} ${applicants} (${pct(rate)})`;
  }
  if (admitted != null) {
    const rateNote = rate != null ? ` (${about ? "roughly " : ""}${pct(rate)})` : "";
    return `admitted ${about}${count(admitted)} ${applicants}${rateNote} but hasn’t said how many applied`;
  }
  if (rate != null) return `reported an early admit rate of ${about}${pct(rate)}`;
  return `received ${about}${count(applications as number)} early applications but hasn’t said how many it admitted`;
}

function scopedEd(record: EarlyRoundSchool, history: AcceptanceHistory | null) {
  const last = history && span(history)?.last;
  if (!last || !admissionsScope(record.school_id, last.year)) return null;
  return {
    title: `Early Decision: ${pct(last.rate)} admitted for September ${last.yearStart}`,
    sentence: `For fall ${last.yearStart}, September admits made up ${pct(last.rate)} of all early-decision applicants.`,
  };
}

export function earlyRoundTitle(
  schoolName: string,
  record: EarlyRoundSchool,
  history: AcceptanceHistory | null,
): string {
  const plan = earlyRoundPlanLabel(record);
  const options: string[] = [];
  const names = titleNames(schoolName, record);
  // A full Class of 2031 release leads: it is newer than any Common Data Set year.
  // Partial (one pool so far) never goes in a title.
  const released = record.dec_2026.status === "Released" ? roundRate(record.dec_2026) : null;
  if (released != null) {
    const scope = roundScope(record.dec_2026);
    const tail = scope ? `for ${titleCase(scope.pool)}` : "for Class of 2031";
    for (const name of names) options.push(`${name} ${plan} Rate: ${pct(released)} ${tail}`);
  }
  if (!isEaOnly(record) && history && asEdSeries(history).years.length > 0) {
    const scoped = scopedEd(record, history);
    for (const name of names) {
      const title = scoped ? `${name} ${scoped.title}` : earlyDecisionTitle(name, history);
      if (!title.endsWith(" by Year")) options.push(title);
    }
  }
  // An admits-only release has no rate to title, but beats a generic title when there is no CDS rate.
  const admits = record.dec_2026.status === "Released" && released == null ? dec2026Figures(record.dec_2026)?.admitted : null;
  if (admits != null) {
    for (const name of names) options.push(`${name} ${plan}: ${count(admits)} Admitted for Class of 2031`);
  }
  for (const name of names) options.push(`${name} ${plan} Acceptance Rate`);
  const shortPlan = record.early_plan_code === "REA" || record.early_plan_code === "SCEA" ? record.early_plan_code : plan;
  for (const name of names) options.push(`${name} ${shortPlan} Acceptance Rate`);
  options.push(`${record.display_name} ${shortPlan}`);
  return firstFitting(options, TITLE_MAX);
}

export function earlyRoundDescription(
  schoolName: string,
  record: EarlyRoundSchool,
  history: AcceptanceHistory | null,
): string {
  const plan = earlyRoundPlanLabel(record);
  const tail = "Class of 2031 status, last December’s figures, and sources.";
  const options: string[] = [];
  const figures = dec2026Figures(record.dec_2026);
  if (figures) {
    const scope = roundScope(record.dec_2026);
    const soFar = record.dec_2026.status === "Partial" ? " so far" : "";
    const about = roundIsApproximate(record.dec_2026) ? "about " : "";
    const pool = scope ? `, ${scope.pool} only` : "";
    const counts = releasedCounts(record);
    let core: string;
    if (counts) {
      const phrase = about
        ? `about ${count(counts.admitted)} of ${count(counts.applications)} ${plan} applicants (roughly ${pct(counts.rate)})`
        : `${count(counts.admitted)} of ${count(counts.applications)} ${plan} applicants (${pct(counts.rate)})`;
      core = `${schoolName} admitted ${phrase} for the Class of 2031${pool}${soFar}.`;
    } else if (figures.admitted != null) {
      core = `${schoolName} admitted ${about}${count(figures.admitted)} ${plan} applicants for the Class of 2031${pool}${soFar}, without an applicant total.`;
    } else if (figures.rate != null) {
      core = `${possessive(schoolName)} ${plan} admit rate for the Class of 2031 is ${about}${pct(figures.rate)}${pool}${soFar}.`;
    } else {
      core = `${schoolName} received ${about}${count(figures.applications as number)} ${plan} applications for the Class of 2031${pool}${soFar}.`;
    }
    options.push(`${core} Last year’s figures and sources.`, core);
  }
  if (!isEaOnly(record) && history) {
    const ends = span(history);
    const scoped = scopedEd(record, history);
    if (scoped) {
      options.push(`${schoolName}: ${scoped.sentence} ${tail}`, `${schoolName}: ${scoped.sentence}`);
    } else if (ends) {
      const answer = `${schoolName} admitted ${pct(ends.last.rate)} of early-decision applicants for`;
      const glossed = `${answer} ${fallWithClass(ends.last.yearStart)}.`;
      const plain = `${answer} fall ${fallYear(ends.last.yearStart)}.`;
      // This December's status matters more here than the older class's gloss.
      options.push(`${glossed} ${tail}`, `${plain} ${tail}`, glossed, plain);
    }
  }
  options.push(
    `${schoolName} ${plan} acceptance rate: ${tail}`,
    `${record.display_name} ${plan} acceptance rate: ${tail}`,
    `${record.display_name} ${plan} acceptance rate, with sources.`,
  );
  return firstFitting(options, DESCRIPTION_MAX);
}

/** The italic half of the H1: "early decision acceptance rate", "Restrictive Early Action (REA) acceptance rate". */
export function earlyRoundHeadingPhrase(record: EarlyRoundSchool): string {
  return record.early_plan_code === "REA" || record.early_plan_code === "SCEA"
    ? `${earlyRoundPlanLabel(record)} acceptance rate`
    : `${earlyRoundPlanNoun(record).toLowerCase()} acceptance rate`;
}

export function earlyRoundKicker(record: EarlyRoundSchool): string {
  return earlyRoundPlanNoun(record);
}

export function earlyRoundCrumb(record: EarlyRoundSchool): string {
  return earlyRoundPlanNoun(record);
}

/** One sentence on what the school announced last December (Class of 2030). */
export function dec2025Sentence(record: EarlyRoundSchool): string | null {
  const round = record.dec_2025;
  const rate = roundRate(round);
  const approximate = roundIsApproximate(round);
  switch (round.status) {
    case "Full figures":
      if (round.admitted && round.applications && rate != null) {
        const counts = approximate
          ? `about ${count(round.admitted)} of ${count(round.applications)} early applicants (roughly ${pct(rate)})`
          : `${count(round.admitted)} of ${count(round.applications)} early applicants (${pct(rate)})`;
        return `Last December, for the Class of 2030, it admitted ${counts}${scopeClause(round)}.`;
      }
      return "Last December it published its early figures.";
    case "Partial figures":
      if (round.admitted && !round.applications) {
        return `Last December it announced ${count(round.admitted)} early admits but not how many applied.`;
      }
      if (round.applications && !round.admitted) {
        return `Last December it reported ${count(round.applications)} early applications but no admit count.`;
      }
      return "Last December it published only part of its early figures.";
    case "Rate only":
      return rate != null ? `Last year it gave only a rounded early admit rate, about ${pct(rate)}${scopeClause(round)}.` : null;
    case "Combined rounds only":
      return "It publishes nothing in December; combined early-round totals came out later in the winter.";
    case "Withheld":
      return "Last December it declined to publish its early numbers.";
    case "Not published":
      return "Last December it did not publish early-round numbers.";
    case "New plan":
      return "This is its first year with a binding early round.";
    default:
      return null;
  }
}

/** One sentence on this December (Class of 2031). The daily-check note lives in the Class of 2031 card, not here. */
export function dec2026Sentence(schoolName: string, record: EarlyRoundSchool, asOf?: Date | string): string {
  const round = record.dec_2026;
  const phrase = dec2026Phrase(record, "early applicants");
  if (phrase) {
    // "hasn’t said ..." already ends the clause, so the pool goes before it.
    const scoped = phrase.replace(/( but hasn’t said .*)?$/, (tail) => `${scopeClause(round)}${tail}`);
    return round.status === "Partial"
      ? `So far for the Class of 2031, ${schoolName} has ${scoped}.`
      : `For the Class of 2031, ${schoolName} ${scoped}.`;
  }
  if (round.status === "Released") return `${schoolName} has released its Class of 2031 early results.`;
  if (round.status === "Partial") return `${schoolName} has released part of its Class of 2031 early results so far.`;
  if (round.status === "Not announced") return `${schoolName} has not announced Class of 2031 early results.`;
  if (round.scheduled_or_released) {
    const state = dec2026ScheduleState(round, asOf);
    if (state === "passed") {
      return `Class of 2031 early results were scheduled ${scheduleClause(round.scheduled_or_released)}; Quadfile hasn’t confirmed public figures yet.`;
    }
    if (state === "partial_passed") {
      return `A scheduled Class of 2031 release date has passed (${scheduleText(round.scheduled_or_released)}); Quadfile hasn’t confirmed public figures yet.`;
    }
    return `Class of 2031 early results are expected ${scheduleClause(round.scheduled_or_released)}.`;
  }
  return `${schoolName} hasn’t announced Class of 2031 early results yet.`;
}

/** The newest usable early decision year starts before fall 2025: two or more years old this December. */
function cdsIsStale(history: AcceptanceHistory): boolean {
  const years = asEdSeries(history).years;
  if (years.length === 0) return false;
  return Math.max(...years.map((year) => year.yearStart)) < 2025;
}

function dec2025HasFigures(record: EarlyRoundSchool): boolean {
  const status = record.dec_2025.status;
  return (status === "Full figures" || status === "Rate only") && roundRate(record.dec_2025) != null;
}

export function earlyRoundLead(
  schoolName: string,
  record: EarlyRoundSchool,
  history: AcceptanceHistory | null,
  reportYears?: ReadonlySet<string>,
  asOf?: Date | string,
): string[] {
  const dec26 = dec2026Sentence(schoolName, record, asOf);
  // A plan change (new ED round, added EA) makes last December's figure a different round; the New plan box says so.
  const dec25 = record.plan_change_2026_27 ? "" : dec2025Sentence(record) ?? "";
  // Any Class of 2031 figure (full counts, admits only, or a rate only) is newer than every CDS year.
  const live = dec2026Figures(record.dec_2026) != null;
  // A pending school's "not yet" sentence only repeats the Class of 2031 card below.
  const dec26Note = record.dec_2026.status === "Pending" && !record.dec_2026.scheduled_or_released ? "" : dec26;
  if (!isEaOnly(record)) {
    const scoped = scopedEd(record, history);
    const cds = scoped ? [scoped.sentence] : history ? edLeadSentences(schoolName, history, reportYears).slice(0, 1) : [];
    // An old CDS year alone would be the newest figure above the fold; add last December's.
    const withDec25 = cds.length === 0 || (history != null && cdsIsStale(history) && dec2025HasFigures(record));
    const lead = live
      ? fitLead([dec26, ...cds, withDec25 ? dec25 : ""])
      : fitLead([...cds, withDec25 ? dec25 : "", dec26Note]);
    return lead.length ? lead : [dec26];
  }
  const plan = earlyRoundPlanLabel(record);
  const intro = `${schoolName}’s early round is ${plan}, which is not binding.`;
  return live ? fitLead([dec26, intro, dec25]) : fitLead([intro, dec25, dec26Note]);
}

/** Why an EA, REA or SCEA page has no early ratio: the CDS doesn’t collect those counts. */
export function earlyActionCdsNote(schoolName: string, record: EarlyRoundSchool): string {
  return `The Common Data Set asks whether a college offers ${earlyRoundPlanLabel(record)} and when its deadlines fall (section C22), but not how many students applied or were admitted early. So the multi-year figures below are ${possessive(schoolName)} overall first-year admissions, and the early numbers above come from the school’s own announcements.`;
}

/** Shown when a binding-ED school has no usable early-decision counts in its reports. */
export function edMissingNote(schoolName: string): string {
  return `${possessive(schoolName)} Common Data Set reports don’t give early decision counts we can confirm for recent years, so there is no multi-year chart here yet. When a count looks wrong or is missing, we check it against the school’s original file before showing it.`;
}

/** Shown when the history read failed. EA-only pages use it too, so it never names a plan. */
export function historyUnavailableNote(schoolName: string): string {
  return `We couldn’t load ${possessive(schoolName)} Common Data Set history when this page was last updated, so its year-by-year figures are missing for now. The problem is on our side and doesn’t mean the school left them out of its reports.`;
}

/** The dated plan start, known from data/early-rounds/ whether or not any report loads. */
export function edNewPlanFact(schoolName: string, firstFall: number): string {
  return `${schoolName} began binding Early Decision with applicants for fall ${firstFall}.`;
}

/** Shown instead of edMissingNote when the binding round is newer than every Common Data Set year. */
export function edNewPlanNote(schoolName: string, firstFall: number): string {
  return `${edNewPlanFact(schoolName, firstFall)} Its Common Data Set reports so far cover earlier classes, so they count overall first-year admissions but no early decision applicants yet.`;
}
