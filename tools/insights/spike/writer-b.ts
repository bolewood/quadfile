#!/usr/bin/env node
// Writer B: LLM writer on the same fact sheets as Writer A. One call per
// school, one retry with the failed checks (PRD 041: "retry once, then no
// paragraph"). Hard caps: 40 calls and $0.75 estimated spend. Results are
// cached in out/writer-b.json by fact-sheet hash and backend, so a rerun on
// unchanged sheets makes no calls.
//
//   node --import ./register.mjs writer-b.ts                       # Anthropic API (claude-opus-5-5)
//   node --import ./register.mjs writer-b.ts --backend claude-cli  # local `claude -p`, claude-sonnet-5-5
//
// The claude-cli backend runs
//   env -u ANTHROPIC_API_KEY claude -p --model claude-sonnet-5-5 --no-session-persistence --tools "" \
//     --strict-mcp-config --disable-slash-commands --system-prompt <SYSTEM_PROMPT> --output-format json
// from an empty temporary folder, with the same system prompt, on the local Claude subscription. It has no
// multi-turn history, so the retry sends the first draft back inside the
// prompt. Tests never import this file: running it makes calls.

import Anthropic from "@anthropic-ai/sdk";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkDraft } from "./checks.ts";
import { retryPrompt, SYSTEM_PROMPT, userPrompt } from "./prompt.ts";
import { ENV_FILE } from "./supabase-read.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = join(HERE, "out");
const BACKEND = process.argv.includes("--backend") ? process.argv[process.argv.indexOf("--backend") + 1] : "api";
if (BACKEND !== "api" && BACKEND !== "claude-cli") throw new Error(`unknown backend ${BACKEND}`);
const MODEL = BACKEND === "claude-cli" ? "claude-sonnet-5-5" : "claude-opus-5-5";
const EFFORT = BACKEND === "claude-cli" ? "CLI default" : "low";
const PRICE = { input: 4 / 1e6, output: 20 / 1e6, cacheRead: 0.2 / 1e6, cacheWrite: 5 / 1e6 };
/** New calls per run; results kept from earlier runs do not count. */
const MAX_CALLS = 40;
/** Identifies the system prompt a draft was written under (prompt.ts changes between runs). */
const PROMPT_SHA = createHash("sha256").update(SYSTEM_PROMPT).digest("hex").slice(0, 12);
const MAX_USD = 0.75;

function apiKey(): string {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  const env = ENV_FILE;
  const line = existsSync(env) ? readFileSync(env, "utf8").split("\n").find((l) => l.startsWith("ANTHROPIC_API_KEY=")) : null;
  if (!line) throw new Error("ANTHROPIC_API_KEY not set");
  return line.slice("ANTHROPIC_API_KEY=".length).trim().replace(/^['"]|['"]$/g, "");
}

const client = BACKEND === "api" ? new Anthropic({ apiKey: apiKey() }) : null;
let calls = 0;
let spend = 0;

function cost(u: any): number {
  return (u.input_tokens ?? 0) * PRICE.input + (u.output_tokens ?? 0) * PRICE.output +
    (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite;
}

let scratchDir: string | null = null;
function emptyDir(): string {
  scratchDir ??= mkdtempSync(join(tmpdir(), "prd041-writer-b-"));
  return scratchDir;
}

/** One `claude -p` call; the conversation is flattened into one prompt on stdin. */
function callCli(messages: any[]) {
  const prompt = messages.length === 1
    ? messages[0].content
    : `${messages[0].content}\n\nYour previous draft was:\n${messages[1].content}\n\n${messages[2].content}`;
  const env = { ...process.env };
  delete env.ANTHROPIC_API_KEY;
  // --strict-mcp-config and --disable-slash-commands keep MCP servers and skills out of the
  // context, and an empty working folder keeps CLAUDE.md out: without them one call carried
  // ~$0.74 of cached context (measured), with them ~$0.01.
  const r = spawnSync("claude", ["-p", "--model", MODEL, "--no-session-persistence", "--tools", "", "--strict-mcp-config", "--disable-slash-commands", "--system-prompt", SYSTEM_PROMPT, "--output-format", "json"],
    { input: prompt, env, cwd: emptyDir(), encoding: "utf8", maxBuffer: 1 << 24, timeout: 300000 });
  // The CLI sometimes prints its full JSON result and then fails to exit before the
  // timeout kills it (seen once, exit 143): a complete result on stdout is still the answer.
  let j: any = null;
  try { j = JSON.parse(r.stdout); } catch { /* fall through */ }
  if (!j || (r.status !== 0 && typeof j.result !== "string")) throw new Error(`claude -p exited ${r.status}: ${(r.stderr || r.stdout || "").slice(0, 300)}`);
  if (j.is_error) throw new Error(`claude -p error: ${String(j.result).slice(0, 300)}`);
  const text = String(j.result ?? "").trim();
  return {
    res: { content: text },
    text,
    // The CLI reports what the same tokens would cost at API prices; the subscription is not billed per call.
    usd: Number(j.total_cost_usd ?? 0),
    usage: { input: j.usage?.input_tokens ?? 0, output: j.usage?.output_tokens ?? 0, cache_read: j.usage?.cache_read_input_tokens ?? 0, cache_write: j.usage?.cache_creation_input_tokens ?? 0 },
    stop: j.subtype ?? "success",
    model: Object.keys(j.modelUsage ?? {}).join(",") || MODEL,
  };
}

async function call(messages: any[]) {
  // The dollar cap binds the API backend (billed per token). The CLI runs on the
  // subscription; its total_cost_usd is an API-price equivalent, recorded but not capped.
  if (calls >= MAX_CALLS || (BACKEND === "api" && spend >= MAX_USD)) throw new Error(`budget cap reached: ${calls} calls, $${spend.toFixed(3)}`);
  calls += 1;
  if (BACKEND === "claude-cli") {
    const out = callCli(messages);
    spend += out.usd;
    return out;
  }
  const res: any = await client!.beta.messages.create({
    model: MODEL,
    max_tokens: 4000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "low" },
    system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
    messages,
  } as any);
  const usd = cost(res.usage);
  spend += usd;
  const text = res.stop_reason === "refusal" ? "" : res.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("").trim();
  return { res, text, usd, usage: { input: res.usage.input_tokens, output: res.usage.output_tokens, cache_read: res.usage.cache_read_input_tokens ?? 0 }, stop: res.stop_reason, model: res.model };
}

async function main() {
  const { schools } = JSON.parse(readFileSync(join(OUT, "factsheets.json"), "utf8"));
  const cachePath = join(OUT, "writer-b.json");
  const prior = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, "utf8")) : { results: {} };
  const results: Record<string, any> = {};
  const header = { backend: BACKEND, model: MODEL, effort: EFFORT };
  // --only a,b,c regenerates just those schools; every other school keeps its
  // stored result (the report re-scores stored drafts with the current checks).
  const only = process.argv.includes("--only") ? new Set(process.argv[process.argv.indexOf("--only") + 1].split(",")) : null;
  for (const s of schools) {
    const id = s.sheet.school_id;
    const keep = only ? !only.has(id) && prior.results[id] : prior.results[id]?.hash === s.hash && prior.results[id]?.backend === BACKEND;
    if (keep) { results[id] = prior.results[id]; continue; }
    const messages: any[] = [{ role: "user", content: userPrompt(s.sheet, s.signals) }];
    const attempts = [];
    const first = await call(messages);
    let check = checkDraft(first.text, s.sheet);
    attempts.push({ tagged: first.text, pass: check.pass, violations: check.violations, words: check.words, usd: first.usd, usage: first.usage, stop: first.stop, model: first.model });
    if (!check.pass) {
      messages.push({ role: "assistant", content: first.res.content });
      messages.push({ role: "user", content: retryPrompt(check.violations) });
      const second = await call(messages);
      check = checkDraft(second.text, s.sheet);
      attempts.push({ tagged: second.text, pass: check.pass, violations: check.violations, words: check.words, usd: second.usd, usage: second.usage, stop: second.stop, model: second.model });
    }
    const final = attempts[attempts.length - 1];
    results[id] = { hash: s.hash, ...header, prompt_sha: PROMPT_SHA, generated_at: new Date().toISOString().slice(0, 10), attempts, final: { pass: final.pass, text: final.pass ? check.text : null, tagged: final.tagged } };
    console.log(`${id}: first ${attempts[0].pass ? "pass" : "fail"}${attempts.length > 1 ? `, retry ${final.pass ? "pass" : "fail"}` : ""} ($${spend.toFixed(3)} so far)`);
    writeFileSync(cachePath, `${JSON.stringify({ ...header, results: { ...prior.results, ...results } }, null, 1)}\n`);
  }
  const all = Object.values(results);
  const usd = all.flatMap((r: any) => r.attempts).reduce((sum: number, a: any) => sum + a.usd, 0);
  writeFileSync(cachePath, `${JSON.stringify({ ...header, total_calls: all.flatMap((r: any) => r.attempts).length, total_usd: Number(usd.toFixed(4)), results }, null, 1)}\n`);
  console.log(`calls this run ${calls}, spend this run $${spend.toFixed(3)}; recorded total $${usd.toFixed(3)}`);
}

main().catch((error) => { console.error(error instanceof Anthropic.APIError ? `API error ${error.status}: ${error.message}` : error); process.exit(1); });
