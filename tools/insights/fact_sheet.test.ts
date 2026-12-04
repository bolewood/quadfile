import { describe, expect, it } from "vitest";
import { attachPeers, buildFact, buildFactSheet, canonicalJson, INSIGHT_PIPELINE_VERSION, peerSchool, pointsChange, rankSignals, selectivityBand, sourceSummary, SPECS, trimFactDisplays, trimZeroTenths } from "./fact_sheet";
import { clauseComposer } from "./writer";
import { exampleInput, exampleRows, exampleSheet, peerSet, row } from "./fixtures";
import { checkDistinctness, distinctnessNotes, MAX_COLLISION_EXAMPLES, MAX_TRIGRAM_JACCARD, skeleton } from "./distinctness";

describe("buildFactSheet reads gated school_trend_years rows only", () => {
  const sheet = exampleSheet();
  const fact = (id: string) => sheet.facts.find((f) => f.id === id)!;

  it("D4: A. trends start at fall 2022; the fall 2021 row is never an anchor", () => {
    expect(fact("admit_rate").series.map((p) => p.label)).toEqual(["fall 2022", "fall 2023", "fall 2025"]);
    expect(fact("admit_rate").change).toMatchObject({ display: "7", direction: "down", unit: "points" });
    expect(fact("applicants").change).toMatchObject({ display: "34%", absoluteDisplay: "3,400" });
  });

  it("a suppressed year is absent, shown as a gap, and breaks monotonic (no gate recomputed here)", () => {
    expect(fact("admit_rate").gaps).toEqual(["fall 2024"]);
    expect(fact("admit_rate").monotonic).toBe(false);
    // A suppressed row with a value smuggled in is still ignored.
    const smuggled = buildFactSheet(exampleInput({ rows: [...exampleRows(), { ...row("admit_rate", "cds", 2024, 0.5), gate_status: "suppressed" }] }));
    expect(smuggled.facts.find((f) => f.id === "admit_rate")!.series.map((p) => p.label)).not.toContain("fall 2024");
  });

  it("Scorecard levels are level-only facts with no 2022 floor", () => {
    const old = buildFactSheet(exampleInput({ rows: [...exampleRows().filter((r) => r.source !== "scorecard"), row("avg_net_price", "scorecard", 2019, 30000)] }));
    expect(old.facts.find((f) => f.id === "net_price")).toMatchObject({ level_only: true, year_range: "2019–20", change: null });
  });

  it("D3: B. public colleges get in-state and out-of-state facts; private colleges one published sticker price", () => {
    expect(sheet.facts.filter((f) => f.id.startsWith("sticker_price")).map((f) => [f.id, f.label])).toEqual([["sticker_price", "published sticker price"]]);
    const pub = exampleSheet({ control: "public" });
    expect(pub.facts.filter((f) => f.id.startsWith("sticker_price")).map((f) => f.label)).toEqual(["in-state sticker price", "out-of-state sticker price"]);
  });

  it("retention uses CDS when it has two passing years, never mixed with IPEDS", () => {
    expect(fact("retention")).toMatchObject({ source: "cds", source_name: "Common Data Set" });
    const ipedsOnly = buildFactSheet(exampleInput({ rows: exampleRows().filter((r) => !(r.metric_key === "retention_rate" && r.source === "cds")) }));
    expect(ipedsOnly.facts.find((f) => f.id === "retention")).toMatchObject({ source: "ipeds", series: expect.arrayContaining([expect.objectContaining({ label: "fall 2022" })]) });
  });

  it("records source documents, a source summary and the CDS year it was updated with", () => {
    expect(sheet.source_document_ids).toContain("00000000-0000-0000-0000-000000002025");
    expect(sheet.source_summary).toBe("Based on CDS 2022–23 to 2025–26, IPEDS 2022–23 to 2024–25, and College Scorecard 2022–23 (dollar figures in nominal dollars)");
    expect(sheet.updated_with_cds_year).toBe("2025–26");
    expect(sheet.ranges).toEqual({ sat: { year: "fall 2025", display: "1310–1490" }, act: { year: "fall 2025", display: "28–33" } });
  });

  it("#634: the source line says nominal dollars once, only when a dollar trend is on the sheet", () => {
    expect(INSIGHT_PIPELINE_VERSION).toBe("2026-12-04.2");
    const noDollars = sheet.facts.filter((f) => f.unit !== "dollars");
    expect(sourceSummary(noDollars)).toBe("Based on CDS 2022–23 to 2025–26");
    // Scorecard's net price is a level, not a trend: no nominal note for it alone.
    const levelDollars = sheet.facts.filter((f) => f.unit !== "dollars" || f.level_only);
    expect(levelDollars.some((f) => f.unit === "dollars")).toBe(true);
    expect(sourceSummary(levelDollars)).not.toContain("nominal");
    const grantOnly = sheet.facts.filter((f) => f.id === "need_grant");
    expect(sourceSummary(grantOnly)).toBe("Based on CDS 2022–23 to 2025–26 (dollar figures in nominal dollars)");
    expect(sheet.source_summary.match(/nominal/g)).toHaveLength(1);
  });

  it("blind-read polish: rate and point displays drop a machine '.0' but keep non-zero tenths", () => {
    expect(["5.0%", "1.0", "16.0", "0.0", "3.2%", "4.2%", "0.5", "1.6", "7.5%", "10%", "100%", "$1,000"].map(trimZeroTenths))
      .toEqual(["5%", "1", "16", "0", "3.2%", "4.2%", "0.5", "1.6", "7.5%", "10%", "100%", "$1,000"]);
    expect(pointsChange("3.2%", "4.2%").display).toBe("1");
    expect(pointsChange("5%", "21%").display).toBe("16");
    expect(pointsChange("3.2%", "3.7%").display).toBe("0.5");
    expect(pointsChange("5%", "3.4%").display).toBe("1.6");
    const f = buildFact(SPECS.admit_rate, [{ yearStart: 2022, value: 0.032 }, { yearStart: 2023, value: 0.05 }, { yearStart: 2025, value: 0.042 }])!;
    expect(f.series.map((p) => p.display)).toEqual(["3.2%", "5%", "4.2%"]);
    expect(f.change).toMatchObject({ display: "1", direction: "up", from: { display: "3.2%" }, to: { display: "4.2%" } });
  });

  it("blind-read polish: Writer A says '1 point', never '1.0 points'", () => {
    const rows = exampleRows().map((r) => (r.metric_key === "admit_rate" ? { ...r, value_numeric: r.year_start === 2022 ? 0.032 : r.year_start === 2025 ? 0.042 : r.value_numeric == null ? null : 0.035 } : r));
    const s = buildFactSheet(exampleInput({ rows }));
    const draft = clauseComposer(s, rankSignals(s));
    expect(draft).toContain("up 1{admit_rate} point from 3.2%{admit_rate}");
    expect(draft).not.toMatch(/\d\.0\{|\.0 points/);
  });

  it("trimFactDisplays brings a stored spike fact into line, and leaves non-rate facts alone", () => {
    const old = buildFact(SPECS.admit_rate, [{ yearStart: 2022, value: 0.032 }, { yearStart: 2025, value: 0.042 }])!;
    const stored = { ...old, series: old.series.map((p) => ({ ...p, display: p.display === "4.2%" ? "5.0%" : p.display })), change: { ...old.change!, display: "1.0", to: { ...old.change!.to, display: "5.0%" } } };
    const t = trimFactDisplays(stored);
    expect(t.series.map((p) => p.display)).toEqual(["3.2%", "5%"]);
    expect(t.change).toMatchObject({ display: "1", to: { display: "5%" } });
    const grant = sheet.facts.find((f) => f.id === "need_grant")!;
    expect(trimFactDisplays(grant)).toBe(grant);
  });

  it("#634: keeps a 2022–23 series whole even when C1 starts later", () => {
    const rows = exampleRows().filter((r) => !(["admit_rate", "applicants", "enrolled_share"].includes(r.metric_key) && r.year_start === 2022));
    const s = buildFactSheet(exampleInput({ rows }));
    expect(s.facts.find((f) => f.id === "admit_rate")!.series[0].label).toBe("fall 2023");
    expect(s.facts.find((f) => f.id === "sticker_price")!.series[0].label).toBe("2022–23");
  });
});

describe("selectivityBand (pr626-r2 hardening: open admission first)", () => {
  it("a school that turned open-admission leaves its old admit-rate band at once (Lake Superior State, fall 2024)", () => {
    const input = exampleInput({ openAdmissions: [{ yearStart: 2023, open: false }, { yearStart: 2024, open: true }] });
    expect(selectivityBand(input)).toBe("open admission");
  });
  it("a school that left open admission goes back to its admit rate", () => {
    expect(selectivityBand(exampleInput({ openAdmissions: [{ yearStart: 2023, open: true }, { yearStart: 2024, open: false }] }))).toBe("15-49%");
  });
});

describe("peers and signals", () => {
  it("compares a change only with peers over the same two years, and ranks on the peer z", () => {
    const sheet = exampleSheet();
    attachPeers(sheet, peerSet(25));
    const admit = sheet.facts.find((f) => f.id === "admit_rate")!;
    expect(admit.peer).toMatchObject({ level: "control+carnegie+band", n: 25, window: "fall 2022 to fall 2025" });
    const signals = rankSignals(sheet);
    expect(signals.find((s) => s.fact_id === "admit_rate")).toMatchObject({ kind: "change", score: Math.abs(admit.peer!.z) });
  });
  it("fewer than 20 peers: no z, flagged", () => {
    const sheet = exampleSheet();
    attachPeers(sheet, peerSet(19));
    expect(sheet.facts.find((f) => f.id === "admit_rate")!.suppression_flags).toContain("peer_n_below_20");
  });
  it("combined-campus filings stay out of peer buckets", () => {
    const p = peerSchool(exampleInput({ rows: exampleRows().map((r) => ({ ...r, combined_filing: r.source === "cds" })) }));
    expect(Object.keys(p.series).every((k) => !k.startsWith("cds:"))).toBe(true);
  });
});

describe("peerSchool level-only rows (pr628-r1)", () => {
  it("uses the latest Scorecard release whatever order the rows come in, as buildFactSheet does", () => {
    const rows = [
      ...exampleRows().filter((r) => r.metric_key !== "avg_net_price"),
      row("avg_net_price", "scorecard", 2023, 33000),
      row("avg_net_price", "scorecard", 2019, 28000),
      row("avg_net_price", "scorecard", 2021, 30000),
    ];
    expect(peerSchool(exampleInput({ rows })).levels.avg_net_price).toBe(33000);
    expect(peerSchool(exampleInput({ rows: [...rows].reverse() })).levels.avg_net_price).toBe(33000);
    expect(buildFactSheet(exampleInput({ rows })).facts.find((f) => f.id === "net_price")!.series[0].display).toBe("$33,000");
  });
});

describe("canonicalJson", () => {
  it("sorts keys at every depth", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe('{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}');
  });
});

describe("distinctness", () => {
  const a = "Example College admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022 (Common Data Set). The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).";
  it("masks names, years and numbers into sentence skeletons", () => {
    expect(skeleton("Example College admitted 24%{admit_rate} for fall 2025.", "Example College")).toBe("s admitted # for fall y");
  });
  it("flags a paragraph that copies another school's structure, and passes a different one", () => {
    const twin = { school_id: "other", school_name: "Other College", text: a.replace("Example College", "Other College").replace("24%", "40%") };
    expect(checkDistinctness(a, "Example College", [twin])).toMatchObject({ distinct: false, nearest_school_id: "other" });
    const different = { school_id: "x", school_name: "X University", text: "Students receiving need-based aid at X University got an average need-based grant of $45,000 in 2025–26. Applications fell 3% from fall 2022 to fall 2025." };
    expect(checkDistinctness(a, "Example College", [different]).distinct).toBe(true);
    expect(checkDistinctness(a, "Example College", [{ ...twin, school_id: "example-college" }], "example-college").compared).toBe(0);
  });

  it("nearest_school_id names the school that made the draft fail, not one with a higher score that passed (pr628-r1)", () => {
    const s1 = "Example College admitted 24%{admit_rate} of applicants for fall 2025, down 7{admit_rate} points from 31%{admit_rate} for fall 2022 (Common Data Set).";
    const s2 = "The published sticker price rose from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS, nominal dollars).";
    const s3 = "Students receiving need-based aid got an average need-based grant of $45,000{need_grant} in 2025–26 (Common Data Set, nominal dollars).";
    const draft = [s1, s2, s3].join(" ");
    const filler = "Graduates of this school report broad satisfaction with advising, housing, dining, internships, athletics, clubs, libraries, laboratories, studios, theaters and many other services offered across the residential campus and its surrounding neighborhoods every single semester.";
    // Two of three sentence skeletons copied (share fails), but diluted trigrams.
    const share = { school_id: "share", school_name: "Share College", text: `${[s1, s2].join(" ").replace("Example College", "Share College")} ${filler} ${filler.replace(/s\b/g, "")}` };
    // Reworded throughout: more shared trigrams than `share`, but under both limits (0.389 against #634's 0.40).
    const jac = { school_id: "jac", school_name: "Jac College", text: draft.replace("Example College", "Jac College").replace("admitted", "accepted").replace("of applicants for fall 2025, down", "of its applicants in fall 2025, a drop of").replace("published sticker price rose", "listed sticker price climbed").replace("receiving need-based aid got", "with need-based aid received") };
    expect(checkDistinctness(draft, "Example College", [jac]).distinct).toBe(true);
    const both = checkDistinctness(draft, "Example College", [jac, share]);
    expect(both).toMatchObject({ distinct: false, nearest_school_id: "share" });
    expect(both.max_trigram_jaccard).toBeGreaterThan(checkDistinctness(draft, "Example College", [share]).max_trigram_jaccard);
  });

  it("#634: trigram overlap above 0.40 fails (0.6 let it through), and the result names what collided", () => {
    expect(MAX_TRIGRAM_JACCARD).toBe(0.4);
    // The pr628-r1 rewording before #634: 0.548, distinct under 0.6, not under 0.40.
    const reworded = { school_id: "jac", school_name: "Jac College", text: a.replace("Example College", "Jac College").replace("admitted", "accepted").replace("published sticker price rose", "listed sticker price climbed") };
    const r = checkDistinctness(a, "Example College", [reworded]);
    expect(r.max_trigram_jaccard).toBeGreaterThan(0.4);
    expect(r.max_trigram_jaccard).toBeLessThanOrEqual(0.6);
    expect(r.distinct).toBe(false);
    expect(r.shared_trigrams.length).toBeGreaterThan(0);
    expect(r.shared_trigrams.length).toBeLessThanOrEqual(MAX_COLLISION_EXAMPLES);
    expect(r.shared_trigrams).toContain("of applicants for");
    // Wordier trigrams come first: an all-mask trigram ("# y #") tells a writer nothing.
    expect(r.shared_trigrams[0].split(" ").some((w) => !["s", "y", "#"].includes(w))).toBe(true);
    const notes = distinctnessNotes(r);
    expect(notes[0]).toMatch(/word overlap 0\.\d+ is above 0\.4; avoid these phrases/);
    expect(notes[0]).toContain('"of applicants for"');
    expect(notes.at(-1)).toMatch(/rose steadily/);
  });

  it("#634: a copied sentence pattern is reported as a skeleton, and a distinct draft gets no notes", () => {
    const twin = { school_id: "other", school_name: "Other College", text: a.replace("Example College", "Other College").replace("24%", "40%") };
    const r = checkDistinctness(a, "Example College", [twin]);
    expect(r.shared_skeletons).toContain("s admitted # of applicants for fall y down # points from # for fall y common data set");
    expect(distinctnessNotes(r).join(" ")).toMatch(/100% of sentences repeat another paragraph's sentence pattern/);
    const none = checkDistinctness(a, "Example College", []);
    expect(none).toMatchObject({ distinct: true, compared: 0, shared_trigrams: [], shared_skeletons: [] });
    expect(distinctnessNotes(none)).toEqual([]);
  });
});
