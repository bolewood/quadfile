// PRD 041 insight flow for one school (D1: B). Pure orchestration: the model
// client, the existing rows and the corpus of existing paragraphs are passed
// in, so tests drive it with a mocked fetch and no database.
//
//   fact sheet + signals → input_hash → same hash as stored? skip (no calls)
//   → Writer B (LLM) → code checks → judge → distinctness (#634)
//   → failed any of them? rewrite with the exact check violations, judge
//     notes and colliding phrases, up to maxRetries times (default 2: three
//     attempts in all)
//   → none passed? live runs ship no paragraph (fact sheet only, #634);
//     offline --no-llm runs, or fallbackToClauseComposer, use Writer A
//     (clause composer) → code checks → judge
//   → flags → hidden row (launch-hidden), or published row (steady-state, only
//     an LLM draft that passed everything with no flag)
//
// #715: a result that is not public never replaces a public paragraph. The
// RPC stores it as a draft beside the live row (school_insight_drafts).

import { checkDraft, stripTags, type CheckResult, type WordBounds } from "./checks.ts";
import { checkDistinctness, distinctnessNotes, type DistinctnessResult, type ExistingParagraph } from "./distinctness.ts";
import { hasNarratableTrend, inputHash, isHeldForReview, rankSignals, sourceSummary, type FactSheet, type Signal } from "./fact_sheet.ts";
import { runJudge, type JudgeConfig, type JudgeOutcome } from "./judge.ts";
import { BudgetExceededError, type OpenRouterClient } from "./openrouter.ts";
import { CLAUSE_COMPOSER_MODEL, clauseComposer, SYSTEM_PROMPT, writeWithLlm } from "./writer.ts";
import type { ReviewStatus, SchoolInsightRow, WriterKind } from "../../web/src/lib/school-insights.ts";

/** #634: up to two rewrites, three LLM attempts in all. */
export const DEFAULT_MAX_RETRIES = 2;

export type RunMode = "launch-hidden" | "steady-state";

/** What is stored for the school now (service-role read). */
export type ExistingState = {
  fact_sheet_hash: string | null;
  insight: Pick<SchoolInsightRow, "input_hash" | "review_status" | "public_visible" | "published_at"> & { flag_reasons?: string[] | null } | null;
  /** input_hash of the unpublished draft beside the live row (#715). */
  draft_hash?: string | null;
  /** The draft's updated_at, so a stale-draft cleanup deletes only what was read. */
  draft_updated_at?: string | null;
};

export type PipelineOptions = {
  client: OpenRouterClient | null;
  writerModel: string;
  judge: JudgeConfig;
  mode: RunMode;
  /** Judge confidence an LLM draft needs to auto-publish in steady-state. */
  autoPublishMinConfidence: number;
  /** Published paragraphs of other schools, for the distinctness check. */
  existingParagraphs: readonly ExistingParagraph[];
  /** Regenerate even when the hash is unchanged. */
  force?: boolean;
  /** Writer B's system prompt. Default SYSTEM_PROMPT (compare_arms.ts Arm A passes LEGACY_SYSTEM_PROMPT). */
  systemPrompt?: string;
  /** Rewrites after the first LLM attempt. Default 2 (three attempts in all). */
  maxRetries?: number;
  /** Rewrite a draft that is not distinct from the existing paragraphs. Default true. */
  retryOnDistinctness?: boolean;
  /**
   * When no LLM attempt passes: true writes Writer A's clause-composer draft
   * (flagged writer_fallback); false ships no paragraph (fact sheet only).
   * Default: false with a model client (#634), true without one (--no-llm).
   */
  fallbackToClauseComposer?: boolean;
  /** Override the length rule's word bounds (compare_arms.ts scores Arm A at its own 60–120). */
  wordBounds?: WordBounds;
  /** Run checks.ts's stock_phrases rule. Default true; compare_arms.ts turns it off for Arm A (pre-#634 checks). */
  checkStockPhrases?: boolean;
};

export type Attempt = {
  writer_kind: WriterKind;
  writer_model: string;
  tagged: string | null;
  checks: Pick<CheckResult, "pass" | "violations" | "words"> | null;
  judge: Pick<JudgeOutcome, "kind" | "model" | "verdict" | "confidence" | "notes"> | null;
  error: string | null;
  /** Set when the draft was usable and distinctness was checked as a retry trigger (#634). */
  distinctness?: DistinctnessResult | null;
};

export type InsightPayload = Omit<SchoolInsightRow, "generated_at" | "updated_at" | "published_at">;

export type Bundle = {
  fact_sheet: { school_id: string; input_hash: string; fact_sheet_json: FactSheet; ranked_signals_json: Signal[]; no_paragraph_reason?: "no_narratable_trend" | "writer_failed" };
  insight: InsightPayload | null;
};

export type SchoolResult =
  | { action: "skip_unchanged"; school_id: string; input_hash: string; stale_draft?: boolean }
  | { action: "fact_sheet_only"; school_id: string; input_hash: string; reason: string; bundle: Bundle; attempts?: Attempt[]; outage?: boolean }
  | { action: "write"; school_id: string; input_hash: string; bundle: Bundle & { insight: InsightPayload }; attempts: Attempt[]; distinctness: DistinctnessResult };

/** A draft is usable when the checks pass and the judge did not fail it (flagged means "review", not "wrong"). */
const usable = (a: Attempt) => Boolean(a.checks?.pass) && a.judge != null && a.judge.verdict !== "fail";

async function judgeDraft(opts: PipelineOptions, sheet: FactSheet, attempt: Attempt): Promise<void> {
  if (!attempt.checks?.pass || attempt.tagged == null) return;
  const outcome = await runJudge(opts.client, opts.judge, sheet, stripTags(attempt.tagged));
  attempt.judge = { kind: outcome.kind, model: outcome.model, verdict: outcome.verdict, confidence: outcome.confidence, notes: outcome.notes };
  (attempt as Attempt & { judge_details?: unknown }).judge_details = outcome.details;
}

async function llmAttempt(opts: PipelineOptions, sheet: FactSheet, signals: Signal[], previous?: Attempt): Promise<Attempt> {
  const attempt: Attempt = { writer_kind: "llm", writer_model: opts.writerModel, tagged: null, checks: null, judge: null, error: null };
  try {
    const draft = await writeWithLlm(opts.client!, opts.writerModel, sheet, signals,
      previous?.tagged
        ? {
            tagged: previous.tagged,
            violations: previous.checks?.violations ?? [],
            judgeNotes: previous.judge?.notes ?? [],
            distinctnessNotes: previous.distinctness ? distinctnessNotes(previous.distinctness) : [],
          }
        : undefined,
      opts.systemPrompt ?? SYSTEM_PROMPT);
    attempt.tagged = draft.tagged;
    attempt.writer_model = draft.model;
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    attempt.error = (error as Error).message.slice(0, 500);
    return attempt;
  }
  const r = checkDraft(attempt.tagged, sheet, opts.wordBounds, { checkStockPhrases: opts.checkStockPhrases });
  attempt.checks = { pass: r.pass, violations: r.violations, words: r.words };
  await judgeDraft(opts, sheet, attempt);
  return attempt;
}

/**
 * A first try passes only when its checks pass, the judge says pass, and (when
 * distinctness ran on it) it was distinct: a first draft rewritten for being a
 * near-copy is not a first-try pass (pr635-r1).
 */
export const firstTryPassed = (a: Attempt | undefined) =>
  a?.writer_kind === "llm" && Boolean(a.checks?.pass) && a.judge?.verdict === "pass" && a.distinctness?.distinct !== false;

/** Why an attempt was not shipped, for the fact-sheet-only reason and compare_arms.ts. */
export function attemptFailure(a: Attempt): string {
  if (a.error) return `writer error: ${a.error}`;
  if (!a.checks?.pass) return `checks: ${[...new Set(a.checks?.violations.map((v) => v.rule) ?? [])].join(", ")}`;
  if (a.judge?.verdict === "fail") return `judge: ${a.judge.notes.map((n) => n.split(":")[0]).join(", ")}`;
  if (a.distinctness && !a.distinctness.distinct) return `not distinct from ${a.distinctness.nearest_school_id}`;
  return "passed";
}

export async function processSchool(sheet: FactSheet, existing: ExistingState, opts: PipelineOptions): Promise<SchoolResult> {
  const signals = rankSignals(sheet);
  const hash = inputHash(sheet, signals);
  const school_id = sheet.school_id;
  // #715: the draft's hash skips too, or every refresh would redraft beside the live row.
  if (!opts.force && existing.draft_hash === hash) return { action: "skip_unchanged", school_id, input_hash: hash };
  if (!opts.force && existing.fact_sheet_hash === hash) {
    // The data is back to the live sheet's; a draft from other data must not stay approvable.
    return { action: "skip_unchanged", school_id, input_hash: hash, ...(existing.draft_hash ? { stale_draft: true } : {}) };
  }

  // An absent sheet is not a request to regenerate a public paragraph. A
  // differing hash needs investigation before spending or replacing anything.
  if (!opts.force && existing.insight?.public_visible && existing.fact_sheet_hash == null) {
    if (existing.insight.input_hash === hash) return { action: "skip_unchanged", school_id, input_hash: hash };
    throw new Error("public insight missing its fact sheet with changed inputs; review before regeneration");
  }

  // A previously serialized sheet can still have a stale source line.
  // Rebuild it for both the public payload and the draft promotion fallback.
  sheet = { ...sheet, source_summary: sourceSummary(sheet.facts) };
  const factSheet = { school_id, input_hash: hash, fact_sheet_json: sheet, ranked_signals_json: signals };
  const noParagraph = (no_paragraph_reason: "no_narratable_trend" | "writer_failed"): Bundle => ({ fact_sheet: { ...factSheet, no_paragraph_reason }, insight: null });
  if (!hasNarratableTrend(sheet)) {
    return { action: "fact_sheet_only", school_id, input_hash: hash, reason: "no trend fact with a change from fall 2022 on", bundle: noParagraph("no_narratable_trend") };
  }

  const attempts: Attempt[] = [];
  let chosen: Attempt | null = null;
  const maxRetries = Math.max(0, Math.floor(opts.maxRetries ?? DEFAULT_MAX_RETRIES));
  const retryOnDistinctness = opts.retryOnDistinctness ?? true;
  const fallback = opts.fallbackToClauseComposer ?? !opts.client;
  if (opts.client) {
    // The draft the next rewrite answers: the last one that produced text.
    let previous: Attempt | undefined;
    for (let i = 0; i <= maxRetries; i++) {
      const a = await llmAttempt(opts, sheet, signals, previous);
      attempts.push(a);
      if (a.tagged) previous = a;
      if (!usable(a)) continue;
      if (retryOnDistinctness) {
        a.distinctness = checkDistinctness(a.tagged ?? "", sheet.name, opts.existingParagraphs, school_id);
        if (!a.distinctness.distinct) continue;
      }
      chosen = a;
      break;
    }
  }
  const flags: string[] = [];
  if (!chosen && !fallback) {
    // #634: no templated boilerplate on a live run. The fact sheet still lands; the hub shows no paragraph.
    const last = attempts[attempts.length - 1];
    return {
      action: "fact_sheet_only", school_id, input_hash: hash,
      reason: `writer failed checks, judge or distinctness after ${attempts.length} attempt${attempts.length === 1 ? "" : "s"} (last: ${last ? attemptFailure(last) : "no attempt"})`,
      bundle: noParagraph("writer_failed"),
      attempts,
      // Every call errored: nothing was judged, so the worker records nothing and the next run tries again.
      ...(attempts.length && attempts.every((a) => a.error) ? { outage: true } : {}),
    };
  }
  if (!chosen) {
    // Writer A: the deterministic fallback, still checked and judged.
    const a: Attempt = { writer_kind: "clause_composer", writer_model: CLAUSE_COMPOSER_MODEL, tagged: clauseComposer(sheet, signals), checks: null, judge: null, error: null };
    const r = checkDraft(a.tagged!, sheet, opts.wordBounds, { checkStockPhrases: opts.checkStockPhrases });
    a.checks = { pass: r.pass, violations: r.violations, words: r.words };
    await judgeDraft(opts, sheet, a);
    attempts.push(a);
    chosen = a;
    if (opts.client) flags.push("writer_fallback");
  }

  // Belt and braces: never store an empty paragraph (the table's text CHECK would reject it anyway).
  if (!stripTags(chosen.tagged ?? "").trim()) {
    return { action: "fact_sheet_only", school_id, input_hash: hash, reason: "no writer produced a paragraph", bundle: noParagraph("writer_failed"), attempts };
  }

  const judge = chosen.judge;
  const checksPass = Boolean(chosen.checks?.pass);
  if (attempts.some((a) => a.error)) flags.push("writer_error");
  if (!existing.insight?.published_at) flags.push("first_paragraph");
  if (sheet.facts.some(isHeldForReview)) flags.push("large_change_review");
  if (!judge || judge.verdict === "skipped") flags.push("judge_skipped");
  else if (judge.verdict === "flagged" || judge.confidence == null || judge.confidence < opts.judge.minConfidence) flags.push("judge_low_confidence");
  if (existing.insight?.review_status === "suppressed") flags.push("previously_suppressed");
  // #712: a paragraph held because a source file changed stays held until
  // someone reviews it; the flag also blocks auto-publish on a redraft. #715:
  // a failed or suppressed row keeps it too, so a failed run does not drop it.
  const unreviewed: readonly ReviewStatus[] = ["pending", "failed", "suppressed"];
  if (existing.insight && unreviewed.includes(existing.insight.review_status) && existing.insight.flag_reasons?.includes("source_file_changed")) {
    flags.push("source_file_changed");
  }
  const distinctness = chosen.distinctness ?? checkDistinctness(chosen.tagged ?? "", sheet.name, opts.existingParagraphs, school_id);
  if (!distinctness.distinct) flags.push("not_distinct");

  const failed = !checksPass || judge?.verdict === "fail";
  // Steady state only: an LLM draft that passed the checks and the judge with
  // high confidence, and carries no flag at all, publishes without review.
  const autoPublish = opts.mode === "steady-state" && !failed && chosen.writer_kind === "llm" && judge?.verdict === "pass" &&
    judge.confidence != null && judge.confidence >= opts.autoPublishMinConfidence && flags.length === 0;
  const review_status: ReviewStatus = failed ? "failed" : autoPublish ? "approved" : "pending";

  const tagged = chosen.tagged ?? "";
  const insight: InsightPayload = {
    school_id,
    input_hash: hash,
    paragraph_text: stripTags(tagged).replace(/\s+/g, " ").trim(),
    tagged_text: tagged,
    writer_kind: chosen.writer_kind,
    writer_model: chosen.writer_model,
    judge_kind: judge?.kind ?? "code_only",
    judge_model: judge?.model ?? null,
    judge_verdict: judge?.verdict ?? "skipped",
    judge_confidence: judge?.confidence == null ? null : Number(judge.confidence.toFixed(4)),
    judge_details: {
      notes: judge?.notes ?? [],
      details: (chosen as Attempt & { judge_details?: unknown }).judge_details ?? null,
      attempts: attempts.map((a) => ({
        writer_kind: a.writer_kind, writer_model: a.writer_model, checks_pass: a.checks?.pass ?? null,
        violations: a.checks?.violations.map((v) => `${v.rule}: ${v.detail}`) ?? [], judge_verdict: a.judge?.verdict ?? null,
        judge_notes: a.judge?.notes ?? [], error: a.error,
        ...(a.distinctness ? { distinct: a.distinctness.distinct, max_trigram_jaccard: a.distinctness.max_trigram_jaccard, max_shared_skeleton_share: a.distinctness.max_shared_skeleton_share } : {}),
      })),
      distinctness,
    },
    code_check_violations: chosen.checks?.violations ?? [],
    flag_reasons: flags,
    review_status,
    public_visible: autoPublish,
    source_summary: sheet.source_summary,
    updated_with_cds_year: sheet.updated_with_cds_year,
  };
  return { action: "write", school_id, input_hash: hash, bundle: { fact_sheet: factSheet, insight }, attempts, distinctness };
}
