// Reinsertion tests: a clean draft passes, and putting each violation back in
// makes exactly the named rule fire. Includes the four pr626-r2 hardenings
// (must-fail cases from the review, and must-pass cases a too-wide fix would
// break), and the spike's 20 real cohort sheets as a regression set.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDraft, MAX_WORDS, MIN_WORDS, opensWithSchoolName, RULES, stripTags, type Rule } from "./checks";
import type { FactSheet, Signal } from "./fact_sheet";
import { exampleRows, exampleSheetAndSignals, row } from "./fixtures";
import { hasNarratableTrend } from "./fact_sheet";
import { clauseComposer } from "./writer";
import { CAMPUS_FILINGS, combinedFilingNote } from "../../web/src/lib/campus-filings";

const { sheet, signals } = exampleSheetAndSignals();
const base = clauseComposer(sheet, signals);

const violationsOf = (draft: string, s: FactSheet = sheet) => checkDraft(draft, s).violations;
function fails(rule: Rule, draft: string, s: FactSheet = sheet) {
  if (s === sheet) expect(draft).not.toBe(base);
  const r = checkDraft(draft, s);
  expect(r.pass).toBe(false);
  expect(r.violations.map((v) => v.rule), JSON.stringify(r.violations)).toContain(rule);
}
function passesRule(rule: Rule, draft: string, s: FactSheet = sheet) {
  expect(violationsOf(draft, s).filter((v) => v.rule === rule), draft).toEqual([]);
}
const swap = (a: string, b: string) => {
  expect(base, `base draft lacks: ${a}`).toContain(a);
  return base.replace(a, b);
};

describe("checkDraft baseline", () => {
  it("Writer A's draft for the fixture passes every check", () => {
    const r = checkDraft(base, sheet);
    expect(r.violations).toEqual([]);
    expect(r.words).toBeGreaterThanOrEqual(MIN_WORDS);
    expect(r.words).toBeLessThanOrEqual(MAX_WORDS);
    expect(stripTags(base)).not.toContain("{");
  });
});

describe("spike rules (carried forward)", () => {
  it("length", () => {
    fails("length", base.split(". ")[0] + ".");
    fails("length", `${base} ${base}`);
  });
  it("length: #634 bounds are 45 to 115 words, and a caller can score against other bounds", () => {
    expect([MIN_WORDS, MAX_WORDS]).toEqual([45, 115]);
    expect(RULES.length).toBe("45 to 115 words");
    const words = checkDraft(base, sheet).words;
    // The legacy 60–120 bounds (compare_arms.ts Arm A) only move the length rule.
    expect(checkDraft(base, sheet, { min: 60, max: 120 }).violations).toEqual([]);
    expect(checkDraft(base, sheet, { min: words + 1, max: 200 }).violations.map((v) => v.rule)).toEqual(["length"]);
  });
  it("number_matches_fact", () => {
    fails("number_matches_fact", swap("24%{admit_rate}", "25%{admit_rate}"));
    fails("number_matches_fact", swap("13,400{applicants}", "13,400"));
    fails("number_matches_fact", swap("$45,000{need_grant}", "$45,000{sticker_price}"));
  });
  it("rate_change_in_points", () => {
    fails("rate_change_in_points", swap("7{admit_rate} points", "7%{admit_rate}"));
    fails("rate_change_in_points", swap("up 13%{need_grant}", "up 13{need_grant} points"));
  });
  it("label_matches_fact", () => {
    fails("label_matches_fact", swap("The published sticker price rose", "Tuition rose"));
    fails("label_matches_fact", swap("The published sticker price rose", "The published in-state sticker price rose"));
    fails("label_matches_fact", swap("median earnings of $61,000{earnings_10yr} 10 years after entry", "median earnings of $61,000{earnings_10yr}"));
  });
  it("label_matches_fact: D3 public prices say 'sticker price'", () => {
    const pub = exampleSheetAndSignals({ control: "public" });
    const draft = clauseComposer(pub.sheet, pub.signals);
    expect(draft).toContain("The in-state sticker price rose");
    expect(draft).toContain("the out-of-state sticker price rose");
    expect(violationsOf(draft, pub.sheet)).toEqual([]);
    expect(violationsOf(draft.replace("The in-state sticker price rose", "In-state tuition rose"), pub.sheet).map((v) => v.rule)).toContain("label_matches_fact");
  });
  it("year_in_fact_range", () => fails("year_in_fact_range", swap("for fall 2025,", "for fall 2026,")));
  it("monotonic_words", () => {
    fails("monotonic_words", swap("down 7{admit_rate} points", "down steadily by 7{admit_rate} points"));
    passesRule("monotonic_words", swap("The published sticker price rose from", "The published sticker price rose each year, from"));
  });
  it("dollar_basis", () => {
    // #634: every figure is nominal; claiming an adjustment fails.
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, inflation-adjusted)"));
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, in constant dollars)"));
    fails("dollar_basis", swap("(Common Data Set, nominal dollars)", "(Common Data Set, in real dollars)"));
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, adjusted for inflation)"));
    // pr635-r1: hyphenated and singular forms.
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, in constant-dollar terms)"));
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, real-dollar figures)"));
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, in real dollar terms)"));
    passesRule("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS, a real increase)"));
  });
  it("dollar_basis: #634 a dollar trend need not say 'nominal' mid-sentence (the source line says it once)", () => {
    passesRule("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS)"));
    passesRule("dollar_basis", swap(
      "The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).",
      "The published sticker price rose 12%{sticker_price} from 2022–23 to 2024–25 (IPEDS).",
    ));
    expect(violationsOf(base.replace(/, nominal dollars\)/g, ")"))).toEqual([]);
  });
  it("source_has_years", () => fails("source_has_years", swap(" (Common Data Set).", ". The Common Data Set is the source.")));
  it("no_cross_source_joiner", () => {
    fails("no_cross_source_joiner", swap("The published sticker price rose", "Meanwhile, the published sticker price rose"));
    fails("no_cross_source_joiner", swap("for 2024–25 (IPEDS", "for 2024–25 over the same years (IPEDS"));
  });
  it("no_approximate_fractions", () => {
    fails("no_approximate_fractions", swap("admitted 24%{admit_rate}", "admitted about a third (24%{admit_rate})"));
    fails("no_approximate_fractions", swap("counting only students", "counting 3 in 10 students"));
  });
  it("no_approximate_fractions: every word denominator (pr635-r1; prompt rule 7 names 'one in seven')", () => {
    for (const ratio of ["one in seven", "one in six", "one in eight", "two in nine", "one in two", "one out of twelve", "nine in ten", "one in twenty", "one in a hundred".replace(" a ", " "), "about one in seven"]) {
      fails("no_approximate_fractions", swap("counting only students", `counting ${ratio} students`));
    }
    // Ordinary words around "in" are not ratios.
    passesRule("no_approximate_fractions", swap("counting only students", "counting only students in seven programs"));
  });
  it("need_grant_recipients", () => {
    fails("need_grant_recipients", swap("Students receiving need-based aid got", "Students got"));
    fails("need_grant_recipients", swap("Students receiving need-based aid got", "Students at the college got"));
    fails("need_grant_recipients", swap("(Common Data Set, nominal dollars).", "(Common Data Set, nominal dollars), below the sticker price."));
  });
  it("need_grant_recipients: #634 accepts natural recipient wording, never a sticker-price sentence", () => {
    for (const who of ["Need-based aid recipients got", "Recipients of need-based aid got", "Students with financial need got", "Students receiving financial aid got", "Students who receive need-based aid got"]) {
      passesRule("need_grant_recipients", swap("Students receiving need-based aid got", who));
    }
    fails("need_grant_recipients", swap("Students receiving need-based aid got", "Need-based aid recipients got").replace("(Common Data Set, nominal dollars).", "(Common Data Set), well under the sticker price."));
  });
  it("rejects shared Scorecard dates without rejecting the same CDS and IPEDS years", () => {
    expect(base).toContain("for 2022–23");
    expect(base).toContain("in 2022–23");
    expect(base).toContain("College Scorecard shows");
    expect(checkDraft(base, sheet).pass).toBe(true);
    for (const dated of ["College Scorecard's 2022–23 release shows", "The 2022-23 College Scorecard shows", "College Scorecard shows for 2022"]) {
      fails("scorecard_release_and_caveat", swap("College Scorecard shows", dated));
    }
    fails("scorecard_release_and_caveat", swap(", counting only students who received federal aid", ", for all students"));
    fails("scorecard_release_and_caveat", swap("shows an average net price", "shows a net price that rose to an average net price"));
    fails("scorecard_release_and_caveat", swap("College Scorecard shows", "Scorecard shows"));
    fails("scorecard_release_and_caveat", swap("College Scorecard shows", "The federal release shows"));
    fails("scorecard_release_and_caveat", swap("College Scorecard shows", "IPEDS and College Scorecard show"));
    fails("quotable_sentence", swap("College Scorecard shows", "Alongside $71,200{sticker_price} in sticker price, College Scorecard shows"));
  });
  it("stock_phrases", () => {
    fails("stock_phrases", swap("Example College admitted", "Per the Common Data Set for fall 2025, Example College admitted"));
    fails("stock_phrases", swap("The published sticker price rose", "According to the Common Data Set for 2025–26, the published sticker price rose"));
    // One plain mention of the source is fine.
    passesRule("stock_phrases", base);
    // "rose steadily" stays a prompt and distinctness rule, not a check: the spike's stored Writer B drafts use it.
    passesRule("stock_phrases", swap("The published sticker price rose from", "The published sticker price rose steadily from"));
    // pr635-r1: compare_arms.ts Arm A scores the pre-#634 prompt without this rule.
    const stock = swap("Example College admitted", "Per the Common Data Set for fall 2025, Example College admitted");
    expect(checkDraft(stock, sheet, undefined, { checkStockPhrases: false }).violations).toEqual([]);
    expect(checkDraft(stock, sheet).violations.map((v) => v.rule)).toEqual(["stock_phrases"]);
  });
  it("label_matches_fact: #634 plain enrolled-share wording", () => {
    const enrolled = "Among admitted students, 30%{enrolled_share} enrolled for fall 2025, compared with 30%{enrolled_share} for fall 2022.";
    const draft = `${base} ${enrolled}`;
    for (const phrase of ["The share of admitted students who enrolled was 30%{enrolled_share} for fall 2025", "Of admitted students, 30%{enrolled_share} enrolled for fall 2025"]) {
      expect(violationsOf(draft.replace("Among admitted students, 30%{enrolled_share} enrolled for fall 2025", phrase)).filter((v) => v.rule === "label_matches_fact"), phrase).toEqual([]);
    }
    expect(violationsOf(draft.replace("Among admitted students, 30%{enrolled_share} enrolled for fall 2025", "Some 30%{enrolled_share} signed up for fall 2025")).map((v) => v.rule)).toContain("label_matches_fact");
    // "acceptance rate" names the admit rate.
    passesRule("label_matches_fact", swap("Example College admitted 24%{admit_rate} of applicants for fall 2025", "Example College's acceptance rate was 24%{admit_rate} for fall 2025"));
  });
  it("banned_terms", () => {
    fails("banned_terms", swap("while applications rose", "because applications rose"));
    fails("banned_terms", swap("Example College admitted", "Elite Example College admitted"));
    fails("banned_terms", swap("while applications rose", "— while applications rose"));
  });
  it("unknown_fact", () => fails("unknown_fact", swap("13,400{applicants}", "13,400{applications_total}")));
  it("quotable_sentence", () => fails("quotable_sentence", swap("(IPEDS, nominal dollars).", "(IPEDS, nominal dollars). Prices went up too.")));
  it("direction_matches_fact: flipped words before the tag", () => {
    fails("direction_matches_fact", swap("down 7{admit_rate} points", "up 7{admit_rate} points"));
    fails("direction_matches_fact", swap("applications rose 34%{applicants}", "applications fell 34%{applicants}"));
    fails("direction_matches_fact", swap("up 13%{need_grant}", "down 0%{need_grant} and up 13%{need_grant}"));
  });
  it("endpoint_order", () => {
    fails("endpoint_order", swap(
      "admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022",
      "admitted 31%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 24%{admit_rate} for fall 2022",
    ));
  });
  it("combined_filing_disclosure: a combined filer must disclose", () => {
    const note = "Example College publishes one Common Data Set for its two campuses together.";
    const comb = exampleSheetAndSignals({ combinedFilingNote: note });
    const draft = clauseComposer(comb.sheet, comb.signals);
    expect(draft).toContain(note);
    expect(violationsOf(draft, comb.sheet)).toEqual([]);
    fails("combined_filing_disclosure", draft.replace(` ${note}`, ""), comb.sheet);
  });
});

describe("pr626-r2 hardening 1: school_name_in_opening", () => {
  it("fails a paragraph whose first sentence does not name the school", () => {
    fails("school_name_in_opening", swap("Example College admitted", "The college admitted"));
  });
  it("accepts dash and leading-'the' differences in the name", () => {
    expect(opensWithSchoolName("At the University of Wisconsin–Parkside, applications rose.", "University of Wisconsin-Parkside")).toBe(true);
    expect(opensWithSchoolName("The University of Michigan admitted 18%.", "University of Michigan")).toBe(true);
    expect(opensWithSchoolName("Michigan admitted 18%.", "University of Michigan")).toBe(false);
  });
});

describe("pr635-r3: an opening combined-campus disclosure (prompt rule 14) and school_name_in_opening", () => {
  // A campus of a multi-campus filer: the disclosure names the filer, the campus name comes with the figures.
  const name = "Example College-Metropolitan Campus";
  const disclosure = "Example College files one Common Data Set covering both campuses together.";
  const comb = exampleSheetAndSignals({ name, combinedFilingNote: disclosure });
  const body = clauseComposer(comb.sheet, comb.signals).replace(` ${disclosure}`, "");
  it("passes when the disclosure names the filer and the first sentence with figures names the campus", () => {
    expect(body.startsWith(name)).toBe(true);
    const draft = `${disclosure} ${body}`;
    expect(opensWithSchoolName(disclosure, name)).toBe(false);
    expect(violationsOf(draft, comb.sheet)).toEqual([]);
  });
  it("still fails when neither the disclosure nor the first sentence with figures names the campus", () => {
    const draft = `${disclosure} ${body.replace(name, "The campus")}`;
    expect(violationsOf(draft, comb.sheet).map((v) => v.rule)).toContain("school_name_in_opening");
  });
  it("only an opening disclosure earns the second chance: a plain opener must name the school itself", () => {
    const plain = exampleSheetAndSignals({ name });
    const draft = `Example College has changed. ${clauseComposer(plain.sheet, plain.signals)}`;
    expect(violationsOf(draft, plain.sheet).map((v) => v.rule)).toContain("school_name_in_opening");
    // Without a combined_filing_note the same campus sentence is no disclosure either.
    const noNote = `${disclosure} ${clauseComposer(plain.sheet, plain.signals)}`;
    expect(violationsOf(noNote, plain.sheet).map((v) => v.rule)).toContain("school_name_in_opening");
  });
});

describe("pr626-r2 hardening 2: direction words after a fact's last tag", () => {
  it("fails the review's 'went from ... to ... and declined' sentence", () => {
    fails("direction_matches_fact", swap(
      "The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).",
      "The published sticker price went from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 and declined (IPEDS, nominal dollars).",
    ));
  });
  it("still passes the PRD example: a later clause's verb belongs to the later fact", () => {
    // "while applications rose" follows admit_rate's last tag; admit_rate is down, applications up.
    expect(base).toContain("from 31%{admit_rate} for fall 2022, while applications rose 34%{applicants}");
    passesRule("direction_matches_fact", base);
    passesRule("direction_matches_fact", swap(", while applications rose", " and applications rose"));
  });
  it("passes in-state up and out-of-state down in one sentence (Writer A's D3 sentence)", () => {
    const outDown = { 2022: 71200, 2023: 70000, 2024: 69000 } as Record<number, number>;
    const rows = exampleRows().map((r) =>
      r.metric_key === "sticker_price_out_of_state" ? { ...r, value_numeric: outDown[r.year_start] } : r);
    const pub = exampleSheetAndSignals({ control: "public", rows });
    const draft = clauseComposer(pub.sheet, pub.signals);
    expect(draft).toContain("the out-of-state sticker price fell from $71,200{sticker_price_out_of_state} to $69,000{sticker_price_out_of_state}");
    expect(violationsOf(draft, pub.sheet)).toEqual([]);
  });
});

describe("pr626-r2 hardening 3: value_year_membership", () => {
  it("fails a single start value printed against the end year", () => {
    const one = `${base.slice(0, base.indexOf(" The published"))} Example College admitted 31%{admit_rate} of applicants for fall 2025 (Common Data Set).`;
    fails("value_year_membership", one);
  });
  it("passes each value next to its own year, in either order", () => {
    passesRule("value_year_membership", base);
    passesRule("value_year_membership", swap(
      "admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022",
      "admitted 31%{admit_rate} of applicants for fall 2022 and 24%{admit_rate} for fall 2025, down 7{admit_rate} points",
    ));
  });
});

describe("pr626-r2 hardening 4: combined_filing_disclosure needs a multi-campus cue", () => {
  const note = "Example College publishes one Common Data Set for its two campuses together.";
  const comb = exampleSheetAndSignals({ combinedFilingNote: note });
  const draft = clauseComposer(comb.sheet, comb.signals);
  it("a digit-free sentence that merely mentions the campus is not a disclosure", () => {
    const r = violationsOf(draft.replace(note, "The campus has nice trees."), comb.sheet).map((v) => v.rule);
    expect(r).toContain("combined_filing_disclosure");
    expect(r).toContain("quotable_sentence");
  });
  it("every combined note campus-filings.ts prints passes as a disclosure (Writer A prints it verbatim)", () => {
    const combined = Object.keys(CAMPUS_FILINGS).filter((id) => CAMPUS_FILINGS[id].kind === "combined");
    expect(combined.length).toBeGreaterThan(0);
    for (const id of combined) {
      const s = exampleSheetAndSignals({ combinedFilingNote: combinedFilingNote(id), name: "Example College" });
      expect(violationsOf(clauseComposer(s.sheet, s.signals), s.sheet), id).toEqual([]);
    }
  });
});

describe("pr628-r1: remaining loopholes", () => {
  const stickerSentence = "The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).";
  it("reads a direction word after a comma or an 'and' when no other fact follows", () => {
    fails("direction_matches_fact", swap(stickerSentence, stickerSentence.replace("rose from", "went from").replace(" (IPEDS", ", declining (IPEDS")));
    fails("direction_matches_fact", swap(stickerSentence, stickerSentence.replace("rose from", "went from").replace(" (IPEDS", " and ended lower (IPEDS")));
    // The right direction after a comma still passes.
    passesRule("direction_matches_fact", swap(stickerSentence, stickerSentence.replace("rose from", "went from").replace(" (IPEDS", ", rising (IPEDS")));
  });
  it("fails one level printed beside two of the fact's years when its own clause gives it the wrong year", () => {
    const admit = "admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022";
    fails("value_year_membership", swap(admit, "admitted 31%{admit_rate} of applicants for fall 2025, compared with fall 2022"));
    passesRule("value_year_membership", swap(admit, "admitted 24%{admit_rate} of applicants for fall 2025, compared with fall 2022"));
  });
  it("a campus sentence with no filing or data cue is not a disclosure", () => {
    const note = "Example College publishes one Common Data Set for its two campuses together.";
    const comb = exampleSheetAndSignals({ combinedFilingNote: note });
    const draft = clauseComposer(comb.sheet, comb.signals);
    const r = violationsOf(draft.replace(note, "Students love both campus dining halls."), comb.sheet).map((v) => v.rule);
    expect(r).toContain("combined_filing_disclosure");
    expect(violationsOf(draft, comb.sheet)).toEqual([]);
  });
});

describe("pr628-r1: Writer A never drops a narratable fact or returns an empty draft", () => {
  const only = (rows: ReturnType<typeof exampleRows>, control: "public" | "private" = "public") => {
    const s = exampleSheetAndSignals({ control, rows });
    return { ...s, draft: clauseComposer(s.sheet, s.signals) };
  };
  // Short drafts fail only `length`; every other rule must pass.
  const beyondLength = (draft: string, s: FactSheet) => violationsOf(draft, s).filter((v) => v.rule !== "length");

  it("a public college with only an out-of-state price says it", () => {
    const { sheet: s, draft } = only([row("sticker_price_out_of_state", "ipeds", 2022, 40000), row("sticker_price_out_of_state", "ipeds", 2024, 44000)]);
    expect(hasNarratableTrend(s)).toBe(true);
    expect(draft).toContain("the out-of-state sticker price rose from $40,000{sticker_price_out_of_state} for 2022–23 to $44,000{sticker_price_out_of_state} for 2024–25");
    expect(beyondLength(draft, s)).toEqual([]);
  });

  it("in-state and out-of-state over different years: each gets its own sentence", () => {
    const { sheet: s, draft } = only([
      row("sticker_price_in_state", "ipeds", 2022, 12000), row("sticker_price_in_state", "ipeds", 2024, 13000),
      row("sticker_price_out_of_state", "ipeds", 2023, 40000), row("sticker_price_out_of_state", "ipeds", 2024, 44000),
    ]);
    expect(draft).toContain("in-state sticker price rose from $12,000{sticker_price_in_state} for 2022–23 to $13,000{sticker_price_in_state} for 2024–25 (IPEDS");
    expect(draft).toContain("The out-of-state sticker price rose from $40,000{sticker_price_out_of_state} for 2023–24 to $44,000{sticker_price_out_of_state} for 2024–25");
    expect(beyondLength(draft, s)).toEqual([]);
  });

  it("over the same years the in-state sentence carries the out-of-state price once", () => {
    const { draft } = only([
      row("sticker_price_in_state", "ipeds", 2022, 12000), row("sticker_price_in_state", "ipeds", 2024, 13000),
      row("sticker_price_out_of_state", "ipeds", 2022, 40000), row("sticker_price_out_of_state", "ipeds", 2024, 44000),
    ]);
    expect(draft.match(/\{sticker_price_out_of_state\}/g)).toHaveLength(2);
    expect(draft).toContain("; the out-of-state sticker price rose from $40,000{sticker_price_out_of_state} to $44,000{sticker_price_out_of_state}");
  });

  it("only unchanged applications: a sentence with both years, not an empty draft", () => {
    const { sheet: s, draft } = only([row("applicants", "cds", 2022, 10000), row("applicants", "cds", 2025, 10020)], "private");
    expect(hasNarratableTrend(s)).toBe(true);
    expect(s.facts.find((f) => f.id === "applicants")!.change!.direction).toBe("unchanged");
    expect(draft).toContain("applications were 10,000{applicants} for fall 2022 and 10,020{applicants} for fall 2025 (Common Data Set).");
    expect(beyondLength(draft, s)).toEqual([]);
  });

  it("applications over different years from the admit rate keep their own sentence", () => {
    const rows = [
      row("admit_rate", "cds", 2022, 0.31), row("admit_rate", "cds", 2025, 0.24),
      row("applicants", "cds", 2023, 11000), row("applicants", "cds", 2025, 13400),
    ];
    const { sheet: s, draft } = only(rows, "private");
    expect(draft).toContain("Applications rose 22%{applicants}, from 11,000{applicants} for fall 2023 to 13,400{applicants} for fall 2025");
    expect(beyondLength(draft, s)).toEqual([]);
  });
});

describe("rule coverage", () => {
  it("every rule has a reinsertion test in this file", () => {
    const src = readFileSync(resolve(__dirname, "checks.test.ts"), "utf8");
    for (const rule of Object.keys(RULES)) expect(src, rule).toMatch(new RegExp(`fails\\("${rule}"`));
    expect(Object.keys(RULES)).toHaveLength(21);
  });
});

describe("spike regression set (tools/insights/spike/out, 20 real schools)", () => {
  const dir = resolve(__dirname, "spike/out");
  const sheets = JSON.parse(readFileSync(resolve(dir, "factsheets.json"), "utf8")).schools as { sheet: FactSheet; signals: Signal[]; writer_a: { tagged: string } }[];
  const writerB = JSON.parse(readFileSync(resolve(dir, "writer-b.json"), "utf8")).results as Record<string, { final: { tagged: string } }>;

  // The stored drafts were written to the spike's 60–120 bound; #634's 45–115 puts umich (119), appalachian (116)
  // and pomona's Writer B draft (116) over it. They are a historical record, so they are read without `length`.
  const historical = (draft: string, s: FactSheet) => {
    const checks = violationsOf(draft, s).filter((v) => v.rule !== "length");
    // The archived drafts predate PRD 050. Count every stale sentence,
    // then check the original baseline for any unrelated regression.
    const stale = checks.filter((v) => v.rule === "scorecard_release_and_caveat");
    const mentions = draft.match(/\bScorecard\b/g) ?? [];
    expect(stale, s.school_id).toHaveLength(mentions.length);
    for (const v of stale) expect(v.detail).toBe("omit the unverified Scorecard year");
    return checks.filter((v) => v.rule !== "scorecard_release_and_caveat");
  };

  it("Writer A: catches archived dates and passes all 20 newly composed drafts", () => {
    expect(sheets).toHaveLength(20);
    for (const s of sheets) {
      expect(historical(s.writer_a.tagged, s.sheet), s.sheet.school_id).toEqual([]);
      // This composer trims to MAX_WORDS, so it passes in full.
      expect(violationsOf(clauseComposer(s.sheet, s.signals), s.sheet), s.sheet.school_id).toEqual([]);
    }
  });

  it("Writer B: checks archived Scorecard dates and retains the original opening-name and label findings", () => {
    const failing: Record<string, string[]> = {};
    for (const s of sheets) {
      const r = historical(writerB[s.sheet.school_id].final.tagged, s.sheet);
      if (r.length) failing[s.sheet.school_id] = [...new Set(r.map((v) => v.rule))];
    }
    expect(Object.keys(failing)).toHaveLength(14);
    // Michigan already failed in the spike (earnings label); the other 13 fail only the new opening-name rule.
    expect(failing.umich.sort()).toEqual(["label_matches_fact", "school_name_in_opening"]);
    for (const [id, rules] of Object.entries(failing)) if (id !== "umich") expect(rules, id).toEqual(["school_name_in_opening"]);
  });
});
