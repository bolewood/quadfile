// PRD 041 rev 3 deterministic code checks. They run on the *tagged* draft:
// every number a writer prints carries the id of the fact it came from,
// written right after it as {fact_id} (e.g. "24%{admit_rate}"). Tags are
// stripped only after the checks pass.

import type { Fact, FactSheet } from "./factsheet.ts";

export type Violation = { rule: string; sentence: string; detail: string };
export type CheckResult = { pass: boolean; violations: Violation[]; words: number; text: string };

export const RULES = {
  length: "60 to 120 words",
  number_matches_fact: "every number is tagged and matches its fact, in the fact's unit",
  rate_change_in_points: "rate changes in points; % change only for counts and dollars",
  label_matches_fact: "the metric named in the sentence matches the tagged fact",
  year_in_fact_range: "every year printed belongs to a tagged fact in the sentence",
  monotonic_words: "'each year', 'every year', 'steadily' only when the fact is monotonic",
  dollar_basis: "dollar trends say nominal or inflation-adjusted",
  source_has_years: "every source mention carries its own year range",
  no_cross_source_joiner: "no 'over the same years' / 'meanwhile' joining sources with different spans",
  no_approximate_fractions: "no approximate fractions",
  need_grant_recipients: "need-based grant names who receives it and is never in a sticker-price sentence",
  scorecard_release_and_caveat: "Scorecard figures name the release and the federal-aid caveat; level only",
  banned_terms: "no banned product-voice terms or causal claims",
  unknown_fact: "tags name a fact in the sheet",
  quotable_sentence: "every sentence carries a tagged value and a year (PRD 041 quotable sentences)",
  direction_matches_fact: "up/down words agree with the fact's direction; no 'up 0%' or 'down 0 points'",
  endpoint_order: "each endpoint value is paired with its own year",
  combined_filing_disclosure: "a combined-campus filer says its CDS covers more than one campus",
} as const;

export type Rule = keyof typeof RULES;

/** Plain-English patterns that name each fact's metric. */
export const LABEL_PATTERNS: Record<string, RegExp> = {
  admit_rate: /\badmit(?:ted|s)?\b.*\bapplicants?\b|\bapplicants?\b.*\badmit(?:ted)?\b|acceptance rate/i,
  enrolled_share: /\badmitted students?\b.*\benrolled\b|\benrolled\b.*\badmitted\b/i,
  applicants: /\bappli(?:cations|cants)\b/i,
  sat_submit: /\bSAT\b/,
  act_submit: /\bACT\b/,
  retention: /\breturn(?:ed|ing)?\b.*\b(?:second|sophomore) year\b|\bfirst-year students?\b.*\breturn/i,
  need_grant: /\bneed-based grant\b/i,
  sticker_price: /\bsticker price\b/i,
  sticker_price_in_state: /\bin-state\b.*\bsticker price\b|\bsticker price\b.*\bin-state\b|\bin-state\b/i,
  sticker_price_out_of_state: /\bout-of-state\b/i,
  net_price: /\bnet price\b/i,
  // The whole label: "median earnings ... 10 years after entry" (dropping the horizon changes the meaning).
  earnings_10yr: /\bearnings\b.*\b(?:10 years|ten years|a decade) after entry\b|\b(?:10 years|ten years|a decade) after entry\b.*\bearnings\b/i,
};

const SOURCE_MENTION = /\b(Common Data Set|IPEDS|College Scorecard|Scorecard|federal (?:data|records|figures))\b/i;
const MONOTONIC_WORDS = /\b(each year|every year|steadily|year after year|consistently|continuously|year over year)\b/i;
const JOINERS = /\b(over the same (?:years|period|span|time)|meanwhile|at the same time|during the same (?:years|period)|in that time|over that period|in the same years)\b/i;
const FRACTIONS = /\b(?:a|one|two|three)[- ](?:third|quarter|half|fifth|tenth)s?\b|\bhalf\b|(?<![\d,.$])\d{1,2} (?:in|out of) \d{1,3}\b(?![\d,])|\b(?:one|two|three|four|five|six|seven|eight|nine) (?:in|out of) (?:ten|five|four|three|\d+)\b|\b(?:majority|minority)\b|\b(?:doubled|tripled|halved)\b/i;
const BANNED = /\b(yield|draw rate|carnegie|struggling|elite|because|in response to|due to|as a result|thanks to)\b/i;
const TREND_WORDS = /\b(rose|risen|fell|fallen|increased?|decreased?|grew|grown|dropped|climbed|declined|up|down)\b/i;

// number, optional %, optional {tag}, optional unit word ("7{admit_rate} points").
const NUMBER = /(\$)?(\d[\d,]*\d|\d)(\.\d+)?(%)?(?:\{([a-z0-9_]+)\})?( percent\b| percentage points?\b| points?\b)?/g;
const YEAR = /\b((?:19|20)\d{2})(?:[–-](\d{2}))?\b/g;

export const stripTags = (text: string) => text.replace(/\{[a-z0-9_]+\}/g, "");

export function splitSentences(text: string): string[] {
  return text.split(/(?<=[.!?])\s+(?=[A-Z"(])/).map((s) => s.trim()).filter(Boolean);
}

const norm = (s: string) => s.replace(/-/g, "–");

/** Years a fact covers, as printed: "2022", "2022–23". */
function factYears(f: Fact): Set<string> {
  const out = new Set<string>();
  for (const p of f.series) {
    for (const m of p.label.matchAll(/(\d{4})(?:–(\d{2}))?/g)) { out.add(m[1]); if (m[2]) out.add(`${m[1]}–${m[2]}`); }
  }
  return out;
}

const UP_WORDS = /\b(up|rose|risen|rising|grew|grown|growing|increased?|increasing|climbed|climbing|higher|gained|jumped)\b/i;
const DOWN_WORDS = /\b(down|fell|fallen|falling|dropped|declined?|declining|decreased?|decreasing|lower|slipped|shrank)\b/i;
const ZERO_MOVE = /\b(?:up|down|rose|fell|increased|decreased)\s+(?:by\s+)?0(?:\.0)?(?:%|\{[a-z0-9_]+\}(?:%| points?)|\s+points?)/i;

/**
 * Direction words must agree with each tagged change fact's direction, and
 * two endpoint values must sit in the same order as their years. A fact's
 * context runs from the end of the previous other-fact tag to its own last tag.
 */
function checkDirectionAndEndpoints(raw: string, plain: string, tagged: Fact[], v: (rule: Rule, sentence: string, detail: string) => void) {
  if (ZERO_MOVE.test(raw)) v("direction_matches_fact", plain, `"${raw.match(ZERO_MOVE)![0].replace(/\{[a-z0-9_]+\}/g, "")}" for a change that rounds to zero`);
  const tagRe = /\{([a-z0-9_]+)\}/g;
  const occurrences = [...raw.matchAll(tagRe)].map((m) => ({ id: m[1], start: m.index, end: m.index + m[0].length }));
  for (const f of new Map(tagged.map((x) => [x.id, x])).values()) {
    if (f.level_only || !f.change) continue;
    const mine = occurrences.filter((o) => o.id === f.id);
    const firstMine = mine[0].start;
    const prevOther = occurrences.filter((o) => o.id !== f.id && o.end <= firstMine).pop();
    const ctx = stripTags(raw.slice(prevOther ? prevOther.end : 0, mine[mine.length - 1].end));
    const up = UP_WORDS.test(ctx), down = DOWN_WORDS.test(ctx);
    const dir = f.change.direction;
    if (up && dir !== "up") v("direction_matches_fact", plain, `"${ctx.match(UP_WORDS)![0]}" but ${f.id} is ${dir}`);
    if (down && dir !== "down") v("direction_matches_fact", plain, `"${ctx.match(DOWN_WORDS)![0]}" but ${f.id} is ${dir}`);

    // Endpoint order: from-value before to-value exactly when from-year comes before to-year.
    const from = f.change.from, to = f.change.to;
    if (from.display === to.display) continue;
    const valAt = (d: string) => raw.indexOf(`${d}{${f.id}}`);
    const yearAt = (label: string) => { const m = label.match(/\d{4}(?:–\d{2})?/); return m ? raw.indexOf(m[0]) : -1; };
    const fv = valAt(from.display), tv = valAt(to.display), fy = yearAt(from.label), ty = yearAt(to.label);
    if (fv < 0 || tv < 0 || fy < 0 || ty < 0 || fy === ty) continue;
    if ((fv < tv) !== (fy < ty)) v("endpoint_order", plain, `${f.id}: ${from.display} belongs to ${from.label} and ${to.display} to ${to.label}, but the sentence pairs them the other way`);
  }
}

export function checkDraft(tagged: string, sheet: FactSheet): CheckResult {
  const facts = new Map(sheet.facts.map((f) => [f.id, f]));
  const violations: Violation[] = [];
  const v = (rule: Rule, sentence: string, detail: string) => violations.push({ rule, sentence, detail });
  const text = stripTags(tagged).replace(/\s+/g, " ").trim();
  const words = text.split(" ").filter(Boolean).length;
  if (words < 60 || words > 120) v("length", "", `${words} words`);

  const sentences = splitSentences(tagged);
  const allTagged = new Set<string>();

  // Combined-campus filers must say so; the disclosure sentence carries no figures.
  const isDisclosure = (plain: string) => Boolean(sheet.combined_filing_note) && /\bcampus(?:es)?\b/i.test(plain) && !/\d/.test(plain);
  if (sheet.combined_filing_note && !sentences.some((s) => isDisclosure(stripTags(s)))) {
    v("combined_filing_disclosure", "", "combined-campus filer without the campus disclosure");
  }

  for (const raw of sentences) {
    const plain = stripTags(raw);
    if (isDisclosure(plain)) {
      // Exempt from quotable_sentence and source_has_years; still voice-checked.
      if (BANNED.test(plain)) v("banned_terms", plain, `"${plain.match(BANNED)![0]}"`);
      if (plain.includes("—")) v("banned_terms", plain, "em dash");
      continue;
    }
    const tags = [...raw.matchAll(/\{([a-z0-9_]+)\}/g)].map((m) => m[1]);
    const tagged = tags.map((t) => facts.get(t)).filter((f): f is Fact => Boolean(f));
    for (const t of tags) {
      if (!facts.has(t)) v("unknown_fact", plain, `{${t}}`);
      allTagged.add(t);
    }

    // Years first, so a year is never read as a count.
    const yearSpans: [number, number][] = [];
    const allowedYears = new Set(tagged.flatMap((f) => [...factYears(f)]));
    for (const m of raw.matchAll(YEAR)) {
      const before = raw.slice(Math.max(0, m.index - 1), m.index);
      const rest = raw.slice(m.index + m[0].length);
      if (before === "$" || before === "," || /^(?:%|\{|,\d|\.\d|\d)/.test(rest)) continue;
      yearSpans.push([m.index, m.index + m[0].length]);
      const label = m[2] ? norm(`${m[1]}-${m[2]}`) : m[1];
      if (!allowedYears.has(label)) v("year_in_fact_range", plain, `${m[0]} is not in the year range of a tagged fact`);
    }
    const inYear = (i: number) => yearSpans.some(([a, b]) => i >= a && i < b);
    // PRD 041 "Quotable sentences": each sentence carries a value and its years.
    if (!tags.length) v("quotable_sentence", plain, "no tagged value");
    if (!yearSpans.length) v("quotable_sentence", plain, "no year");

    for (const m of raw.matchAll(NUMBER)) {
      if (inYear(m.index)) continue;
      const [, dollar, whole, frac, pctSign, tag, word] = m;
      const num = `${whole}${frac ?? ""}`;
      const unitRaw = pctSign ?? word;
      // Ignore digits glued to a word (e.g. "B22", "first-years" has none) and the 10 in "10 years after entry".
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

    for (const f of new Map(tagged.map((x) => [x.id, x])).values()) {
      const pat = LABEL_PATTERNS[f.id];
      if (pat && !pat.test(plain)) v("label_matches_fact", plain, `tagged ${f.id} but the sentence does not name "${f.label}"`);
    }
    // Product-voice label rules (web/VOICE.md): a private school's price is not in-state;
    // public prices say "sticker price"; test-submission shares are not about admits.
    if (tagged.some((f) => f.id === "sticker_price") && /\b(?:in-state|out-of-state)\b/i.test(plain)) {
      v("label_matches_fact", plain, "private published sticker price described as in-state or out-of-state");
    }
    if (tagged.some((f) => f.id === "sticker_price_in_state" || f.id === "sticker_price_out_of_state") && !/\bsticker price\b/i.test(plain)) {
      v("label_matches_fact", plain, "public price sentence does not say \"sticker price\"");
    }
    if (tagged.some((f) => f.id === "sat_submit" || f.id === "act_submit") && /\badmit(?:s|ted)?\b/i.test(plain)) {
      v("label_matches_fact", plain, "test-submission share described in terms of admits");
    }
    // A sentence that names a metric must tag that metric if it prints a number for it.
    if (/\bsticker price\b/i.test(plain) && tagged.length && !tagged.some((f) => f.id.startsWith("sticker_price"))) {
      v("label_matches_fact", plain, "names sticker price but no sticker-price fact is tagged");
    }

    if (MONOTONIC_WORDS.test(plain)) {
      const trends = tagged.filter((f) => !f.level_only);
      if (trends.length === 0 || trends.some((f) => !f.monotonic)) {
        v("monotonic_words", plain, `"${plain.match(MONOTONIC_WORDS)![0]}" but ${trends.filter((f) => !f.monotonic).map((f) => f.id).join(", ") || "no tagged trend"} is not monotonic`);
      }
    }

    // A dollar trend: a non-level dollar fact with its change value, two or more
    // dollar/percent figures, or a trend word over two or more years.
    const dollarFacts = tagged.filter((f) => f.unit === "dollars" && !f.level_only);
    const dollarTrend = dollarFacts.length > 0 && (
      dollarFacts.some((f) => f.change && (raw.includes(`${f.change.display}{${f.id}}`) || (f.change.absoluteDisplay != null && raw.includes(`${f.change.absoluteDisplay}{${f.id}}`)))) ||
      (raw.match(/\$\d/g) ?? []).length + (raw.match(/\d%\{/g) ?? []).length >= 2 ||
      (TREND_WORDS.test(plain) && yearSpans.length >= 2));
    if (dollarTrend && !/\b(nominal|inflation-adjusted)\b/i.test(plain)) v("dollar_basis", plain, "dollar trend without nominal or inflation-adjusted");

    checkDirectionAndEndpoints(raw, plain, tagged, v);

    if (SOURCE_MENTION.test(plain) && yearSpans.length === 0) v("source_has_years", plain, "source named without its years");

    if (FRACTIONS.test(plain)) v("no_approximate_fractions", plain, `"${plain.match(FRACTIONS)![0]}"`);

    if (tagged.some((f) => f.id === "need_grant")) {
      if (!/\breceiv(?:e|es|ed|ing) need-based (?:aid|financial aid)\b/i.test(plain)) v("need_grant_recipients", plain, "need-based grant without 'receiving need-based aid'");
    }
    if (/need-based grant/i.test(plain) && (/\bsticker price\b|cost of attendance/i.test(plain) || tagged.some((f) => f.id.startsWith("sticker_price")))) {
      v("need_grant_recipients", plain, "need-based grant in the same sentence as sticker price");
    }

    const sc = tagged.filter((f) => f.source === "scorecard");
    if (sc.length) {
      const release = sc[0].year_range;
      if (!plain.includes(release) && !plain.includes(release.replace("–", "-"))) v("scorecard_release_and_caveat", plain, `Scorecard release ${release} not named`);
      if (!/\bScorecard\b/.test(plain)) v("scorecard_release_and_caveat", plain, "College Scorecard not named");
      if (!/federal (?:student )?(?:aid|loans?|grants?)/i.test(plain)) v("scorecard_release_and_caveat", plain, "federal-aid caveat missing");
      if (TREND_WORDS.test(plain)) v("scorecard_release_and_caveat", plain, `trend word "${plain.match(TREND_WORDS)![0]}" on a level-only Scorecard figure`);
    }

    if (BANNED.test(plain)) v("banned_terms", plain, `"${plain.match(BANNED)![0]}"`);
    if (plain.includes("—")) v("banned_terms", plain, "em dash (web/VOICE.md)");
  }

  // Joiners across sources with different spans (checked once for the paragraph).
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
