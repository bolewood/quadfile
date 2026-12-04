import { test } from "node:test";
import assert from "node:assert/strict";
import {
  attachPeers, bandCells, buildFact, buildFactSheet, isMonotonic, isSteady, logit, MAX_BAND_CELLS, peerZ, rankSignals, readCdsYear, readShare,
  scaledChange, selectivityBand, SPECS, type GateLog,
} from "./factsheet.ts";
import { c1Year, cdsYear, exampleInput, exampleSheet, peerSet } from "./fixtures.ts";
import { pointsChange } from "./format.ts";

const fact = (sheet: ReturnType<typeof exampleSheet>, id: string) => sheet.facts.find((f) => f.id === id)!;

test("fact sheet: every fact carries the PRD fields", () => {
  const sheet = exampleSheet();
  for (const f of sheet.facts) {
    for (const k of ["id", "metric", "unit", "source", "year_range", "series", "change", "monotonic", "peer_bucket", "peer_z_score", "suppression_flags"]) {
      assert.ok(k in f, `${f.id} missing ${k}`);
    }
    assert.ok(["percent", "dollars", "count"].includes(f.unit));
  }
});

test("C1: window starts fall 2022 (never anchored on fall 2021); suppressed years excluded and flagged", () => {
  const f = fact(exampleSheet(), "admit_rate");
  assert.deepEqual(f.series.map((p) => p.yearStart), [2022, 2023, 2025]);
  assert.equal(f.change!.from.label, "fall 2022");
  assert.ok(f.suppression_flags.some((s) => s.includes("fall 2024 suppressed_by_gate:ipeds_suppress")));
  assert.deepEqual(f.gaps, ["fall 2024"]);
  assert.equal(f.monotonic, false, "a gap breaks monotonic");
});

test("rate change is in points, from the rounded displays", () => {
  const f = fact(exampleSheet(), "admit_rate");
  assert.equal(f.change!.unit, "points");
  assert.equal(f.change!.from.display, "31%");
  assert.equal(f.change!.to.display, "24%");
  assert.equal(f.change!.display, "7");
  assert.equal(f.change!.direction, "down");
  // Under 10% shares keep a decimal, and so does the point change.
  assert.deepEqual(pointsChange("4.0%", "3.2%"), { value: -0.8, display: "0.8" });
});

test("count and dollar changes are relative percent; dollars also absolute", () => {
  const sheet = exampleSheet();
  const apps = fact(sheet, "applicants");
  assert.equal(apps.change!.unit, "percent");
  assert.equal(apps.change!.display, "34%");
  const price = fact(sheet, "sticker_price");
  assert.equal(price.change!.absoluteDisplay, "$8,600");
  assert.equal(price.change!.display, "12%");
  assert.equal(price.label, "published sticker price");
  assert.equal(price.monotonic, true);
});

test("public schools get in-state and out-of-state sticker price facts", () => {
  const sheet = exampleSheet({ control: "public" });
  assert.ok(fact(sheet, "sticker_price_in_state"));
  assert.ok(fact(sheet, "sticker_price_out_of_state"));
  assert.equal(sheet.facts.find((f) => f.id === "sticker_price"), undefined);
});

test("C9 share gate: percent, fraction, ambiguous 1, out of range", () => {
  assert.deepEqual(readShare(35), { value: 0.35, flag: null });
  assert.deepEqual(readShare(0.35), { value: 0.35, flag: "fraction_form" });
  assert.deepEqual(readShare(1), { value: null, flag: "ambiguous_one" });
  assert.deepEqual(readShare(150), { value: null, flag: "out_of_range" });
  assert.deepEqual(readShare(0), { value: 0, flag: null });
});

test("SAT and ACT submit shares are separate facts, never summed", () => {
  const sheet = exampleSheet();
  assert.equal(fact(sheet, "sat_submit").series[0].display, "40%");
  assert.equal(fact(sheet, "act_submit").series[0].display, "20%");
  assert.equal(sheet.facts.filter((f) => /submit/.test(f.id)).length, 2);
});

test("B22 gate: 2025-26 reads B.2203 (percent), not B.2201 (cohort count)", () => {
  const log: GateLog[] = [];
  const r = readCdsYear(cdsYear(2025, { "B.2201": 712, "B.2202": 641, "B.2203": 90 }, "2025-26"), log);
  assert.equal(r.b22, 0.9);
  // Reinsertion: the same cells under the 2024-25 numbering read B.2201 and are rejected as out of range.
  const wrong = readCdsYear(cdsYear(2025, { "B.2201": 712, "B.2202": 641, "B.2203": 90 }, "2024-25"), []);
  assert.equal(wrong.b22, null);
  // Without B.2203 the 2025-26 counts give the rate.
  assert.equal(readCdsYear(cdsYear(2025, { "B.2201": 800, "B.2202": 640 }, "2025-26"), []).b22, 0.8);
});

test("B22 gate rejects implausible retention; H.211 gate rejects out-of-range dollars", () => {
  const log: GateLog[] = [];
  const r = readCdsYear(cdsYear(2024, { "B.2201": 12, "H.211": 120 }), log);
  assert.equal(r.b22, null);
  assert.equal(r.h211, null);
  assert.ok(log.some((l) => l.metric === "b22" && l.reason === "implausible_retention"));
  assert.ok(log.some((l) => l.metric === "h211" && l.reason === "grant_out_of_range"));
});

test("unknown CDS template: nothing read", () => {
  const log: GateLog[] = [];
  const r = readCdsYear({ ...cdsYear(2022, { "C.901": 40 }), schemaVersion: "2019-20", producer: "tier2_acroform" }, log);
  assert.equal(r.sat, null);
  assert.ok(log.every((l) => l.reason === "unknown_template"));
});

test("retention: CDS B22 when it has two window years, else IPEDS, never mixed", () => {
  const sheet = exampleSheet();
  assert.equal(fact(sheet, "retention").source, "cds");
  const ipedsOnly = exampleSheet({ cds: [] });
  const r = fact(ipedsOnly, "retention");
  assert.equal(r.source, "ipeds");
  assert.equal(r.series[0].label, "fall 2022");
});

test("monotonic requires three consecutive points in one direction", () => {
  assert.equal(isMonotonic([1, 2, 3], false), true);
  assert.equal(isMonotonic([3, 2, 1], false), true);
  assert.equal(isMonotonic([1, 2], false), false);
  assert.equal(isMonotonic([1, 3, 2], false), false);
  assert.equal(isMonotonic([1, 2, 3], true), false);
});

test("logit scale makes a move at 4% larger than the same points at 50%", () => {
  const low = scaledChange("percent", 0.04, 0.032)!;
  const mid = scaledChange("percent", 0.5, 0.492)!;
  assert.ok(Math.abs(low) > 5 * Math.abs(mid));
  assert.ok(Math.abs(logit(0) - logit(0.001)) < 1e-9, "0 is clamped");
  assert.equal(scaledChange("dollars", 0, 10), null);
  assert.ok(Math.abs(scaledChange("count", 100, 200)! - Math.log(2)) < 1e-12);
});

test("peer z: full bucket when n >= 20, fallback to control + Carnegie, null below 20", () => {
  const self = { ipedsId: "me", control: "private", carnegie: 21, band: "15-49%" };
  const valueOf = (p: any) => scaledChange("percent", p.series["cds:admit_rate"][2024], p.series["cds:admit_rate"][2025]);
  const full = peerZ(self, 0.1, peerSet(25), valueOf, "w");
  assert.equal(full!.level, "control+carnegie+band");
  assert.equal(full!.n, 25);
  // 10 in the band + 15 in other bands of the same Carnegie class → fallback.
  const mixed = [...peerSet(10), ...peerSet(15, "50-79%")];
  const fb = peerZ(self, 0.1, mixed, valueOf, "w");
  assert.equal(fb!.level, "control+carnegie");
  assert.equal(fb!.n, 25);
  assert.equal(peerZ(self, 0.1, peerSet(19), valueOf, "w"), null);
  // The school itself is never its own peer.
  const withSelf = [...peerSet(19), { ...peerSet(1)[0], ipedsId: "me" }];
  assert.equal(peerZ(self, 0.1, withSelf, valueOf, "w"), null);
});

test("comparable windows: a peer missing either endpoint year is left out", () => {
  const sheet = exampleSheet();
  sheet.selectivity_band = "15-49%";
  sheet.ipeds_id = "me";
  // Example College has no gated fall 2024, so the 2024→2025 CDS window does not exist for it.
  attachPeers(sheet, peerSet(30), { "cds:admit_rate": [2024, 2025] });
  const f = fact(sheet, "admit_rate");
  assert.equal(f.peer, null);
  assert.ok(f.suppression_flags.some((s) => s.startsWith("no_comparable_peer_window")));

  const peers = peerSet(40);
  peers.slice(0, 12).forEach((p) => delete p.series["cds:admit_rate"][2024]);
  const shown2024 = exampleSheet().c1_years.map((y) => (y.yearStart === 2024 ? { ...y, status: "shown" as const, applied: 12100, admitted: 3000, enrolled: 900 } : y));
  const sheet2 = exampleSheet({ c1: shown2024 });
  sheet2.selectivity_band = "15-49%";
  attachPeers(sheet2, peers, { "cds:admit_rate": [2024, 2025] });
  assert.equal(fact(sheet2, "admit_rate").peer!.n, 28);
  assert.equal(fact(sheet2, "admit_rate").peer!.window, "fall 2024 to fall 2025");
});

test("signals: steady facts are labelled steady; peer-backed changes outrank fixed-scale ones", () => {
  const sheet = exampleSheet();
  const steady = fact(sheet, "act_submit");
  assert.equal(isSteady(steady), true);
  const signals = rankSignals(sheet);
  assert.equal(signals.find((s) => s.fact_id === "act_submit")!.kind, "steady");
  assert.ok(signals.every((s, i) => i === 0 || signals[i - 1].score >= s.score));
});

test("band: nine candidate cells exceed the cap of eight", () => {
  const cells = bandCells(exampleSheet());
  assert.equal(cells.length, 9);
  assert.ok(cells.length > MAX_BAND_CELLS);
});

test("selectivity bands", () => {
  assert.equal(selectivityBand(0.04, false), "under 15%");
  assert.equal(selectivityBand(0.6, false), "50-79%");
  assert.equal(selectivityBand(null, true), "open admission");
});

test("buildFact returns null outside the window", () => {
  assert.equal(buildFact(SPECS.applicants, [{ yearStart: 2021, value: 10 }]), null);
});

test("C9 count gate: share must agree with submitters ÷ enrolled; a non-integer count rejects the share", () => {
  const ok = readCdsYear(cdsYear(2025, { "C.901": 79, "C.903": 1325 }), [], 1675);
  assert.equal(ok.sat, 0.79);
  const log: GateLog[] = [];
  // Reinsertion: the same share against a count that says 30%.
  const bad = readCdsYear(cdsYear(2025, { "C.901": 79, "C.903": 500 }), log, 1675);
  assert.equal(bad.sat, null);
  assert.ok(log.some((l) => l.reason === "disagrees_with_submitter_count"));
  const malformed = readCdsYear(cdsYear(2024, { "C.901": "0.0925", "C.903": "0.0026" }), [], null);
  assert.equal(malformed.sat, null);
});

test("large one-step moves are flagged for review", () => {
  const f = buildFact(SPECS.sat_submit, [{ yearStart: 2024, value: 0.54 }, { yearStart: 2025, value: 0.79 }])!;
  assert.ok(f.suppression_flags.some((s) => s.startsWith("large_change_review")));
  const g = buildFact(SPECS.sat_submit, [{ yearStart: 2024, value: 0.54 }, { yearStart: 2025, value: 0.6 }])!;
  assert.equal(g.suppression_flags.length, 0);
});

test("a relative change that rounds to 0% is unchanged, not 'down 0%'", () => {
  const f = buildFact(SPECS.applicants, [{ yearStart: 2022, value: 22255 }, { yearStart: 2025, value: 22184 }])!;
  assert.equal(f.change!.display, "0%");
  assert.equal(f.change!.direction, "unchanged");
});

test("ranking: a peer z over a shorter window than the narrated change does not set the score", () => {
  const sheet = exampleSheet();
  const f = fact(sheet, "sat_submit"); // narrated fall 2022 → fall 2025
  f.peer = { bucket: "b", level: "control+carnegie+band", n: 30, window: "fall 2024 to fall 2025", z: 9 };
  const s = rankSignals(sheet).find((x) => x.fact_id === "sat_submit")!;
  assert.ok(s.score < 9);
  assert.match(s.why, /covers only fall 2024 to fall 2025/);
  f.peer = { ...f.peer, window: "fall 2022 to fall 2025" };
  assert.equal(rankSignals(sheet).find((x) => x.fact_id === "sat_submit")!.score, 9);
});

test("a very large C1 move holds all three C1 facts (they share the row)", () => {
  const sheet = buildFactSheet(exampleInput({ c1: [c1Year(2025, 1834, 1834, 234), c1Year(2023, 2465, 1678, 254), c1Year(2022, 2286, 1803, 250)] }));
  for (const id of ["admit_rate", "applicants", "enrolled_share"]) {
    assert.ok(fact(sheet, id).suppression_flags.some((s) => s.startsWith("large_change_review")), id);
  }
  assert.equal(rankSignals(sheet).some((s) => ["admit_rate", "applicants", "enrolled_share"].includes(s.fact_id)), false);
});

test("C9 ranges accept interpolated quartiles (as school-summary.ts does) and still reject bad bounds", () => {
  const ok = readCdsYear(cdsYear(2024, { "C.905": 1075, "C.907": 1268, "C.914": 23.5, "C.916": 30 }), []);
  assert.equal(ok.sat25, 1075);
  assert.equal(ok.act25, 23.5);
  const log: GateLog[] = [];
  const bad = readCdsYear(cdsYear(2024, { "C.905": 1300, "C.907": 1200, "C.914": 20, "C.916": 40 }), log);
  assert.equal(bad.sat25 ?? null, null);
  assert.equal(bad.act25 ?? null, null);
  assert.ok(log.some((l) => l.reason === "sat_range_out_of_bounds") && log.some((l) => l.reason === "act_range_out_of_bounds"));
});

test("monotonic is judged on the rounded displays: 71% → 71% → 69% is not monotonic", () => {
  const f = buildFact(SPECS.retention_cds, [{ yearStart: 2022, value: 0.7133 }, { yearStart: 2023, value: 0.71 }, { yearStart: 2024, value: 0.6872 }])!;
  assert.deepEqual(f.series.map((p) => p.display), ["71%", "71%", "69%"]);
  assert.equal(f.monotonic, false);
});

test("ranking: 4.0% → 3.2% with a narrated-window peer z of -1.2 is a change, not steady", () => {
  const f = buildFact(SPECS.admit_rate, [{ yearStart: 2022, value: 0.04 }, { yearStart: 2025, value: 0.032 }])!;
  f.peer = { bucket: "b", level: "control+carnegie+band", n: 30, window: "fall 2022 to fall 2025", z: -1.2 };
  assert.equal(isSteady(f), false);
  const sheet = { ...exampleSheet(), facts: [f] };
  const s = rankSignals(sheet).find((x) => x.fact_id === "admit_rate")!;
  assert.equal(s.kind, "change");
  assert.equal(s.score, 1.2);
});

test("ranking: a sub-point move at a very low rate still counts on the logit scale without a peer z", () => {
  // 5.9% → 5.4% is under 1 point; Vanderbilt's case. With a narrated-window |z| ≥ 0.75 it is a change.
  const f = buildFact(SPECS.admit_rate, [{ yearStart: 2024, value: 0.059 }, { yearStart: 2025, value: 0.054 }])!;
  f.peer = { bucket: "b", level: "control+carnegie+band", n: 24, window: "fall 2024 to fall 2025", z: -1.06 };
  assert.equal(rankSignals({ ...exampleSheet(), facts: [f] })[0].kind, "change");
  // Harvard's 3.2% → 4.2% with no comparable window: logit change ≈ 0.28 → fixed-scale score ≈ 0.7.
  const h = buildFact(SPECS.admit_rate, [{ yearStart: 2022, value: 0.032 }, { yearStart: 2025, value: 0.042 }])!;
  const hs = rankSignals({ ...exampleSheet(), facts: [h] })[0];
  assert.equal(hs.kind, "change");
  assert.ok(hs.score > 0.6 && hs.score < 0.8, String(hs.score));
});

test("level signal scores are rounded to 2 decimals", () => {
  const sheet = exampleSheet();
  for (const s of rankSignals(sheet)) assert.equal(s.score, Number(s.score.toFixed(2)));
});
