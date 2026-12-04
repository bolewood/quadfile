// Reinsertion tests: a clean draft passes, and putting each violation back
// in makes exactly the named rule fire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, RULES, stripTags, type Rule } from "./checks.ts";
import { rankSignals } from "./factsheet.ts";
import { exampleSheet } from "./fixtures.ts";
import { writerA } from "./writer-a.ts";

const sheet = exampleSheet();
const base = writerA(sheet, rankSignals(sheet));

function fails(rule: Rule, draft: string) {
  assert.notEqual(draft, base, "mutation did not change the draft");
  const r = checkDraft(draft, sheet);
  assert.equal(r.pass, false);
  assert.ok(r.violations.some((v) => v.rule === rule), `expected ${rule}, got ${JSON.stringify(r.violations.map((v) => `${v.rule}: ${v.detail}`))}`);
}
const swap = (a: string, b: string) => {
  assert.ok(base.includes(a), `base draft lacks: ${a}`);
  return base.replace(a, b);
};

test("baseline: Writer A's draft for the fixture passes every check", () => {
  const r = checkDraft(base, sheet);
  assert.deepEqual(r.violations, []);
  assert.ok(r.words >= 60 && r.words <= 120);
  assert.equal(stripTags(base).includes("{"), false);
});

test("length: 60 to 120 words", () => {
  fails("length", base.split(". ")[0] + ".");
  fails("length", `${base} ${base}`);
});

test("number_matches_fact: a wrong value fails", () => fails("number_matches_fact", swap("24%{admit_rate}", "25%{admit_rate}")));
test("number_matches_fact: an untagged number fails", () => fails("number_matches_fact", swap("13,400{applicants}", "13,400")));
test("number_matches_fact: a value tagged to the wrong fact fails", () => fails("number_matches_fact", swap("$45,000{need_grant}", "$45,000{sticker_price}")));
test("rate_change_in_points: a rate change written as a percent fails", () => fails("rate_change_in_points", swap("7{admit_rate} points", "7%{admit_rate}")));
test("rate_change_in_points: points on a dollar fact fail", () => fails("rate_change_in_points", swap("up 13%{need_grant}", "up 13{need_grant} points")));
test("label_matches_fact: the sentence must name the tagged metric", () => fails("label_matches_fact", swap("The published sticker price rose", "Tuition rose")));
test("year_in_fact_range: a year outside the fact's range fails", () => fails("year_in_fact_range", swap("for fall 2025,", "for fall 2026,")));
test("monotonic_words: 'steadily' on a non-monotonic fact fails", () => fails("monotonic_words", swap("down 7{admit_rate} points", "down steadily by 7{admit_rate} points")));
test("monotonic_words: 'each year' on a monotonic fact passes", () => {
  const draft = swap("The published sticker price rose from", "The published sticker price rose each year, from");
  assert.equal(checkDraft(draft, sheet).violations.filter((v) => v.rule === "monotonic_words").length, 0);
});
test("dollar_basis: a dollar trend without nominal/inflation-adjusted fails", () => fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS)")));
test("source_has_years: a source named without years fails", () => fails("source_has_years", swap("counting only", "as the Common Data Set and College Scorecard report, counting only").replace(" (Common Data Set).", ". The Common Data Set is the source.")));
test("no_cross_source_joiner: 'meanwhile' across sources fails", () => fails("no_cross_source_joiner", swap("The published sticker price rose", "Meanwhile, the published sticker price rose")));
test("no_cross_source_joiner: 'over the same years' fails", () => fails("no_cross_source_joiner", swap("for 2024–25 (IPEDS", "for 2024–25 over the same years (IPEDS")));
test("no_approximate_fractions: 'about a third' fails", () => fails("no_approximate_fractions", swap("admitted 24%{admit_rate}", "admitted about a third (24%{admit_rate})")));
test("no_approximate_fractions: '3 in 10' fails", () => fails("no_approximate_fractions", swap("counting only students", "counting 3 in 10 students")));
test("need_grant_recipients: the grant must name who receives it", () => fails("need_grant_recipients", swap("Students receiving need-based aid got", "Students got")));
test("need_grant_recipients: never in a sticker-price sentence", () => fails("need_grant_recipients", swap("(Common Data Set, nominal dollars).", "(Common Data Set, nominal dollars), below the sticker price.")));
test("scorecard: release year required", () => fails("scorecard_release_and_caveat", swap("College Scorecard's 2022–23 release shows", "College Scorecard shows")));
test("scorecard: federal-aid caveat required", () => fails("scorecard_release_and_caveat", swap(", counting only students who received federal aid", ", for all students")));
test("scorecard: level only, no trend words", () => fails("scorecard_release_and_caveat", swap("release shows an average net price", "release shows a net price that rose to an average net price")));
test("banned_terms: causes and loaded words fail", () => {
  fails("banned_terms", swap("while applications rose", "because applications rose"));
  fails("banned_terms", swap("Example College admitted", "Elite Example College admitted"));
  fails("banned_terms", swap("to 13,400{applicants} (Common Data Set)", "to 13,400{applicants}, and yield fell (Common Data Set)"));
});
test("unknown_fact: a tag that names no fact fails", () => fails("unknown_fact", swap("13,400{applicants}", "13,400{applications_total}")));

test("quotable_sentence: a sentence without a value or a year fails", () => {
  fails("quotable_sentence", swap("(IPEDS, nominal dollars).", "(IPEDS, nominal dollars). Prices went up too."));
  fails("quotable_sentence", swap("for 2024–25 (IPEDS, nominal dollars)", "(IPEDS, nominal dollars)").replace("from $71,200{sticker_price} for 2022–23 ", "from $71,200{sticker_price} "));
});
test("label_matches_fact: earnings must keep '10 years after entry'", () => {
  fails("label_matches_fact", swap("median earnings of $", "median earnings after entry of $").replace(" 10 years after entry", ""));
  const decade = swap(" 10 years after entry", " a decade after entry");
  assert.equal(checkDraft(decade, sheet).violations.filter((v) => v.rule === "label_matches_fact").length, 0);
});

test("offline: the guard is active in test processes (npm test preloads offline-guard.mjs)", async () => {
  assert.throws(() => fetch("https://example.invalid"), /offline-guard/);
  const cp = await import("node:child_process");
  assert.throws(() => cp.spawnSync("claude", ["-p"]), /offline-guard/);
});

test("every rule has at least one reinsertion test above", () => {
  // Keep this list in step with RULES: adding a rule without a test fails here.
  assert.deepEqual(Object.keys(RULES).sort(), [
    "banned_terms", "dollar_basis", "label_matches_fact", "length", "monotonic_words", "need_grant_recipients", "no_approximate_fractions",
    "no_cross_source_joiner", "number_matches_fact", "quotable_sentence", "rate_change_in_points", "scorecard_release_and_caveat", "source_has_years", "unknown_fact", "year_in_fact_range",
  ]);
});
