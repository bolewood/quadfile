// Reinsertion tests: a clean draft passes, and putting each violation back in
// makes exactly the named rule fire. Includes the four pr626-r2 hardenings
// (must-fail cases from the review, and must-pass cases a too-wide fix would
// break), and the spike's 20 real cohort sheets as a regression set.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { checkDraft, opensWithSchoolName, RULES, stripTags, type Rule } from "./checks";
import type { FactSheet, Signal } from "./fact_sheet";
import { exampleRows, exampleSheetAndSignals } from "./fixtures";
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
    expect(r.words).toBeGreaterThanOrEqual(60);
    expect(r.words).toBeLessThanOrEqual(120);
    expect(stripTags(base)).not.toContain("{");
  });
});

describe("spike rules (carried forward)", () => {
  it("length", () => {
    fails("length", base.split(". ")[0] + ".");
    fails("length", `${base} ${base}`);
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
    fails("dollar_basis", swap("(IPEDS, nominal dollars)", "(IPEDS)"));
    fails("dollar_basis", swap(
      "The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).",
      "The published sticker price rose 12%{sticker_price} from 2022–23 to 2024–25 (IPEDS).",
    ));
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
  it("need_grant_recipients", () => {
    fails("need_grant_recipients", swap("Students receiving need-based aid got", "Students got"));
    fails("need_grant_recipients", swap("(Common Data Set, nominal dollars).", "(Common Data Set, nominal dollars), below the sticker price."));
  });
  it("scorecard_release_and_caveat", () => {
    fails("scorecard_release_and_caveat", swap("College Scorecard's 2022–23 release shows", "College Scorecard shows"));
    fails("scorecard_release_and_caveat", swap(", counting only students who received federal aid", ", for all students"));
    fails("scorecard_release_and_caveat", swap("release shows an average net price", "release shows a net price that rose to an average net price"));
    fails("scorecard_release_and_caveat", swap("College Scorecard's 2022–23 release shows", "The 2022–23 federal release shows"));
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

describe("rule coverage", () => {
  it("every rule has a reinsertion test in this file", () => {
    const src = readFileSync(resolve(__dirname, "checks.test.ts"), "utf8");
    for (const rule of Object.keys(RULES)) expect(src, rule).toMatch(new RegExp(`fails\\("${rule}"`));
    expect(Object.keys(RULES)).toHaveLength(20);
  });
});

describe("spike regression set (tools/insights/spike/out, 20 real schools)", () => {
  const dir = resolve(__dirname, "spike/out");
  const sheets = JSON.parse(readFileSync(resolve(dir, "factsheets.json"), "utf8")).schools as { sheet: FactSheet; signals: Signal[]; writer_a: { tagged: string } }[];
  const writerB = JSON.parse(readFileSync(resolve(dir, "writer-b.json"), "utf8")).results as Record<string, { final: { tagged: string } }>;

  it("Writer A: 20/20 pass, both the spike's drafts and this composer's (the spike reported 20/20)", () => {
    expect(sheets).toHaveLength(20);
    for (const s of sheets) {
      expect(violationsOf(s.writer_a.tagged, s.sheet), s.sheet.school_id).toEqual([]);
      expect(violationsOf(clauseComposer(s.sheet, s.signals), s.sheet), s.sheet.school_id).toEqual([]);
    }
  });

  it("Writer B: the spike's 19/20 falls to 6/20, every new failure is school_name_in_opening only", () => {
    const failing: Record<string, string[]> = {};
    for (const s of sheets) {
      const r = checkDraft(writerB[s.sheet.school_id].final.tagged, s.sheet);
      if (!r.pass) failing[s.sheet.school_id] = [...new Set(r.violations.map((v) => v.rule))];
    }
    expect(Object.keys(failing)).toHaveLength(14);
    // Michigan already failed in the spike (earnings label); the other 13 fail only the new opening-name rule.
    expect(failing.umich.sort()).toEqual(["label_matches_fact", "school_name_in_opening"]);
    for (const [id, rules] of Object.entries(failing)) if (id !== "umich") expect(rules, id).toEqual(["school_name_in_opening"]);
  });
});
