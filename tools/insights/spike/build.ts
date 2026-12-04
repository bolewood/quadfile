#!/usr/bin/env node
// Builds the 20 fact sheets, ranks signals, runs Writer A and the code
// checks, and writes out/factsheets.json and out/writer-a.json. Reads only
// the cached bundles in scratch/prd041-spike/ (no network).
//
//   node --import ./register.mjs build.ts

import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { extractFromArtifacts } from "./c1.ts";
import { buildPeers, indexCorpus, latestIpedsBand, loadBundle, PEER_WINDOWS, schoolInput } from "./corpus.ts";
import { attachPeers, bandCells, buildFactSheet, rankSignals, readCdsYear, MAX_BAND_CELLS, type FactSheet, type GateLog } from "./factsheet.ts";
import { writerA } from "./writer-a.ts";
import { checkDraft } from "./checks.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRATCH = join(HERE, "../../../scratch/prd041-spike");
const OUT = join(HERE, "out");

/** Stable hash of what a writer sees: the facts and the ranked signals. */
export function sheetHash(sheet: FactSheet, signals: unknown): string {
  return createHash("sha256").update(JSON.stringify({ facts: sheet.facts, signals })).digest("hex").slice(0, 16);
}

function main() {
  const bundle = loadBundle(join(SCRATCH, "corpus.json"));
  const cohortBundle = JSON.parse(readFileSync(join(SCRATCH, "cohort-artifacts.json"), "utf8"));
  // Federal rows for cohort schools with no CDS rows (Goshen).
  bundle.directory.push(...cohortBundle.federal.directory);
  bundle.scorecard.push(...cohortBundle.federal.scorecard);
  bundle.ipeds.push(...cohortBundle.federal.ipeds);
  const c = indexCorpus(bundle);
  const { peers, inputs: fieldInputs } = buildPeers(c);
  const cohort: { school_id: string; archetype: string }[] = JSON.parse(readFileSync(join(HERE, "cohort.json"), "utf8"));
  const api = existsSync(join(SCRATCH, "api-facts.json")) ? JSON.parse(readFileSync(join(SCRATCH, "api-facts.json"), "utf8")) : {};

  const schools = [];
  for (const { school_id, archetype } of cohort) {
    const input = schoolInput(c, school_id, (d) => extractFromArtifacts(cohortBundle.artifacts[d.document_id] ?? []));
    const sheet = buildFactSheet(input);
    sheet.selectivity_band = latestIpedsBand(c, input.ipedsId);
    attachPeers(sheet, peers, PEER_WINDOWS);
    const signals = rankSignals(sheet);
    const cells = bandCells(sheet);

    // Parity 1: artifact reading vs the cds_fields reading used for peers (same gate code).
    const fieldC1 = fieldInputs.get(school_id)?.c1 ?? [];
    const c1Parity = input.c1.filter((y) => y.yearStart >= 2024).map((y) => {
      const other = fieldC1.find((x) => x.year === y.year);
      return {
        year: y.year,
        artifact: y.status === "shown" ? `${y.applied}/${y.admitted}/${y.enrolled}` : `${y.status}:${y.reason}`,
        cds_fields: other ? (other.status === "shown" ? `${other.applied}/${other.admitted}/${other.enrolled}` : `${other.status}:${other.reason}`) : "absent",
      };
    });
    // Parity 2: latest gated year vs the public facts API.
    const latest = input.c1.find((y) => y.status === "shown");
    const a = api[school_id] ?? {};
    const apiParity = {
      api_year: a.admitted?.canonical_year ?? a.acceptance_rate?.canonical_year ?? null,
      api_admitted: a.admitted?.value ?? null,
      api_rate: a.acceptance_rate?.value ?? null,
      gated_year: latest?.year ?? null,
      gated_admitted: latest?.admitted ?? null,
      gated_rate: latest ? Number(((latest.admitted as number) / (latest.applied as number)).toFixed(6)) : null,
    };

    const draftA = writerA(sheet, signals);
    const checkA = checkDraft(draftA, sheet);
    schools.push({
      archetype,
      sheet,
      signals,
      hash: sheetHash(sheet, signals),
      band: { cells, over_cap: cells.length > MAX_BAND_CELLS },
      parity: { c1: c1Parity, api: apiParity },
      writer_a: { tagged: draftA, text: checkA.text, check: { pass: checkA.pass, words: checkA.words, violations: checkA.violations } },
    });
  }
  // Corpus-wide gate outcomes (cds_fields, 2024-25 onward) for the B22 / C9 / H.211 gate proposal.
  const corpusLog: GateLog[] = [];
  const corpusC1: Record<string, number> = {};
  for (const input of fieldInputs.values()) {
    const enrolledBy = new Map(input.c1.filter((y) => y.status === "shown" && y.enrolled != null).map((y) => [y.yearStart, y.enrolled as number]));
    for (const y of input.cds) readCdsYear(y, corpusLog, enrolledBy.get(y.yearStart) ?? null);
    for (const y of input.c1) { const k = `${y.status}:${y.reason}`; corpusC1[k] = (corpusC1[k] ?? 0) + 1; }
  }
  const gateStats: Record<string, Record<string, number>> = {};
  for (const l of corpusLog) { (gateStats[l.metric] ??= {})[l.reason] = (gateStats[l.metric][l.reason] ?? 0) + 1; }
  // The report prints three examples per metric and reason; keep only those.
  const perReason = new Map<string, number>();
  const gateExamples = corpusLog.filter((l) => {
    if (l.ok && l.reason === "ok") return false;
    const k = `${l.metric}:${l.reason}`;
    perReason.set(k, (perReason.get(k) ?? 0) + 1);
    return perReason.get(k)! <= 3;
  });

  mkdirSync(OUT, { recursive: true });
  const meta = {
    corpus_gate_stats: gateStats,
    corpus_c1_outcomes: corpusC1,
    corpus_gate_examples: gateExamples,
    corpus_schools: fieldInputs.size,
    built_from: { corpus_fetched_at: (bundle as any).fetched_at, artifacts_fetched_at: cohortBundle.fetched_at },
    peer_schools: peers.length,
    peer_windows: PEER_WINDOWS,
  };
  // One line per school keeps the file small and its diffs readable per school.
  writeFileSync(join(OUT, "factsheets.json"), `{"meta":${JSON.stringify(meta)},\n"schools":[\n${schools.map((s) => JSON.stringify(s)).join(",\n")}\n]}\n`);
  const passed = schools.filter((s) => s.writer_a.check.pass).length;
  console.log(`built ${schools.length} fact sheets; Writer A passes checks for ${passed}/${schools.length}`);
  for (const s of schools) {
    if (!s.writer_a.check.pass) console.log(`  ${s.sheet.school_id}: ${s.writer_a.check.violations.map((v) => `${v.rule} (${v.detail})`).join("; ")}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main();
