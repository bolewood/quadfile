// OpenRouter client, judge, pipeline and worker tests. No network: the global
// fetch is replaced with one that throws, and every client gets a mocked fetch
// that records the URLs it was asked for.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { exampleRows, exampleSheetAndSignals, row } from "./fixtures";
import { stripTags } from "./checks";
import { inputHash, type FactSheet } from "./fact_sheet";
import { clauseComposer, factView, LEGACY_SYSTEM_PROMPT, retryPrompt, SYSTEM_PROMPT } from "./writer";
import { activeQuestions, ADDED_VALUE_QUESTION, CHAT_JUDGE_SYSTEM, chatJudgeSystem, DEFAULT_JUDGE_MODEL, interpretDecisions, parseChatJudge, resolveJudgeMode, runJudge, JEV_QUESTIONS, type JudgeConfig } from "./judge";
import { Budget, BudgetExceededError, CHAT_COMPLETIONS_URL, createOpenRouterClient, DECISIONS_URL, OpenRouterError } from "./openrouter";
import { firstTryPassed, processSchool, type ExistingState, type PipelineOptions } from "./pipeline";
import { cdsYearsFrom2022, parseOptions, revalidateSchools, runInsights, type RunOptions } from "./run_insights";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Rest } from "../trends/trend-builder";
import type { SchoolTrendYearRow } from "../../web/src/lib/trend-years.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { adaptSpikeEntry, ARMS, blindOrder, formatAnswerKey, formatBlindRead, parseCompareArgs, pipelineOptionsFor, runComparison, seededRandom, selectSchools, shuffle, type CompareOptions, type SpikeEntry } from "./compare_arms";

beforeEach(() => {
  vi.stubGlobal("fetch", () => {
    throw new Error("network call in a test");
  });
});
afterEach(() => vi.unstubAllGlobals());

// ---------------------------------------------------------------- fakes

const { sheet, signals } = exampleSheetAndSignals();
const GOOD = clauseComposer(sheet, signals);
const BAD = GOOD.replace("down 7{admit_rate} points", "up 7{admit_rate} points");
/** A differently built draft that passes every check (#634): leads with applications, connects the acceptance rate. */
const ALT =
  "Applications to Example College rose 34%{applicants} between fall 2022 and fall 2025, reaching 13,400{applicants}, as its acceptance rate fell 7{admit_rate} points to 24%{admit_rate} for fall 2025. " +
  "Need-based aid recipients saw the average need-based grant climb from $40,000{need_grant} in 2022–23 to $45,000{need_grant} in 2025–26. " +
  "The college's published sticker price went from $71,200{sticker_price} for 2022–23 to $79,800{sticker_price} for 2024–25 (IPEDS).";
const TWIN = [{ school_id: "other-college", school_name: "Other College", text: GOOD.replace(/Example College/g, "Other College") }];

type Call = { url: string; body: Record<string, any>; headers: Record<string, string> };

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const chatReply = (text: string, cost: number | null = 0.002) =>
  json({ model: "anthropic/claude-sonnet-4.5", choices: [{ message: { role: "assistant", content: text } }], usage: { prompt_tokens: 100, completion_tokens: 50, ...(cost == null ? {} : { cost }) } });

/** Answers every question a judge may ask (the four, plus #634's added_value); a four-question judge ignores the fifth. */
const jevAnswers = (choice = "pass", confidence = 0.95) =>
  Object.fromEntries(Object.keys(activeQuestions({ checkAddedValue: true })).map((k) => [k, { choice, confidence, probabilities: { pass: confidence, fail: 1 - confidence } }]));
const jevReply = (answers: Record<string, unknown> = jevAnswers(), extra: Record<string, unknown> = {}) =>
  json({ model: "typesafe/jev-latest", answers, usage: { cost: 0.0004 }, ...extra });

/** A fetch that answers writer calls from `writer`, chat-judge calls from `chatJudge`, Jev calls from `jev`. */
function fakeFetch(handlers: { writer?: () => Response; chatJudge?: () => Response; jev?: () => Response }) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}"));
    calls.push({ url: String(url), body, headers: init?.headers as Record<string, string> });
    if (String(url) === DECISIONS_URL) return handlers.jev!();
    if (String(url) === CHAT_COMPLETIONS_URL) {
      const isJudge = body.response_format?.type === "json_object";
      return isJudge ? handlers.chatJudge!() : handlers.writer!();
    }
    throw new Error(`unexpected URL ${url}`);
  }) as unknown as typeof fetch;
  return { calls, impl };
}

const budget = (maxCalls = 20, maxUsd = 5, fallbackUsdPerCall = 0.05) => new Budget({ maxCalls, maxUsd, fallbackUsdPerCall });
const client = (impl: typeof fetch, b = budget()) => createOpenRouterClient({ apiKey: "test-key", budget: b, fetchImpl: impl, sleepImpl: async () => {} });

const JEV: JudgeConfig = { model: "~typesafe/jev-latest", mode: "auto", minConfidence: 0.75, escalateModel: null };
const NEW: ExistingState = { fact_sheet_hash: null, insight: null };
const PUBLISHED_BEFORE: ExistingState = { fact_sheet_hash: "0".repeat(64), insight: { input_hash: "0".repeat(64), review_status: "approved", public_visible: true, published_at: "2026-11-01T00:00:00Z" } };
const opts = (c: ReturnType<typeof client> | null, over: Partial<PipelineOptions> = {}): PipelineOptions => ({
  client: c, writerModel: "anthropic/claude-sonnet-4.5", judge: JEV, mode: "launch-hidden", autoPublishMinConfidence: 0.9, existingParagraphs: [], ...over,
});

// ---------------------------------------------------------------- client

describe("OpenRouter client", () => {
  it("writer calls POST /api/v1/chat/completions with the model, the key and usage accounting", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const r = await processSchool(sheet, NEW, opts(client(f.impl)));
    const writer = f.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL);
    expect(writer).toHaveLength(1);
    expect(writer[0].url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(writer[0].body.model).toBe("anthropic/claude-sonnet-4.5");
    expect(writer[0].body.usage).toEqual({ include: true });
    // A reasoning writer spent all of max_tokens: 700 thinking live; 4000 + low effort finishes.
    expect(writer[0].body).toMatchObject({ max_tokens: 4000, reasoning: { effort: "low" } });
    expect(writer[0].body.messages[0]).toEqual({ role: "system", content: SYSTEM_PROMPT });
    expect(writer[0].headers.Authorization).toBe("Bearer test-key");
    expect(r.action).toBe("write");
  });

  it("asks for one Common Data Set attribution, not one per sentence (#631)", () => {
    const rule = (n: number) => SYSTEM_PROMPT.split("\n").find((line) => line.startsWith(`${n}. `)) ?? "";
    expect(rule(6)).toMatch(/source line printed below the paragraph/);
    expect(rule(6)).toMatch(/Name "Common Data Set" at most once/);
    expect(rule(6)).toMatch(/name "IPEDS" when you introduce an IPEDS figure/);
    expect(rule(6)).toMatch(/over the same years", "meanwhile"/);
    expect(rule(9)).toMatch(/must name "College Scorecard"/);
    expect(rule(9)).toContain("without a year");
    expect(rule(9)).toContain("only students who received federal aid");
    expect(rule(12)).toContain("Except for College Scorecard");
  });

  it("keeps snapshot dates out of both the writer and judge views", () => {
    const view = factView(sheet);
    expect(view.facts.filter((f) => f.source === "College Scorecard").map((f) => [f.year_range, f.values]))
      .toEqual([[null, ["$31,500"]], [null, ["$61,000"]]]);
    expect(view.facts.find((f) => f.id === "sticker_price")!.values.join()).toContain("2022–23");
  });

  it("retries 429 (honouring Retry-After) and 5xx, but not other 4xx", async () => {
    const sleeps: number[] = [];
    let n = 0;
    const impl = (async () => (++n === 1 ? json({ error: "rate" }, 429, { "Retry-After": "3" }) : n === 2 ? json({ error: "down" }, 503) : chatReply("ok"))) as unknown as typeof fetch;
    const b = budget();
    const c = createOpenRouterClient({ apiKey: "k", budget: b, fetchImpl: impl, sleepImpl: async (ms) => { sleeps.push(ms); } });
    await expect(c.chat({ model: "m", messages: [] }, "t")).resolves.toMatchObject({ text: "ok" });
    expect(n).toBe(3);
    expect(sleeps).toEqual([3000, 2000]);
    expect(b.calls).toBe(1);

    let m = 0;
    const bad = createOpenRouterClient({ apiKey: "k", budget: budget(), fetchImpl: (async () => { m++; return json({ error: "bad" }, 400); }) as unknown as typeof fetch, sleepImpl: async () => {} });
    await expect(bad.chat({ model: "m", messages: [] }, "t")).rejects.toThrow(/OpenRouter 400/);
    expect(m).toBe(1);
  });

  it("enforces the call cap before calling", async () => {
    const f = fakeFetch({ writer: () => chatReply("x") });
    const c = client(f.impl, budget(1));
    await c.chat({ model: "m", messages: [] }, "one");
    await expect(c.chat({ model: "m", messages: [] }, "two")).rejects.toBeInstanceOf(BudgetExceededError);
    expect(f.calls).toHaveLength(1);
  });

  it("charges the stated fallback when usage.cost is missing, and the dollar cap counts it", async () => {
    const f = fakeFetch({ writer: () => chatReply("x", null) });
    const b = budget(100, 0.1, 0.05);
    const c = client(f.impl, b);
    await c.chat({ model: "m", messages: [] }, "one");
    await c.chat({ model: "m", messages: [] }, "two");
    expect(b.summary()).toMatchObject({ calls: 2, spent_usd: 0.1, calls_with_estimated_cost: 2 });
    await expect(c.chat({ model: "m", messages: [] }, "three")).rejects.toThrow(/dollar cap/);
    expect(f.calls).toHaveLength(2);
  });

  it("names finish_reason and reasoning_tokens when a reasoning model returns no content", async () => {
    const cutoff = (content: unknown) => () =>
      json({ model: "anthropic/claude-sonnet-5.5", choices: [{ finish_reason: "length", message: { role: "assistant", content } }], usage: { cost: 0.01, completion_tokens: 700, completion_tokens_details: { reasoning_tokens: 700 } } });
    for (const content of [null, "", "  "]) {
      const f = fakeFetch({ writer: cutoff(content) });
      const err = await client(f.impl).chat({ model: "m", messages: [] }, "writer:x:first").catch((e) => e);
      expect(err).toBeInstanceOf(OpenRouterError);
      expect(err.message).toMatch(/no message content \(finish_reason=length, reasoning_tokens=700\)/);
    }
    const bare = fakeFetch({ writer: () => json({ choices: [{ message: {} }], usage: { cost: 0 } }) });
    await expect(client(bare.impl).chat({ model: "m", messages: [] }, "t")).rejects.toThrow(/no message content \(finish_reason=unknown\)$/);
  });

  it("forwards reasoning on chat requests", async () => {
    const f = fakeFetch({ writer: () => chatReply("ok") });
    await client(f.impl).chat({ model: "m", messages: [], reasoning: { effort: "low" } }, "t");
    expect(f.calls[0].body.reasoning).toEqual({ effort: "low" });
  });
});

// ---------------------------------------------------------------- judge

describe("judge", () => {
  it("routes Jev slugs to the Decisions API and other slugs to chat", () => {
    expect(resolveJudgeMode("typesafe/jev-latest", "auto")).toBe("decisions");
    expect(resolveJudgeMode("~typesafe/jev-latest", "auto")).toBe("decisions");
    expect(resolveJudgeMode("~typesafe/other", "auto")).toBe("decisions");
    expect(DEFAULT_JUDGE_MODEL).toBe("~typesafe/jev-latest");
    expect(resolveJudgeMode(DEFAULT_JUDGE_MODEL, "auto")).toBe("decisions");
    expect(resolveJudgeMode("google/gemini-2.5-flash", "auto")).toBe("chat");
    expect(resolveJudgeMode("google/gemini-2.5-pro", "decisions")).toBe("decisions");
  });

  it("Jev calls POST /api/alpha/decisions with state and the four choice questions by default, never /v1/chat/completions", async () => {
    const f = fakeFetch({ jev: () => jevReply() });
    const out = await runJudge(client(f.impl), JEV, sheet, "Example College admitted 24% of applicants.");
    expect(f.calls.map((c) => c.url)).toEqual(["https://openrouter.ai/api/alpha/decisions"]);
    const body = f.calls[0].body;
    expect(body.model).toBe("~typesafe/jev-latest");
    expect(typeof body.state).toBe("string");
    expect(JSON.parse(body.state).paragraph).toContain("Example College");
    // added_value is opt-in after the 20-school blind read.
    expect(Object.keys(body.questions).sort()).toEqual(["causal_or_motive", "prediction_or_verdict", "product_voice", "unsupported_claim"]);
    for (const q of Object.values(body.questions) as any[]) {
      expect(q.type).toBe("choice");
      expect(Object.keys(q.criteria).sort()).toEqual(["fail", "pass"]);
    }
    expect(out).toMatchObject({ kind: "jev_decisions", verdict: "pass", confidence: 0.95 });
  });

  it("#634: checkAddedValue true asks the fifth question; false (the default) asks the original four and needs no added_value answer", async () => {
    const on = fakeFetch({ jev: () => jevReply() });
    await runJudge(client(on.impl), { ...JEV, checkAddedValue: true }, sheet, "Example College admitted 24% of applicants.");
    expect(Object.keys(on.calls[0].body.questions).sort()).toEqual(["added_value", "causal_or_motive", "prediction_or_verdict", "product_voice", "unsupported_claim"]);
    expect(on.calls[0].body.questions.added_value).toEqual(ADDED_VALUE_QUESTION);
    const f = fakeFetch({ jev: () => jevReply(Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", confidence: 0.95 }]))) });
    const out = await runJudge(client(f.impl), { ...JEV, checkAddedValue: false }, sheet, "Example College admitted 24% of applicants.");
    expect(Object.keys(f.calls[0].body.questions).sort()).toEqual(["causal_or_motive", "prediction_or_verdict", "product_voice", "unsupported_claim"]);
    expect(out).toMatchObject({ verdict: "pass", confidence: 0.95 });
    // With the fifth question on, the same four answers leave added_value unanswered: flagged, never passed.
    const four = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", confidence: 0.95 }]));
    const five = interpretDecisions({ answers: four, confidence: null, model: "j" }, 0.75, activeQuestions({ checkAddedValue: true }));
    expect(five.verdict).toBe("flagged");
    expect(five.notes).toContain("added_value: no answer from the judge");
    expect(Object.keys(activeQuestions({}))).toHaveLength(4);
    expect(Object.keys(activeQuestions({ checkAddedValue: false }))).toHaveLength(4);
    expect(Object.keys(activeQuestions({ checkAddedValue: true }))).toHaveLength(5);
  });

  it("#634: an added_value fail fails the draft, with the criterion as the retry note", () => {
    const answers = { ...jevAnswers(), added_value: { choice: "fail", confidence: 0.9 } };
    const r = interpretDecisions({ answers, confidence: null, model: "j" }, 0.75, activeQuestions({ checkAddedValue: true }));
    expect(r.verdict).toBe("fail");
    // Not asked (the default), an added_value fail is ignored.
    expect(interpretDecisions({ answers, confidence: null, model: "j" }, 0.75, activeQuestions({})).verdict).toBe("pass");
    expect(r.notes).toContain(`added_value: ${ADDED_VALUE_QUESTION.criteria.fail}`);
  });

  it("#634: the chat judge prompt carries a fifth rule only when added_value is on; never an AI-detector rule", () => {
    expect(CHAT_JUDGE_SYSTEM).toBe(chatJudgeSystem(false));
    expect(CHAT_JUDGE_SYSTEM).not.toContain("added_value");
    expect(CHAT_JUDGE_SYSTEM).toContain("<one of the four names>");
    expect(chatJudgeSystem(true)).toMatch(/^5\. added_value: /m);
    expect(chatJudgeSystem(true)).toContain("<one of the five names>");
    for (const text of [chatJudgeSystem(true), ADDED_VALUE_QUESTION.instructions, ...Object.values(ADDED_VALUE_QUESTION.criteria)]) {
      expect(text).not.toMatch(/\bhuman\b|\bAI\b|machine-written|detector/i);
    }
  });

  it("fails on any 'fail' choice and flags any confidence below the minimum", () => {
    const fail = { ...jevAnswers(), causal_or_motive: { choice: "fail", confidence: 0.99 } };
    expect(interpretDecisions({ answers: fail, confidence: null, model: "j" }, 0.75).verdict).toBe("fail");
    const low = { ...jevAnswers(), product_voice: { choice: "pass", confidence: 0.6 } };
    const r = interpretDecisions({ answers: low, confidence: null, model: "j" }, 0.75);
    expect(r).toMatchObject({ verdict: "flagged", confidence: 0.6 });
    expect(r.notes.join(" ")).toMatch(/product_voice: confidence 0.60 below 0.75/);
  });

  it("reads confidence per answer, else top-level, else the chosen label's probability; a missing answer is flagged", () => {
    const top = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass" }]));
    expect(interpretDecisions({ answers: top, confidence: 0.9, model: "j" }, 0.75)).toMatchObject({ verdict: "pass", confidence: 0.9 });
    const probs = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", probabilities: { pass: 0.88, fail: 0.12 } }]));
    expect(interpretDecisions({ answers: probs, confidence: null, model: "j" }, 0.75)).toMatchObject({ verdict: "pass", confidence: 0.88 });
    const { product_voice: _gone, ...missing } = jevAnswers();
    expect(interpretDecisions({ answers: missing, confidence: null, model: "j" }, 0.75).verdict).toBe("flagged");
    const none = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass" }]));
    expect(interpretDecisions({ answers: none, confidence: null, model: "j" }, 0.75).verdict).toBe("flagged");
  });

  it("an out-of-range confidence is not a probability: it flags the draft and never reaches the table (pr628-r1)", () => {
    for (const bad of [85, -0.1, 1.2]) {
      const perAnswer = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", confidence: bad }]));
      const r1 = interpretDecisions({ answers: perAnswer, confidence: null, model: "j" }, 0.75);
      expect(r1.verdict, String(bad)).toBe("flagged");
      expect(r1.confidence, String(bad)).toBe(0); // within numeric(5,4) and the 0–1 CHECK
      expect(r1.notes.join(" ")).toContain("is not a probability on [0, 1]");
      const top = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass" }]));
      expect(interpretDecisions({ answers: top, confidence: bad, model: "j" }, 0.75)).toMatchObject({ verdict: "flagged", confidence: 0 });
      const probs = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", probabilities: { pass: bad, fail: 0.1 } }]));
      expect(interpretDecisions({ answers: probs, confidence: null, model: "j" }, 0.75)).toMatchObject({ verdict: "flagged", confidence: 0 });
    }
  });

  it("reads the probability of the chosen label, never the largest across choices (pr628-r1)", () => {
    const mismatched = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", probabilities: { pass: 0.2, fail: 0.8 } }]));
    expect(interpretDecisions({ answers: mismatched, confidence: null, model: "j" }, 0.75)).toMatchObject({ verdict: "flagged", confidence: 0.2 });
    const noLabel = Object.fromEntries(Object.keys(JEV_QUESTIONS).map((k) => [k, { choice: "pass", probabilities: { fail: 0.9 } }]));
    expect(interpretDecisions({ answers: noLabel, confidence: null, model: "j" }, 0.75)).toMatchObject({ verdict: "flagged", confidence: 0 });
  });

  it("chat-judge mode calls chat completions in JSON mode on a non-Jev slug and parses defensively", async () => {
    const f = fakeFetch({ chatJudge: () => chatReply("```json\n{\"pass\": false, \"confidence\": 0.8, \"violations\": [{\"rule\": \"causal_or_motive\", \"sentence\": \"x\", \"detail\": \"gives a cause\"}]}\n```") });
    const out = await runJudge(client(f.impl), { ...JEV, model: "google/gemini-2.5-flash" }, sheet, "text");
    expect(f.calls.map((c) => c.url)).toEqual([CHAT_COMPLETIONS_URL]);
    expect(f.calls[0].body.response_format).toEqual({ type: "json_object" });
    // Reasoning judges need room to think before answering (live: ~800 reasoning tokens).
    expect(f.calls[0].body).toMatchObject({ max_tokens: 4000, reasoning: { effort: "low" } });
    expect(out).toMatchObject({ kind: "openrouter_chat", verdict: "fail", confidence: 0.8 });
    expect(out.notes[0]).toMatch(/causal_or_motive: gives a cause/);
    expect(parseChatJudge("Sure! {\"pass\": true, \"violations\": []} done").pass).toBe(true);
    expect(parseChatJudge("not json").error).toMatch(/no JSON/);
    expect(parseChatJudge("{\"pass\": true, \"violations\": [\"bad\"]}").violations[0].detail).toBe("bad");
  });

  it("an unreadable chat verdict or a judge error flags the draft, never passes it", async () => {
    const f = fakeFetch({ chatJudge: () => chatReply("I think it is fine.") });
    expect((await runJudge(client(f.impl), { ...JEV, model: "google/gemini-2.5-flash" }, sheet, "t")).verdict).toBe("flagged");
    const err = fakeFetch({ jev: () => json({ error: "bad request" }, 400) });
    expect(await runJudge(client(err.impl), JEV, sheet, "t")).toMatchObject({ kind: "jev_decisions", verdict: "flagged" });
  });

  it("escalates a borderline Jev verdict to the chat judge when --escalate-judge is set", async () => {
    const f = fakeFetch({ jev: () => jevReply(jevAnswers("pass", 0.6)), chatJudge: () => chatReply("{\"pass\": true, \"confidence\": 0.97, \"violations\": []}") });
    const out = await runJudge(client(f.impl), { ...JEV, escalateModel: "google/gemini-2.5-pro" }, sheet, "t");
    expect(f.calls.map((c) => c.url)).toEqual([DECISIONS_URL, CHAT_COMPLETIONS_URL]);
    expect(f.calls[1].body.model).toBe("google/gemini-2.5-pro");
    // Escalated pass keeps Jev's low confidence, so it can never auto-publish.
    expect(out).toMatchObject({ kind: "openrouter_chat", verdict: "pass", confidence: 0.6 });
  });
});

// ---------------------------------------------------------------- pipeline

describe("processSchool", () => {
  it("unchanged hash: skips without a single model call", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const hash = inputHash(sheet, signals);
    const r = await processSchool(sheet, { ...PUBLISHED_BEFORE, fact_sheet_hash: hash }, opts(client(f.impl)));
    expect(r).toEqual({ action: "skip_unchanged", school_id: "example-college", input_hash: hash });
    expect(f.calls).toHaveLength(0);
  });

  it("PRD 050 step 3 preserves the pre-correction input hash and never redrafts a missing public sheet", async () => {
    // Generated from the synthetic Example College on main at 4c12345.
    const hash = "f194f157410f7b87467a5a14c46ded6bf3f579c78a12c9920a88fca98fd5c551";
    expect(inputHash(sheet, signals)).toBe(hash);
    const f = fakeFetch({});
    const config = opts(client(f.impl), { mode: "steady-state" });
    const edited = { ...PUBLISHED_BEFORE.insight!, input_hash: hash, review_status: "edited" as const };
    for (const fact_sheet_hash of [hash, null]) {
      const result = await processSchool(sheet, { fact_sheet_hash, insight: edited }, config);
      expect(result).toEqual({ action: "skip_unchanged", school_id: sheet.school_id, input_hash: hash });
    }
    await expect(processSchool(sheet, { ...PUBLISHED_BEFORE, fact_sheet_hash: null }, config)).rejects.toThrow(/missing its fact sheet/);
    expect(f.calls).toHaveLength(0);
  });

  it("refreshes the source line even when given an archived fact sheet", async () => {
    const stale = { ...sheet, source_summary: "Based on College Scorecard 2022–23" };
    const result = await processSchool(stale, NEW, opts(null));
    if (result.action !== "write") throw new Error(result.action);
    expect(result.bundle.insight.source_summary).toBe(sheet.source_summary);
    expect(result.bundle.fact_sheet.fact_sheet_json.source_summary).toBe(sheet.source_summary);
  });

  it("the hash ignores peer z-scores but follows the facts", () => {
    const peered = exampleSheetAndSignals({}, []).sheet;
    peered.facts[0].peer = { bucket: "b", level: "control+carnegie", n: 30, window: "w", z: 1.7 };
    expect(inputHash(peered, signals)).toBe(inputHash(sheet, signals));
    const moved = exampleSheetAndSignals({ rows: exampleRows().map((r) => (r.metric_key === "applicants" && r.year_start === 2025 ? { ...r, value_numeric: 13500 } : r)) });
    expect(inputHash(moved.sheet, moved.signals)).not.toBe(inputHash(sheet, signals));
    expect(inputHash(sheet, signals)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("first-try pass: an LLM draft, judged by Jev, stored hidden and pending (launch-hidden)", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl)));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight).toMatchObject({
      writer_kind: "llm", judge_kind: "jev_decisions", judge_verdict: "pass", judge_confidence: 0.95,
      review_status: "pending", public_visible: false, paragraph_text: expect.not.stringContaining("{"), tagged_text: GOOD,
      source_summary: "Based on CDS 2022–23 to 2025–26, IPEDS 2022–23 to 2024–25, and College Scorecard (dollar figures in nominal dollars)", updated_with_cds_year: "2025–26",
    });
    expect(f.calls.map((c) => c.url)).toEqual([CHAT_COMPLETIONS_URL, DECISIONS_URL]);
  });

  it("retries once with the exact check violations, then passes", async () => {
    let n = 0;
    const f = fakeFetch({ writer: () => chatReply(++n === 1 ? BAD : GOOD), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl)));
    if (r.action !== "write") throw new Error(r.action);
    const writes = f.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL);
    expect(writes).toHaveLength(2);
    const retry = writes[1].body.messages;
    expect(retry.at(-2)).toEqual({ role: "assistant", content: BAD });
    expect(retry.at(-1).content).toMatch(/direction_matches_fact: "up" but admit_rate is down/);
    expect(r.bundle.insight.writer_kind).toBe("llm");
    expect(r.attempts).toHaveLength(2);
  });

  it("a judge failure is retried with the judge's notes", async () => {
    let n = 0;
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(++n === 1 ? { ...jevAnswers(), causal_or_motive: { choice: "fail", confidence: 0.99 } } : jevAnswers()) });
    await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl)));
    const retry = f.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL)[1].body.messages.at(-1).content;
    expect(retry).toMatch(/judge: causal_or_motive: The paragraph gives a cause/);
  });

  it("with fallbackToClauseComposer, double failure falls back to Writer A, checked and judged, flagged for review", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state", fallbackToClauseComposer: true, maxRetries: 1 }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight).toMatchObject({ writer_kind: "clause_composer", writer_model: "clause_composer/v1", tagged_text: GOOD, judge_verdict: "pass", review_status: "pending", public_visible: false });
    expect(r.bundle.insight.flag_reasons).toContain("writer_fallback");
    // Two writer calls, then one Jev call on Writer A (the bad drafts never reached the judge).
    expect(f.calls.map((c) => c.url)).toEqual([CHAT_COMPLETIONS_URL, CHAT_COMPLETIONS_URL, DECISIONS_URL]);
  });

  it("with fallbackToClauseComposer, writer errors also fall back to Writer A", async () => {
    const f = fakeFetch({ writer: () => json({ error: "no such model" }, 404), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { fallbackToClauseComposer: true }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight.writer_kind).toBe("clause_composer");
    expect(r.bundle.insight.flag_reasons).toEqual(expect.arrayContaining(["writer_fallback", "writer_error"]));
  });

  it("a Writer A draft the judge fails is stored as failed, hidden", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply(jevAnswers("fail", 0.99)) });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state", fallbackToClauseComposer: true }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight).toMatchObject({ writer_kind: "clause_composer", judge_verdict: "fail", review_status: "failed", public_visible: false });
  });

  it("launch-hidden never publishes, even a flawless high-confidence draft", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.99)) });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "launch-hidden" }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight.flag_reasons).toEqual([]);
    expect(r.bundle.insight).toMatchObject({ public_visible: false, review_status: "pending" });
  });

  it("#712: keeps a paragraph held for a changed source file off the site until reviewed", async () => {
    const held = (review_status: "pending" | "approved") => ({
      fact_sheet_hash: null,
      insight: { ...PUBLISHED_BEFORE.insight!, review_status, public_visible: false, flag_reasons: ["source_file_changed"] },
    });
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.99)) });
    const r = await processSchool(sheet, held("pending"), opts(client(f.impl), { mode: "steady-state" }));
    if (r.action !== "write" || !r.bundle.insight) throw new Error("expected a draft");
    expect(r.bundle.insight).toMatchObject({ public_visible: false, review_status: "pending", flag_reasons: ["source_file_changed"] });
    // Once a person has reviewed it, the old flag no longer holds a redraft.
    const after = await processSchool(sheet, held("approved"), opts(client(f.impl), { mode: "steady-state" }));
    if (after.action !== "write" || !after.bundle.insight) throw new Error("expected a draft");
    expect(after.bundle.insight.flag_reasons).toEqual([]);
  });

  it("steady-state publishes only an unflagged, high-confidence LLM pass", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.99)) });
    const pub = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state" }));
    if (pub.action !== "write") throw new Error(pub.action);
    expect(pub.bundle.insight).toMatchObject({ public_visible: true, review_status: "approved" });

    // A school's first paragraph always waits for review.
    const first = await processSchool(sheet, NEW, opts(client(f.impl), { mode: "steady-state" }));
    if (first.action !== "write") throw new Error(first.action);
    expect(first.bundle.insight).toMatchObject({ public_visible: false, review_status: "pending", flag_reasons: ["first_paragraph"] });

    // Below the auto-publish confidence: review.
    const g = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.8)) });
    const mid = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(g.impl), { mode: "steady-state" }));
    if (mid.action !== "write") throw new Error(mid.action);
    expect(mid.bundle.insight.public_visible).toBe(false);

    // A near-copy of another school's paragraph is not distinct: with the retry trigger off, it waits for review.
    const twin = [{ school_id: "other-college", school_name: "Other College", text: GOOD.replace(/Example College/g, "Other College") }];
    const copy = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state", existingParagraphs: twin, retryOnDistinctness: false }));
    if (copy.action !== "write") throw new Error(copy.action);
    expect(copy.bundle.insight.flag_reasons).toContain("not_distinct");
    expect(copy.bundle.insight.public_visible).toBe(false);
    // With it on (the default), a draft that stays a near-copy through every rewrite ships no paragraph (#634).
    const kept = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state", existingParagraphs: twin }));
    expect(kept).toMatchObject({ action: "fact_sheet_only", reason: expect.stringMatching(/after 3 attempts \(last: not distinct from other-college\)/) });
  });

  it("a very large one-step move is flagged and kept out of the paragraph", async () => {
    const rows = exampleRows().map((r) => (r.metric_key === "avg_need_grant" && r.year_start === 2025 ? { ...r, value_numeric: 90000 } : r));
    const big = exampleSheetAndSignals({ rows });
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply(jevAnswers("pass", 0.99)) });
    const r = await processSchool(big.sheet, PUBLISHED_BEFORE, opts(client(f.impl), { mode: "steady-state", fallbackToClauseComposer: true }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight.flag_reasons).toContain("large_change_review");
    expect(r.bundle.insight.tagged_text).not.toContain("{need_grant}");
    expect(r.bundle.insight.public_visible).toBe(false);
  });

  it("--no-llm: Writer A with code checks only, judge skipped", async () => {
    const r = await processSchool(sheet, NEW, opts(null));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight).toMatchObject({ writer_kind: "clause_composer", judge_kind: "code_only", judge_verdict: "skipped", review_status: "pending", public_visible: false });
    expect(r.bundle.insight.flag_reasons).toEqual(expect.arrayContaining(["judge_skipped", "first_paragraph"]));
  });

  it("budget exhaustion propagates (the run stops between schools, nothing half-written)", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    await expect(processSchool(sheet, NEW, opts(client(f.impl, budget(1))))).rejects.toBeInstanceOf(BudgetExceededError);
  });

  it("never stores an empty paragraph: no writer output means fact sheet only (pr628-r1)", async () => {
    // A narratable fact Writer A has no sentence for (a renamed id) and no LLM: the composer returns "".
    const odd: FactSheet = { ...sheet, facts: sheet.facts.filter((f) => f.id === "applicants").map((f) => ({ ...f, id: "mystery_metric" })) };
    expect(clauseComposer(odd, [{ fact_id: "mystery_metric", kind: "change", score: 1, why: "" }])).toBe("");
    const r = await processSchool(odd, NEW, opts(null));
    expect(r).toMatchObject({ action: "fact_sheet_only", reason: "no writer produced a paragraph" });
    expect(r.action !== "skip_unchanged" && r.bundle.insight).toBeNull();
  });

  it("a sheet with no trend fact writes the fact sheet only", async () => {
    const levels = exampleSheetAndSignals({ rows: exampleRows().filter((r) => r.source === "scorecard") });
    const r = await processSchool(levels.sheet, NEW, opts(null));
    expect(r.action).toBe("fact_sheet_only");
  });
});

describe("processSchool: #634 retry loop", () => {
  it("default live run: three failed attempts ship no paragraph (no Writer A boilerplate), with every attempt kept", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl)));
    if (r.action !== "fact_sheet_only") throw new Error(r.action);
    expect(r.bundle.insight).toBeNull();
    expect(r.bundle.fact_sheet.school_id).toBe("example-college");
    expect(r.reason).toMatch(/^writer failed checks, judge or distinctness after 3 attempts \(last: checks: direction_matches_fact\)$/);
    expect(r.attempts).toHaveLength(3);
    expect(r.attempts!.every((a) => a.writer_kind === "llm")).toBe(true);
    // Three writer calls; the failing drafts never reach the judge.
    expect(f.calls.map((c) => c.url)).toEqual([CHAT_COMPLETIONS_URL, CHAT_COMPLETIONS_URL, CHAT_COMPLETIONS_URL]);
    // Each rewrite answers the draft before it.
    const writes = f.calls.map((c) => c.body.messages);
    expect(writes[0]).toHaveLength(2);
    expect(writes[2].at(-2)).toEqual({ role: "assistant", content: BAD });
  });

  it("the attempt cap follows maxRetries (0: one attempt), and a judge fail on every try also ships nothing", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const one = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { maxRetries: 0 }));
    expect(one).toMatchObject({ action: "fact_sheet_only", attempts: [expect.anything()] });
    const g = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply({ ...jevAnswers(), added_value: { choice: "fail", confidence: 0.9 } }) });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(g.impl), { judge: { ...JEV, checkAddedValue: true } }));
    expect(r).toMatchObject({ action: "fact_sheet_only", reason: expect.stringContaining("(last: judge: added_value)") });
    expect(g.calls.filter((c) => c.url === DECISIONS_URL)).toHaveLength(3);
    // The rewrite is told what the judge said.
    expect(g.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL)[1].body.messages.at(-1).content).toMatch(/judge: added_value: Mechanically restates/);
  });

  it("a draft that is not distinct is rewritten with the colliding phrases, and the distinct rewrite ships", async () => {
    let n = 0;
    const f = fakeFetch({ writer: () => chatReply(++n === 1 ? GOOD : ALT), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { existingParagraphs: TWIN }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.attempts).toHaveLength(2);
    expect(r.attempts[0].distinctness).toMatchObject({ distinct: false, nearest_school_id: "other-college" });
    expect(r.attempts[0].distinctness!.shared_skeletons.length).toBeGreaterThan(0);
    const retry = f.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL)[1].body.messages.at(-1).content as string;
    expect(retry).toMatch(/too similar to another school's paragraph: word overlap 1 is above 0\.4; avoid these phrases/);
    expect(retry).toContain(`"${r.attempts[0].distinctness!.shared_trigrams[0]}"`);
    expect(retry).toMatch(/repeat another paragraph's sentence pattern/);
    expect(retry).toMatch(/built differently from those phrases/);
    expect(r.bundle.insight).toMatchObject({ writer_kind: "llm", tagged_text: ALT, flag_reasons: [] });
    expect(r.distinctness).toMatchObject({ distinct: true });
    expect((r.bundle.insight.judge_details as any).attempts.map((a: any) => a.distinct)).toEqual([false, true]);
  });

  it("a flagged (low-confidence) judge verdict is not retried: it is kept and flagged for review", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.5)) });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl)));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.attempts).toHaveLength(1);
    expect(r.bundle.insight.flag_reasons).toContain("judge_low_confidence");
  });

  it("systemPrompt and wordBounds reach the writer and the checks (compare_arms.ts Arm A)", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    await processSchool(sheet, PUBLISHED_BEFORE, opts(client(f.impl), { systemPrompt: LEGACY_SYSTEM_PROMPT }));
    expect(f.calls[0].body.messages[0]).toEqual({ role: "system", content: LEGACY_SYSTEM_PROMPT });
    const g = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const r = await processSchool(sheet, PUBLISHED_BEFORE, opts(client(g.impl), { wordBounds: { min: 200, max: 300 }, maxRetries: 0 }));
    expect(r).toMatchObject({ action: "fact_sheet_only", reason: expect.stringContaining("(last: checks: length)") });
  });

  it("--no-llm still writes Writer A (offline preview), never a fact-sheet-only result for a narratable sheet", async () => {
    const r = await processSchool(sheet, NEW, opts(null, { existingParagraphs: TWIN }));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight.writer_kind).toBe("clause_composer");
    // Writer A is never retried; a near-copy is only flagged.
    expect(r.bundle.insight.flag_reasons).toContain("not_distinct");
    expect(r.attempts).toHaveLength(1);
  });

  it("retryPrompt lists check violations, judge notes and distinctness notes together", () => {
    const text = retryPrompt([{ rule: "length", sentence: "", detail: "130 words" }], ["product_voice: hype"], ["word overlap 0.5 is above 0.4; avoid these phrases: \"a b c\""]);
    expect(text).toContain("- length: 130 words");
    expect(text).toContain("- judge: product_voice: hype");
    expect(text).toContain("- too similar to another school's paragraph: word overlap 0.5");
    expect(retryPrompt([], ["x"])).not.toMatch(/built differently/);
  });
});

describe("#634 style prompt", () => {
  const rule = (prompt: string, n: number) => prompt.split("\n").find((line) => line.startsWith(`${n}. `)) ?? "";
  it("retains the comparison arm’s legacy style and length", () => {
    expect(LEGACY_SYSTEM_PROMPT).toMatch(/^You write one short paragraph/);
    expect(LEGACY_SYSTEM_PROMPT).toContain("Write 60 to 120 words");
    expect(LEGACY_SYSTEM_PROMPT).toContain("Cover the share of applicants admitted when the fact sheet has a change for it");
    expect(rule(LEGACY_SYSTEM_PROMPT, 5)).toBe('5. Any dollar trend says "nominal dollars".');
    expect(LEGACY_SYSTEM_PROMPT).not.toBe(SYSTEM_PROMPT);
  });
  it("asks for 45 to 110 words led by the top signal, searched words, connected moves, short names", () => {
    expect(SYSTEM_PROMPT).toContain("Write 45 to 110 words");
    expect(SYSTEM_PROMPT).toContain("Lead with the strongest substantive shift a family would notice: applications, acceptance rate, sticker price, need-based grant or the share of admitted students who enrolled");
    expect(SYSTEM_PROMPT).toContain("do not force the acceptance rate first");
    expect(SYSTEM_PROMPT).toMatch(/Do not open on a one- or two-point move in a minor figure \(retention going from 98% to 97%/);
    expect(SYSTEM_PROMPT).toMatch(/join them in the first sentence/);
    expect(SYSTEM_PROMPT).toMatch(/"acceptance rate", "applications"/);
    expect(SYSTEM_PROMPT).toMatch(/connect them in one sentence/);
    expect(SYSTEM_PROMPT).toMatch(/without saying one caused the other/);
    expect(rule(SYSTEM_PROMPT, 17)).toMatch(/natural short name or "the university" \/ "the college"/);
    expect(rule(SYSTEM_PROMPT, 18)).toMatch(/same years as the lead signal/);
    expect(rule(SYSTEM_PROMPT, 19)).toMatch(/"rose steadily" or "fell steadily"/);
  });
  it("blind-read polish: no bolted-on Scorecard sentence; a combined-campus disclosure comes before any CDS figure", () => {
    expect(rule(SYSTEM_PROMPT, 20)).toMatch(/^20\. Do not end an admissions or cost paragraph with a detached College Scorecard sentence/);
    expect(rule(SYSTEM_PROMPT, 20)).toMatch(/top two ranked signals/);
    expect(rule(SYSTEM_PROMPT, 14)).toMatch(/put it before any Common Data Set figure \(as the opening sentence or ahead of the first CDS rate\)/);
    expect(rule(SYSTEM_PROMPT, 14)).toMatch(/That sentence is the only one without a number\.$/);
    // Arm A keeps its original disclosure rules.
    expect(rule(LEGACY_SYSTEM_PROMPT, 20)).toBe("");
    expect(LEGACY_SYSTEM_PROMPT).not.toContain("before any Common Data Set figure");
  });
  it("moves nominal dollars to the source line, relaxes the grant wording, bans stock attribution", () => {
    expect(rule(SYSTEM_PROMPT, 5)).toMatch(/^5\. Do not write "nominal dollars" or "in nominal dollars" in the paragraph/);
    expect(rule(SYSTEM_PROMPT, 5)).toMatch(/Never call a dollar figure inflation-adjusted, real or constant/);
    expect(rule(SYSTEM_PROMPT, 6)).toMatch(/never write "per the Common Data Set for \.\.\."/);
    expect(rule(SYSTEM_PROMPT, 8)).toMatch(/"need-based aid recipients"/);
    expect(rule(SYSTEM_PROMPT, 8)).toMatch(/never shares a sentence with sticker price/);
  });
  it("keeps exact figures (rule 7 still bans approximate fractions) and the other hard rules", () => {
    expect(rule(SYSTEM_PROMPT, 7)).toMatch(/No approximate fractions or ratios \("about a third", "one in seven"/);
    expect(rule(SYSTEM_PROMPT, 1)).toBe(rule(LEGACY_SYSTEM_PROMPT, 1));
    expect(rule(SYSTEM_PROMPT, 2)).toBe(rule(LEGACY_SYSTEM_PROMPT, 2));
    for (const n of [9, 10, 11, 12, 13, 15, 16]) expect(rule(SYSTEM_PROMPT, n), String(n)).toBe(rule(LEGACY_SYSTEM_PROMPT, n));
    expect(SYSTEM_PROMPT).not.toMatch(/\bhuman\b/i);
  });
});

// ---------------------------------------------------------------- worker

const DRAFT_AT = "2026-12-13T01:02:03.456789+00:00";

function fakeRest(extra: { existingHash?: string; draftHash?: string } = {}) {
  const rpcs: { fn: string; body: any }[] = [];
  const gets: string[] = [];
  const rest: Rest = {
    async get<T>(path: string) {
      gets.push(path);
      const table = path.split("?")[0];
      const page = (rows: unknown[]) => ((/offset=0/.test(path) ? rows : []) as T);
      if (table === "school_trend_years") return page(exampleRows().filter((r) => r.gate_status === "passed"));
      if (table === "institution_directory") return page([{ school_id: "example-college", school_name: "Example College", ipeds_id: "999001", control: 2 }]);
      if (table === "scorecard_summary") return page([{ ipeds_id: "999001", carnegie_basic: 21 }]);
      if (table === "ipeds_facts") return page([{ ipeds_id: "999001", data_year: 2024, value_label: "No" }]);
      if (table === "school_fact_sheets") return page(extra.existingHash ? [{ school_id: "example-college", input_hash: extra.existingHash }] : []);
      if (table === "school_insight_drafts") {
        if (path.includes("paragraph_text")) return page([]);
        return page(extra.draftHash ? [{ school_id: "example-college", input_hash: extra.draftHash, updated_at: DRAFT_AT }] : []);
      }
      if (table === "school_insights") {
        if (path.includes("paragraph_text")) return page([]);
        return page(extra.existingHash ? [{ school_id: "example-college", ...PUBLISHED_BEFORE.insight }] : []);
      }
      throw new Error(`unexpected read ${path}`);
    },
    async rpc<T>(fn: string, body: unknown) {
      rpcs.push({ fn, body });
      return "hidden" as T;
    },
  };
  return { rest, rpcs, gets };
}

const baseOptions = (over: Partial<RunOptions> = {}): RunOptions => ({ ...parseOptions([], {}), ...over });

/**
 * A small PostgREST: eq and in filters, order, limit/offset. A paged read
 * (limit=) without order= throws, as unordered pages can skip or repeat rows.
 */
function tableRest(tables: Record<string, Record<string, unknown>[]>, rpcImpl: (fn: string, body: any) => unknown = () => "hidden") {
  const gets: string[] = [];
  const rpcs: { fn: string; body: any }[] = [];
  const rest: Rest = {
    async get<T>(path: string) {
      gets.push(path);
      const [table, query = ""] = path.split("?");
      if (!(table in tables)) throw new Error(`unexpected read ${path}`);
      const params = query.split("&").filter(Boolean).map((kv) => { const i = kv.indexOf("="); return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1))]; });
      const get = (k: string) => params.find(([key]) => key === k)?.[1];
      if (get("limit") != null && get("order") == null) throw new Error(`unordered paged read ${path}`);
      let rows = [...tables[table]];
      for (const [k, v] of params) {
        if (["select", "order", "limit", "offset"].includes(k)) continue;
        if (v.startsWith("eq.")) rows = rows.filter((row) => String(row[k]) === v.slice(3));
        else if (v.startsWith("in.(")) {
          const set = new Set(v.slice(4, -1).split(",").map((x) => x.replace(/^"|"$/g, "")));
          rows = rows.filter((row) => set.has(String(row[k])));
        }
      }
      const order = (get("order") ?? "").split(",").filter(Boolean);
      rows.sort((a, b) => { for (const c of order) { const x = a[c] as any, y = b[c] as any; if (x < y) return -1; if (x > y) return 1; } return 0; });
      const offset = Number(get("offset") ?? 0), limit = Number(get("limit") ?? rows.length);
      return rows.slice(offset, offset + limit) as T;
    },
    async rpc<T>(fn: string, body: unknown) {
      rpcs.push({ fn, body });
      return rpcImpl(fn, body) as T;
    },
  };
  return { rest, gets, rpcs };
}

const OLD = "0".repeat(64);
function worldTables(opts: { oldParagraphs?: number; publishedBefore?: string[]; twinOf?: number } = {}) {
  const beta = exampleRows().map((row) => ({ ...row, school_id: "beta-college", ipeds_id: "999002" }));
  const scorecardOnly = exampleRows().filter((row) => row.source === "scorecard").map((row) => ({ ...row, school_id: "levels-college", ipeds_id: "999003" }));
  const n = opts.oldParagraphs ?? 0;
  const old = Array.from({ length: n }, (_, i) => `old-${String(i).padStart(4, "0")}`);
  return {
    school_trend_years: [...exampleRows(), ...beta, ...scorecardOnly] as unknown as Record<string, unknown>[],
    institution_directory: [
      { school_id: "example-college", school_name: "Example College", ipeds_id: "999001", control: 2 },
      { school_id: "beta-college", school_name: "Beta College", ipeds_id: "999002", control: 2 },
      { school_id: "levels-college", school_name: "Levels College", ipeds_id: "999003", control: 2 },
      ...old.map((id, i) => ({ school_id: id, school_name: `Old School ${i}`, ipeds_id: `8${String(i).padStart(5, "0")}`, control: 2 })),
    ],
    scorecard_summary: [{ ipeds_id: "999001", carnegie_basic: 21 }],
    ipeds_facts: [{ ipeds_id: "999001", data_year: 2024, field_key: "open_admissions_policy", value_label: "No" }],
    school_insight_drafts: [] as Record<string, unknown>[],
    school_fact_sheets: (opts.publishedBefore ?? []).map((id) => ({ school_id: id, input_hash: OLD })),
    school_insights: [
      ...(opts.publishedBefore ?? []).map((id) => ({ school_id: id, input_hash: OLD, review_status: "approved", public_visible: true, published_at: "2026-11-01T00:00:00Z", paragraph_text: "Old." })),
      ...old.map((id, i) => ({
        school_id: id,
        review_status: "pending",
        public_visible: false,
        // One stored paragraph is Writer A's draft under that school's own name.
        paragraph_text: i === opts.twinOf ? stripTags(GOOD).replace(/Example College/g, `Old School ${i}`) : `Old School ${i} filed ${i} reports.`,
      })),
    ],
  };
}

describe("runInsights", () => {
  it("defaults: dry run, launch-hidden, capped, Jev judge", () => {
    expect(parseOptions([], {})).toMatchObject({
      apply: false, mode: "launch-hidden", maxCalls: 40, maxUsd: 2, fallbackUsdPerCall: 0.05,
      writerModel: "anthropic/claude-sonnet-4.5", judgeModel: "~typesafe/jev-latest", judgeMode: "auto", minJudgeConfidence: 0.75,
    });
    expect(parseOptions(["--writer-model", "openai/gpt-5"], { INSIGHT_WRITER_MODEL: "x/y", INSIGHT_JUDGE_MODEL: "google/gemini-2.5-flash" }))
      .toMatchObject({ writerModel: "openai/gpt-5", judgeModel: "google/gemini-2.5-flash" });
    expect(() => parseOptions(["--mode", "live"], {})).toThrow(/--mode/);
    // #634: up to two rewrites, and no Writer A on a live run unless asked.
    expect(parseOptions([], {})).toMatchObject({ maxRetries: 2, writerAFallback: false });
    expect(parseOptions(["--max-retries", "1", "--writer-a-fallback"], {})).toMatchObject({ maxRetries: 1, writerAFallback: true });
    // After the blind read: added_value is opt-in.
    expect(parseOptions([], {})).toMatchObject({ checkAddedValue: false });
    expect(parseOptions(["--check-added-value"], {})).toMatchObject({ checkAddedValue: true });
  });

  it("--check-added-value asks Jev the fifth question; the default asks four", async () => {
    for (const [flag, n] of [[false, 4], [true, 5]] as const) {
      const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
      await runInsights(baseOptions({ delayMs: 0, checkAddedValue: flag }), { rest: fakeRest().rest, client: client(f.impl), budget: null });
      expect(Object.keys(f.calls.find((c) => c.url === DECISIONS_URL)!.body.questions)).toHaveLength(n);
    }
  });

  it("#634: a school whose writer never passed counts as no paragraph, and its attempts still count", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const report = await runInsights(baseOptions({ delayMs: 0 }), { rest: fakeRest().rest, client: client(f.impl), budget: null });
    expect(report.summary).toMatchObject({ fact_sheet_only: 1, written_drafts: 0, no_paragraph_after_retries: 1, writer_fallbacks: 0, llm_attempts: 3, llm_first_tries: 1, llm_first_try_pass: 0, llm_first_try_pass_rate: 0 });
    expect(report.results[0]).toMatchObject({ action: "fact_sheet_only", attempts: 3, reason: expect.stringMatching(/after 3 attempts/) });
    // --writer-a-fallback restores Writer A.
    const g = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const withA = await runInsights(baseOptions({ delayMs: 0, writerAFallback: true }), { rest: fakeRest().rest, client: client(g.impl), budget: null });
    expect(withA.summary).toMatchObject({ written_drafts: 1, writer_fallbacks: 1, no_paragraph_after_retries: 0 });
  });

  it("--apply in launch-hidden writes the bundle hidden through the RPC", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.99)) });
    const { rest, rpcs } = fakeRest();
    const b = budget();
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0 }), { rest, client: client(f.impl, b), budget: b });
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0].fn).toBe("replace_school_insight_bundle");
    expect(rpcs[0].body.p_school_id).toBe("example-college");
    expect(rpcs[0].body.p_fact_sheet.input_hash).toBe(rpcs[0].body.p_insight.input_hash);
    expect(rpcs[0].body.p_fact_sheet.fact_sheet_json.source_document_ids.length).toBeGreaterThan(0);
    expect(rpcs[0].body.p_insight).toMatchObject({ public_visible: false, review_status: "pending" });
    expect(report.summary).toMatchObject({ written_drafts: 1, published: 0, budget: { calls: 2 } });
  });

  it("a second run on unchanged rows makes zero model calls and writes nothing", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const first = fakeRest();
    await runInsights(baseOptions({ apply: true, delayMs: 0 }), { rest: first.rest, client: client(f.impl), budget: null });
    const hash = first.rpcs[0].body.p_fact_sheet.input_hash;
    const before = f.calls.length;
    const second = fakeRest({ existingHash: hash });
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0 }), { rest: second.rest, client: client(f.impl), budget: null });
    expect(f.calls.length).toBe(before);
    expect(second.rpcs).toHaveLength(0);
    expect(report.summary.skipped_unchanged).toBe(1);
  });

  it("counts judge errors, verdicts and the first-try pass rate, so a broken judge cannot look like success", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => json({ error: "unknown model" }, 400) });
    const { rest } = fakeRest();
    const report = await runInsights(baseOptions({ delayMs: 0 }), { rest, client: client(f.impl), budget: null });
    expect(report.summary).toMatchObject({ judge_errors: 1, writer_errors: 0, judge_verdicts: { flagged: 1 }, llm_first_try_pass: 0, llm_first_tries: 1, llm_first_try_pass_rate: 0 });
    expect((report.results[0] as any).bundle.insight.flag_reasons).toContain("judge_low_confidence");
  });

  it("pr635-r1: a first draft rewritten for being a near-copy is not a first-try pass", async () => {
    let n = 0;
    const f = fakeFetch({ writer: () => chatReply(++n === 1 ? GOOD : ALT), jev: () => jevReply() });
    const { rest } = tableRest(worldTables({ oldParagraphs: 1, twinOf: 0 }));
    const report = await runInsights(baseOptions({ delayMs: 0, noPeers: true, schools: ["example-college"] }), { rest, client: client(f.impl), budget: null });
    expect(report.summary).toMatchObject({ written_drafts: 1, llm_attempts: 2, llm_first_tries: 1, llm_first_try_pass: 0 });
    expect(firstTryPassed(undefined)).toBe(false);
  });

  it("counts a first try as a pass only when the checks pass and the judge says pass (pr628-r1)", async () => {
    const pass = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.95)) });
    const a = await runInsights(baseOptions({ delayMs: 0 }), { rest: fakeRest().rest, client: client(pass.impl), budget: null });
    expect(a.summary).toMatchObject({ judge_verdicts: { pass: 1 }, llm_first_try_pass: 1, llm_first_tries: 1, llm_first_try_pass_rate: 1 });
    // Low confidence is flagged, not passed.
    const low = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.5)) });
    const b = await runInsights(baseOptions({ delayMs: 0 }), { rest: fakeRest().rest, client: client(low.impl), budget: null });
    expect(b.summary).toMatchObject({ judge_errors: 0, judge_verdicts: { flagged: 1 }, llm_first_try_pass: 0, llm_first_try_pass_rate: 0 });
  });

  it("--no-peers: every paged read is ordered, pages past 1,000 rows, and stored paragraphs keep their school names (pr628-r1)", async () => {
    const { rest, gets } = tableRest(worldTables({ oldParagraphs: 1500, twinOf: 1234 }));
    const report = await runInsights(baseOptions({ delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest, client: null, budget: null });
    expect(gets.filter((g) => g.includes("limit=")).every((g) => g.includes("order="))).toBe(true);
    expect(gets.some((g) => g.startsWith("school_insights?select=school_id,paragraph_text") && g.includes("offset=1000"))).toBe(true);
    // Names for stored paragraphs outside the targets are read from institution_directory.
    expect(gets.some((g) => g.startsWith("institution_directory?") && decodeURIComponent(g).includes('"old-1234"'))).toBe(true);
    const insight = (report.results[0] as any).bundle.insight;
    expect(insight.paragraph_text).toBe(stripTags(GOOD).replace(/\s+/g, " ").trim());
    // With "Old School 1234" masked the twin matches sentence for sentence (share 1); unmasked, its opener would not.
    expect(insight.judge_details.distinctness).toMatchObject({ compared: 1500, nearest_school_id: "old-1234", max_shared_skeleton_share: 1 });
    expect(insight.flag_reasons).toContain("not_distinct");
  });

  it("an id list is URL-encoded", async () => {
    const { rest, gets } = tableRest(worldTables());
    await runInsights(baseOptions({ delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest, client: null, budget: null });
    const read = gets.find((g) => g.startsWith("institution_directory?school_id="))!;
    expect(read).toContain("school_id=in.(%22example-college%22)");
  });

  it("revalidates a school whose public paragraph a new hidden draft or a fact-sheet-only write replaced (pr628-r1)", async () => {
    const { rest, rpcs } = tableRest(worldTables({ publishedBefore: ["example-college", "levels-college"] }));
    const calls: string[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => { calls.push(String(init.body)); return json({ revalidated: true }); }) as unknown as typeof fetch;
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0, noLlm: true, schools: ["example-college", "levels-college"] }), {
      rest, client: null, budget: null, fetchImpl, env: { QUADFILE_REVALIDATE_URL: "https://www.quadfile.org/api/revalidate", REVALIDATE_SECRET: "s" },
    });
    expect(rpcs.map((c) => [c.body.p_school_id, c.body.p_insight?.public_visible ?? null])).toEqual([["example-college", false], ["levels-college", null]]);
    expect(report.summary).toMatchObject({ published: 0, unpublished: 2, revalidation: { enabled: true, sent: 2, errors: 0 } });
    expect(calls).toEqual(['{"school_ids":["example-college","levels-college"]}']);
  });

  it("a school whose write failed is not also counted as not processed (pr628-r1)", async () => {
    const { rest } = tableRest(worldTables(), () => { throw new Error("HTTP 500 rpc"); });
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const b = budget(2); // the first school's writer and judge calls, then the cap
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0, schools: ["example-college", "beta-college"] }), { rest, client: client(f.impl, b), budget: b });
    expect(report.summary).toMatchObject({ failed_schools: 1, not_processed_due_to_budget: 1 });
    expect(report.summary.stopped_by_budget).toMatch(/call cap/);
  });

  it("stops between schools when the budget runs out and says how many were not processed", async () => {
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const { rest, rpcs } = fakeRest();
    const b = budget(1);
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0 }), { rest, client: client(f.impl, b), budget: b });
    expect(rpcs).toHaveLength(0);
    expect(report.summary.stopped_by_budget).toMatch(/call cap/);
    expect(report.summary.not_processed_due_to_budget).toBe(1);
  });

  it("dry run writes nothing and keeps the bundle in the report", async () => {
    const { rest, rpcs } = fakeRest();
    const report = await runInsights(baseOptions({ delayMs: 0, noLlm: true }), { rest, client: null, budget: null });
    expect(rpcs).toHaveLength(0);
    expect((report.results[0] as any).bundle.insight.public_visible).toBe(false);
  });

  it("revalidates published schools in steady-state with the bearer secret", async () => {
    const calls: { url: string; body: string; auth: string }[] = [];
    const impl = (async (url: string, init: RequestInit) => {
      calls.push({ url, body: String(init.body), auth: (init.headers as Record<string, string>).Authorization });
      return json({ revalidated: true });
    }) as unknown as typeof fetch;
    const r = await revalidateSchools(["b", "a"], { QUADFILE_REVALIDATE_URL: "https://www.quadfile.org/api/revalidate", REVALIDATE_SECRET: "s" }, impl);
    expect(r).toEqual({ enabled: true, sent: 2, errors: 0 });
    expect(calls).toEqual([{ url: "https://www.quadfile.org/api/revalidate", body: "{\"school_ids\":[\"a\",\"b\"]}", auth: "Bearer s" }]);
    expect(await revalidateSchools(["a"], {}, impl)).toEqual({ enabled: false, sent: 0, errors: 0 });
  });
});

// ---------------------------------------------------------------- daily refresh (ops-page-refresh.yml)

describe("runInsights: daily refresh inputs", () => {
  const file = (text: string) => {
    const path = join(mkdtempSync(join(tmpdir(), "insight-schools-")), "schools.txt");
    writeFileSync(path, text);
    return path;
  };

  it("--schools-file: a populated file is the list, an empty one is [] (never every school)", () => {
    expect(parseOptions(["--schools-file", file("beta-college\nexample-college\n")], {})).toMatchObject({
      schools: ["beta-college", "example-college"], canonicalizeSchools: true,
    });
    expect(parseOptions(["--schools-file", file("a, b\n\nc")], {}).schools).toEqual(["a", "b", "c"]);
    expect(parseOptions(["--schools-file", file("")], {}).schools).toEqual([]);
    expect(parseOptions(["--schools", "a,b"], {})).toMatchObject({ schools: ["a", "b"], canonicalizeSchools: false });
    expect(parseOptions([], {}).schools).toBeNull();
    expect(parseOptions(["--schools", ""], {}).schools).toEqual([]);
    expect(() => parseOptions(["--schools", "a", "--schools-file", file("b")], {})).toThrow(/exclusive/);
  });

  it("--min-cds-years: a whole number, 0 (off) by default", () => {
    expect(parseOptions([], {}).minCdsYears).toBe(0);
    expect(parseOptions(["--min-cds-years", "3"], {}).minCdsYears).toBe(3);
    expect(() => parseOptions(["--min-cds-years", "-1"], {})).toThrow(/--min-cds-years/);
    expect(() => parseOptions(["--min-cds-years", "2.5"], {})).toThrow(/--min-cds-years/);
  });

  it("schools: [] is zero targets: no reads, no model calls, no writes", async () => {
    const { rest, gets, rpcs } = tableRest(worldTables());
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const b = budget();
    const report = await runInsights(baseOptions({ apply: true, delayMs: 0, schools: [], canonicalizeSchools: true }), { rest, client: client(f.impl, b), budget: b });
    expect(gets).toEqual([]);
    expect(rpcs).toEqual([]);
    expect(f.calls).toEqual([]);
    expect(report.summary).toMatchObject({ targets: 0, processed: 0, written_drafts: 0, failed_schools: 0, stopped_by_budget: null, revalidation: null });
    expect(report.summary.budget).toMatchObject({ calls: 0 });
  });

  it("file slugs map to canonical ids; a file of retired aliases is zero targets", async () => {
    const tables = {
      ...worldTables(),
      institution_slug_crosswalk: [
        { school_id: "example-college", alias: "example-college", is_primary: true, ipeds_id: "999001" },
        { school_id: "example-college", alias: "example", is_primary: false, ipeds_id: "999001" },
      ],
    };
    const { rest } = tableRest(tables);
    const report = await runInsights(baseOptions({ delayMs: 0, noLlm: true, schools: ["example"], canonicalizeSchools: true }), { rest, client: null, budget: null });
    expect(report.results.map((r) => r.school_id)).toEqual(["example-college"]);

    // An alias with "&" maps to its school (the id is encoded in the crosswalk-backed read).
    const wm = tableRest({ ...tables, institution_slug_crosswalk: [...tables.institution_slug_crosswalk, { school_id: "william-and-mary", alias: "w&m", is_primary: false, ipeds_id: "231624" }] });
    const wmReport = await runInsights(baseOptions({ delayMs: 0, noLlm: true, schools: ["w&m"], canonicalizeSchools: true }), { rest: wm.rest, client: null, budget: null });
    expect(wmReport.options.schools).toEqual(["william-and-mary"]);

    // A retired alias (web/src/data/school-redirects.json) drops out: zero targets, no trend-row read.
    const retired = tableRest(tables);
    const retiredReport = await runInsights(baseOptions({ delayMs: 0, noLlm: true, schools: ["california-institute-of-technology"], canonicalizeSchools: true }), { rest: retired.rest, client: null, budget: null });
    expect(retiredReport.summary.targets).toBe(0);
    expect(retiredReport.notes).toContain("1 retired alias slug(s) dropped");
    expect(retired.gets.some((g) => g.startsWith("school_trend_years"))).toBe(false);
  });

  it("--min-cds-years 3 skips schools under three CDS years from 2022 on, and peers still count them", async () => {
    const world = worldTables();
    const cdsOnly = (id: string, ipeds: string, years: number[]) =>
      exampleRows().filter((r) => r.source !== "cds" || years.includes(r.year_start)).map((r) => ({ ...r, school_id: id, ipeds_id: ipeds }));
    // Two passing CDS years from 2022 (2021 is outside the window): skipped.
    const two = cdsOnly("two-year-college", "999004", [2021, 2022, 2023]);
    // Twenty two-year peers in example-college's bucket (private, Carnegie 21): skipped as targets, still peers.
    const peerIds = Array.from({ length: 20 }, (_, i) => `peer-${String(i).padStart(2, "0")}`);
    const peerRows = peerIds.flatMap((id, i) => [
      row("admit_rate", "cds", 2022, 0.3 + i * 0.005, { school_id: id, ipeds_id: `7000${String(i).padStart(2, "0")}` }),
      row("admit_rate", "cds", 2025, 0.28 + i * 0.003, { school_id: id, ipeds_id: `7000${String(i).padStart(2, "0")}` }),
    ]);
    const tables = {
      ...world,
      school_trend_years: [...world.school_trend_years, ...two, ...peerRows] as unknown as Record<string, unknown>[],
      institution_directory: [
        ...world.institution_directory,
        { school_id: "two-year-college", school_name: "Two Year College", ipeds_id: "999004", control: 2 },
        ...peerIds.map((id, i) => ({ school_id: id, school_name: `Peer ${i}`, ipeds_id: `7000${String(i).padStart(2, "0")}`, control: 2 })),
      ],
      scorecard_summary: [...world.scorecard_summary, ...peerIds.map((_, i) => ({ ipeds_id: `7000${String(i).padStart(2, "0")}`, carnegie_basic: 21 }))],
    };
    expect(cdsYearsFrom2022(exampleRows())).toBe(4);
    expect(cdsYearsFrom2022(two as never)).toBe(2);

    const run = (minCdsYears: number) =>
      runInsights(baseOptions({ delayMs: 0, noLlm: true, minCdsYears }), { rest: tableRest(tables).rest, client: null, budget: null });
    const report = await run(3);
    const processed = report.results.map((r) => r.school_id).sort();
    expect(processed).toEqual(["beta-college", "example-college"]);
    const reasons = Object.fromEntries(report.skipped.map((s) => [s.school_id, s.reason]));
    expect(reasons["two-year-college"]).toBe("fewer than 3 CDS years from 2022 on");
    expect(reasons["levels-college"]).toBe("fewer than 3 CDS years from 2022 on"); // Scorecard rows only: 0 CDS years
    expect(reasons["peer-00"]).toBe("fewer than 3 CDS years from 2022 on"); // 2 CDS years
    expect(report.summary).toMatchObject({ skipped_min_cds_years: 22, not_processed_due_to_budget: 0 });

    // The skipped schools still fill example-college's peer bucket: same sheet as with the filter off.
    const sheetOf = (r: Awaited<ReturnType<typeof run>>) => (r.results.find((x) => x.school_id === "example-college") as any).bundle.fact_sheet.fact_sheet_json;
    const withFilter = sheetOf(report);
    expect(withFilter.facts.some((f: { peer_bucket: string | null }) => f.peer_bucket)).toBe(true);
    expect(withFilter).toEqual(sheetOf(await run(0)));
  });
});

// ---------------------------------------------------------------- #634 compare_arms.ts (offline)

describe("compare_arms (#634 blind A/B/C harness, offline)", () => {
  const spikePath = resolve(__dirname, "spike/out/factsheets.json");
  const spike = JSON.parse(readFileSync(spikePath, "utf8")).schools as SpikeEntry[];

  it("adapts the spike's 20 sheets into production fact sheets: source line, CDS year, no documents", () => {
    const schools = spike.map(adaptSpikeEntry);
    expect(schools).toHaveLength(20);
    const harvard = schools.find((s) => s.sheet.school_id === "harvard")!;
    expect(harvard.sheet).toMatchObject({ name: "Harvard University", control: "private", source_document_ids: [], updated_with_cds_year: "2025–26" });
    expect(harvard.sheet.source_summary).toMatch(/^Based on CDS 2022–23 to 2025–26, IPEDS .*\(dollar figures in nominal dollars\)$/);
    expect(harvard.sheet).not.toHaveProperty("c1_years");
    expect(harvard.signals[0].fact_id).toBe(harvard.spike_signals[0].fact_id);
    // The spike stored "1.0" points; the adapter trims it as fact_sheet.ts now does.
    expect(spike.find((e) => e.sheet.school_id === "harvard")!.sheet.facts.find((f) => f.id === "admit_rate")!.change!.display).toBe("1.0");
    expect(harvard.sheet.facts.find((f) => f.id === "admit_rate")!.change).toMatchObject({ display: "1", from: { display: "3.2%" }, to: { display: "4.2%" } });
    for (const s of schools) {
      expect(s.sheet.facts.length, s.sheet.school_id).toBeGreaterThan(0);
      expect(s.signals.length, s.sheet.school_id).toBeGreaterThan(0);
    }
    expect(selectSchools(schools, ["duke", "harvard"], null).map((s) => s.sheet.school_id)).toEqual(["harvard", "duke"]);
    expect(selectSchools(schools, null, 3)).toHaveLength(3);
    expect(() => selectSchools(schools, ["nope"], null)).toThrow(/not in the fact sheets: nope/);
  });

  it("arm settings follow the #634 design", () => {
    expect(ARMS.a).toMatchObject({ name: "current", systemPrompt: LEGACY_SYSTEM_PROMPT, maxRetries: 1, checkAddedValue: false, retryOnDistinctness: false, fallbackToClauseComposer: true, wordBounds: { min: 60, max: 120 } });
    expect(ARMS.b).toMatchObject({ name: "style", systemPrompt: SYSTEM_PROMPT, maxRetries: 1, checkAddedValue: false, retryOnDistinctness: false, fallbackToClauseComposer: false });
    expect(ARMS.c).toMatchObject({ name: "style_loop", systemPrompt: SYSTEM_PROMPT, maxRetries: 2, checkAddedValue: true, retryOnDistinctness: true, fallbackToClauseComposer: false });
    expect(parseCompareArgs([], {})).toMatchObject({ arms: ["a", "b", "c"], maxCalls: 180, maxUsd: 2.5, seed: 634, outDir: "scratch/insights/compare-634", schools: null, limit: null, escalateJudge: null });
    expect(parseCompareArgs(["--arms", "c,a", "--seed", "7", "--limit", "5", "--escalate-judge", "google/gemini-2.5-pro"], {})).toMatchObject({ arms: ["c", "a"], seed: 7, limit: 5, escalateJudge: "google/gemini-2.5-pro" });
    expect(() => parseCompareArgs(["--arms", "a,d"], {})).toThrow(/--arms/);
  });

  it("the blind order is a seeded permutation per school: same seed, same order; another seed, another order", () => {
    const ids = spike.map((e) => e.sheet.school_id);
    const one = blindOrder(ids, ["a", "b", "c"], 634);
    expect(blindOrder(ids, ["a", "b", "c"], 634)).toEqual(one);
    for (const id of ids) expect([...one[id]].sort()).toEqual(["a", "b", "c"]);
    expect(Object.values(one).map((o) => o.join(""))).not.toEqual(Object.values(blindOrder(ids, ["a", "b", "c"], 635)).map((o) => o.join("")));
    // Over 20 schools no arm always sits in the same slot.
    for (const arm of ["a", "b", "c"]) expect(new Set(Object.values(one).map((o) => o.indexOf(arm as "a"))).size).toBeGreaterThan(1);
    const rand = seededRandom(1);
    const xs = [1, 2, 3, 4, 5];
    expect(shuffle(xs, rand).sort()).toEqual(xs);
    expect(xs).toEqual([1, 2, 3, 4, 5]);
  });

  /** Two schools from the fixture; the writer answers each with Writer A's draft under that school's name. */
  function twoSchools() {
    const a = exampleSheetAndSignals();
    const b = exampleSheetAndSignals({ schoolId: "beta-college", name: "Beta College" });
    return [a, b].map((x) => ({ archetype: `fixture ${x.sheet.name}`, sheet: x.sheet, signals: x.signals, spike_signals: x.signals }));
  }
  function namedFetch() {
    const calls: Call[] = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      calls.push({ url: String(url), body, headers: {} });
      if (String(url) === DECISIONS_URL) return jevReply();
      const name = /"school": "([^"]+)"/.exec(body.messages[1].content)![1];
      return chatReply(GOOD.replace(/Example College/g, name));
    }) as unknown as typeof fetch;
    return { calls, impl };
  }
  const compareOpts = (over: Partial<CompareOptions> = {}): CompareOptions => ({
    arms: ["a", "b", "c"], seed: 634, writerModel: "anthropic/claude-sonnet-4.5", judgeModel: "~typesafe/jev-latest", escalateJudge: null,
    minJudgeConfidence: 0.75, maxCalls: 180, maxUsd: 2.5, factsheets: "spike/out/factsheets.json", ...over,
  });

  it("runs every arm per school, keeps a corpus per arm, and the loop arm refuses a near-copy", async () => {
    const f = namedFetch();
    const b = budget(100, 5);
    const r = await runComparison(twoSchools(), compareOpts(), { client: client(f.impl, b), budget: b, now: () => new Date("2026-12-04T00:00:00Z") });
    expect(r.stopped_by_budget).toBeNull();
    // A and B ship both schools; C ships the first and refuses Beta's near-copy of it after three attempts.
    expect(r.metrics.a).toMatchObject({ schools_run: 2, shipped: 2, shipped_llm: 2, no_paragraph: 0, writer_a_fallbacks: 0, first_try_pass: 2, first_try_pass_rate: 1 });
    // pr635-r1: Beta's first Arm C draft passed checks and judge but was a near-copy, so it is not a first-try pass.
    expect(r.metrics.c).toMatchObject({ first_try_pass: 1, first_try_pass_rate: 0.5 });
    expect(r.metrics.b).toMatchObject({ schools_run: 2, shipped: 2, no_paragraph: 0 });
    expect(r.metrics.c).toMatchObject({ schools_run: 2, shipped: 1, no_paragraph: 1, no_paragraph_share: 0.5, failure_reasons: { "not distinct from example-college": 1 } });
    expect(r.metrics.a.corpus).toMatchObject({ paragraphs: 2, pairs: 1, max_trigram_jaccard: 1, mean_trigram_jaccard: 1, max_shared_skeleton_share: 1, not_distinct_paragraphs: 2 });
    expect(r.metrics.c.corpus).toMatchObject({ paragraphs: 1, pairs: 0, max_trigram_jaccard: null });
    // Calls: A and B make writer + judge per school (2 each); C makes 2 for the first school and 6 for the second.
    expect([r.metrics.a.calls, r.metrics.b.calls, r.metrics.c.calls]).toEqual([4, 4, 8]);
    expect(r.budget).toMatchObject({ calls: 16 });
    // Arm A sends the legacy prompt; C asks Jev five questions, A and B four.
    const judged = f.calls.filter((c) => c.url === DECISIONS_URL).map((c) => Object.keys(c.body.questions).length);
    expect(new Set(judged)).toEqual(new Set([4, 5]));
    expect(f.calls.some((c) => c.body.messages?.[0]?.content === LEGACY_SYSTEM_PROMPT)).toBe(true);
    expect(r.schools[1].drafts.c.attempts.map((a) => a.outcome)).toEqual(Array(3).fill("not distinct from example-college"));

    const blind = formatBlindRead(r);
    expect(blind).toContain("## 2. Beta College");
    expect(blind).toContain("**Option 3**");
    expect(blind).toContain("_(no paragraph shipped)_");
    expect(blind).toContain("Source line: Based on CDS 2022–23 to 2025–26");
    expect(blind).not.toMatch(/\bArm [ABC]\b|\bcurrent\b|style_loop|\bstyle\b|clause_composer|\bllm\b|judge|legacy/i);
    const key = formatAnswerKey(r);
    expect(key).toContain("| Arm C (style_loop) | 2 | 8 |");
    expect(key).toMatch(/scored at that prompt's own 60–120 words/);
    expect(key).toContain("- Arm C (style_loop): not distinct from example-college 1");
    // The key maps every option of every school to its arm, in the blind order.
    for (const s of r.schools) for (const [k, arm] of s.options.entries()) expect(key).toContain(`| Option ${k + 1} | Arm ${arm.toUpperCase()} (`);
  });

  it("pr635-r1: Arm A is not rejected by #634's stock_phrases rule; Arms B and C are", async () => {
    expect(ARMS.a.checkStockPhrases).toBe(false);
    const stock = GOOD.replace("Example College admitted", "Per the Common Data Set for fall 2025, Example College admitted");
    const [school] = twoSchools();
    const runArm = async (arm: "a" | "b") => {
      const f = fakeFetch({ writer: () => chatReply(stock), jev: () => jevReply() });
      const r = await processSchool(school.sheet, NEW, pipelineOptionsFor(ARMS[arm], compareOpts(), client(f.impl), []));
      return { r, writes: f.calls.filter((c) => c.url === CHAT_COMPLETIONS_URL).length };
    };
    const a = await runArm("a");
    if (a.r.action !== "write") throw new Error(a.r.action);
    expect(a.r.bundle.insight).toMatchObject({ writer_kind: "llm", tagged_text: stock });
    expect(a.writes).toBe(1);
    const b = await runArm("b");
    expect(b.r).toMatchObject({ action: "fact_sheet_only", reason: expect.stringContaining("checks: stock_phrases") });
    expect(b.writes).toBe(2);
    expect(formatAnswerKey(await runComparison([], compareOpts(), { client: null, budget: null }))).toMatch(/without #634's stock_phrases rule/);
  });

  it("pr635-r1: a Writer A draft stored as failed is not shipped, compared or shown", async () => {
    const [school] = twoSchools();
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply(jevAnswers("fail", 0.99)) });
    const r = await runComparison([school], compareOpts({ arms: ["a"] }), { client: client(f.impl), budget: null });
    const d = r.schools[0].drafts.a;
    expect(d).toMatchObject({ paragraph: null, writer_kind: "clause_composer", reason: "clause_composer draft stored as failed (judge fail)" });
    expect(d.failed_paragraph).toBe(stripTags(GOOD).replace(/\s+/g, " ").trim());
    expect(r.metrics.a).toMatchObject({ shipped: 0, no_paragraph: 1, writer_a_fallbacks: 0, failure_reasons: { "failed draft stored": 1 }, corpus: { paragraphs: 0 } });
    expect(formatBlindRead(r)).toContain("_(no paragraph shipped)_");
    expect(formatBlindRead(r)).not.toContain("Example College admitted 24%");
    expect(formatAnswerKey(r)).toContain("no paragraph (clause_composer draft failed)");
  });

  it("a budget stop still produces the files, with what it did not reach marked not run", async () => {
    const f = namedFetch();
    const b = budget(5, 5);
    const r = await runComparison(twoSchools(), compareOpts(), { client: client(f.impl, b), budget: b });
    expect(r.stopped_by_budget).toMatch(/call cap/);
    const statuses = r.schools.flatMap((s) => Object.values(s.drafts).map((d) => d.status));
    expect(statuses.filter((x) => x === "not_run").length).toBeGreaterThan(0);
    expect(statuses.filter((x) => x === "ran").length).toBeGreaterThan(0);
    expect(formatBlindRead(r)).toContain("_(not run: the budget ran out first)_");
    expect(formatAnswerKey(r)).toContain("**Stopped by budget:**");
    // Calls spent on the school the cap cut short still count, so the arms add up to the run's total.
    const perArm = Object.values(r.metrics).reduce((n, m) => n + m.calls, 0);
    expect(perArm).toBe(r.budget!.calls);
    expect(r.budget!.calls).toBe(5);
    expect(r.schools.flatMap((s) => Object.values(s.drafts)).some((d) => d.status === "not_run" && d.calls > 0)).toBe(true);
    // School 2 starts with arm B (the run order rotates), so the stop does not always starve the same arm.
    expect(Object.keys(r.schools[1].drafts)[0]).toBe("b");
  });
});

// ---------------------------------------------------------------- #715 staged publication
// The RPC's side (what stays public) is tools/insights/run_drafts_sql.py; this is what the worker sends and skips.

describe("#715 staged publication: the worker", () => {
  const STEADY = { mode: "steady-state" as const };
  const HASH = inputHash(sheet, signals);
  const LIVE = "1".repeat(64);
  const live = (over: Partial<NonNullable<ExistingState["insight"]>> = {}) => ({ ...PUBLISHED_BEFORE.insight!, input_hash: LIVE, ...over });
  const none = () => fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });

  it("a draft with this hash skips with no model call, though the live sheet's hash differs", async () => {
    const f = none();
    const r = await processSchool(sheet, { fact_sheet_hash: LIVE, insight: live(), draft_hash: HASH }, opts(client(f.impl), STEADY));
    expect(r).toEqual({ action: "skip_unchanged", school_id: "example-college", input_hash: HASH });
    expect(f.calls).toHaveLength(0);
  });

  it("run twice over changed facts: the first drafts beside the public paragraph, the second calls no model", async () => {
    // A tiny stand-in for the RPC: a result that is not public, for a public row, is kept as a draft.
    const tables = worldTables({ publishedBefore: ["example-college"] });
    const { rest, rpcs } = tableRest(tables, (_fn, body) => {
      tables.school_insight_drafts.push({ school_id: body.p_school_id, input_hash: body.p_fact_sheet.input_hash, status: "pending", paragraph_text: "d" });
      return "draft";
    });
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.5)) });
    const options = baseOptions({ apply: true, delayMs: 0, mode: "steady-state", noPeers: true, schools: ["example-college"] });
    let revalidated = 0;
    const deps = { rest, client: client(f.impl), budget: null, env: { QUADFILE_REVALIDATE_URL: "https://x.test/r", REVALIDATE_SECRET: "s" }, fetchImpl: (async () => { revalidated++; return json({}); }) as unknown as typeof fetch };
    const first = await runInsights(options, deps);
    expect(rpcs[0].body.p_insight).toMatchObject({ public_visible: false, review_status: "pending" });
    // The public paragraph did not change: nothing to revalidate, nothing "unpublished".
    expect(first.summary).toMatchObject({ kept_live: 1, published: 0, unpublished: 0 });
    expect(revalidated).toBe(0);
    const calls = f.calls.length;
    expect(calls).toBeGreaterThan(0);
    const second = await runInsights(options, deps);
    expect(f.calls).toHaveLength(calls);
    expect(rpcs).toHaveLength(1);
    expect(second.summary).toMatchObject({ skipped_unchanged: 1, kept_live: 0 });
  });

  it("data back to the live sheet's hash drops the stale draft, with no model call", async () => {
    const probe = fakeRest();
    await runInsights(baseOptions({ apply: true, delayMs: 0, noLlm: true }), { rest: probe.rest, client: null, budget: null });
    const own = probe.rpcs[0].body.p_fact_sheet.input_hash;
    const f = none();
    const world = fakeRest({ existingHash: own, draftHash: LIVE });
    await runInsights(baseOptions({ apply: true, delayMs: 0 }), { rest: world.rest, client: client(f.impl), budget: null });
    expect(world.rpcs).toEqual([{ fn: "drop_stale_school_insight_draft", body: { p_school_id: "example-college", p_current_hash: own, p_draft_hash: LIVE, p_draft_updated_at: DRAFT_AT } }]);
    expect(f.calls).toHaveLength(0);
  });

  it("a failed generation tells the RPC there is no paragraph, and why", async () => {
    const f = fakeFetch({ writer: () => chatReply(BAD), jev: () => jevReply() });
    const r = await processSchool(sheet, { fact_sheet_hash: LIVE, insight: live() }, opts(client(f.impl), STEADY));
    if (r.action !== "fact_sheet_only") throw new Error(r.action);
    expect(r.bundle.insight).toBeNull();
    expect(r.bundle.fact_sheet.no_paragraph_reason).toBe("writer_failed");
  });

  it("an operator hold survives a failed run, so the next pass cannot publish without review", async () => {
    const held = live({ review_status: "pending", public_visible: false, flag_reasons: ["source_file_changed"] });
    const bad = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("fail", 0.99)) });
    const first = await processSchool(sheet, { fact_sheet_hash: null, insight: held }, opts(client(bad.impl), { ...STEADY, fallbackToClauseComposer: true }));
    if (first.action !== "write") throw new Error(first.action);
    expect(first.bundle.insight.review_status).toBe("failed");
    expect(first.bundle.insight.flag_reasons).toContain("source_file_changed");

    // The next pass reads that failed row. published_at is kept set so only the hold can block publishing.
    const row = first.bundle.insight;
    const second = await processSchool(sheet, {
      fact_sheet_hash: null,
      insight: { ...held, input_hash: row.input_hash, review_status: row.review_status, flag_reasons: row.flag_reasons },
    }, opts(client(none().impl), STEADY));
    if (second.action !== "write") throw new Error(second.action);
    expect(second.bundle.insight.flag_reasons).toContain("source_file_changed");
    expect(second.bundle.insight.review_status).toBe("pending");
    expect(second.bundle.insight.public_visible).toBe(false);
  });

  it("a row approved after a hold is public and no longer held", async () => {
    const r = await processSchool(sheet, { fact_sheet_hash: LIVE, insight: live({ flag_reasons: ["source_file_changed"] }) }, opts(client(none().impl), STEADY));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.insight.public_visible).toBe(true);
  });
});

describe("#715 staged publication: the worker's other reads and labels", () => {
  const twin = stripTags(GOOD).replace(/Example College/g, "Old School 0");
  const one = () => baseOptions({ apply: true, delayMs: 0, noPeers: true, mode: "steady-state", schools: ["example-college"] });

  it("a waiting draft counts for distinctness", async () => {
    const tables = worldTables();
    tables.school_insight_drafts.push({ school_id: "old-0000", status: "pending", paragraph_text: twin });
    tables.institution_directory.push({ school_id: "old-0000", school_name: "Old School 0", ipeds_id: "800000", control: 2 });
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    const report = await runInsights(one(), { rest: tableRest(tables).rest, client: client(f.impl), budget: null });
    expect((report.results[0] as any).reason).toMatch(/not distinct from old-0000/);
  });

  it("the public paragraph that stays beside a draft is still compared with later schools", async () => {
    const tables = worldTables({ publishedBefore: ["example-college"] });
    (tables.school_insights[0] as Record<string, unknown>).paragraph_text = stripTags(GOOD);
    let n = 0;
    const beta = GOOD.replace(/Example College/g, "Beta College");
    const f = fakeFetch({ writer: () => chatReply(++n === 1 ? ALT : beta), jev: () => jevReply(jevAnswers("pass", 0.5)) });
    const report = await runInsights({ ...one(), schools: ["example-college", "beta-college"] }, { rest: tableRest(tables, () => "draft").rest, client: client(f.impl), budget: null });
    expect((report.results[1] as any).reason).toMatch(/not distinct from example-college/);
  });

  it("before the drafts table exists the run still works, and says a redraft still replaces the paragraph", async () => {
    const { school_insight_drafts: _, ...tables } = worldTables();
    const rest = tableRest(tables).rest;
    const get = rest.get.bind(rest);
    rest.get = async <T>(path: string) => {
      if (path.startsWith("school_insight_drafts")) throw new Error("HTTP 404 PGRST205");
      return get<T>(path);
    };
    const report = await runInsights(baseOptions({ delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest, client: null, budget: null });
    expect(report.summary.written_drafts).toBe(1);
    expect(report.notes.join(" ")).toMatch(/20261217120000 not applied/);
    // Any other error is not "no drafts": the run stops.
    rest.get = async <T>(path: string) => {
      if (path.startsWith("school_insight_drafts")) throw new Error("HTTP 500");
      return get<T>(path);
    };
    await expect(runInsights(baseOptions({ delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest, client: null, budget: null })).rejects.toThrow(/500/);
  });

  it("a sheet with no trend fact names that reason", async () => {
    const flat = { ...sheet, facts: sheet.facts.map((fact) => ({ ...fact, change: null })) };
    const r = await processSchool(flat, NEW, opts(null));
    if (r.action !== "fact_sheet_only") throw new Error(r.action);
    expect(r.bundle.fact_sheet.no_paragraph_reason).toBe("no_narratable_trend");
  });
});

describe("#715 staged publication: outages, races and the distinctness pool", () => {
  const two = () => baseOptions({ apply: true, delayMs: 0, noPeers: true, mode: "steady-state", schools: ["example-college", "beta-college"] });
  const env = { QUADFILE_REVALIDATE_URL: "https://x.test/r", REVALIDATE_SECRET: "s" };
  const beta = GOOD.replace(/Example College/g, "Beta College");
  const down = () => new Response("bad request", { status: 400 });

  it("a writer outage writes nothing, counts as a failed school, and the next run tries again", async () => {
    const tables = worldTables({ publishedBefore: ["example-college"] });
    const { rest, rpcs } = tableRest(tables);
    const f = fakeFetch({ writer: down, jev: () => jevReply() });
    const options = baseOptions({ apply: true, delayMs: 0, noPeers: true, mode: "steady-state", schools: ["example-college"] });
    for (const run of [1, 2]) {
      const calls = f.calls.length;
      const report = await runInsights(options, { rest, client: client(f.impl), budget: null });
      expect(f.calls.length, `run ${run}`).toBeGreaterThan(calls);
      expect(report.summary).toMatchObject({ failed_schools: 1, fact_sheet_only: 0, kept_live: 0, writer_errors: 3 });
      expect(report.failures[0].error).toMatch(/^writer outage: /);
    }
    expect(rpcs).toEqual([]);
  });

  it("errors mixed with a real check failure are a result, and are recorded", async () => {
    let n = 0;
    const f = fakeFetch({ writer: () => (++n === 1 ? chatReply(BAD) : down()), jev: () => jevReply() });
    const r = await processSchool(sheet, { fact_sheet_hash: null, insight: null }, opts(client(f.impl), { mode: "steady-state" }));
    if (r.action !== "fact_sheet_only") throw new Error(r.action);
    expect(r.outage).toBeUndefined();
  });

  it("kept_live counts a public paragraph only, and says how many drafts are large_change_review", async () => {
    const run = async (status: string, big: boolean) => {
      const tables = worldTables({ publishedBefore: ["example-college"] });
      if (big) {
        const rate = (tables.school_trend_years as unknown as SchoolTrendYearRow[]).filter((r) => r.school_id === "example-college" && r.metric_key === "admit_rate" && r.gate_status === "passed");
        const last = rate.reduce((a, b) => (Number(b.year_start) > Number(a.year_start) ? b : a));
        tables.school_trend_years = tables.school_trend_years.map((r) => (r === (last as unknown) ? { ...r, value_numeric: 0.9 } : r));
      }
      const { rest, rpcs } = tableRest(tables, () => status);
      const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply(jevAnswers("pass", 0.5)) });
      const report = await runInsights(baseOptions({ apply: true, delayMs: 0, noPeers: true, mode: "steady-state", noLlm: true, schools: ["example-college"] }), { rest, client: null, budget: null });
      return { report, flags: rpcs[0].body.p_insight.flag_reasons as string[] };
    };
    const plain = await run("draft", false);
    expect(plain.report.summary).toMatchObject({ kept_live: 1, kept_live_large_change: 0 });
    const big = await run("draft", true);
    expect(big.flags).toContain("large_change_review");
    expect(big.report.summary).toMatchObject({ kept_live: 1, kept_live_large_change: 1 });
    expect((await run("held_draft", true)).report.summary).toMatchObject({ kept_live: 0, kept_live_large_change: 0, unpublished: 0, published: 0 });
  });

  it("a public result the database turned into a draft, or dropped, is not counted or revalidated as published", async () => {
    for (const status of ["held_draft", "draft", "blocked"]) {
      const tables = worldTables({ publishedBefore: ["example-college"] });
      const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
      let revalidated = 0;
      const report = await runInsights(baseOptions({ apply: true, delayMs: 0, noPeers: true, mode: "steady-state", schools: ["example-college"] }), {
        rest: tableRest(tables, () => status).rest, client: client(f.impl), budget: null, env, fetchImpl: (async () => { revalidated++; return json({}); }) as unknown as typeof fetch,
      });
      expect((report.results[0] as any).public_visible, status).toBe(true);
      expect(report.summary, status).toMatchObject({ published: 0, unpublished: 0 });
      expect(revalidated, status).toBe(0);
    }
  });

  it("a replaced draft leaves the distinctness pool", async () => {
    const tables = worldTables({ publishedBefore: ["example-college"] });
    tables.school_insight_drafts.push({ school_id: "example-college", status: "pending", paragraph_text: stripTags(GOOD), input_hash: "9".repeat(64), updated_at: DRAFT_AT });
    let n = 0;
    const f = fakeFetch({ writer: () => chatReply(++n === 1 ? ALT : beta), jev: () => jevReply(jevAnswers("pass", 0.5)) });
    const report = await runInsights(two(), { rest: tableRest(tables, () => "draft").rest, client: client(f.impl), budget: null });
    expect((report.results[1] as any).action).toBe("write");
  });

  it("a stale draft that was dropped leaves the pool; one left in place stays in it", async () => {
    const probe = fakeRest();
    await runInsights(baseOptions({ apply: true, delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest: probe.rest, client: null, budget: null });
    const own = probe.rpcs[0].body.p_fact_sheet.input_hash;
    for (const [dropped, action] of [[1, "write"], [0, "fact_sheet_only"]] as const) {
      const tables = worldTables({ publishedBefore: ["example-college"] });
      tables.school_fact_sheets[0].input_hash = own;
      tables.school_insight_drafts.push({ school_id: "example-college", status: "pending", paragraph_text: stripTags(GOOD), input_hash: "9".repeat(64), updated_at: DRAFT_AT });
      const f = fakeFetch({ writer: () => chatReply(beta), jev: () => jevReply(jevAnswers("pass", 0.5)) });
      const report = await runInsights(two(), { rest: tableRest(tables, (fn) => (fn === "drop_stale_school_insight_draft" ? dropped : "hidden")).rest, client: client(f.impl), budget: null });
      expect((report.results[1] as any).action, `dropped ${dropped}`).toBe(action);
    }
  });

  it("the fact sheet the worker sends carries updated_with_cds_year, which an edit of an empty draft reads", async () => {
    const r = await processSchool(sheet, { fact_sheet_hash: null, insight: null }, opts(null));
    if (r.action !== "write") throw new Error(r.action);
    expect(r.bundle.fact_sheet.fact_sheet_json.updated_with_cds_year).toMatch(/^\d{4}/);
  });
});

describe("#715 staged publication: routine refreshes", () => {
  it("a source_refreshed flag over unchanged facts, run twice: no model call, no write, the live row untouched", async () => {
    const probe = fakeRest();
    await runInsights(baseOptions({ apply: true, delayMs: 0, noLlm: true, noPeers: true, schools: ["example-college"] }), { rest: probe.rest, client: null, budget: null });
    const own = probe.rpcs[0].body.p_fact_sheet.input_hash;
    const tables = worldTables({ publishedBefore: ["example-college"] });
    Object.assign(tables.school_insights[0], { flag_reasons: ["source_refreshed"], input_hash: own });
    tables.school_fact_sheets[0].input_hash = own;
    const before = structuredClone(tables.school_insights);
    const { rest, rpcs } = tableRest(tables);
    const f = fakeFetch({ writer: () => chatReply(GOOD), jev: () => jevReply() });
    for (const run of [1, 2]) {
      const report = await runInsights(baseOptions({ apply: true, delayMs: 0, mode: "steady-state", noPeers: true, schools: ["example-college"] }), { rest, client: client(f.impl), budget: null });
      expect(report.summary, `run ${run}`).toMatchObject({ skipped_unchanged: 1, kept_live: 0, published: 0, unpublished: 0 });
    }
    expect(f.calls).toHaveLength(0);
    expect(rpcs).toEqual([]);
    expect(tables.school_insights).toEqual(before);
  });
});
