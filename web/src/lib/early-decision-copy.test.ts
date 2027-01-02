import { describe, expect, it } from "vitest";
import { buildAcceptanceHistory, type HistoryDocument, type HistoryExtract } from "./acceptance-history";
import {
  LEDE_MAX_SENTENCES,
  LEDE_MAX_TOTAL_WORDS,
  LEDE_MAX_WORDS,
  edAnswerSentence,
  edLeadSentences,
  earlyDecisionDescription,
  earlyDecisionTitle,
} from "./early-decision-copy";
import type { FieldValue } from "./types";

function doc(year: string): HistoryDocument {
  return {
    document_id: `doc-${year}`,
    canonical_year: year,
    extraction_status: "extracted",
    data_quality_flag: null,
    sub_institutional: null,
    source_storage_path: `school/${year}/file.pdf`,
    source_format: "pdf_flat",
  };
}

function vals(entries: Record<string, number | string>): Record<string, FieldValue> {
  return Object.fromEntries(Object.entries(entries).map(([id, value]) => [id, { value: String(value) }]));
}

function year(
  label: string,
  applied: number,
  admitted: number,
  edApplied: number,
  edAdmitted: number,
  note: string,
): { doc: HistoryDocument; extract: HistoryExtract } {
  const start = Number(label.slice(0, 4));
  const schema = start >= 2025 ? "2025-26" : start >= 2024 ? "2024-25" : "2023-24";
  const values: Record<string, number | string> =
    start >= 2025
      ? { "C.116": applied, "C.117": admitted, "C.2110": edApplied, "C.2111": edAdmitted }
      : { "C.117": applied, "C.118": admitted, "C.119": 200, "C.2106": edApplied, "C.2107": edAdmitted };
  return {
    doc: doc(label),
    extract: {
      values: vals(values),
      schemaVersion: schema,
      producer: "tier4_docling",
      markdown: `Please provide significant details about your early decision plan:
${note}
## C22. Early action
No
`,
    },
  };
}

const NOTE = "Applicants must state in writing that they will enroll if admitted.";

const history = buildAcceptanceHistory([
  year("2025-26", 14000, 900, 1985, 296, NOTE),
  year("2024-25", 13000, 950, 2005, 270, NOTE),
  year("2023-24", 12000, 1000, 1009, 267, NOTE),
]);

describe("early-decision copy", () => {
  it("names early-decision applicants, not first-year, and stays inside the lead caps", () => {
    const answer = edAnswerSentence("Bowdoin College", history);
    expect(answer).toContain("early-decision applicants");
    expect(answer).not.toContain("first-year applicants");
    expect(answer).not.toMatch(/odds|chances/i);
    const lead = edLeadSentences("Bowdoin College", history);
    expect(lead.length).toBeGreaterThan(0);
    expect(lead.length).toBeLessThanOrEqual(LEDE_MAX_SENTENCES);
    expect(lead.every((s) => s.trim().split(/\s+/).length <= LEDE_MAX_WORDS)).toBe(true);
    expect(lead.join(" ").trim().split(/\s+/).length).toBeLessThanOrEqual(LEDE_MAX_TOTAL_WORDS);
  });

  it("titles the latest ED rate and describes the span", () => {
    expect(earlyDecisionTitle("Bowdoin College", history)).toBe(
      "Bowdoin College Early Decision Rate: 14.9% for Fall 2025",
    );
    expect(edAnswerSentence("Bowdoin College", history)).toContain("(296 of 1,985) for fall 2025 (Class of 2029)");
    expect(earlyDecisionDescription("Bowdoin College", history)).toContain("early-decision applicants");
    expect(earlyDecisionDescription("Bowdoin College", history).length).toBeLessThanOrEqual(155);
  });
});

// ---------------------------------------------------------------------------
// PRD 042 round 2: plan-aware lead, title and description precedence.

import {
  dec2025Sentence,
  dec2026Sentence,
  earlyRoundDescription,
  earlyRoundLead,
  earlyRoundTitle,
  edNewPlanNote,
  scheduleClause,
} from "./early-decision-copy";
import {
  allEarlyRoundSchools,
  dec2026ScheduleState,
  dec2026ShortFigure,
  dec2026StatusLabel,
  getEarlyRoundSchool,
  type EarlyRoundSchool,
} from "./early-rounds";

function record(id: string, patch: Partial<EarlyRoundSchool> = {}): EarlyRoundSchool {
  const base = getEarlyRoundSchool(id);
  if (!base) throw new Error(`no record for ${id}`);
  return { ...base, ...patch };
}

describe("PRD 042 early-round copy", () => {
  const pending = (base: EarlyRoundSchool, scheduled: string | null = null): EarlyRoundSchool => ({
    ...base,
    dec_2026: {
      ...base.dec_2026,
      status: "Pending",
      scheduled_or_released: scheduled,
      released_date: null,
      applications: null,
      admitted: null,
      calculated_rate: null,
      published_rate: null,
      footnote: null,
      source_name: null,
      source_type: null,
      source_url: null,
    },
  });

  const released = (base: EarlyRoundSchool): EarlyRoundSchool => ({
    ...base,
    dec_2026: {
      ...base.dec_2026,
      status: "Released",
      scheduled_or_released: "Released Dec 11, 2026",
      released_date: "2026-12-11",
      plan_round: "Early Decision",
      applications: 3000,
      admitted: 600,
      calculated_rate: 0.2,
      source_name: "News",
      source_type: "Newsroom",
      source_url: "https://news.example.edu/class-of-2031",
    },
  });

  it("leads with a released Class of 2031 figure ahead of multi-year CDS history", () => {
    const school = released(record("dartmouth"));
    expect(history.years.length).toBeGreaterThan(1);
    expect(earlyRoundTitle("Dartmouth", school, history)).toBe("Dartmouth Early Decision Rate: 20.0% for Class of 2031");
    expect(earlyRoundDescription("Dartmouth", school, history)).toMatch(
      /^Dartmouth admitted 600 of 3,000 Early Decision applicants \(20\.0%\) for the Class of 2031\./,
    );
    const lead = earlyRoundLead("Dartmouth", school, history);
    expect(lead[0]).toBe("For the Class of 2031, Dartmouth admitted 600 of 3,000 early applicants (20.0%).");
    expect(lead.join(" ")).toContain("fall 2025");
  });

  const releasedWith = (
    base: EarlyRoundSchool,
    figures: Pick<EarlyRoundSchool["dec_2026"], "applications" | "admitted" | "calculated_rate" | "published_rate">,
    status: "Released" | "Partial" = "Released",
  ): EarlyRoundSchool => ({
    ...base,
    dec_2026: {
      ...base.dec_2026,
      status,
      scheduled_or_released: "Released Dec 11, 2026",
      released_date: "2026-12-11",
      plan_round: "Early Decision",
      footnote: null,
      source_name: "News",
      source_type: "Newsroom",
      source_url: "https://news.example.edu/class-of-2031",
      ...figures,
    },
  });

  it("leads with a rate-only Class of 2031 release ahead of CDS history (Michigan, USC)", () => {
    const school = releasedWith(record("dartmouth"), { applications: null, admitted: null, calculated_rate: null, published_rate: 0.16 });
    expect(earlyRoundTitle("Dartmouth", school, history)).toBe("Dartmouth Early Decision Rate: 16.0% for Class of 2031");
    expect(earlyRoundDescription("Dartmouth", school, history)).toMatch(
      /^Dartmouth’s Early Decision admit rate for the Class of 2031 is 16\.0%\./,
    );
    expect(dec2026Sentence("Dartmouth", school)).toBe("For the Class of 2031, Dartmouth reported an early admit rate of 16.0%.");
    const lead = earlyRoundLead("Dartmouth", school, history);
    expect(lead[0]).toBe("For the Class of 2031, Dartmouth reported an early admit rate of 16.0%.");
    expect(lead.join(" ")).toContain("fall 2025");
    // A rounded rate reads as approximate.
    const rounded = { ...school, dec_2026: { ...school.dec_2026, footnote: "Approximate rate from the school." } };
    expect(dec2026Sentence("Dartmouth", rounded)).toBe("For the Class of 2031, Dartmouth reported an early admit rate of about 16.0%.");
  });

  it("leads with an admits-only Class of 2031 release ahead of CDS history (Johns Hopkins)", () => {
    const school = releasedWith(record("johns-hopkins"), { applications: null, admitted: 551, calculated_rate: null, published_rate: null });
    const sentence = "For the Class of 2031, Johns Hopkins admitted 551 early applicants but hasn’t said how many applied.";
    expect(dec2026Sentence("Johns Hopkins", school)).toBe(sentence);
    expect(earlyRoundDescription("Johns Hopkins", school, history)).toMatch(
      /^Johns Hopkins admitted 551 Early Decision applicants for the Class of 2031, without an applicant total\./,
    );
    const lead = earlyRoundLead("Johns Hopkins", school, history);
    expect(lead[0]).toBe(sentence);
    expect(lead.join(" ")).toContain("fall 2025");
    // With CDS history the title keeps the CDS rate; without it, the admit count beats a generic title.
    expect(earlyRoundTitle("Johns Hopkins", school, history)).toMatch(/for Fall 2025$/);
    expect(earlyRoundTitle("Johns Hopkins", school, null)).toBe("Johns Hopkins Early Decision: 551 Admitted for Class of 2031");
    const partial = releasedWith(record("johns-hopkins"), { applications: null, admitted: 551, calculated_rate: null, published_rate: null }, "Partial");
    expect(dec2026Sentence("Johns Hopkins", partial)).toBe(
      "So far for the Class of 2031, Johns Hopkins has admitted 551 early applicants but hasn’t said how many applied.",
    );
    expect(earlyRoundLead("Johns Hopkins", partial, history)[0]).toMatch(/^So far for the Class of 2031/);
  });

  it("leads with an applications-only Class of 2031 release (Penn's shape last December)", () => {
    const school = releasedWith(record("upenn"), { applications: 7800, admitted: null, calculated_rate: null, published_rate: null });
    const sentence = "For the Class of 2031, Penn received 7,800 early applications but hasn’t said how many it admitted.";
    expect(dec2026Sentence("Penn", school)).toBe(sentence);
    expect(earlyRoundLead("Penn", school, history)[0]).toBe(sentence);
    expect(earlyRoundDescription("Penn", school, history)).toMatch(
      /^Penn received 7,800 Early Decision applications for the Class of 2031\./,
    );
    expect(dec2026ShortFigure(school.dec_2026)).toBe("7,800 applied");
  });

  it("titles a held-out binding-ED school plainly: the page passes no CDS history (Duke, NYU, Holy Cross)", () => {
    // EarlyRoundPage's metadata passes null history for a school held out of the Early Index.
    for (const [id, name] of [["duke", "Duke"], ["nyu", "NYU"], ["college-of-the-holy-cross", "Holy Cross"]] as const) {
      const school = pending(record(id));
      const title = earlyRoundTitle(name, school, null);
      const description = earlyRoundDescription(name, school, null);
      expect(title, id).toBe(`${name} Early Decision Acceptance Rate`);
      expect(description, id).toBe(`${name} Early Decision acceptance rate: Class of 2031 status, last December’s figures, and sources.`);
      for (const text of [title, description]) expect(text, id).not.toMatch(/%|Fall 20\d\d|fall 20\d\d/);
    }
  });

  it("titles a held-out school's released Class of 2031 figure even without CDS history", () => {
    const school = released(record("duke"));
    expect(earlyRoundTitle("Duke", school, null)).toBe("Duke Early Decision Rate: 20.0% for Class of 2031");
    expect(earlyRoundDescription("Duke", school, null)).toMatch(
      /^Duke admitted 600 of 3,000 Early Decision applicants \(20\.0%\) for the Class of 2031\./,
    );
  });

  it("keeps the September-only numerator with the verified ED rate, not announcements or older years", () => {
    const school = pending(record("middlebury-college"));
    const name = "Middlebury";
    expect(earlyRoundTitle(name, school, history)).toMatch(/14.9%.*September.*2025/);
    for (const text of [earlyRoundDescription(name, school, history), earlyRoundLead(name, school, history)[0]]) {
      expect(text).toMatch(/September.*14.9%.*all early-decision applicants/);
    }
    expect(earlyRoundTitle(name, released(school), history)).toMatch(/20.0% for Class of 2031/);
    const older = { ...history, years: history.years.filter((y) => y.yearStart < 2025) };
    expect(earlyRoundTitle(name, school, older)).not.toMatch(/September/);
  });

  it("titles a ranked binding-ED school with its CDS rate (Dartmouth, Cornell, Penn)", () => {
    for (const [id, name] of [["dartmouth", "Dartmouth"], ["cornell", "Cornell"], ["upenn", "Penn"]] as const) {
      const school = pending(record(id));
      expect(earlyRoundTitle(name, school, history), id).toBe(
        `${name} Early Decision Rate: 14.9%${name.length <= 11 ? ", Fall 2025 (Class of 2029)" : " for Fall 2025"}`,
      );
      expect(earlyRoundDescription(name, school, history), id).toMatch(
        new RegExp(`^${name} admitted 14\\.9% of early-decision applicants for fall 2025 \\(Class of 2029\\)\\. Class of 2031 status`),
      );
    }
  });

  it("keeps the CDS figure first while the school is still pending", () => {
    const school = pending(record("dartmouth"));
    expect(earlyRoundTitle("Dartmouth", school, history)).toMatch(/, Fall 2025 \(Class of 2029\)$/);
    const lead = earlyRoundLead("Dartmouth", school, history);
    expect(lead[0]).toMatch(/fall 2025/);
    // The daily-check note is the Class of 2031 card's, not repeated in the lede.
    expect(lead.join(" ")).not.toMatch(/every day/);
  });

  it("adds last December's figure when the newest CDS year is two years old (Duke)", () => {
    const old = buildAcceptanceHistory([year("2024-25", 13000, 950, 2005, 270, NOTE), year("2023-24", 12000, 1000, 1009, 267, NOTE)]);
    const lead = earlyRoundLead("Duke University", pending(record("duke")), old).join(" ");
    expect(lead).toMatch(/fall 2024/);
    expect(lead).toContain("Last December, for the Class of 2030, it admitted 731 of 6,159 early applicants (11.9%).");
  });

  it("labels Georgia Tech's Georgia-residents-only pool everywhere its rate appears", () => {
    const base = record("georgia-tech");
    const gt: EarlyRoundSchool = {
      ...base,
      dec_2026: {
        ...base.dec_2026,
        status: "Released",
        scheduled_or_released: "Released Dec 4, 2026",
        released_date: "2026-12-04",
        plan_round: "Early Action 1 (Georgia residents)",
        applications: 9810,
        admitted: 2900,
        calculated_rate: 2900 / 9810,
        published_rate: null,
        footnote: null,
      },
    };
    expect(dec2026Sentence("Georgia Tech", gt)).toBe(
      "For the Class of 2031, Georgia Tech admitted 2,900 of 9,810 early applicants (29.6%), counting Georgia residents only (Early Action 1).",
    );
    expect(earlyRoundTitle("Georgia Tech", gt, null)).toBe("Georgia Tech Early Action Rate: 29.6% for Georgia Residents");
    expect(earlyRoundDescription("Georgia Tech", gt, null)).toContain("Georgia residents only");
    expect(dec2025Sentence(gt)).toBe(
      "Last December, for the Class of 2030, it admitted about 2,640 of 8,700 early applicants (roughly 30.3%), counting GA residents only (Early Action 1).",
    );
  });

  it("states UGA's in-state partial release as approximate and scoped, and keeps it out of the title", () => {
    const base = record("uga");
    const uga: EarlyRoundSchool = {
      ...base,
      dec_2026: {
        ...base.dec_2026,
        status: "Partial",
        scheduled_or_released: "In-state released Nov 20; out-of-state Dec 11, 2026",
        released_date: "2026-11-20",
        plan_round: "Early Action (in-state applicants)",
        applications: 14600,
        admitted: 6600,
        calculated_rate: 6600 / 14600,
        published_rate: null,
        footnote: "Approximate in-state counts from UGA admissions blog.",
      },
    };
    expect(dec2026Sentence("UGA", uga)).toBe(
      "So far for the Class of 2031, UGA has admitted about 6,600 of 14,600 early applicants (roughly 45.2%), counting in-state applicants only (Early Action).",
    );
    expect(earlyRoundTitle("UGA", uga, null)).not.toMatch(/45/);
    expect(earlyRoundLead("UGA", uga, null)[0]).toMatch(/^So far for the Class of 2031/);
  });

  it("puts the right preposition before every schedule value in the store", () => {
    expect(scheduleClause("By Dec 23, 2026 (scheduled)")).toBe("by Dec 23, 2026");
    expect(scheduleClause("Dec 11, 2026 (scheduled)")).toBe("on Dec 11, 2026");
    expect(scheduleClause("Mid-December 2026 (scheduled)")).toBe("in mid-December 2026");
    expect(scheduleClause("December 2026")).toBe("in December 2026");
    for (const school of allEarlyRoundSchools()) {
      const sentence = dec2026Sentence(school.display_name, school);
      expect(sentence, school.school_id).not.toMatch(/expected (Dec|Mid|By)/);
      expect(sentence, school.school_id).not.toMatch(/\babout [\d,]+ of about\b/);
    }
  });

  it("never stacks three abouts in last December's sentence", () => {
    for (const school of allEarlyRoundSchools()) {
      const sentence = dec2025Sentence(school) ?? "";
      expect((sentence.match(/\babout\b/g) ?? []).length, school.school_id).toBeLessThanOrEqual(1);
    }
  });

  it("explains a new binding round without blaming missing counts", () => {
    expect(edNewPlanNote("University of Florida", 2027)).toBe(
      "University of Florida began binding Early Decision with applicants for fall 2027. Its Common Data Set reports so far cover earlier classes, so they count overall first-year admissions but no early decision applicants yet.",
    );
    // The New plan box carries the plan change, so the lede doesn't repeat it.
    const ufPending = pending(record("uf"), "By Dec 11, 2026 (scheduled)");
    expect(earlyRoundLead("University of Florida", ufPending, null, undefined, "2026-12-10").join(" ")).toBe(
      "Class of 2031 early results are expected by Dec 11, 2026.",
    );
    expect(earlyRoundLead("University of Florida", ufPending, null, undefined, "2026-12-12").join(" ")).toBe(
      "Class of 2031 early results were scheduled by Dec 11, 2026; Quadfile hasn’t confirmed public figures yet.",
    );
  });

  it("handles past-due time boundaries across ET/PT, date-only, compound, and month schedules", () => {
    // 1. Timed ET boundary (Bowdoin: Dec 11, 2026, 7:00 p.m. ET -> 2026-12-12T00:00:00Z).
    const bowdoin = pending(record("bowdoin"), "Dec 11, 2026, 7:00 p.m. ET (scheduled)");
    expect(dec2026ScheduleState(bowdoin.dec_2026, "2026-12-11T18:59:00-05:00")).toBe("upcoming");
    expect(dec2026StatusLabel(bowdoin.dec_2026, "2026-12-11T18:59:00-05:00")).toBe("Expected");
    expect(dec2026Sentence("Bowdoin College", bowdoin, "2026-12-11T18:59:00-05:00")).toBe(
      "Class of 2031 early results are expected on Dec 11, 2026, 7:00 p.m. ET.",
    );

    expect(dec2026ScheduleState(bowdoin.dec_2026, "2026-12-11T19:00:00-05:00")).toBe("passed");
    expect(dec2026StatusLabel(bowdoin.dec_2026, "2026-12-11T19:00:00-05:00")).toBe("Awaiting confirmation");
    expect(dec2026Sentence("Bowdoin College", bowdoin, "2026-12-12")).toBe(
      "Class of 2031 early results were scheduled on Dec 11, 2026, 7:00 p.m. ET; Quadfile hasn’t confirmed public figures yet.",
    );

    // 2. Timed PT boundary (Stanford: Dec 11, 2026, 4:00 p.m. PT = 7:00 p.m. ET).
    const stanford = pending(record("stanford"), "Dec 11, 2026, 4:00 p.m. PT (scheduled)");
    expect(dec2026ScheduleState(stanford.dec_2026, "2026-12-11T15:59:00-08:00")).toBe("upcoming");
    expect(dec2026ScheduleState(stanford.dec_2026, "2026-12-11T19:00:00-05:00")).toBe("passed");

    // 3. Date-only same-day ET boundary stays upcoming all day until next calendar day ET.
    const richmond = pending(record("university-of-richmond"), "Dec 12, 2026 (scheduled)");
    expect(dec2026ScheduleState(richmond.dec_2026, "2026-12-12")).toBe("upcoming");
    expect(dec2026ScheduleState(richmond.dec_2026, "2026-12-12T23:59:00-05:00")).toBe("upcoming");
    expect(dec2026ScheduleState(richmond.dec_2026, "2026-12-13T00:01:00-05:00")).toBe("passed");

    // 4. Compound two-date schedule (WashU: ED I Dec 11, EA Dec 23).
    const washu = pending(
      record("washington-university-in-st-louis"),
      "By Dec 11, 2026 (ED I) and Dec 23, 2026 (EA) (scheduled)",
    );
    expect(dec2026ScheduleState(washu.dec_2026, "2026-12-10")).toBe("upcoming");
    expect(dec2026ScheduleState(washu.dec_2026, "2026-12-12")).toBe("partial_passed");
    expect(dec2026StatusLabel(washu.dec_2026, "2026-12-12")).toBe("Awaiting confirmation");
    expect(dec2026Sentence("WashU", washu, "2026-12-12")).toContain(
      "A scheduled Class of 2031 release date has passed",
    );
    expect(dec2026ScheduleState(washu.dec_2026, "2026-12-24")).toBe("passed");

    // 5. Imprecise month-only schedule (UChicago: Mid-December 2026) stays upcoming until Jan 2027.
    const uchicago = pending(record("uchicago"), "Mid-December 2026 (scheduled)");
    expect(dec2026ScheduleState(uchicago.dec_2026, "2026-12-31")).toBe("upcoming");
    expect(dec2026ScheduleState(uchicago.dec_2026, "2027-01-01")).toBe("passed");

    // 6. All 66 live school records respect LEDE_MAX_WORDS / LEDE_MAX_TOTAL_WORDS and produce clean wording.
    for (const school of allEarlyRoundSchools()) {
      const lead = earlyRoundLead(school.display_name, school, null);
      expect(lead.every((s) => s.trim().split(/\s+/).length <= LEDE_MAX_WORDS), school.school_id).toBe(true);
      expect(lead.join(" ").trim().split(/\s+/).length, school.school_id).toBeLessThanOrEqual(LEDE_MAX_TOTAL_WORDS);
    }
  });
});
