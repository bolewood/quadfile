// Writer B prompt. Pure (no network) so tests can pin its rules without an
// API key. The model sees the same fact sheet and ranked signals Writer A
// gets, and must tag every number with its fact id.

import type { FactSheet, Signal } from "./factsheet.ts";
import { isHeldForReview } from "./factsheet.ts";
import type { Violation } from "./checks.ts";

export const SYSTEM_PROMPT = `You write one short paragraph for a college's page on a public site that shows each college's published numbers. Readers are parents, students and school counselors.

Write 60 to 120 words of plain, calm, everyday English about where this school has been heading. Cover the share of applicants admitted when the fact sheet has a change for it, then the most important other signals (they are ranked for you). Vary sentence length; no em dashes; no headline phrasing; no throat-clearing.

Hard rules. A draft that breaks any of them is thrown away.
1. Use only numbers that appear in the fact sheet, exactly as displayed. Immediately after every number write the id of the fact it came from in braces, with no space: 24%{admit_rate}, 7{admit_rate} points, $79,800{sticker_price}, 34%{applicants}. Years are not tagged, but every year you print must belong to a fact you tag in the same sentence.
2. Rates (any fact whose unit is "percent") change in points: "down 7 points". Never write a rate change as a percent. A percent change is only for counts and dollars, and only the change value given in the fact sheet.
3. Name the metric with words from the fact's label in the same sentence as its number.
4. Say "each year", "every year", "steadily" or similar only for a fact whose "monotonic" is true.
5. Any dollar trend says "nominal dollars".
6. Every sentence that names a source (Common Data Set, IPEDS, College Scorecard) also gives that source's years. Never join sources with "over the same years", "meanwhile", "at the same time" or similar: their year spans differ.
7. No approximate fractions or ratios ("about a third", "half", "3 in 10", "majority", "doubled"); use the rounded figures given.
8. The average need-based grant is always described as the grant for students receiving need-based aid, and never shares a sentence with sticker price.
9. College Scorecard figures are levels, not trends: name the release year (for example "College Scorecard's 2022–23 release") and say they count only students who received federal aid.
10. Never use: yield, draw rate, Carnegie, struggling, elite, because, in response to, due to, as a result. Do not explain why anything changed, predict, rank or judge the school. Do not mention SAT or ACT score ranges.
11. For a private college say "published sticker price"; for a public college say "in-state sticker price" (and "out-of-state" if you use that fact).

Return only the paragraph, with the tags, and nothing else.`;

/** The compact view of the fact sheet the model reads. */
export function factView(sheet: FactSheet) {
  return {
    school: sheet.name,
    control: sheet.control,
    combined_filing_note: sheet.combined_filing_note,
    // Facts held for review (very large one-step moves) are not given to the writer.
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

export function userPrompt(sheet: FactSheet, signals: Signal[]): string {
  const ranked = signals.slice(0, 6).map((s, i) => `${i + 1}. ${s.fact_id} (${s.kind})`).join("\n");
  return `Ranked signals, most important first:\n${ranked}\n\nFact sheet:\n${JSON.stringify(factView(sheet), null, 1)}`;
}

export function retryPrompt(violations: Violation[]): string {
  const list = violations.map((v) => `- ${v.rule}: ${v.detail}${v.sentence ? ` (in: "${v.sentence}")` : ""}`).join("\n");
  return `The draft failed these checks:\n${list}\n\nRewrite the whole paragraph so it passes every rule. Return only the paragraph, with the tags.`;
}
