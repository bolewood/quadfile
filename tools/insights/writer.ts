// PRD 041 writers (D1: B).
//
// Writer B, the default: an LLM on OpenRouter Chat Completions, given the
// ranked signals and the fact sheet, tagging every number with its fact id.
// Writer A, the fallback: the spike's deterministic clause composer
// (tools/insights/spike/writer-a.ts), used when Writer B fails the checks or
// the judge and the fallback is enabled (offline --no-llm runs; live runs ship
// no paragraph instead, #634). Both only ever print display strings from the
// fact sheet.

import type { Fact, FactSheet, Signal } from "./fact_sheet.ts";
import { isHeldForReview } from "./fact_sheet.ts";
import { MAX_WORDS, type Violation } from "./checks.ts";
import type { OpenRouterClient } from "./openrouter.ts";

// ---------------------------------------------------------------- Writer B (LLM)

/**
 * The prompt as of 06fce655 (PRD 041 step 5, #631), kept verbatim so the #634
 * blind comparison (compare_arms.ts, Arm A) runs exactly what shipped before.
 */
export const LEGACY_SYSTEM_PROMPT = `You write one short paragraph for a college's page on a public site that shows each college's published numbers. Readers are parents, students and school counselors.

Write 60 to 120 words of plain, calm, everyday English about where this school has been heading. Cover the share of applicants admitted when the fact sheet has a change for it, then the most important other signals (they are ranked for you). Vary sentence length; no em dashes; no headline phrasing; no throat-clearing.

Hard rules. A draft that breaks any of them is thrown away.
1. Use only numbers that appear in the fact sheet, exactly as displayed. Immediately after every number write the id of the fact it came from in braces, with no space: 24%{admit_rate}, 7{admit_rate} points, $79,800{sticker_price}, 34%{applicants}. Years are not tagged, but every year you print must belong to a fact you tag in the same sentence.
2. Rates (any fact whose unit is "percent") change in points: "down 7 points". Never write a rate change as a percent. A percent change is only for counts and dollars, and only the change value given in the fact sheet.
3. Name the metric with words from the fact's label in the same sentence as its number.
4. Say "each year", "every year", "steadily" or similar only for a fact whose "monotonic" is true.
5. Any dollar trend says "nominal dollars".
6. A source line printed below the paragraph already lists every source and its full year span, so do not attribute every sentence: never repeat "per the Common Data Set for ..." or "according to the Common Data Set" sentence after sentence. Name "Common Data Set" at most once, when you first introduce its figures; name "IPEDS" when you introduce an IPEDS figure; College Scorecard follows rule 9. Any sentence that does name a source also gives that source's years. Never join sources with "over the same years", "meanwhile", "at the same time" or similar: their year spans differ.
7. No approximate fractions or ratios ("about a third", "half", "3 in 10", "majority", "doubled"); use the rounded figures given.
8. The average need-based grant is always described as the grant for students receiving need-based aid, and never shares a sentence with sticker price.
9. College Scorecard figures are levels, not trends. The same sentence that prints a Scorecard number must name "College Scorecard", its release year (for example "College Scorecard's 2022–23 release") and say the figures count only students who received federal aid; putting the caveat in the next sentence fails. Write "median earnings 10 years after entry" in full.
10. Never use: yield, draw rate, Carnegie, struggling, elite, because, in response to, due to, as a result. Do not explain why anything changed, predict, rank or judge the school. Do not mention SAT or ACT score ranges.
11. For a private college say "published sticker price" (never in-state or out-of-state); for a public college say "in-state sticker price" and "out-of-state sticker price".
12. Every sentence carries at least one tagged number and the year it belongs to, so each sentence can be quoted alone. When you give a value, put it next to its own year; when you give two values for one fact, pair each with its own year.
13. "Up", "rose", "increased" and similar only for a change whose direction is up; "down", "fell" and similar only when it is down; for an unchanged fact say it held or was the same. Never write "up 0%" or "down 0 points".
14. If combined_filing_note is set, include one sentence, with no numbers, saying the school's Common Data Set covers its campuses together. That sentence is the only one without a number.
15. Describe SAT and ACT shares as shares of enrolled first-years who submitted scores, never in terms of admits.
16. The first sentence names the school exactly as given in "school".

Return only the paragraph, with the tags, and nothing else.`;

/**
 * #634 style rewrite. Rule numbers 1 to 16 keep their meaning (tests and
 * review notes cite them); rules 3 to 8, 14 and the opening are rewritten,
 * 17 to 20 are new. The blind read's polish (#634 follow-up): lead with a
 * shift a family would notice, no bolted-on Scorecard sentence, and a
 * combined-campus disclosure before the first CDS figure.
 */
export const SYSTEM_PROMPT = `You write one short paragraph for a college's page on a public site that shows each college's published numbers. Readers are parents, students and school counselors.

Write 45 to 110 words, two to four crisp sentences, of plain, calm, everyday English about what stands out in where this school has been heading. Lead with the strongest substantive shift a family would notice: applications, acceptance rate, sticker price, need-based grant or the share of admitted students who enrolled. Among those, follow the ranked order; do not force the acceptance rate first. Do not open on a one- or two-point move in a minor figure (retention going from 98% to 97%, or the share submitting test scores going from 2% to 4%) when a clearer admissions or cost shift is in the ranked signals. When applications and the acceptance rate (or the enrolled share) moved over the same years, join them in the first sentence. Then add one or two more signals that matter. Two or three strong signals beat four: leave out a weak or unchanged figure rather than pad. Use the words people search for: "acceptance rate", "applications", "share of admitted students who enrolled". When two figures from the same source moved over the same years, connect them in one sentence ("applications rose 34% while the acceptance rate fell 7 points") without saying one caused the other. Vary sentence length; no em dashes; no headline phrasing; no throat-clearing.

Hard rules. A draft that breaks any of them is thrown away.
1. Use only numbers that appear in the fact sheet, exactly as displayed. Immediately after every number write the id of the fact it came from in braces, with no space: 24%{admit_rate}, 7{admit_rate} points, $79,800{sticker_price}, 34%{applicants}. Years are not tagged, but every year you print must belong to a fact you tag in the same sentence.
2. Rates (any fact whose unit is "percent") change in points: "down 7 points". Never write a rate change as a percent. A percent change is only for counts and dollars, and only the change value given in the fact sheet.
3. Name the metric in the same sentence as its number, in words from the fact's label or its everyday name: "acceptance rate" for admit_rate, "applications" for applicants, "share of admitted students who enrolled" for enrolled_share.
4. Say "each year", "every year" or similar only for a fact whose "monotonic" is true.
5. Do not write "nominal dollars" or "in nominal dollars" in the paragraph: the source line printed below it says once that every dollar figure is nominal. Never call a dollar figure inflation-adjusted, real or constant.
6. A source line printed below the paragraph already lists every source and its full year span, so do not attribute every sentence: never write "per the Common Data Set for ..." or "according to the Common Data Set for ...". Name "Common Data Set" at most once, or not at all when the figures are plainly the school's own; name "IPEDS" when you introduce an IPEDS figure; College Scorecard follows rule 9. Any sentence that does name a source also gives that source's years. Never join sources with "over the same years", "meanwhile", "at the same time" or similar: their year spans differ.
7. No approximate fractions or ratios ("about a third", "one in seven", "half", "3 in 10", "majority", "doubled"); use the rounded figures given.
8. The average need-based grant always names who receives it, in natural words such as "need-based aid recipients" or "students receiving need-based aid" (say it once; no stock phrase), and never shares a sentence with sticker price.
9. College Scorecard figures are levels, not trends. The same sentence that prints a Scorecard number must name "College Scorecard", its release year (for example "College Scorecard's 2022–23 release") and say the figures count only students who received federal aid; putting the caveat in the next sentence fails. Write "median earnings 10 years after entry" in full.
10. Never use: yield, draw rate, Carnegie, struggling, elite, because, in response to, due to, as a result. Do not explain why anything changed, predict, rank or judge the school. Do not mention SAT or ACT score ranges.
11. For a private college say "published sticker price" (never in-state or out-of-state); for a public college say "in-state sticker price" and "out-of-state sticker price".
12. Every sentence carries at least one tagged number and the year it belongs to, so each sentence can be quoted alone. When you give a value, put it next to its own year; when you give two values for one fact, pair each with its own year.
13. "Up", "rose", "increased" and similar only for a change whose direction is up; "down", "fell" and similar only when it is down; for an unchanged fact say it held or was the same. Never write "up 0%" or "down 0 points".
14. If combined_filing_note is set, include one sentence, with no numbers, saying the school's Common Data Set covers its campuses together, and put it before any Common Data Set figure (as the opening sentence or ahead of the first CDS rate), so a combined-campus rate is never read as one campus's. That sentence is the only one without a number.
15. Describe SAT and ACT shares as shares of enrolled first-years who submitted scores, never in terms of admits.
16. The first sentence names the school exactly as given in "school".
17. After the first sentence, use a natural short name or "the university" / "the college" instead of repeating the full name.
18. Prefer signals that span the same years as the lead signal; switch to a different span only for a standout shift, and then give its own years.
19. Never write "rose steadily" or "fell steadily", and never repeat one sentence pattern fact after fact ("X rose from A for Y1 to B for Y2. Z fell from ..."). Vary how each sentence is built.
20. Do not end an admissions or cost paragraph with a detached College Scorecard sentence (net price or earnings). Use a Scorecard figure only when net_price or earnings_10yr is one of the top two ranked signals or it directly bears on the cost story you are telling; otherwise leave it out.

Return only the paragraph, with the tags, and nothing else.`;

/** The compact view of the fact sheet the model reads. Held facts (very large one-step moves) are left out. */
export function factView(sheet: FactSheet) {
  return {
    school: sheet.name,
    control: sheet.control,
    combined_filing_note: sheet.combined_filing_note,
    facts: sheet.facts.filter((f) => !isHeldForReview(f)).map((f) => ({
      id: f.id,
      label: f.label,
      unit: f.unit,
      source: f.source_name,
      year_range: f.year_range,
      values: f.series.map((p) => `${p.label}: ${p.display}`),
      change: f.change
        ? { direction: f.change.direction, value: f.change.display, unit: f.change.unit, absolute: f.change.absoluteDisplay ?? undefined, from: f.change.from.label, to: f.change.to.label }
        : null,
      monotonic: f.monotonic,
      level_only: f.level_only,
      notes: f.notes,
    })),
  };
}

export function userPrompt(sheet: FactSheet, signals: readonly Signal[]): string {
  const ranked = signals.slice(0, 6).map((s, i) => `${i + 1}. ${s.fact_id} (${s.kind})`).join("\n");
  return `Ranked signals, most important first:\n${ranked}\n\nFact sheet:\n${JSON.stringify(factView(sheet), null, 1)}`;
}

/**
 * The retry carries the exact code-check violations and judge notes the
 * previous draft got, and (#634) the phrases it shared with another school's
 * paragraph, so the rewrite avoids them.
 */
export function retryPrompt(violations: readonly Violation[], judgeNotes: readonly string[], distinctnessNotes: readonly string[] = []): string {
  const checks = violations.map((v) => `- ${v.rule}: ${v.detail}${v.sentence ? ` (in: "${v.sentence}")` : ""}`);
  const judge = judgeNotes.map((n) => `- judge: ${n}`);
  const distinct = distinctnessNotes.map((n) => `- too similar to another school's paragraph: ${n}`);
  return `The draft failed these checks:\n${[...checks, ...judge, ...distinct].join("\n")}\n\nRewrite the whole paragraph so it passes every rule${distinct.length ? " and is built differently from those phrases and sentence patterns" : ""}. Return only the paragraph, with the tags.`;
}

/** Models sometimes wrap the paragraph in quotes or a code fence; take the paragraph only. */
export function cleanDraft(text: string): string {
  return text.trim().replace(/^```[a-z]*\s*/i, "").replace(/\s*```$/, "").replace(/^"([\s\S]*)"$/, "$1").replace(/\s+/g, " ").trim();
}

export type LlmDraft = { tagged: string; model: string; usd: number | null };

export type PreviousDraft = {
  tagged: string;
  violations: readonly Violation[];
  judgeNotes: readonly string[];
  /** #634: colliding phrases and sentence patterns from distinctness.ts. */
  distinctnessNotes?: readonly string[];
};

/**
 * One Writer B call. `previous` (the last draft plus what it failed) turns
 * it into a retry, as a multi-turn conversation. `systemPrompt` defaults to
 * SYSTEM_PROMPT; compare_arms.ts passes LEGACY_SYSTEM_PROMPT for Arm A.
 */
export async function writeWithLlm(
  client: OpenRouterClient,
  model: string,
  sheet: FactSheet,
  signals: readonly Signal[],
  previous?: PreviousDraft,
  systemPrompt: string = SYSTEM_PROMPT,
): Promise<LlmDraft> {
  const messages = [
    { role: "system" as const, content: systemPrompt },
    { role: "user" as const, content: userPrompt(sheet, signals) },
    ...(previous
      ? [
          { role: "assistant" as const, content: previous.tagged },
          { role: "user" as const, content: retryPrompt(previous.violations, previous.judgeNotes, previous.distinctnessNotes ?? []) },
        ]
      : []),
  ];
  const res = await client.chat({ model, messages, temperature: 0.3, max_tokens: 4000, reasoning: { effort: "low" } }, `writer:${sheet.school_id}:${previous ? "retry" : "first"}`);
  return { tagged: cleanDraft(res.text), model: res.model, usd: res.usd };
}

// ---------------------------------------------------------------- Writer A (clause composer)

export const CLAUSE_COMPOSER_MODEL = "clause_composer/v1";

const t = (display: string, id: string) => `${display}{${id}}`;
const ptsOf = (f: Fact) => `${t(f.change!.display, f.id)} ${f.change!.display === "1" ? "point" : "points"}`;
const first = (f: Fact) => f.change!.from;
const last = (f: Fact) => f.series[f.series.length - 1];

function rateMove(f: Fact): string {
  const c = f.change!;
  return c.direction === "unchanged" ? "unchanged" : `${c.direction} ${ptsOf(f)}`;
}

function dollarSpan(f: Fact): string {
  const c = f.change!;
  if (c.direction === "unchanged") {
    return first(f).display === last(f).display
      ? `held at ${t(last(f).display, f.id)} for both ${first(f).label} and ${last(f).label}`
      : `was ${t(first(f).display, f.id)} for ${first(f).label} and ${t(last(f).display, f.id)} for ${last(f).label}`;
  }
  return `${c.direction === "up" ? "rose" : "fell"} from ${t(first(f).display, f.id)} for ${first(f).label} to ${t(last(f).display, f.id)} for ${last(f).label}`;
}

function submitSentence(f: Fact, test: "SAT" | "ACT"): string | null {
  if (!f.change) return null;
  return f.change.direction === "unchanged"
    ? `The share of enrolled first-years who sent ${test} scores held at ${t(last(f).display, f.id)} from ${first(f).label} to ${last(f).label}.`
    : `The share of enrolled first-years who sent ${test} scores went from ${t(first(f).display, f.id)} for ${first(f).label} to ${t(last(f).display, f.id)} for ${last(f).label}.`;
}

const sameSpan = (a: Fact, b: Fact) => a.change!.from.yearStart === b.change!.from.yearStart && a.change!.to.yearStart === b.change!.to.yearStart;

/** The admit-rate sentence carries applications only when both span the same years; otherwise applications get their own sentence. */
const appsEmbedded = (admit: Fact | undefined, apps: Fact | undefined) =>
  Boolean(admit?.change && apps?.change && !isHeldForReview(apps) && sameSpan(admit, apps));

/** D3: B. The in-state sentence carries the out-of-state price only when both span the same years. */
const outEmbedded = (inState: Fact | undefined, out: Fact | undefined) =>
  Boolean(inState?.change && out?.change && !isHeldForReview(out) && sameSpan(inState, out));

const SENTENCES: Record<string, (f: Fact, s: FactSheet, facts: Map<string, Fact>) => string | null> = {
  admit_rate: (f, s, facts) => {
    if (!f.change) return `${s.name} admitted ${t(last(f).display, f.id)} of applicants for ${last(f).label} (Common Data Set).`;
    const apps = facts.get("applicants");
    const appsClause = apps && appsEmbedded(f, apps)
      ? apps.change!.direction === "unchanged"
        ? `, with applications at ${t(last(apps).display, apps.id)}`
        : `, while applications ${apps.change!.direction === "up" ? "rose" : "fell"} ${t(apps.change!.display, apps.id)} to ${t(last(apps).display, apps.id)}`
      : "";
    return `${s.name} admitted ${t(last(f).display, f.id)} of applicants for ${last(f).label}, ${rateMove(f)} from ${t(first(f).display, f.id)} for ${first(f).label}${appsClause} (Common Data Set).`;
  },
  applicants: (f) => {
    if (!f.change) return null;
    if (f.change.direction === "unchanged") {
      return first(f).display === last(f).display
        ? `Applications held at ${t(last(f).display, f.id)} for both ${first(f).label} and ${last(f).label} (Common Data Set).`
        : `Applications were ${t(first(f).display, f.id)} for ${first(f).label} and ${t(last(f).display, f.id)} for ${last(f).label} (Common Data Set).`;
    }
    return `Applications ${f.change.direction === "up" ? "rose" : "fell"} ${t(f.change.display, f.id)}, from ${t(first(f).display, f.id)} for ${first(f).label} to ${t(last(f).display, f.id)} for ${last(f).label} (Common Data Set).`;
  },
  enrolled_share: (f) => f.change
    ? f.change.direction === "unchanged"
      ? `Among admitted students, ${t(last(f).display, f.id)} enrolled for both ${first(f).label} and ${last(f).label}.`
      : `Among admitted students, ${t(last(f).display, f.id)} enrolled for ${last(f).label}, compared with ${t(first(f).display, f.id)} for ${first(f).label}.`
    : null,
  sat_submit: (f) => submitSentence(f, "SAT"),
  act_submit: (f) => submitSentence(f, "ACT"),
  retention: (f) => {
    if (!f.change) return null;
    const src = f.source === "cds" ? "Common Data Set" : "IPEDS";
    const when = (label: string) => (f.source === "cds" ? `in the ${label} report` : `in ${label}`);
    return f.change.direction === "unchanged"
      ? `First-year students returned for a second year at ${t(last(f).display, f.id)} ${when(last(f).label)}, the same as ${when(first(f).label)} (${src}).`
      : `The share of first-year students who returned for a second year was ${t(last(f).display, f.id)} ${when(last(f).label)}, ${rateMove(f)} from ${t(first(f).display, f.id)} ${when(first(f).label)} (${src}).`;
  },
  need_grant: (f) => {
    if (!f.change) return null;
    if (f.change.direction === "unchanged") {
      return first(f).display === last(f).display
        ? `Students receiving need-based aid got an average need-based grant of ${t(last(f).display, f.id)} in both ${first(f).label} and ${last(f).label} (Common Data Set, nominal dollars).`
        : `Students receiving need-based aid got an average need-based grant of ${t(first(f).display, f.id)} in ${first(f).label} and ${t(last(f).display, f.id)} in ${last(f).label} (Common Data Set, nominal dollars).`;
    }
    return `Students receiving need-based aid got an average need-based grant of ${t(last(f).display, f.id)} in ${last(f).label}, ${f.change.direction} ${t(f.change.display, f.id)} from ${t(first(f).display, f.id)} in ${first(f).label} (Common Data Set, nominal dollars).`;
  },
  sticker_price: (f) => (f.change ? `The published sticker price ${dollarSpan(f)} (IPEDS, nominal dollars).` : null),
  // D3: B. A public college's paragraph carries both prices when they span the same years.
  sticker_price_in_state: (f, _s, facts) => {
    if (!f.change) return null;
    const out = facts.get("sticker_price_out_of_state");
    const outClause = out && outEmbedded(f, out)
      ? out.change!.direction === "unchanged"
        ? `; the out-of-state sticker price held at ${t(last(out).display, out.id)}`
        : `; the out-of-state sticker price ${out.change!.direction === "up" ? "rose" : "fell"} from ${t(first(out).display, out.id)} to ${t(last(out).display, out.id)}`
      : "";
    return `The in-state sticker price ${dollarSpan(f)}${outClause} (IPEDS, nominal dollars).`;
  },
  // Said on its own when there is no in-state sentence over the same years to carry it.
  sticker_price_out_of_state: (f) => (f.change ? `The out-of-state sticker price ${dollarSpan(f)} (IPEDS, nominal dollars).` : null),
};

const ORDER = ["admit_rate", "applicants", "enrolled_share", "sat_submit", "act_submit", "retention", "sticker_price", "sticker_price_in_state", "sticker_price_out_of_state", "need_grant"];

export function scorecardSentence(facts: Map<string, Fact>): string | null {
  const net = facts.get("net_price"), earn = facts.get("earnings_10yr");
  if (!net && !earn) return null;
  const release = (net ?? earn)!.year_range;
  const parts = [
    net ? `an average net price of ${t(net.series[0].display, net.id)}` : null,
    earn ? `median earnings of ${t(earn.series[0].display, earn.id)} 10 years after entry` : null,
  ].filter(Boolean).join(" and ");
  return `College Scorecard's ${release} release shows ${parts}, counting only students who received federal aid.`;
}

const wordCount = (s: string) => s.replace(/\{[a-z0-9_]+\}/g, "").split(/\s+/).filter(Boolean).length;

/** The first sentence always names the school. */
export function namedOpener(sentence: string, name: string): string {
  if (sentence.startsWith(name)) return sentence;
  const the = /^University\b/.test(name) ? "the " : "";
  if (/^(The|Applications|Students|First-year|Among) /.test(sentence)) return `At ${the}${name}, ${sentence[0].toLowerCase()}${sentence.slice(1)}`;
  return `For ${the}${name}, ${sentence}`;
}

/**
 * Writer A: the admit rate (when it has a change) plus the top-ranked
 * change/steady signals, four sentences at most, in a fixed reading order,
 * then the Scorecard levels if the paragraph is still short; trimmed from the
 * lowest-ranked sentence to stay within MAX_WORDS (checks.ts). Held facts are never said.
 */
export function clauseComposer(sheet: FactSheet, signals: readonly Signal[]): string {
  const facts = new Map(sheet.facts.map((f) => [f.id, f]));
  const usable = signals.filter((s) => s.kind !== "level" && SENTENCES[s.fact_id] && !isHeldForReview(facts.get(s.fact_id)!)).map((s) => s.fact_id);
  const anchor = usable.includes("admit_rate") ? ["admit_rate"] : [];
  const picked = [...anchor, ...usable.filter((id) => !anchor.includes(id))].slice(0, 4);
  // A fact another picked sentence already carries is not said twice; one it does not carry keeps its own sentence.
  const ids = picked.filter((id) =>
    !(id === "applicants" && picked.includes("admit_rate") && appsEmbedded(facts.get("admit_rate"), facts.get("applicants"))) &&
    !(id === "sticker_price_out_of_state" && picked.includes("sticker_price_in_state") && outEmbedded(facts.get("sticker_price_in_state"), facts.get("sticker_price_out_of_state"))));
  const ranked = ids.map((id) => ({ id, text: SENTENCES[id](facts.get(id)!, sheet, facts) })).filter((x): x is { id: string; text: string } => Boolean(x.text));
  const ordered = () => [...ranked].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id)).map((x) => x.text);
  const note = sheet.combined_filing_note ? [sheet.combined_filing_note] : [];
  const sc = scorecardSentence(facts);
  const assemble = () => {
    const body = ordered();
    if (sc && wordCount([...body, sc, ...note].join(" ")) <= MAX_WORDS) body.push(sc);
    if (body.length) body[0] = namedOpener(body[0], sheet.name);
    return [...body, ...note];
  };
  let sentences = assemble();
  while (wordCount(sentences.join(" ")) > MAX_WORDS && ranked.length > 1) {
    ranked.pop();
    sentences = assemble();
  }
  return sentences.join(" ");
}
