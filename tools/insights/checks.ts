// PRD 041 deterministic code checks, production version.
//
// They run on the *tagged* draft: every number a writer prints carries the id
// of the fact it came from, right after it, as {fact_id} ("24%{admit_rate}").
// Tags are stripped only after the checks pass.
//
// Carries forward the spike's 18 rules (tools/insights/spike/checks.ts) and
// the four Rollout step 4 hardenings from the PR #626 round 2 review:
//   1. school_name_in_opening: the first sentence names the school.
//   2. Direction words after a fact's last tag are read too, up to the next
//      clause boundary, the next other-fact tag or the sentence end.
//   3. value_year_membership: a printed value must belong to a year printed
//      for that fact ("31% for fall 2025" when 31% was fall 2022 fails).
//   4. combined_filing_disclosure needs a multi-campus cue, so a stray
//      sentence about the campus is no longer exempt from quotable_sentence.

import type { Fact, FactSheet } from "./fact_sheet.ts";

export type Violation = { rule: string; sentence: string; detail: string };
export type CheckResult = { pass: boolean; violations: Violation[]; words: number; text: string };

/** #634: 45 to 115 words; two or three strong signals beat a padded fourth. Writer A trims to the same bound. */
export const MIN_WORDS = 45;
export const MAX_WORDS = 115;

export const RULES = {
  length: `${MIN_WORDS} to ${MAX_WORDS} words`,
  number_matches_fact: "every number is tagged and matches its fact, in the fact's unit",
  rate_change_in_points: "rate changes in points; % change only for counts and dollars",
  label_matches_fact: "the metric named in the sentence matches the tagged fact",
  year_in_fact_range: "every year printed belongs to a tagged fact in the sentence",
  monotonic_words: "'each year', 'every year', 'steadily' only when the fact is monotonic",
  dollar_basis: "dollar figures never claim inflation adjustment (the source line states nominal dollars once, #634)",
  source_has_years: "CDS and IPEDS mentions carry their year ranges",
  no_cross_source_joiner: "no 'over the same years' / 'meanwhile' joining sources with different spans",
  no_approximate_fractions: "no approximate fractions",
  need_grant_recipients: "need-based grant names who receives it (need-based aid recipients) and is never in a sticker-price sentence",
  scorecard_release_and_caveat: "Scorecard levels name College Scorecard and the federal-aid population without a shared year",
  banned_terms: "no banned product-voice terms or causal claims",
  unknown_fact: "tags name a fact in the sheet",
  quotable_sentence: "every sentence carries a tagged value and, except for Scorecard levels, a year",
  direction_matches_fact: "up/down words agree with the fact's direction, before or after its tags; no 'up 0%'",
  endpoint_order: "each endpoint value is paired with its own year",
  combined_filing_disclosure: "a combined-campus filer says its CDS covers more than one campus",
  school_name_in_opening: "the opening sentence names the school",
  value_year_membership: "a printed value belongs to a year printed for the same fact",
  stock_phrases: "no stock attribution ('per the Common Data Set for', 'according to the Common Data Set for'); #634",
} as const;

export type Rule = keyof typeof RULES;

/** Plain-English patterns that name each fact's metric. */
export const LABEL_PATTERNS: Record<string, RegExp> = {
  admit_rate: /\badmit(?:ted|s)?\b.*\bapplicants?\b|\bapplicants?\b.*\badmit(?:ted)?\b|acceptance rate/i,
  // "share of admitted students who enrolled", "admitted students enrolled", "enrolled ... of those admitted"; never "yield" (banned).
  enrolled_share: /\badmitted students?\b.*\benroll(?:ed|ing)\b|\benroll(?:ed|ing)\b.*\badmitted\b/i,
  applicants: /\bappli(?:cations|cants)\b/i,
  sat_submit: /\bSAT\b/,
  act_submit: /\bACT\b/,
  retention: /\breturn(?:ed|ing)?\b.*\b(?:second|sophomore) year\b|\bfirst-year students?\b.*\breturn/i,
  need_grant: /\bneed-based grant\b/i,
  sticker_price: /\bsticker price\b/i,
  // D3: B. Each public price names itself as a sticker price, so "in-state tuition" next to
  // "the out-of-state sticker price" in one sentence still fails.
  sticker_price_in_state: /\bin-state sticker price\b|\bsticker price\b[^.;]*\bin-state\b/i,
  sticker_price_out_of_state: /\bout-of-state sticker price\b|\bsticker price\b[^.;]*\bout-of-state\b/i,
  net_price: /\bnet price\b/i,
  earnings_10yr: /\bearnings\b.*\b(?:10 years|ten years|a decade) after entry\b|\b(?:10 years|ten years|a decade) after entry\b.*\bearnings\b/i,
};

const SOURCE_MENTION = /\b(Common Data Set|IPEDS|College Scorecard|Scorecard|federal (?:data|records|figures))\b/i;
const MONOTONIC_WORDS = /\b(each year|every year|steadily|year after year|consistently|continuously|year over year)\b/i;
const JOINERS = /\b(over the same (?:years|period|span|time)|meanwhile|at the same time|during the same (?:years|period)|in that time|over that period|in the same years)\b/i;
const FRACTIONS = /\b(?:a|one|two|three)[- ](?:third|quarter|half|fifth|tenth)s?\b|\bhalf\b|(?<![\d,.$])\d{1,2} (?:in|out of) \d{1,3}\b(?![\d,])|\b(?:one|two|three|four|five|six|seven|eight|nine) (?:in|out of) (?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|hundred|\d+)\b|\b(?:majority|minority)\b|\b(?:doubled|tripled|halved)\b/i;
/** #634: stock attributions the source line under the paragraph makes redundant. */
const STOCK_PHRASES = /\b(?:per|according to) the Common Data Set for\b/i;
/** #634: every dollar figure is nominal; a claim of adjustment is false. */
const FALSE_DOLLAR_BASIS = /\b(?:inflation[- ]adjusted|adjusted for inflation|(?:real|constant)[- ]dollars?|in real terms)\b/i;
/** #634: who receives the average need-based grant. */
const NEED_GRANT_RECIPIENTS = /\breceiv(?:e|es|ed|ing) (?:need-based (?:aid|financial aid)|financial aid)\b|\bneed-based (?:aid|financial aid) recipients?\b|\brecipients? of need-based (?:aid|financial aid)\b|\bstudents with (?:financial )?need\b/i;
const BANNED = /\b(yield|draw rate|carnegie|struggling|elite|because|in response to|due to|as a result|thanks to)\b/i;
const TREND_WORDS = /\b(rose|risen|fell|fallen|increased?|decreased?|grew|grown|dropped|climbed|declined|up|down)\b/i;
/** pr626-r2 #4: a disclosure must say more than one campus is covered. */
const MULTI_CAMPUS_CUE = /\b(?:campuses|together|both|more than one campus|combined)\b/i;
/** pr628-r1: and a cue that it is about the filing or its figures ("both campus dining halls" is not a disclosure). */
const FILING_CUE = /\b(?:common data set|cds|filing|files|report|figures|numbers|data)\b/i;

const NUMBER = /(\$)?(\d[\d,]*\d|\d)(\.\d+)?(%)?(?:\{([a-z0-9_]+)\})?( percent\b| percentage points?\b| points?\b)?/g;
const YEAR = /\b((?:19|20)\d{2})(?:[–-](\d{2}))?\b/g;

export const stripTags = (text: string) => text.replace(/\{[a-z0-9_]+\}/g, "");

export function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z"(])/).map((s) => s.trim()).filter(Boolean);
}

const norm = (s: string) => s.replace(/-/g, "–");

/** Year tokens one point's label prints: "fall 2022" → {2022}; "2022–23" → {2022, 2022–23}. */
function labelYears(label: string): string[] {
  const out: string[] = [];
  for (const m of label.matchAll(/(\d{4})(?:–(\d{2}))?/g)) { out.push(m[1]); if (m[2]) out.push(`${m[1]}–${m[2]}`); }
  return out;
}

function factYears(f: Fact): Set<string> {
  return new Set(f.series.flatMap((p) => labelYears(p.label)));
}

const UP_WORDS = /\b(up|rose|risen|rising|grew|grown|growing|increased?|increasing|climbed|climbing|higher|gained|jumped)\b/i;
const DOWN_WORDS = /\b(down|fell|fallen|falling|dropped|declined?|declining|decreased?|decreasing|lower|slipped|shrank)\b/i;
const ZERO_MOVE = /\b(?:up|down|rose|fell|increased|decreased)\s+(?:by\s+)?0(?:\.0)?(?:%|\{[a-z0-9_]+\}(?:%| points?)|\s+points?)/i;

/**
 * Where a fact's trailing context ends: the first clause boundary after its
 * last tag. A comma, semicolon, colon or parenthesis, or "while", "whereas",
 * "but", or an "and" that starts a new subject. "and declined" continues the
 * same clause (same subject), so it is read.
 */
function clauseEnd(text: string, from: number): number {
  const rest = text.slice(from);
  return from + clauseBoundary(rest);
}

function clauseBoundary(rest: string): number {
  const boundary = /[,;:(]|\b(?:while|whereas|but|compared)\b|\band\b(?!\s+(?:then\s+)?(?:up|rose|risen|grew|increased|climbed|gained|jumped|down|fell|dropped|declined|decreased|slipped|shrank)\b)/i.exec(rest);
  return boundary ? boundary.index : rest.length;
}

/**
 * pr628-r1: when no other fact is tagged later in the sentence, the fact's
 * context runs to the source note's "(" (or the sentence end), so
 * "..., declining (IPEDS)" and "... and ended lower" are read. An explicit
 * contrast ("while", "whereas", "but") still starts another subject's clause.
 */
function tailEnd(text: string, from: number): number {
  const rest = text.slice(from);
  const stop = /\(|\b(?:while|whereas|but)\b/i.exec(rest);
  return stop ? from + stop.index : text.length;
}

/**
 * Direction words agree with each tagged change fact, and two endpoint values
 * sit in the same order as their years. A fact's context runs from the end of
 * the previous other-fact tag to the first clause boundary after its own last
 * tag (or the next other-fact tag, whichever is first): pr626-r2 #2.
 */
function checkDirectionAndEndpoints(raw: string, plain: string, tagged: Fact[], v: (rule: Rule, sentence: string, detail: string) => void) {
  if (ZERO_MOVE.test(raw)) v("direction_matches_fact", plain, `"${raw.match(ZERO_MOVE)![0].replace(/\{[a-z0-9_]+\}/g, "")}" for a change that rounds to zero`);
  const occurrences = [...raw.matchAll(/\{([a-z0-9_]+)\}/g)].map((m) => ({ id: m[1], start: m.index, end: m.index + m[0].length }));
  for (const f of new Map(tagged.map((x) => [x.id, x])).values()) {
    if (f.level_only || !f.change) continue;
    const mine = occurrences.filter((o) => o.id === f.id);
    const firstMine = mine[0].start, lastMine = mine[mine.length - 1].end;
    const prevOther = occurrences.filter((o) => o.id !== f.id && o.end <= firstMine).pop();
    const nextOther = occurrences.find((o) => o.id !== f.id && o.start >= lastMine);
    // The number before the next other-fact tag belongs to that fact: stop before it.
    const nextOtherNumber = nextOther ? raw.slice(0, nextOther.start).search(/\$?[\d,.]+%?$/) : -1;
    const end = nextOther ? Math.min(clauseEnd(raw, lastMine), nextOtherNumber >= 0 ? nextOtherNumber : raw.length) : tailEnd(raw, lastMine);
    const ctx = stripTags(raw.slice(prevOther ? prevOther.end : 0, Math.max(end, lastMine)));
    const up = UP_WORDS.test(ctx), down = DOWN_WORDS.test(ctx);
    const dir = f.change.direction;
    if (up && dir !== "up") v("direction_matches_fact", plain, `"${ctx.match(UP_WORDS)![0]}" but ${f.id} is ${dir}`);
    if (down && dir !== "down") v("direction_matches_fact", plain, `"${ctx.match(DOWN_WORDS)![0]}" but ${f.id} is ${dir}`);

    const from = f.change.from, to = f.change.to;
    if (from.display === to.display) continue;
    const valAt = (d: string) => raw.indexOf(`${d}{${f.id}}`);
    const yearAt = (label: string) => { const m = label.match(/\d{4}(?:–\d{2})?/); return m ? raw.indexOf(m[0]) : -1; };
    const fv = valAt(from.display), tv = valAt(to.display), fy = yearAt(from.label), ty = yearAt(to.label);
    if (fv < 0 || tv < 0 || fy < 0 || ty < 0 || fy === ty) continue;
    if ((fv < tv) !== (fy < ty)) v("endpoint_order", plain, `${f.id}: ${from.display} belongs to ${from.label} and ${to.display} to ${to.label}, but the sentence pairs them the other way`);
  }
}

/**
 * pr626-r2 #3: every level value printed for a fact must belong to one of the
 * years printed for that fact in the same sentence. Catches a single endpoint
 * next to the wrong year, which endpoint_order (two endpoints) cannot see.
 */
function checkValueYearMembership(raw: string, plain: string, tagged: Fact[], printedYears: Set<string>, v: (rule: Rule, sentence: string, detail: string) => void) {
  for (const f of new Map(tagged.map((x) => [x.id, x])).values()) {
    if (f.level_only) continue;
    const yearsForFact = [...printedYears].filter((y) => factYears(f).has(y));
    if (yearsForFact.length === 0) continue;
    const re = new RegExp(`(\\$?[\\d,]+(?:\\.\\d+)?%?)\\{${f.id}\\}`, "g");
    const matches = [...raw.matchAll(re)];
    // Year tokens this fact prints, with positions, for the one-value case below.
    const yearTokens = [...raw.matchAll(YEAR)].map((y) => ({ text: norm(y[0]), at: y.index })).filter((y) => factYears(f).has(y.text) || factYears(f).has(y.text.slice(0, 4)));
    const levelValues = new Set(matches.map((m) => m[1]).filter((d) => f.series.some((p) => p.display === d)));
    for (const m of matches) {
      const shown = m[1];
      // Unit words ("7{admit_rate} points") and changes ("34%{applicants}") are not levels.
      const after = raw.slice(m.index + m[0].length);
      if (/^\s*(?:percentage )?points?\b/.test(after)) continue;
      if (f.change && (shown === f.change.display || shown === f.change.absoluteDisplay)) {
        if (!f.series.some((p) => p.display === shown)) continue;
      }
      const points = f.series.filter((p) => p.display === shown);
      if (points.length === 0) continue; // number_matches_fact reports values that are no level at all
      if (!points.some((p) => labelYears(p.label).some((y) => yearsForFact.includes(y)))) {
        v("value_year_membership", plain, `${shown} is ${f.id} for ${points.map((p) => p.label).join(", ")}, not ${yearsForFact.join(" or ")}`);
        continue;
      }
      // pr628-r1: one level printed beside two of the fact's years ("31% for fall 2025, compared with fall 2022"):
      // the year it is read with (the next one in its clause, else the one before it in its clause) must be its own.
      if (levelValues.size === 1 && new Set(yearTokens.map((y) => y.text.slice(0, 4))).size >= 2) {
        const valueEnd = m.index + m[0].length;
        const clauseStop = valueEnd + clauseBoundary(raw.slice(valueEnd));
        const clauseStart = Math.max(0, ...[...raw.slice(0, m.index).matchAll(/[,;:(]|\b(?:while|whereas|but|compared)\b/gi)].map((b) => b.index + b[0].length));
        // Only a year in the value's own clause; a year in another fact's clause says nothing about this value.
        const near = yearTokens.find((y) => y.at >= valueEnd && y.at < clauseStop) ?? [...yearTokens].reverse().find((y) => y.at < m.index && y.at >= clauseStart);
        const own = new Set(points.flatMap((p) => labelYears(p.label)));
        if (near && !own.has(near.text) && !own.has(near.text.slice(0, 4))) {
          v("value_year_membership", plain, `${shown} is ${f.id} for ${points.map((p) => p.label).join(", ")}, but the sentence reads it with ${near.text}`);
        }
      }
    }
  }
}

const nameKey = (s: string) => s.toLowerCase().replace(/[–—‐-]/g, "-").replace(/[’']/g, "'").replace(/\s+/g, " ").replace(/^the /, "").trim();

/** pr626-r2 / D1: the first sentence names the school (dash and leading "the" differences allowed). */
export function opensWithSchoolName(firstSentence: string, name: string): boolean {
  return nameKey(firstSentence).includes(nameKey(name));
}

export type WordBounds = { min: number; max: number };

export type CheckOptions = {
  /** Run the #634 stock_phrases rule (default true). compare_arms.ts turns it off for Arm A: the 06fce655 checks had no such rule. */
  checkStockPhrases?: boolean;
};

/**
 * `bounds` overrides the length rule only (compare_arms.ts scores the legacy
 * prompt against its own 60–120); `options` can turn off rules the legacy
 * prompt was never held to.
 */
export function checkDraft(tagged: string, sheet: FactSheet, bounds: WordBounds = { min: MIN_WORDS, max: MAX_WORDS }, options: CheckOptions = {}): CheckResult {
  const checkStockPhrases = options.checkStockPhrases !== false;
  const facts = new Map(sheet.facts.map((f) => [f.id, f]));
  const violations: Violation[] = [];
  const v = (rule: Rule, sentence: string, detail: string) => violations.push({ rule, sentence, detail });
  const text = stripTags(tagged).replace(/\s+/g, " ").trim();
  const words = text.split(" ").filter(Boolean).length;
  if (words < bounds.min || words > bounds.max) v("length", "", `${words} words`);

  const sentences = splitSentences(tagged);
  const allTagged = new Set<string>();

  // Combined-campus filers must say so; the disclosure carries no figures and a multi-campus cue.
  const isDisclosure = (plain: string) =>
    Boolean(sheet.combined_filing_note) && /\bcampus(?:es)?\b/i.test(plain) && MULTI_CAMPUS_CUE.test(plain) && FILING_CUE.test(plain) && !/\d/.test(plain);

  // pr635-r3: prompt rule 14 lets the combined-campus disclosure open the paragraph, and it may name the
  // filer ("Fairleigh Dickinson University") rather than the campus. Then the first sentence with figures
  // may carry the school's own name instead. Any other opening must name the school itself.
  const opener = sentences.length ? stripTags(sentences[0]) : "";
  const firstFigures = sentences.length && isDisclosure(opener) ? sentences.find((s) => !isDisclosure(stripTags(s))) : undefined;
  const named = opensWithSchoolName(opener, sheet.name) || (firstFigures != null && opensWithSchoolName(stripTags(firstFigures), sheet.name));
  if (!sentences.length || !named) {
    v("school_name_in_opening", opener, `opening sentence${firstFigures != null ? " (a campus disclosure) and the first sentence with figures do" : " does"} not name "${sheet.name}"`);
  }
  if (sheet.combined_filing_note && !sentences.some((s) => isDisclosure(stripTags(s)))) {
    v("combined_filing_disclosure", "", "combined-campus filer without the campus disclosure");
  }

  for (const raw of sentences) {
    const plain = stripTags(raw);
    if (isDisclosure(plain)) {
      if (BANNED.test(plain)) v("banned_terms", plain, `"${plain.match(BANNED)![0]}"`);
      if (plain.includes("—")) v("banned_terms", plain, "em dash");
      continue;
    }
    const tags = [...raw.matchAll(/\{([a-z0-9_]+)\}/g)].map((m) => m[1]);
    const taggedFacts = tags.map((t) => facts.get(t)).filter((f): f is Fact => Boolean(f));
    for (const t of tags) {
      if (!facts.has(t)) v("unknown_fact", plain, `{${t}}`);
      allTagged.add(t);
    }

    // PRD 050 step 3 only. Until each metric has its own verified period,
    // require a separate sentence so legitimate CDS/IPEDS years stay mandatory.
    const scorecardOnly = taggedFacts.length > 0 && taggedFacts.every((f) => f.source === "scorecard");
    // Years first, so a year is never read as a count.
    const yearSpans: [number, number][] = [];
    const printedYears = new Set<string>();
    const allowedYears = new Set(taggedFacts.flatMap((f) => [...factYears(f)]));
    for (const m of raw.matchAll(YEAR)) {
      const before = raw.slice(Math.max(0, m.index - 1), m.index);
      const rest = raw.slice(m.index + m[0].length);
      if (before === "$" || before === "," || /^(?:%|\{|,\d|\.\d|\d)/.test(rest)) continue;
      yearSpans.push([m.index, m.index + m[0].length]);
      const label = m[2] ? norm(`${m[1]}-${m[2]}`) : m[1];
      printedYears.add(label);
      if (m[2]) printedYears.add(m[1]);
      if (!allowedYears.has(label)) v("year_in_fact_range", plain, `${m[0]} is not in the year range of a tagged fact`);
    }
    const inYear = (i: number) => yearSpans.some(([a, b]) => i >= a && i < b);
    if (!tags.length) v("quotable_sentence", plain, "no tagged value");
    if (!scorecardOnly && !yearSpans.length) v("quotable_sentence", plain, "no year");

    for (const m of raw.matchAll(NUMBER)) {
      if (inYear(m.index)) continue;
      const [, dollar, whole, frac, pctSign, tag, word] = m;
      const num = `${whole}${frac ?? ""}`;
      const unitRaw = pctSign ?? word;
      const prev = raw[m.index - 1] ?? " ";
      if (/[A-Za-z]/.test(prev)) continue;
      if (!dollar && !unitRaw && /^\s*years? after\b/.test(raw.slice(m.index + m[0].length)) && num === "10") continue;
      const unit = dollar ? "$" : (unitRaw ?? "").trim().replace(/^percentage /, "");
      const shown = dollar ? `$${num}` : num;
      if (!tag) { v("number_matches_fact", plain, `${m[0].trim()} has no fact tag`); continue; }
      const f = facts.get(tag);
      if (!f) continue;
      const levels = new Set(f.series.map((p) => p.display));
      const relative = f.change && f.change.unit === "percent" ? f.change.display : null;
      if (unit === "%" || unit === "percent") {
        if (f.unit === "percent") {
          if (f.change && `${num}` === f.change.display && !levels.has(`${num}%`)) v("rate_change_in_points", plain, `${num}% for a rate change; use points`);
          else if (!levels.has(`${num}%`)) v("number_matches_fact", plain, `${num}% is not a value of ${tag}`);
        } else if (relative !== `${num}%`) {
          v("number_matches_fact", plain, `${num}% is not the change of ${tag}`);
        }
      } else if (unit === "points" || unit === "point") {
        if (f.unit !== "percent") v("rate_change_in_points", plain, `points used for ${f.unit} fact ${tag}`);
        else if (!f.change || f.change.display !== num) v("number_matches_fact", plain, `${num} points is not the change of ${tag}`);
      } else if (unit === "$") {
        if (f.unit !== "dollars") v("number_matches_fact", plain, `${shown} tagged with non-dollar fact ${tag}`);
        else if (!levels.has(shown) && f.change?.absoluteDisplay !== shown) v("number_matches_fact", plain, `${shown} is not a value of ${tag}`);
      } else {
        if (f.unit !== "count") v("number_matches_fact", plain, `${num} has no unit for ${f.unit} fact ${tag}`);
        else if (!levels.has(num) && f.change?.absoluteDisplay !== num) v("number_matches_fact", plain, `${num} is not a value of ${tag}`);
      }
    }

    for (const f of new Map(taggedFacts.map((x) => [x.id, x])).values()) {
      const pat = LABEL_PATTERNS[f.id];
      if (pat && !pat.test(plain)) v("label_matches_fact", plain, `tagged ${f.id} but the sentence does not name "${f.label}"`);
    }
    // web/VOICE.md product labels (D3: B): private prices are not in-state; public prices say "sticker price".
    if (taggedFacts.some((f) => f.id === "sticker_price") && /\b(?:in-state|out-of-state)\b/i.test(plain)) {
      v("label_matches_fact", plain, "private published sticker price described as in-state or out-of-state");
    }
    if (taggedFacts.some((f) => f.id === "sticker_price_in_state" || f.id === "sticker_price_out_of_state") && !/\bsticker price\b/i.test(plain)) {
      v("label_matches_fact", plain, "public price sentence does not say \"sticker price\"");
    }
    if (taggedFacts.some((f) => f.id === "sat_submit" || f.id === "act_submit") && /\badmit(?:s|ted)?\b/i.test(plain)) {
      v("label_matches_fact", plain, "test-submission share described in terms of admits");
    }
    if (/\bsticker price\b/i.test(plain) && taggedFacts.length && !taggedFacts.some((f) => f.id.startsWith("sticker_price"))) {
      v("label_matches_fact", plain, "names sticker price but no sticker-price fact is tagged");
    }

    if (MONOTONIC_WORDS.test(plain)) {
      const trends = taggedFacts.filter((f) => !f.level_only);
      if (trends.length === 0 || trends.some((f) => !f.monotonic)) {
        v("monotonic_words", plain, `"${plain.match(MONOTONIC_WORDS)![0]}" but ${trends.filter((f) => !f.monotonic).map((f) => f.id).join(", ") || "no tagged trend"} is not monotonic`);
      }
    }

    // #634: the source line under the paragraph says "nominal dollars" once, so a sentence need not.
    // Every figure is nominal, so any claim of inflation adjustment is false.
    if (FALSE_DOLLAR_BASIS.test(plain)) v("dollar_basis", plain, `"${plain.match(FALSE_DOLLAR_BASIS)![0]}" but every dollar figure is nominal`);

    checkDirectionAndEndpoints(raw, plain, taggedFacts, v);
    checkValueYearMembership(raw, plain, taggedFacts, printedYears, v);

    if (!scorecardOnly && SOURCE_MENTION.test(plain) && yearSpans.length === 0) v("source_has_years", plain, "source named without its years");
    if (FRACTIONS.test(plain)) v("no_approximate_fractions", plain, `"${plain.match(FRACTIONS)![0]}"`);

    if (taggedFacts.some((f) => f.id === "need_grant")) {
      if (!NEED_GRANT_RECIPIENTS.test(plain)) v("need_grant_recipients", plain, "need-based grant without naming who receives it (for example 'need-based aid recipients')");
    }
    if (/need-based grant/i.test(plain) && (/\bsticker price\b|cost of attendance/i.test(plain) || taggedFacts.some((f) => f.id.startsWith("sticker_price")))) {
      v("need_grant_recipients", plain, "need-based grant in the same sentence as sticker price");
    }

    if (taggedFacts.some((f) => f.source === "scorecard") || /\bScorecard\b/i.test(plain)) {
      if (!scorecardOnly || /\b(Common Data Set|CDS|IPEDS)\b/i.test(plain)) v("scorecard_release_and_caveat", plain, "keep Scorecard figures separate from other sources");
      if (yearSpans.length) v("scorecard_release_and_caveat", plain, "omit the unverified Scorecard year");
      if (!/\bCollege Scorecard\b/i.test(plain)) v("scorecard_release_and_caveat", plain, "College Scorecard not named");
      if (!/federal (?:student )?(?:aid|loans?|grants?)/i.test(plain)) v("scorecard_release_and_caveat", plain, "federal-aid caveat missing");
      if (TREND_WORDS.test(plain)) v("scorecard_release_and_caveat", plain, `trend word "${plain.match(TREND_WORDS)![0]}" on a level-only Scorecard figure`);
    }

    if (BANNED.test(plain)) v("banned_terms", plain, `"${plain.match(BANNED)![0]}"`);
    if (plain.includes("—")) v("banned_terms", plain, "em dash (web/VOICE.md)");
    if (checkStockPhrases && STOCK_PHRASES.test(plain)) v("stock_phrases", plain, `"${plain.match(STOCK_PHRASES)![0]}"`);
  }

  const spans = new Set([...allTagged].map((t) => facts.get(t)).filter(Boolean).map((f) => `${f!.source}:${f!.year_range}`));
  const sourcesUsed = new Set([...spans].map((s) => s.split(":")[0]));
  const ranges = new Set([...spans].map((s) => s.slice(s.indexOf(":") + 1)));
  for (const raw of sentences) {
    const plain = stripTags(raw);
    if (JOINERS.test(plain) && (sourcesUsed.size > 1 || ranges.size > 1)) {
      v("no_cross_source_joiner", plain, `"${plain.match(JOINERS)![0]}" across spans ${[...ranges].join(" | ")}`);
    }
  }

  return { pass: violations.length === 0, violations, words, text };
}

