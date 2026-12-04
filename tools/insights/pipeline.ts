// PRD 041 insight flow for one school (D1: B). Pure orchestration: the model
// client, the existing rows and the corpus of existing paragraphs are passed
// in, so tests drive it with a mocked fetch and no database.
//
//   fact sheet + signals → input_hash → same hash as stored? skip (no calls)
//   → Writer B (LLM) → code checks → judge
//   → failed? one retry with the exact check violations and judge notes
//   → failed again? Writer A (clause composer) → code checks → judge
//   → flags → hidden row (launch-hidden), or published row (steady-state, only
//     a first-try-or-retry LLM draft that passed everything with no flag)

import { checkDraft, stripTags, type CheckResult } from "./checks.ts";
import { checkDistinctness, type DistinctnessResult, type ExistingParagraph } from "./distinctness.ts";
import { hasNarratableTrend, inputHash, isHeldForReview, rankSignals, type FactSheet, type Signal } from "./fact_sheet.ts";
import { runJudge, type JudgeConfig, type JudgeOutcome } from "./judge.ts";
import { BudgetExceededError, type OpenRouterClient } from "./openrouter.ts";
import { CLAUSE_COMPOSER_MODEL, clauseComposer, writeWithLlm } from "./writer.ts";
import type { ReviewStatus, SchoolInsightRow, WriterKind } from "../../web/src/lib/school-insights.ts";

export type RunMode = "launch-hidden" | "steady-state";

/** What is stored for the school now (service-role read). */
export type ExistingState = {
  fact_sheet_hash: string | null;
  insight: Pick<SchoolInsightRow, "input_hash" | "review_status" | "public_visible" | "published_at"> | null;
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
};

export type Attempt = {
  writer_kind: WriterKind;
  writer_model: string;
  tagged: string | null;
  checks: Pick<CheckResult, "pass" | "violations" | "words"> | null;
  judge: Pick<JudgeOutcome, "kind" | "model" | "verdict" | "confidence" | "notes"> | null;
  error: string | null;
};

export type InsightPayload = Omit<SchoolInsightRow, "generated_at" | "updated_at" | "published_at">;

export type Bundle = {
  fact_sheet: { school_id: string; input_hash: string; fact_sheet_json: FactSheet; ranked_signals_json: Signal[] };
  insight: InsightPayload | null;
};

export type SchoolResult =
  | { action: "skip_unchanged"; school_id: string; input_hash: string }
  | { action: "fact_sheet_only"; school_id: string; input_hash: string; reason: string; bundle: Bundle }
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
      previous?.tagged ? { tagged: previous.tagged, violations: previous.checks?.violations ?? [], judgeNotes: previous.judge?.notes ?? [] } : undefined);
    attempt.tagged = draft.tagged;
    attempt.writer_model = draft.model;
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    attempt.error = (error as Error).message.slice(0, 500);
    return attempt;
  }
  const r = checkDraft(attempt.tagged, sheet);
  attempt.checks = { pass: r.pass, violations: r.violations, words: r.words };
  await judgeDraft(opts, sheet, attempt);
  return attempt;
}

export async function processSchool(sheet: FactSheet, existing: ExistingState, opts: PipelineOptions): Promise<SchoolResult> {
  const signals = rankSignals(sheet);
  const hash = inputHash(sheet, signals);
  const school_id = sheet.school_id;
  if (!opts.force && existing.fact_sheet_hash === hash) return { action: "skip_unchanged", school_id, input_hash: hash };

  const factSheet = { school_id, input_hash: hash, fact_sheet_json: sheet, ranked_signals_json: signals };
  if (!hasNarratableTrend(sheet)) {
    return { action: "fact_sheet_only", school_id, input_hash: hash, reason: "no trend fact with a change from fall 2022 on", bundle: { fact_sheet: factSheet, insight: null } };
  }

  const attempts: Attempt[] = [];
  let chosen: Attempt | null = null;
  if (opts.client) {
    const first = await llmAttempt(opts, sheet, signals);
    attempts.push(first);
    if (usable(first)) chosen = first;
    else {
      const second = await llmAttempt(opts, sheet, signals, first.tagged ? first : undefined);
      attempts.push(second);
      if (usable(second)) chosen = second;
    }
  }
  const flags: string[] = [];
  if (!chosen) {
    // Writer A: the deterministic fallback, still checked and judged.
    const a: Attempt = { writer_kind: "clause_composer", writer_model: CLAUSE_COMPOSER_MODEL, tagged: clauseComposer(sheet, signals), checks: null, judge: null, error: null };
    const r = checkDraft(a.tagged!, sheet);
    a.checks = { pass: r.pass, violations: r.violations, words: r.words };
    await judgeDraft(opts, sheet, a);
    attempts.push(a);
    chosen = a;
    if (opts.client) flags.push("writer_fallback");
  }

  // Belt and braces: never store an empty paragraph (the table's text CHECK would reject it anyway).
  if (!stripTags(chosen.tagged ?? "").trim()) {
    return { action: "fact_sheet_only", school_id, input_hash: hash, reason: "no writer produced a paragraph", bundle: { fact_sheet: factSheet, insight: null } };
  }

  const judge = chosen.judge;
  const checksPass = Boolean(chosen.checks?.pass);
  if (attempts.some((a) => a.error)) flags.push("writer_error");
  if (!existing.insight?.published_at) flags.push("first_paragraph");
  if (sheet.facts.some(isHeldForReview)) flags.push("large_change_review");
  if (!judge || judge.verdict === "skipped") flags.push("judge_skipped");
  else if (judge.verdict === "flagged" || judge.confidence == null || judge.confidence < opts.judge.minConfidence) flags.push("judge_low_confidence");
  if (existing.insight?.review_status === "suppressed") flags.push("previously_suppressed");
  const distinctness = checkDistinctness(chosen.tagged ?? "", sheet.name, opts.existingParagraphs, school_id);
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
