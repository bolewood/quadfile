import { test } from "node:test";
import assert from "node:assert/strict";
import { checkDraft, stripTags } from "./checks.ts";
import { buildFact, rankSignals, SPECS } from "./factsheet.ts";
import { c1Year, exampleInput, exampleSheet } from "./fixtures.ts";
import { buildFactSheet } from "./factsheet.ts";
import { writerA } from "./writer-a.ts";
import { SYSTEM_PROMPT, userPrompt, factView } from "./prompt.ts";

const run = (sheet = exampleSheet()) => writerA(sheet, rankSignals(sheet));

test("Writer A is deterministic and passes the checks on the fixture", () => {
  assert.equal(run(), run());
  assert.equal(checkDraft(run(), exampleSheet()).pass, true);
});

test("Writer A: private says 'published sticker price', public says 'in-state sticker price'", () => {
  assert.match(stripTags(run()), /published sticker price/);
  const pub = exampleSheet({ control: "public" });
  const text = stripTags(run(pub));
  assert.match(text, /in-state sticker price/);
  assert.doesNotMatch(text, /published sticker price/);
  assert.equal(checkDraft(run(pub), pub).pass, true);
});

test("Writer A folds applications into the admit-rate sentence", () => {
  const text = stripTags(run());
  assert.equal((text.match(/applications/g) ?? []).length, 1);
  assert.match(text, /admitted 24% of applicants for fall 2025, down 7 points from 31% for fall 2022, while applications rose 34%/);
});

test("Writer A says 'unchanged' for a stable admit rate", () => {
  const stable = buildFactSheet(exampleInput({ c1: [c1Year(2025, 10000, 3000, 900), c1Year(2022, 10000, 3000, 900)] }));
  const sig = rankSignals(stable);
  assert.equal(sig.find((s) => s.fact_id === "admit_rate")!.kind, "steady");
  const draft = writerA(stable, [sig.find((s) => s.fact_id === "admit_rate")!, ...sig]);
  assert.match(stripTags(draft), /unchanged from 30%/);
});

test("Writer B prompt carries the Rev 3 rules and the same facts Writer A sees", () => {
  for (const phrase of ["points", "monotonic", "nominal dollars", "over the same years", "about a third", "receiving need-based aid", "federal aid", "yield", "Carnegie", "published sticker price", "in-state sticker price"]) {
    assert.ok(SYSTEM_PROMPT.includes(phrase), phrase);
  }
  const sheet = exampleSheet();
  const view = factView(sheet);
  assert.deepEqual(view.facts.map((f) => f.id), sheet.facts.filter((f) => !f.suppression_flags.some((x) => x.startsWith("large_change_review"))).map((f) => f.id));
  assert.match(userPrompt(sheet, rankSignals(sheet)), /1\. applicants \(change\)/);
});

test("Writer A: an unchanged need-based grant is 'held', never 'down 0%' (UW-Parkside case)", () => {
  const f = buildFact(SPECS.need_grant, [{ yearStart: 2022, value: 7602 }, { yearStart: 2023, value: 7602 }])!;
  assert.equal(f.change!.direction, "unchanged");
  const sheet = { ...exampleSheet(), facts: [f] };
  const text = stripTags(writerA(sheet, rankSignals(sheet)));
  assert.match(text, /average need-based grant of \$7,602 in both 2022–23 and 2023–24/);
  assert.doesNotMatch(text, /\b(?:up|down) 0%/);
  const price = buildFact(SPECS.sticker_private, [{ yearStart: 2022, value: 50000 }, { yearStart: 2024, value: 50000 }])!;
  const ps = { ...exampleSheet(), facts: [price] };
  assert.match(stripTags(writerA(ps, rankSignals(ps))), /published sticker price held at \$50,000 for both 2022–23 and 2024–25/);
});

test("Writer A names the school in the first sentence even without an admit-rate sentence", () => {
  const sheet = exampleSheet();
  const sig = rankSignals(sheet).filter((s) => !["admit_rate", "applicants"].includes(s.fact_id));
  const text = stripTags(writerA(sheet, sig));
  assert.ok(text.startsWith(`At ${sheet.name}, `) || text.startsWith(`For ${sheet.name}, `), text.slice(0, 80));
  assert.equal(checkDraft(writerA(sheet, sig), sheet).pass, true);
});

test("Writer A anchors on the admit rate even when it ranks low", () => {
  const sheet = exampleSheet();
  const sig = rankSignals(sheet).filter((s) => s.fact_id !== "admit_rate");
  sig.push({ fact_id: "admit_rate", kind: "change", score: 0.01, why: "low" });
  assert.match(stripTags(writerA(sheet, sig)), /admitted 24% of applicants/);
});

test("held-for-review facts (very large one-step moves) are not narrated by either writer", () => {
  const sheet = exampleSheet();
  const f = sheet.facts.find((x) => x.id === "admit_rate")!;
  f.suppression_flags.push("large_change_review(fall 2024 50% -> fall 2025 100%)");
  const sig = rankSignals(sheet);
  assert.equal(sig.some((s) => s.fact_id === "admit_rate"), false);
  assert.doesNotMatch(stripTags(writerA(sheet, sig)), /admitted/);
  assert.equal(factView(sheet).facts.some((x) => x.id === "admit_rate"), false);
});
