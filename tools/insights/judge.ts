// PRD 041 judge (D1: B, D7). Runs after the code checks pass, on a different
// provider than the writer, and fails a draft on what code cannot see:
// unsupported comparisons, causes or motives, predictions or verdicts, and
// analytical terms outside the product voice.
//
// Two judges, one key (OPENROUTER_API_KEY), chosen by model slug or --judge-mode:
//   - decisions: TypeSafe Jev (~typesafe/jev-latest; OpenRouter's alias needs the
//     leading ~) on OpenRouter's Decisions
//     API, POST /api/alpha/decisions. Four choice questions, each pass/fail
//     with a confidence. Any "fail" fails the draft; any confidence below
//     MIN_JUDGE_CONFIDENCE flags it for review (or escalates, see below).
//   - chat: any generative model (google/gemini-2.5-flash, ...) on
//     POST /api/v1/chat/completions, asked for {"pass", "violations", "confidence"}.
// Optional two-stage escalation: a borderline Jev verdict goes to a chat judge.

import type { FactSheet } from "./fact_sheet.ts";
import { factView } from "./writer.ts";
import { BudgetExceededError, type DecisionQuestion, type DecisionResult, type OpenRouterClient } from "./openrouter.ts";
import type { JudgeKind, JudgeVerdict } from "../../web/src/lib/school-insights.ts";

export const DEFAULT_JUDGE_MODEL = "~typesafe/jev-latest";
export const DEFAULT_MIN_JUDGE_CONFIDENCE = 0.75;

export type JudgeMode = "auto" | "decisions" | "chat" | "off";

export type JudgeConfig = {
  model: string;
  mode: JudgeMode;
  minConfidence: number;
  /** Chat model a borderline (low-confidence) Jev verdict escalates to; null to only flag. */
  escalateModel: string | null;
};

export type JudgeOutcome = {
  kind: JudgeKind;
  model: string | null;
  verdict: JudgeVerdict;
  /** Lowest per-question confidence (Jev), the chat judge's own figure, or null when none was given. */
  confidence: number | null;
  /** Plain notes handed to the writer's retry and shown in review.py. */
  notes: string[];
  details: Record<string, unknown>;
};

/** auto: a TypeSafe/Jev slug goes to the Decisions API, anything else to Chat Completions. */
export function resolveJudgeMode(model: string, mode: JudgeMode): Exclude<JudgeMode, "auto"> {
  if (mode !== "auto") return mode;
  return /^~?typesafe\//i.test(model) || /(^|\/)jev\b/i.test(model) ? "decisions" : "chat";
}

export const JEV_QUESTIONS: Record<string, DecisionQuestion> = {
  unsupported_claim: {
    type: "choice",
    instructions:
      "Read the paragraph against the fact sheet in the state. Does every statement and comparison follow from the facts given (values, years, changes, directions), with nothing added that the sheet does not support, such as a comparison with other schools, a national trend or an unstated year?",
    criteria: {
      pass: "Every statement and comparison is supported by the fact sheet.",
      fail: "At least one statement or comparison is not supported by the fact sheet.",
    },
  },
  causal_or_motive: {
    type: "choice",
    instructions:
      "Does the paragraph explain why something changed, or attribute a motive, strategy or cause to the school or its applicants (for example 'because', 'as a result', 'to attract', 'thanks to', 'in response to')?",
    criteria: {
      pass: "No causes, reasons or motives are given; changes are only described.",
      fail: "The paragraph gives a cause, reason or motive for a change.",
    },
  },
  prediction_or_verdict: {
    type: "choice",
    instructions:
      "Does the paragraph predict the future, rank the school, or pass judgment on it or its trend (for example 'will keep rising', 'one of the most selective', 'a worrying decline', 'has become harder to get into', 'struggling', 'elite')?",
    criteria: {
      pass: "No predictions, rankings or judgments; the tone is neutral and descriptive.",
      fail: "The paragraph predicts, ranks or judges.",
    },
  },
  product_voice: {
    type: "choice",
    instructions:
      "Is the paragraph plain, calm, everyday English for parents, students and counselors, free of analyst terms ('yield', 'draw rate', 'Carnegie', 'cohort', 'selectivity band'), headline phrasing, hype and em dashes?",
    criteria: {
      pass: "Plain product voice with no analyst terms, hype or em dashes.",
      fail: "Uses analyst terms, hype, headline phrasing or em dashes.",
    },
  },
};

/** The state Jev reads: the fact sheet the writer saw and the paragraph (tags stripped). */
export function judgeState(sheet: FactSheet, paragraph: string): string {
  return JSON.stringify({ task: "Judge a generated summary paragraph about a college against its fact sheet.", fact_sheet: factView(sheet), paragraph }, null, 1);
}

const asNumber = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
/** A probability on [0, 1], or null: an out-of-range figure (85, -0.1, 1.2) is not trusted and flags the draft. */
export const asUnitProb = (x: unknown) => (typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1 ? x : null);

/**
 * Read a Decisions response. The response shape for confidence is not pinned
 * by the brief, so each answer's confidence is taken from, in order: the
 * answer's own `confidence`, the response's top-level `confidence`, the
 * probability the answer gives its own chosen label. Each must lie on [0, 1];
 * a missing or out-of-range figure is null, flags the draft, and counts as 0.
 */
export function interpretDecisions(result: Pick<DecisionResult, "answers" | "confidence" | "model">, minConfidence: number): JudgeOutcome {
  const notes: string[] = [];
  const perQuestion: Record<string, { choice: string | null; confidence: number | null }> = {};
  let failed = false, borderline = false;
  for (const [key, q] of Object.entries(JEV_QUESTIONS)) {
    const a = result.answers?.[key];
    if (!a) {
      borderline = true;
      notes.push(`${key}: no answer from the judge`);
      perQuestion[key] = { choice: null, confidence: null };
      continue;
    }
    const choice = typeof a.choice === "string" ? a.choice.trim().toLowerCase() : null;
    const probs = a.probabilities && typeof a.probabilities === "object" ? (a.probabilities as Record<string, unknown>) : null;
    // Never the largest probability across choices: { pass: 0.2, fail: 0.8 } is not 0.8 confidence in "pass".
    const ownProb = choice && probs ? asUnitProb(probs[choice] ?? probs[Object.keys(probs).find((k) => k.trim().toLowerCase() === choice) ?? ""]) : null;
    const raw = a.confidence ?? result.confidence;
    const confidence = raw != null ? asUnitProb(raw) : ownProb;
    if (raw != null && confidence == null) notes.push(`${key}: confidence ${JSON.stringify(raw)} is not a probability on [0, 1]`);
    perQuestion[key] = { choice, confidence };
    if (choice === "fail") {
      failed = true;
      notes.push(`${key}: ${q.criteria.fail}`);
    } else if (choice !== "pass") {
      borderline = true;
      notes.push(`${key}: unrecognized choice ${JSON.stringify(a.choice)}`);
    }
    if (confidence == null || confidence < minConfidence) {
      borderline = true;
      notes.push(`${key}: confidence ${confidence == null ? "missing" : confidence.toFixed(2)} below ${minConfidence}`);
    }
  }
  const confs = Object.values(perQuestion).map((p) => p.confidence ?? 0);
  return {
    kind: "jev_decisions",
    model: result.model,
    verdict: failed ? "fail" : borderline ? "flagged" : "pass",
    confidence: confs.length ? Math.min(...confs) : null,
    notes,
    details: { questions: perQuestion, min_confidence: minConfidence },
  };
}

export const CHAT_JUDGE_SYSTEM = `You review one short paragraph about a college, written for parents, students and school counselors, against the fact sheet it was written from. Fail the paragraph if any of these is true:
1. unsupported_claim: a statement or comparison does not follow from the fact sheet (values, years, directions), or compares the school with other schools or national trends.
2. causal_or_motive: it explains why something changed or gives the school or applicants a motive or strategy.
3. prediction_or_verdict: it predicts, ranks, or judges the school or its trend ("harder to get into", "worrying", "elite", "struggling").
4. product_voice: it uses analyst terms ("yield", "draw rate", "Carnegie", "cohort"), hype, headline phrasing or em dashes.
Answer with JSON only: {"pass": true|false, "confidence": <0 to 1>, "violations": [{"rule": "<one of the four names>", "sentence": "<quoted sentence>", "detail": "<why>"}]}`;

export type ChatJudgeParse = { pass: boolean | null; confidence: number | null; violations: { rule: string; sentence: string; detail: string }[]; error: string | null };

/** Defensive parse: code fences, prose around the JSON, string violations, missing fields. */
export function parseChatJudge(text: string): ChatJudgeParse {
  const body = text.replace(/```(?:json)?/gi, "");
  const start = body.indexOf("{"), end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return { pass: null, confidence: null, violations: [], error: "no JSON object in the judge response" };
  let obj: Record<string, unknown>;
  try {
    obj = JSON.parse(body.slice(start, end + 1));
  } catch {
    return { pass: null, confidence: null, violations: [], error: "judge response is not valid JSON" };
  }
  const raw = Array.isArray(obj.violations) ? obj.violations : [];
  const violations = raw.map((v) => typeof v === "string"
    ? { rule: "unspecified", sentence: "", detail: v }
    : { rule: String((v as Record<string, unknown>)?.rule ?? "unspecified"), sentence: String((v as Record<string, unknown>)?.sentence ?? ""), detail: String((v as Record<string, unknown>)?.detail ?? "") });
  const pass = typeof obj.pass === "boolean" ? obj.pass : null;
  return { pass, confidence: asUnitProb(obj.confidence), violations, error: pass == null ? "judge response has no boolean 'pass'" : null };
}

async function chatJudge(client: OpenRouterClient, model: string, sheet: FactSheet, paragraph: string): Promise<JudgeOutcome> {
  const res = await client.chat(
    {
      model,
      messages: [
        { role: "system", content: CHAT_JUDGE_SYSTEM },
        { role: "user", content: judgeState(sheet, paragraph) },
      ],
      temperature: 0,
      // Reasoning judges (google/gemini-4-hydrogen) spend ~800 tokens thinking.
      max_tokens: 4000,
      reasoning: { effort: "low" },
      response_format: { type: "json_object" },
    },
    `judge-chat:${sheet.school_id}`,
  );
  const parsed = parseChatJudge(res.text);
  const notes = parsed.error ? [parsed.error] : parsed.violations.map((v) => `${v.rule}: ${v.detail}${v.sentence ? ` (in: "${v.sentence}")` : ""}`);
  // A "pass" that lists violations is read as a fail.
  const verdict: JudgeVerdict = parsed.pass == null ? "flagged" : parsed.pass && parsed.violations.length === 0 ? "pass" : "fail";
  return { kind: "openrouter_chat", model: res.model, verdict, confidence: parsed.confidence, notes, details: { violations: parsed.violations, parse_error: parsed.error } };
}

/**
 * Judge one draft (tags stripped). Budget exhaustion propagates (the run
 * stops between schools); any other judge error flags the draft for review,
 * never passes it.
 */
export async function runJudge(client: OpenRouterClient | null, config: JudgeConfig, sheet: FactSheet, paragraph: string): Promise<JudgeOutcome> {
  const mode = resolveJudgeMode(config.model, config.mode);
  if (mode === "off" || !client) {
    return { kind: "code_only", model: null, verdict: "skipped", confidence: null, notes: [], details: { reason: mode === "off" ? "judge mode off" : "no model client (--no-llm)" } };
  }
  try {
    if (mode === "chat") return await chatJudge(client, config.model, sheet, paragraph);
    const res = await client.decide({ model: config.model, state: judgeState(sheet, paragraph), questions: JEV_QUESTIONS }, `judge-jev:${sheet.school_id}`);
    const jev = interpretDecisions(res, config.minConfidence);
    if (jev.verdict !== "flagged" || !config.escalateModel) return jev;
    // Two-stage: a borderline Jev verdict goes to a chat judge, which decides pass or fail.
    const chat = await chatJudge(client, config.escalateModel, sheet, paragraph);
    return {
      kind: "openrouter_chat",
      model: chat.model,
      verdict: chat.verdict,
      // Keep Jev's low confidence: an escalated pass is still not a high-confidence pass.
      confidence: jev.confidence,
      notes: [...jev.notes, ...chat.notes],
      details: { escalated_from: { model: jev.model, ...jev.details, notes: jev.notes }, escalation: chat.details },
    };
  } catch (error) {
    if (error instanceof BudgetExceededError) throw error;
    const kind: JudgeKind = mode === "decisions" ? "jev_decisions" : "openrouter_chat";
    return { kind, model: config.model, verdict: "flagged", confidence: null, notes: [`judge error: ${(error as Error).message.slice(0, 300)}`], details: { error: String(error).slice(0, 500) } };
  }
}
