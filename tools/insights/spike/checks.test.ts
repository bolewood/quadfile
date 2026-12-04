// Reinsertion tests: a clean draft passes, and putting each violation back
// in makes exactly the named rule fire.

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, RULES, stripTags, type Rule } from "./checks.ts";
import { rankSignals } from "./factsheet.ts";
import { buildFactSheet } from "./factsheet.ts";
import { c1Year, exampleInput, exampleSheet } from "./fixtures.ts";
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

test("direction_matches_fact: flipped direction words fail", () => {
  fails("direction_matches_fact", swap("down 7{admit_rate} points", "up 7{admit_rate} points"));
  fails("direction_matches_fact", swap("applications rose 34%{applicants}", "applications fell 34%{applicants}"));
});
test("direction_matches_fact: 'down 0%' and 'up 0 points' fail", () => {
  const flat = buildFactSheet(exampleInput({ c1: [c1Year(2025, 10000, 3000, 900), c1Year(2022, 10000, 3000, 900)] }));
  const draft = writerA(flat, rankSignals(flat));
  const r = checkDraft(`${draft} Admissions moved up 0{admit_rate} points from fall 2022 to fall 2025.`, flat);
  assert.ok(r.violations.some((x) => x.rule === "direction_matches_fact"), JSON.stringify(r.violations));
  fails("direction_matches_fact", swap("up 13%{need_grant}", "down 0%{need_grant} and up 13%{need_grant}"));
});
test("endpoint_order: values swapped between their years fail", () => {
  fails("endpoint_order", swap("admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022",
    "admitted 31%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 24%{admit_rate} for fall 2022"));
});
test("dollar_basis: a single-number dollar trend without nominal fails", () => {
  fails("dollar_basis", swap("The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).",
    "The published sticker price rose 12%{sticker_price} from 2022–23 to 2024–25 (IPEDS)."));
});
test("label_matches_fact: product-voice label rules", () => {
  fails("label_matches_fact", swap("The published sticker price rose", "The published in-state sticker price rose"));
  const pub = exampleSheet({ control: "public" });
  const pubDraft = writerA(pub, rankSignals(pub));
  assert.ok(pubDraft.includes("The in-state sticker price rose"));
  const r = checkDraft(pubDraft.replace("The in-state sticker price rose", "In-state tuition rose"), pub);
  assert.ok(r.violations.some((x) => x.rule === "label_matches_fact"));
  const sat = sheet.facts.find((f) => f.id === "sat_submit")!;
  const latest = sat.series[sat.series.length - 1];
  const good = `The share of enrolled first-years who sent SAT scores was ${latest.display}{sat_submit} for ${latest.label}.`;
  assert.equal(checkDraft(good, sheet).violations.some((x) => x.rule === "label_matches_fact"), false);
  const bad = checkDraft(good.replace("enrolled first-years", "admits"), sheet);
  assert.ok(bad.violations.some((x) => x.rule === "label_matches_fact" && /admits/.test(x.detail)));
});
test("scorecard: 'Scorecard' must be named, not only the release year", () => fails("scorecard_release_and_caveat", swap("College Scorecard's 2022–23 release shows", "The 2022–23 federal release shows")));
test("banned_terms: em dash fails", () => fails("banned_terms", swap("while applications rose", "— while applications rose")));
test("combined_filing_disclosure: a combined filer must disclose; the disclosure sentence is exempt from quotable_sentence", () => {
  const note = "Example College publishes one Common Data Set for its two campuses together.";
  const comb = exampleSheet({ combinedFilingNote: note });
  const draft = writerA(comb, rankSignals(comb));
  assert.ok(draft.includes(note));
  assert.deepEqual(checkDraft(draft, comb).violations, []);
  const r = checkDraft(draft.replace(` ${note}`, ""), comb);
  assert.ok(r.violations.some((x) => x.rule === "combined_filing_disclosure"));
});

test("every rule has at least one reinsertion test above", () => {
  // Keep this list in step with RULES: adding a rule without a test fails here.
  assert.deepEqual(Object.keys(RULES).sort(), [
    "banned_terms", "combined_filing_disclosure", "direction_matches_fact", "dollar_basis", "endpoint_order", "label_matches_fact", "length", "monotonic_words", "need_grant_recipients", "no_approximate_fractions",
    "no_cross_source_joiner", "number_matches_fact", "quotable_sentence", "rate_change_in_points", "scorecard_release_and_caveat", "source_has_years", "unknown_fact", "year_in_fact_range",
  ]);
});
