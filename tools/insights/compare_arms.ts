#!/usr/bin/env node
// PRD 041 #634: blind A/B/C comparison of the writer on the spike's 20 cohort
// fact sheets (tools/insights/spike/out/factsheets.json). Never reads or
// writes Supabase; the only network calls are OpenRouter's, within the caps.
//
//   Arm A (current):    LEGACY_SYSTEM_PROMPT, one retry, the original four
//                       judge questions, no distinctness retry, Writer A
//                       fallback. Scored at its own prompt's 60–120 words and
//                       without #634's stock_phrases rule (pre-#634 checks).
//   Arm B (style):      the #634 SYSTEM_PROMPT, one retry, four questions, no
//                       distinctness retry, no paragraph when nothing passes.
//   Arm C (style_loop): the #634 SYSTEM_PROMPT, two retries, five questions
//                       (added_value), distinctness retry, no paragraph when
//                       nothing passes.
//
// Schools run one at a time, all three arms per school, the arm order
// rotating by school, so a budget stop cuts every arm about equally. Each arm
// keeps its own corpus of shipped paragraphs, so distinctness measures overlap
// within that arm's 20 paragraphs.
//
// Writes three files to --out-dir:
//   results.json   metrics per arm (calls, USD, pass rates, no-paragraph
//                  share, Writer A fallbacks, corpus distinctness) and every draft
//   blind-read.md  per school: archetype, top three signals, the source line
//                  and three options in a seeded random order; no arm labels
//   answer-key.md  the summary table and which option was which arm
//
//   node --env-file=.env --import ./tools/trends/register-ts.mjs tools/insights/compare_arms.ts \
//     --max-calls 180 --max-usd 2.50 --seed 634

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { stripTags, type WordBounds } from "./checks.ts";
import { pairJaccard, checkDistinctness, type ExistingParagraph } from "./distinctness.ts";
import { rankSignals, sourceSummary, trimFactDisplays, yearLabel, type FactSheet, type Signal } from "./fact_sheet.ts";
import { DEFAULT_JUDGE_MODEL, DEFAULT_MIN_JUDGE_CONFIDENCE, type JudgeConfig } from "./judge.ts";
import { Budget, BudgetExceededError, createOpenRouterClient, type OpenRouterClient } from "./openrouter.ts";
import { attemptFailure, firstTryPassed, processSchool, type Attempt, type PipelineOptions, type SchoolResult } from "./pipeline.ts";
import { DEFAULT_FALLBACK_USD_PER_CALL, DEFAULT_WRITER_MODEL } from "./run_insights.ts";
import { LEGACY_SYSTEM_PROMPT, SYSTEM_PROMPT } from "./writer.ts";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const DEFAULT_FACTSHEETS = join(ROOT, "tools", "insights", "spike", "out", "factsheets.json");
export const DEFAULT_OUT_DIR = join("scratch", "insights", "compare-634");
export const DEFAULT_COMPARE_MAX_CALLS = 180;
export const DEFAULT_COMPARE_MAX_USD = 2.5;
/** The legacy prompt asks for 60 to 120 words; Arm A is scored at that bound, not #634's 45–115. */
export const LEGACY_WORD_BOUNDS: WordBounds = { min: 60, max: 120 };

// ---------------------------------------------------------------- arms

export type ArmKey = "a" | "b" | "c";

export type ArmSpec = {
  key: ArmKey;
  name: "current" | "style" | "style_loop";
  systemPrompt: string;
  maxRetries: number;
  checkAddedValue: boolean;
  retryOnDistinctness: boolean;
  fallbackToClauseComposer: boolean;
  wordBounds?: WordBounds;
  /** false: skip #634's stock_phrases rule (Arm A; its prompt and checks predate it). */
  checkStockPhrases?: boolean;
};

export const ARMS: Record<ArmKey, ArmSpec> = {
  a: { key: "a", name: "current", systemPrompt: LEGACY_SYSTEM_PROMPT, maxRetries: 1, checkAddedValue: false, retryOnDistinctness: false, fallbackToClauseComposer: true, wordBounds: LEGACY_WORD_BOUNDS, checkStockPhrases: false },
  b: { key: "b", name: "style", systemPrompt: SYSTEM_PROMPT, maxRetries: 1, checkAddedValue: false, retryOnDistinctness: false, fallbackToClauseComposer: false },
  c: { key: "c", name: "style_loop", systemPrompt: SYSTEM_PROMPT, maxRetries: 2, checkAddedValue: true, retryOnDistinctness: true, fallbackToClauseComposer: false },
};

export const armLabel = (k: ArmKey) => `Arm ${k.toUpperCase()} (${ARMS[k].name})`;

// ---------------------------------------------------------------- input

export type SpikeEntry = {
  archetype: string;
  sheet: Omit<FactSheet, "source_document_ids" | "source_summary" | "updated_with_cds_year"> & Record<string, unknown>;
  signals: Signal[];
};

export type CompareSchool = { archetype: string; sheet: FactSheet; signals: Signal[]; spike_signals: Signal[] };

/**
 * The spike stored sheets without the production fields (and with machine
 * ".0" rate displays, trimmed here as fact_sheet.ts now does): add the source line
 * (with #634's nominal-dollars note) and the newest CDS year, and leave
 * source_document_ids empty (nothing is written). Signals are re-ranked with
 * rankSignals, as processSchool does, so the reading pack shows what the
 * writer saw; the spike's own ranking is kept alongside.
 */
export function adaptSpikeEntry(entry: SpikeEntry): CompareSchool {
  const s = entry.sheet;
  const cdsYears = s.facts.filter((f) => f.source === "cds").flatMap((f) => f.series.map((p) => p.yearStart));
  const sheet: FactSheet = {
    school_id: s.school_id,
    name: s.name,
    ipeds_id: s.ipeds_id ?? null,
    control: s.control,
    carnegie: s.carnegie ?? null,
    selectivity_band: s.selectivity_band ?? null,
    combined_filing_note: s.combined_filing_note ?? null,
    // The spike stored "5.0%" and "1.0" points; production now prints "5%" and "1".
    facts: s.facts.map(trimFactDisplays),
    ranges: s.ranges ?? { sat: null, act: null },
    source_document_ids: [],
    source_summary: sourceSummary(s.facts),
    updated_with_cds_year: cdsYears.length ? yearLabel(Math.max(...cdsYears)) : null,
  };
  return { archetype: entry.archetype, sheet, signals: rankSignals(sheet), spike_signals: entry.signals };
}

export function selectSchools(all: readonly CompareSchool[], ids: readonly string[] | null, limit: number | null): CompareSchool[] {
  let out = ids ? all.filter((s) => ids.includes(s.sheet.school_id)) : [...all];
  if (ids) {
    const missing = ids.filter((id) => !all.some((s) => s.sheet.school_id === id));
    if (missing.length) throw new Error(`not in the fact sheets: ${missing.join(", ")}`);
  }
  if (limit != null) out = out.slice(0, limit);
  return out;
}

// ---------------------------------------------------------------- blind order

/** mulberry32: small, seeded, deterministic. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fisher–Yates with the seeded generator; the input is not changed. */
export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Option order for every school: same seed, same order. options[i] is the arm shown as Option i+1. */
export function blindOrder(schoolIds: readonly string[], arms: readonly ArmKey[], seed: number): Record<string, ArmKey[]> {
  const rand = seededRandom(seed);
  return Object.fromEntries(schoolIds.map((id) => [id, shuffle(arms, rand)]));
}

// ---------------------------------------------------------------- run

export type AttemptSummary = {
  writer_kind: string;
  checks_pass: boolean | null;
  violations: string[];
  words: number | null;
  judge_verdict: string | null;
  judge_notes: string[];
  distinct: boolean | null;
  error: string | null;
  outcome: string;
};

export type ArmDraft = {
  arm: ArmKey;
  status: "ran" | "not_run";
  action: SchoolResult["action"] | null;
  /** The paragraph that would ship; null when none did, including a Writer A draft the judge failed (review_status failed). */
  paragraph: string | null;
  /** A written draft stored as review_status failed: kept for the answer key, never shipped, read or compared. */
  failed_paragraph: string | null;
  tagged: string | null;
  writer_kind: string | null;
  judge_verdict: string | null;
  judge_confidence: number | null;
  judge_notes: string[];
  flags: string[];
  reason: string | null;
  calls: number;
  usd: number;
  attempts: AttemptSummary[];
  first_try_pass: boolean | null;
};

export type ArmMetrics = {
  arm: ArmKey;
  name: ArmSpec["name"];
  schools_run: number;
  schools_not_run: number;
  calls: number;
  usd: number;
  avg_calls_per_school: number | null;
  first_try_pass: number;
  first_try_pass_rate: number | null;
  shipped: number;
  shipped_llm: number;
  no_paragraph: number;
  no_paragraph_share: number | null;
  writer_a_fallbacks: number;
  judge_verdicts: Record<string, number>;
  failure_reasons: Record<string, number>;
  corpus: { paragraphs: number; pairs: number; max_trigram_jaccard: number | null; mean_trigram_jaccard: number | null; max_shared_skeleton_share: number | null; not_distinct_paragraphs: number };
};

export type ComparisonResult = {
  generated_at: string;
  seed: number;
  arms: ArmKey[];
  settings: { writer_model: string; judge_model: string; escalate_judge: string | null; max_calls: number; max_usd: number; factsheets: string };
  stopped_by_budget: string | null;
  budget: ReturnType<Budget["summary"]> | null;
  metrics: Record<string, ArmMetrics>;
  schools: { school_id: string; name: string; archetype: string; source_summary: string; top_signals: Signal[]; options: ArmKey[]; drafts: Record<string, ArmDraft> }[];
};

export type CompareOptions = {
  arms: ArmKey[];
  seed: number;
  writerModel: string;
  judgeModel: string;
  escalateJudge: string | null;
  minJudgeConfidence: number;
  maxCalls: number;
  maxUsd: number;
  factsheets: string;
};

const summarizeAttempt = (a: Attempt): AttemptSummary => ({
  writer_kind: a.writer_kind,
  checks_pass: a.checks?.pass ?? null,
  violations: a.checks?.violations.map((v) => `${v.rule}: ${v.detail}`) ?? [],
  words: a.checks?.words ?? null,
  judge_verdict: a.judge?.verdict ?? null,
  judge_notes: a.judge?.notes ?? [],
  distinct: a.distinctness ? a.distinctness.distinct : null,
  error: a.error,
  outcome: attemptFailure(a),
});

function draftOf(arm: ArmKey, r: SchoolResult, calls: number, usd: number): ArmDraft {
  const attempts = r.action === "write" ? r.attempts : r.action === "fact_sheet_only" ? r.attempts ?? [] : [];
  const insight = r.action === "write" ? r.bundle.insight : null;
  // As run_insights.ts does: a failed row is never public, so it is not a shipped paragraph.
  const failed = insight?.review_status === "failed";
  const first = attempts[0];
  return {
    arm,
    status: "ran",
    action: r.action,
    paragraph: insight && !failed ? insight.paragraph_text : null,
    failed_paragraph: insight && failed ? insight.paragraph_text : null,
    tagged: insight?.tagged_text ?? null,
    writer_kind: insight?.writer_kind ?? null,
    judge_verdict: insight?.judge_verdict ?? null,
    judge_confidence: insight?.judge_confidence ?? null,
    judge_notes: (insight?.judge_details as { notes?: string[] } | undefined)?.notes ?? [],
    flags: insight?.flag_reasons ?? [],
    reason: r.action === "fact_sheet_only" ? r.reason : failed ? `${insight!.writer_kind} draft stored as failed (judge ${insight!.judge_verdict})` : null,
    calls,
    usd: Number(usd.toFixed(6)),
    attempts: attempts.map(summarizeAttempt),
    first_try_pass: first?.writer_kind === "llm" ? firstTryPassed(first) : null,
  };
}

/** A school the budget stopped: calls already spent on it (before the cap) are kept, so per-arm costs add up to the run's. */
const notRun = (arm: ArmKey, calls = 0, usd = 0): ArmDraft => ({
  arm, status: "not_run", action: null, paragraph: null, failed_paragraph: null, tagged: null, writer_kind: null, judge_verdict: null, judge_confidence: null,
  judge_notes: [], flags: [], reason: "not run: budget reached", calls, usd: Number(usd.toFixed(6)), attempts: [], first_try_pass: null,
});

/** Shipped paragraphs of one arm, pairwise: max and mean trigram Jaccard, worst shared-skeleton share. */
export function corpusDistinctness(paragraphs: readonly ExistingParagraph[]): ArmMetrics["corpus"] {
  const jacs: number[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    for (let j = i + 1; j < paragraphs.length; j++) {
      jacs.push(pairJaccard(paragraphs[i].text, paragraphs[i].school_name, paragraphs[j].text, paragraphs[j].school_name));
    }
  }
  const each = paragraphs.map((p) => checkDistinctness(p.text, p.school_name, paragraphs, p.school_id));
  const round = (n: number) => Number(n.toFixed(3));
  return {
    paragraphs: paragraphs.length,
    pairs: jacs.length,
    max_trigram_jaccard: jacs.length ? round(Math.max(...jacs)) : null,
    mean_trigram_jaccard: jacs.length ? round(jacs.reduce((a, b) => a + b, 0) / jacs.length) : null,
    max_shared_skeleton_share: each.length > 1 ? round(Math.max(...each.map((d) => d.max_shared_skeleton_share))) : null,
    not_distinct_paragraphs: each.length > 1 ? each.filter((d) => !d.distinct).length : 0,
  };
}

export function armMetrics(arm: ArmKey, drafts: readonly ArmDraft[], corpus: readonly ExistingParagraph[]): ArmMetrics {
  const ran = drafts.filter((d) => d.status === "ran");
  // Spend counts every draft, including a school the cap cut short, so the arms add up to the run's total.
  const calls = drafts.reduce((n, d) => n + d.calls, 0);
  const usd = drafts.reduce((n, d) => n + d.usd, 0);
  const firstTries = ran.filter((d) => d.first_try_pass != null);
  const firstPass = firstTries.filter((d) => d.first_try_pass).length;
  const shipped = ran.filter((d) => d.paragraph);
  const noParagraph = ran.filter((d) => !d.paragraph).length;
  const tally = (xs: (string | null)[]) => xs.reduce<Record<string, number>>((acc, x) => { if (x) acc[x] = (acc[x] ?? 0) + 1; return acc; }, {});
  const ratio = (n: number, d: number) => (d ? Number((n / d).toFixed(3)) : null);
  return {
    arm,
    name: ARMS[arm].name,
    schools_run: ran.length,
    schools_not_run: drafts.length - ran.length,
    calls,
    usd: Number(usd.toFixed(4)),
    avg_calls_per_school: ratio(ran.reduce((n, d) => n + d.calls, 0), ran.length),
    first_try_pass: firstPass,
    first_try_pass_rate: ratio(firstPass, firstTries.length),
    shipped: shipped.length,
    shipped_llm: shipped.filter((d) => d.writer_kind === "llm").length,
    no_paragraph: noParagraph,
    no_paragraph_share: ratio(noParagraph, ran.length),
    writer_a_fallbacks: shipped.filter((d) => d.writer_kind === "clause_composer").length,
    judge_verdicts: tally(shipped.map((d) => d.judge_verdict)),
    // The last attempt's outcome for every school that shipped nothing.
    failure_reasons: tally(ran.filter((d) => !d.paragraph).map((d) => (d.failed_paragraph ? "failed draft stored" : d.attempts.at(-1)?.outcome.split(":")[0] ?? d.reason))),
    corpus: corpusDistinctness(corpus),
  };
}

export function pipelineOptionsFor(arm: ArmSpec, opts: CompareOptions, client: OpenRouterClient | null, existing: readonly ExistingParagraph[]): PipelineOptions {
  const judge: JudgeConfig = { model: opts.judgeModel, mode: "auto", minConfidence: opts.minJudgeConfidence, escalateModel: opts.escalateJudge, checkAddedValue: arm.checkAddedValue };
  return {
    client,
    writerModel: opts.writerModel,
    judge,
    mode: "launch-hidden",
    autoPublishMinConfidence: 0.9,
    existingParagraphs: existing,
    force: true,
    systemPrompt: arm.systemPrompt,
    maxRetries: arm.maxRetries,
    retryOnDistinctness: arm.retryOnDistinctness,
    fallbackToClauseComposer: arm.fallbackToClauseComposer,
    wordBounds: arm.wordBounds,
    checkStockPhrases: arm.checkStockPhrases,
  };
}

/**
 * Run every selected arm on every school, one school at a time. A budget stop
 * ends the run; the schools and arms it did not reach are marked not_run and
 * the files are still written.
 */
export async function runComparison(
  schools: readonly CompareSchool[],
  opts: CompareOptions,
  deps: { client: OpenRouterClient | null; budget: Budget | null; now?: () => Date },
): Promise<ComparisonResult> {
  const order = blindOrder(schools.map((s) => s.sheet.school_id), opts.arms, opts.seed);
  const corpus: Record<string, ExistingParagraph[]> = Object.fromEntries(opts.arms.map((a) => [a, []]));
  const rows: ComparisonResult["schools"] = [];
  let stoppedBy: string | null = null;

  for (const [i, school] of schools.entries()) {
    const drafts: Record<string, ArmDraft> = {};
    // Rotate which arm goes first, so a budget stop does not always starve the same arm.
    const runOrder = opts.arms.map((_, k) => opts.arms[(i + k) % opts.arms.length]);
    for (const arm of runOrder) {
      if (stoppedBy) { drafts[arm] = notRun(arm); continue; }
      const before = { calls: deps.budget?.calls ?? 0, usd: deps.budget?.spentUsd ?? 0 };
      try {
        const r = await processSchool(school.sheet, { fact_sheet_hash: null, insight: null }, pipelineOptionsFor(ARMS[arm], opts, deps.client, corpus[arm]));
        const d = draftOf(arm, r, (deps.budget?.calls ?? 0) - before.calls, (deps.budget?.spentUsd ?? 0) - before.usd);
        drafts[arm] = d;
        if (d.paragraph) corpus[arm].push({ school_id: school.sheet.school_id, school_name: school.sheet.name, text: d.paragraph });
      } catch (error) {
        if (!(error instanceof BudgetExceededError)) throw error;
        stoppedBy = error.message;
        drafts[arm] = notRun(arm, (deps.budget?.calls ?? 0) - before.calls, (deps.budget?.spentUsd ?? 0) - before.usd);
      }
    }
    rows.push({
      school_id: school.sheet.school_id,
      name: school.sheet.name,
      archetype: school.archetype,
      source_summary: school.sheet.source_summary,
      top_signals: school.signals.slice(0, 3),
      options: order[school.sheet.school_id],
      drafts,
    });
  }

  const metrics = Object.fromEntries(opts.arms.map((a) => [a, armMetrics(a, rows.map((r) => r.drafts[a]), corpus[a])]));
  return {
    generated_at: (deps.now ?? (() => new Date()))().toISOString(),
    seed: opts.seed,
    arms: opts.arms,
    settings: { writer_model: opts.writerModel, judge_model: opts.judgeModel, escalate_judge: opts.escalateJudge, max_calls: opts.maxCalls, max_usd: opts.maxUsd, factsheets: opts.factsheets },
    stopped_by_budget: stoppedBy,
    budget: deps.budget?.summary() ?? null,
    metrics,
    schools: rows,
  };
}

// ---------------------------------------------------------------- reading pack

const optionText = (d: ArmDraft | undefined) =>
  !d || d.status === "not_run" ? "_(not run: the budget ran out first)_" : d.paragraph ? d.paragraph : "_(no paragraph shipped)_";

/** The blind reading pack: no arm names, no writer kinds, no judge verdicts. */
export function formatBlindRead(result: ComparisonResult): string {
  const lines = [
    `# PRD 041 #634 blind read (${result.schools.length} schools)`,
    "",
    "Each school has one option per writer setup, in a random order that changes from school to school. " +
      "For each school, note which option you would put on the page, and any option that is wrong, stiff, padded or repetitive. " +
      "An option that says no paragraph was shipped means that setup put no summary on the page for the school.",
    "",
  ];
  for (const [i, s] of result.schools.entries()) {
    lines.push(`## ${i + 1}. ${s.name}`, "");
    lines.push(`- Archetype: ${s.archetype}`);
    lines.push(`- Top signals: ${s.top_signals.map((g, k) => `${k + 1}. ${g.fact_id} (${g.kind})`).join("; ") || "none"}`);
    lines.push(`- Source line: ${s.source_summary}`, "");
    for (const [k, arm] of s.options.entries()) {
      lines.push(`**Option ${k + 1}**`, "", `> ${optionText(s.drafts[arm])}`, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

const fmt = (n: number | null, digits = 3) => (n == null ? "–" : Number(n.toFixed(digits)).toString());
const pct = (n: number | null) => (n == null ? "–" : `${Math.round(n * 100)}%`);

export function formatAnswerKey(result: ComparisonResult): string {
  const lines = [
    `# PRD 041 #634 answer key (seed ${result.seed})`,
    "",
    `Writer ${result.settings.writer_model}; judge ${result.settings.judge_model}${result.settings.escalate_judge ? `, escalating to ${result.settings.escalate_judge}` : ""}; caps ${result.settings.max_calls} calls, $${result.settings.max_usd}.`,
  ];
  if (result.budget) lines.push(`Spent ${result.budget.calls} calls, $${result.budget.spent_usd.toFixed(4)} (${result.budget.calls_with_estimated_cost} estimated).`);
  if (result.stopped_by_budget) lines.push(`**Stopped by budget:** ${result.stopped_by_budget}. Schools after the stop are marked not run.`);
  lines.push(
    "",
    "| Arm | Schools run | Calls | USD | Calls/school | First-try pass | Shipped (LLM) | No paragraph | Writer A fallbacks | Corpus max Jaccard | Corpus mean Jaccard | Max shared skeletons | Not distinct |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const arm of result.arms) {
    const m = result.metrics[arm];
    lines.push(
      `| ${armLabel(arm)} | ${m.schools_run} | ${m.calls} | $${m.usd.toFixed(4)} | ${fmt(m.avg_calls_per_school, 2)} | ${m.first_try_pass} (${pct(m.first_try_pass_rate)}) | ${m.shipped} (${m.shipped_llm}) | ${m.no_paragraph} (${pct(m.no_paragraph_share)}) | ${m.writer_a_fallbacks} | ${fmt(m.corpus.max_trigram_jaccard)} | ${fmt(m.corpus.mean_trigram_jaccard)} | ${fmt(m.corpus.max_shared_skeleton_share)} | ${m.corpus.not_distinct_paragraphs} |`,
    );
  }
  lines.push(
    "",
    "Notes:",
    "- Arm A runs the prompt as of 06fce655 and is scored at that prompt's own 60–120 words and without #634's stock_phrases rule, so it is not failed for following its instructions; every other #634 check applies to all three arms.",
    "- A draft stored as failed (Arm A's Writer A fallback when the judge fails it) is not shipped: it is left out of the shipped count, the corpus and the blind read, as run_insights.ts leaves it off the page.",
    "- Arm A falls back to Writer A when both LLM attempts fail, as it did before #634; Arms B and C ship no paragraph instead.",
    "- Corpus figures compare each arm's shipped paragraphs with each other (school names masked). Mean Jaccard is over all pairs; 'Not distinct' counts paragraphs over a #634 limit (Jaccard 0.40, shared skeletons 0.5) against another paragraph of the same arm.",
    "- First-try pass: the first LLM draft passed the checks, the judge said pass, and (Arm C) it was distinct. Arm C's judge asks five questions (added_value); A and B ask four.",
  );
  const reasons = result.arms.map((a) => [a, result.metrics[a].failure_reasons] as const).filter(([, r]) => Object.keys(r).length);
  if (reasons.length) {
    lines.push("", "Why no paragraph shipped (last attempt):");
    for (const [a, r] of reasons) lines.push(`- ${armLabel(a)}: ${Object.entries(r).map(([k, n]) => `${k} ${n}`).join(", ")}`);
  }
  lines.push("", "## Per school", "");
  for (const [i, s] of result.schools.entries()) {
    lines.push(`### ${i + 1}. ${s.name}`, "", "| Option | Arm | Outcome | Judge | Attempts | Notes |", "| --- | --- | --- | --- | --- | --- |");
    for (const [k, arm] of s.options.entries()) {
      const d = s.drafts[arm];
      const outcome = !d || d.status === "not_run" ? "not run" : d.paragraph ? `shipped (${d.writer_kind})` : d.failed_paragraph ? `no paragraph (${d.writer_kind} draft failed)` : "no paragraph";
      const judge = d?.judge_verdict ? `${d.judge_verdict}${d.judge_confidence == null ? "" : ` ${d.judge_confidence}`}` : "–";
      const trail = d?.attempts.map((a) => a.outcome).join(" → ") || "–";
      const notes = [...(d?.flags.length ? [`flags: ${d.flags.join(", ")}`] : []), ...(d?.judge_notes ?? [])].join("; ").replace(/\|/g, "\\|") || "–";
      lines.push(`| Option ${k + 1} | ${armLabel(arm)} | ${outcome} | ${judge} | ${trail.replace(/\|/g, "\\|")} | ${notes} |`);
    }
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

// ---------------------------------------------------------------- CLI

export function parseCompareArgs(argv: string[], env: Record<string, string | undefined> = process.env): CompareOptions & { schools: string[] | null; limit: number | null; outDir: string } {
  const { values } = parseArgs({
    args: argv,
    options: {
      schools: { type: "string" },
      limit: { type: "string" },
      arms: { type: "string", default: "a,b,c" },
      "writer-model": { type: "string" },
      "judge-model": { type: "string" },
      "escalate-judge": { type: "string" },
      "min-judge-confidence": { type: "string" },
      "max-calls": { type: "string" },
      "max-usd": { type: "string" },
      "out-dir": { type: "string" },
      seed: { type: "string", default: "634" },
      factsheets: { type: "string" },
    },
  });
  const num = (v: string | undefined, name: string, fallback: number, max = Infinity) => {
    if (v == null || v === "") return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0 || n > max) throw new Error(`${name} must be a number from 0 to ${max}`);
    return n;
  };
  const arms = values.arms!.split(",").map((a) => a.trim().toLowerCase()).filter(Boolean);
  if (!arms.length || arms.some((a) => !["a", "b", "c"].includes(a)) || new Set(arms).size !== arms.length) throw new Error("--arms takes a comma list of a, b, c");
  return {
    schools: values.schools ? values.schools.split(",").map((s) => s.trim()).filter(Boolean) : null,
    limit: values.limit == null ? null : Math.max(1, Math.floor(num(values.limit, "--limit", 20))),
    arms: arms as ArmKey[],
    seed: Math.floor(num(values.seed, "--seed", 634, 2 ** 32 - 1)),
    writerModel: values["writer-model"] ?? env.INSIGHT_WRITER_MODEL ?? DEFAULT_WRITER_MODEL,
    judgeModel: values["judge-model"] ?? env.INSIGHT_JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL,
    escalateJudge: values["escalate-judge"] ?? null,
    minJudgeConfidence: num(values["min-judge-confidence"], "--min-judge-confidence", DEFAULT_MIN_JUDGE_CONFIDENCE, 1),
    maxCalls: Math.floor(num(values["max-calls"], "--max-calls", DEFAULT_COMPARE_MAX_CALLS)),
    maxUsd: num(values["max-usd"], "--max-usd", DEFAULT_COMPARE_MAX_USD),
    outDir: values["out-dir"] ?? DEFAULT_OUT_DIR,
    factsheets: values.factsheets ?? DEFAULT_FACTSHEETS,
  };
}

export async function loadSpikeSchools(path: string): Promise<CompareSchool[]> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as { schools: SpikeEntry[] };
  return parsed.schools.map(adaptSpikeEntry);
}

export async function writeComparison(result: ComparisonResult, outDir: string): Promise<string[]> {
  await mkdir(outDir, { recursive: true });
  const files = [
    [join(outDir, "results.json"), `${JSON.stringify(result, null, 2)}\n`],
    [join(outDir, "blind-read.md"), formatBlindRead(result)],
    [join(outDir, "answer-key.md"), formatAnswerKey(result)],
  ] as const;
  for (const [path, body] of files) await writeFile(path, body);
  return files.map(([path]) => path);
}

async function main() {
  const options = parseCompareArgs(process.argv.slice(2));
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("Set OPENROUTER_API_KEY (node --env-file=.env ...).");
  const schools = selectSchools(await loadSpikeSchools(options.factsheets), options.schools, options.limit);
  const budget = new Budget({ maxCalls: options.maxCalls, maxUsd: options.maxUsd, fallbackUsdPerCall: DEFAULT_FALLBACK_USD_PER_CALL });
  const client = createOpenRouterClient({ apiKey, budget });
  const result = await runComparison(schools, options, { client, budget });
  const written = await writeComparison(result, resolve(ROOT, options.outDir));
  for (const arm of result.arms) {
    const m = result.metrics[arm];
    console.log(`${armLabel(arm)}: ${m.schools_run} run, ${m.calls} calls, $${m.usd.toFixed(4)}, first-try ${pct(m.first_try_pass_rate)}, no paragraph ${m.no_paragraph}, Writer A ${m.writer_a_fallbacks}, corpus max Jaccard ${fmt(m.corpus.max_trigram_jaccard)}`);
  }
  if (result.stopped_by_budget) console.log(`STOPPED BY BUDGET: ${result.stopped_by_budget}`);
  for (const path of written) console.log(`wrote ${path}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
