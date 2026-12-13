#!/usr/bin/env node
// PRD 041 Rollout step 4: the insight worker.
//
// Reads gated public.school_trend_years rows (never recomputes a gate), builds
// each school's fact sheet and ranked signals, and runs the D1: B flow in
// pipeline.ts: OpenRouter writer → code checks → Jev / chat judge →
// distinctness → up to two rewrites → no paragraph (fact sheet only; #634), or
// Writer A with --writer-a-fallback and in --no-llm previews. Writes one fact sheet + paragraph per school through
// replace_school_insight_bundle(), which keeps a public paragraph in place and
// stores a result that is not public as a draft beside it (#715).
//
// Safe by default:
//   --dry-run is the default: nothing is written; a JSON report goes to
//     scratch/insights/. It still calls models unless --no-llm, within the caps.
//   --mode launch-hidden is the default: every row stays public_visible=false,
//     review_status pending/failed, until the 100-paragraph review passes.
//   --max-calls 40 and --max-usd 2 cap one run; the run stops between schools.
//
//   node --import ./tools/trends/register-ts.mjs tools/insights/run_insights.ts \
//     --schools harvard,earlham-college --no-llm
//
// --schools-file PATH reads the list from a file (one slug per line, or
// comma-separated); an empty file is zero schools: no reads, no model calls,
// no writes. --min-cds-years N skips targets with fewer than N passing CDS
// years from 2022 on (they still count as peers). The console prints counts
// only, never school ids: the daily refresh (ops-page-refresh.yml) runs in a
// public repository's logs. The JSON report keeps the ids.
//
// See tools/insights/README.md.

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { canonicalId, loadCrosswalk, makeRest, parseSchoolList, readSchoolsFile, redactError, sleep, type Rest } from "../trends/trend-builder.ts";
import { campusFiling, combinedFilingNote } from "../../web/src/lib/campus-filings.ts";
import { SCHOOL_TREND_YEARS_SELECT, type SchoolTrendYearRow } from "../../web/src/lib/trend-years.ts";
import { attachPeers, buildFactSheet, peerSchool, type FactSheetInput, type OpenAdmissionYear, type PeerSchool } from "./fact_sheet.ts";
import { DEFAULT_JUDGE_MODEL, DEFAULT_MIN_JUDGE_CONFIDENCE, type JudgeMode } from "./judge.ts";
import { Budget, BudgetExceededError, createOpenRouterClient, type OpenRouterClient } from "./openrouter.ts";
import { DEFAULT_MAX_RETRIES, firstTryPassed, processSchool, type ExistingState, type RunMode, type SchoolResult } from "./pipeline.ts";
import type { ExistingParagraph } from "./distinctness.ts";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));

export const DEFAULT_WRITER_MODEL = "anthropic/claude-sonnet-4.5";
export const DEFAULT_MAX_CALLS = 40;
export const DEFAULT_MAX_USD = 2;
/** Charged per call when OpenRouter returns no usage.cost (and assumed before each call). */
export const DEFAULT_FALLBACK_USD_PER_CALL = 0.05;
const PAGE = 1000;
const ID_CHUNK = 100;
/** --min-cds-years counts passing CDS years from this fall on: PRD 041's narratable window. */
export const MIN_CDS_YEAR_START = 2022;

export type RunOptions = {
  schools: string[] | null;
  /**
   * Map --schools-file slugs to the canonical school ids school_trend_years
   * is keyed by (alias slugs to their school; retired aliases dropped).
   */
  canonicalizeSchools?: boolean;
  /** Skip targets with fewer passing CDS years from 2022 on; 0 turns it off. */
  minCdsYears: number;
  limit: number | null;
  apply: boolean;
  mode: RunMode;
  noLlm: boolean;
  noPeers: boolean;
  force: boolean;
  writerModel: string;
  judgeModel: string;
  judgeMode: JudgeMode;
  escalateJudge: string | null;
  minJudgeConfidence: number;
  autoPublishConfidence: number;
  maxCalls: number;
  maxUsd: number;
  fallbackUsdPerCall: number;
  delayMs: number;
  out: string | null;
  /** Rewrites after the first LLM attempt (#634). */
  maxRetries: number;
  /** Write Writer A's draft when no LLM attempt passes, instead of no paragraph (#634). */
  writerAFallback: boolean;
  /** Ask the judge #634's added_value question (opt-in; off by default after the blind read). */
  checkAddedValue: boolean;
};

const num = (v: string | undefined, name: string, fallback: number, { min = 0, max = Infinity } = {}) => {
  if (v == null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${name} must be a number from ${min} to ${max}`);
  return n;
};

export function parseOptions(argv: string[], env: Record<string, string | undefined> = process.env): RunOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      schools: { type: "string" },
      "schools-file": { type: "string" },
      "min-cds-years": { type: "string" },
      limit: { type: "string" },
      apply: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      mode: { type: "string", default: "launch-hidden" },
      "no-llm": { type: "boolean", default: false },
      "no-peers": { type: "boolean", default: false },
      force: { type: "boolean", default: false },
      "writer-model": { type: "string" },
      "judge-model": { type: "string" },
      "judge-mode": { type: "string", default: "auto" },
      "escalate-judge": { type: "string" },
      "min-judge-confidence": { type: "string" },
      "auto-publish-confidence": { type: "string" },
      "max-calls": { type: "string" },
      "max-usd": { type: "string" },
      "fallback-usd-per-call": { type: "string" },
      "delay-ms": { type: "string", default: "500" },
      out: { type: "string" },
      "max-retries": { type: "string" },
      "writer-a-fallback": { type: "boolean", default: false },
      "check-added-value": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(
      "Usage: run_insights.ts [--schools a,b | --schools-file path] [--min-cds-years N] [--limit N] [--dry-run | --apply] [--mode launch-hidden|steady-state]\n" +
        "  [--writer-model slug] [--judge-model slug] [--judge-mode auto|decisions|chat|off] [--escalate-judge slug]\n" +
        "  [--min-judge-confidence 0.75] [--auto-publish-confidence 0.9] [--max-calls 40] [--max-usd 2]\n" +
        "  [--fallback-usd-per-call 0.05] [--no-llm] [--no-peers] [--force] [--delay-ms 500] [--out path]\n" +
        "  [--max-retries 2] [--writer-a-fallback] [--check-added-value]",
    );
    process.exit(0);
  }
  if (values.apply && values["dry-run"]) throw new Error("--apply and --dry-run are exclusive");
  if (values.schools != null && values["schools-file"] != null) throw new Error("--schools and --schools-file are exclusive");
  const minCdsYears = num(values["min-cds-years"], "--min-cds-years", 0);
  if (!Number.isInteger(minCdsYears)) throw new Error("--min-cds-years must be a whole number");
  if (values.mode !== "launch-hidden" && values.mode !== "steady-state") throw new Error("--mode must be launch-hidden or steady-state");
  const judgeMode = values["judge-mode"] as JudgeMode;
  if (!["auto", "decisions", "chat", "off"].includes(judgeMode)) throw new Error("--judge-mode must be auto, decisions, chat or off");
  const limit = values.limit == null ? null : num(values.limit, "--limit", 0, { min: 1 });
  const minJudgeConfidence = num(values["min-judge-confidence"] ?? env.INSIGHT_MIN_JUDGE_CONFIDENCE, "--min-judge-confidence", DEFAULT_MIN_JUDGE_CONFIDENCE, { max: 1 });
  return {
    // An empty --schools-file is [] (zero targets), never null (every school).
    schools:
      values["schools-file"] != null
        ? readSchoolsFile(values["schools-file"])
        : values.schools != null
          ? parseSchoolList(values.schools)
          : null,
    canonicalizeSchools: values["schools-file"] != null,
    minCdsYears,
    limit: limit == null ? null : Math.floor(limit),
    apply: Boolean(values.apply),
    mode: values.mode as RunMode,
    noLlm: Boolean(values["no-llm"]),
    noPeers: Boolean(values["no-peers"]),
    force: Boolean(values.force),
    writerModel: values["writer-model"] ?? env.INSIGHT_WRITER_MODEL ?? DEFAULT_WRITER_MODEL,
    judgeModel: values["judge-model"] ?? env.INSIGHT_JUDGE_MODEL ?? DEFAULT_JUDGE_MODEL,
    judgeMode,
    escalateJudge: values["escalate-judge"] ?? env.INSIGHT_ESCALATE_JUDGE_MODEL ?? null,
    minJudgeConfidence,
    autoPublishConfidence: num(values["auto-publish-confidence"], "--auto-publish-confidence", Math.max(0.9, minJudgeConfidence), { max: 1 }),
    maxCalls: Math.floor(num(values["max-calls"] ?? env.INSIGHT_MAX_CALLS, "--max-calls", DEFAULT_MAX_CALLS)),
    maxUsd: num(values["max-usd"] ?? env.INSIGHT_MAX_USD, "--max-usd", DEFAULT_MAX_USD),
    fallbackUsdPerCall: num(values["fallback-usd-per-call"], "--fallback-usd-per-call", DEFAULT_FALLBACK_USD_PER_CALL),
    delayMs: num(values["delay-ms"], "--delay-ms", 500),
    out: values.out ?? null,
    maxRetries: Math.floor(num(values["max-retries"], "--max-retries", DEFAULT_MAX_RETRIES, { max: 5 })),
    writerAFallback: Boolean(values["writer-a-fallback"]),
    checkAddedValue: Boolean(values["check-added-value"]),
  };
}

// ---------------------------------------------------------------- reads

const inList = (ids: readonly string[]) => encodeURIComponent(`in.(${ids.map((id) => `"${id.replace(/"/g, '\\"')}"`).join(",")})`);
const chunks = <T>(xs: readonly T[], n: number) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/** A table the migration has not created yet (dry runs before the owner applies it). */
export const isMissingTable = (error: unknown) => /HTTP 404|PGRST205|42P01|does not exist|schema cache/i.test(String((error as Error)?.message ?? error));

/** Every paged read must carry a total order, or limit/offset pages can skip or repeat rows. */
async function paged<T>(rest: Rest, path: string, delayMs: number): Promise<T[]> {
  if (!/[?&]order=/.test(path)) throw new Error(`paged read without order=: ${path}`);
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const sep = path.includes("?") ? "&" : "?";
    const page = await rest.get<T[]>(`${path}${sep}limit=${PAGE}&offset=${offset}`);
    out.push(...page);
    if (page.length < PAGE) return out;
    if (delayMs > 0) await sleep(delayMs);
  }
}

async function byIds<T>(rest: Rest, table: string, column: string, ids: readonly string[], query: string, delayMs: number): Promise<T[]> {
  const out: T[] = [];
  for (const chunk of chunks([...new Set(ids)], ID_CHUNK)) {
    out.push(...(await paged<T>(rest, `${table}?${column}=${inList(chunk)}&${query}`, delayMs)));
  }
  return out;
}

type DirectoryRow = { school_id: string; school_name: string; ipeds_id: string; control: number | null };

/** institution_directory.control: 1 public; 2 private nonprofit and 3 private for-profit both print "published sticker price". */
const controlOf = (c: number | null): "public" | "private" | null => (c === 1 ? "public" : c === 2 || c === 3 ? "private" : null);

export type Inputs = { inputs: Map<string, FactSheetInput>; skipped: { school_id: string; reason: string }[] };

/** Build FactSheetInputs for these schools from rows already read. */
export async function loadInputs(rest: Rest, rowsBySchool: Map<string, SchoolTrendYearRow[]>, schoolIds: readonly string[], delayMs: number): Promise<Inputs> {
  const skipped: Inputs["skipped"] = [];
  const dir = await byIds<DirectoryRow>(rest, "institution_directory", "school_id", schoolIds, "select=school_id,school_name,ipeds_id,control&order=school_id", delayMs);
  const dirById = new Map(dir.map((d) => [d.school_id, d]));
  const ipedsIds = [...new Set(schoolIds.map((id) => dirById.get(id)?.ipeds_id ?? rowsBySchool.get(id)?.find((r) => r.ipeds_id)?.ipeds_id).filter((x): x is string => Boolean(x)))];
  const carnegie = await byIds<{ ipeds_id: string; carnegie_basic: number | null }>(rest, "scorecard_summary", "ipeds_id", ipedsIds, "select=ipeds_id,carnegie_basic&order=ipeds_id", delayMs);
  const carnegieBy = new Map(carnegie.map((c) => [c.ipeds_id, c.carnegie_basic]));
  const open = await byIds<{ ipeds_id: string; data_year: number; value_label: string | null }>(rest, "ipeds_facts", "ipeds_id", ipedsIds, "field_key=eq.open_admissions_policy&select=ipeds_id,data_year,value_label&order=ipeds_id,data_year", delayMs);
  const openBy = new Map<string, OpenAdmissionYear[]>();
  for (const o of open) {
    if (o.value_label == null) continue;
    (openBy.get(o.ipeds_id) ?? openBy.set(o.ipeds_id, []).get(o.ipeds_id)!).push({ yearStart: o.data_year, open: o.value_label.toLowerCase().startsWith("yes") });
  }
  const inputs = new Map<string, FactSheetInput>();
  for (const id of schoolIds) {
    const d = dirById.get(id);
    const rows = rowsBySchool.get(id) ?? [];
    if (campusFiling(id)?.kind === "not_included") { skipped.push({ school_id: id, reason: "campus has no filing of its own (campus-filings.ts not_included)" }); continue; }
    if (!d) { skipped.push({ school_id: id, reason: "no institution_directory row" }); continue; }
    const control = controlOf(d.control);
    if (!control) { skipped.push({ school_id: id, reason: `unknown control ${d.control}` }); continue; }
    if (rows.length === 0) { skipped.push({ school_id: id, reason: "no school_trend_years rows" }); continue; }
    const ipedsId = d.ipeds_id ?? null;
    inputs.set(id, {
      schoolId: id,
      name: d.school_name,
      ipedsId,
      control,
      carnegie: ipedsId ? (carnegieBy.get(ipedsId) ?? null) : null,
      combinedFilingNote: combinedFilingNote(id),
      rows,
      openAdmissions: ipedsId ? (openBy.get(ipedsId) ?? []) : [],
    });
  }
  return { inputs, skipped };
}

async function readExisting(rest: Rest, schoolIds: readonly string[], delayMs: number, notes: string[]): Promise<Map<string, ExistingState>> {
  const out = new Map<string, ExistingState>(schoolIds.map((id) => [id, { fact_sheet_hash: null, insight: null }]));
  try {
    for (const s of await byIds<{ school_id: string; input_hash: string }>(rest, "school_fact_sheets", "school_id", schoolIds, "select=school_id,input_hash&order=school_id", delayMs)) {
      out.get(s.school_id)!.fact_sheet_hash = s.input_hash;
    }
    for (const i of await byIds<NonNullable<ExistingState["insight"]> & { school_id: string }>(rest, "school_insights", "school_id", schoolIds, "select=school_id,input_hash,review_status,public_visible,published_at,flag_reasons&order=school_id", delayMs)) {
      out.get(i.school_id)!.insight = i;
    }
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    notes.push("school_fact_sheets / school_insights not found: migration 20261204130000 not applied; every school is treated as new");
  }
  try {
    for (const d of await byIds<{ school_id: string; input_hash: string; updated_at: string }>(rest, "school_insight_drafts", "school_id", schoolIds, "select=school_id,input_hash,updated_at&order=school_id", delayMs)) {
      out.get(d.school_id)!.draft_hash = d.input_hash;
      out.get(d.school_id)!.draft_updated_at = d.updated_at;
    }
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    notes.push("school_insight_drafts not found: migration 20261217120000 not applied; a redraft still replaces the public paragraph");
  }
  return out;
}

/** draft: the paragraph waits beside the school's live one, so a replaced or dropped draft leaves the pool. */
type PoolParagraph = ExistingParagraph & { draft?: boolean };

function dropFromPool(pool: PoolParagraph[], schoolId: string, draftsOnly: boolean): void {
  for (let i = pool.length - 1; i >= 0; i--) if (pool[i].school_id === schoolId && (!draftsOnly || pool[i].draft)) pool.splice(i, 1);
}

async function readParagraphs(rest: Rest, names: Map<string, string>, delayMs: number, notes: string[]): Promise<PoolParagraph[]> {
  try {
    const rows = await paged<{ school_id: string; paragraph_text: string; draft?: boolean }>(rest, "school_insights?select=school_id,paragraph_text&review_status=in.(pending,approved,edited)&order=school_id", delayMs);
    try {
      // Waiting drafts count too, or two near-copies could both be approved.
      const drafts = await paged<{ school_id: string; paragraph_text: string }>(rest, "school_insight_drafts?select=school_id,paragraph_text&status=eq.pending&order=school_id", delayMs);
      rows.push(...drafts.map((d) => ({ ...d, draft: true })));
    } catch (error) {
      if (!isMissingTable(error)) throw error; // readExisting already noted it
    }
    // Distinctness masks each stored paragraph's own school name; under --no-peers the names map holds only the targets.
    const missing = rows.map((r) => r.school_id).filter((id) => !names.has(id));
    const known = new Map(names);
    if (missing.length) {
      for (const d of await byIds<{ school_id: string; school_name: string }>(rest, "institution_directory", "school_id", missing, "select=school_id,school_name&order=school_id", delayMs)) {
        known.set(d.school_id, d.school_name);
      }
    }
    return rows.map((r) => ({ school_id: r.school_id, school_name: known.get(r.school_id) ?? "", text: r.paragraph_text, ...(r.draft ? { draft: true } : {}) }));
  } catch (error) {
    if (!isMissingTable(error)) throw error;
    notes.push("school_insights not found: distinctness compares only within this run");
    return [];
  }
}

// ---------------------------------------------------------------- revalidate

/** POST published school ids to /api/revalidate (QUADFILE_REVALIDATE_URL, REVALIDATE_SECRET), 100 per request. */
export async function revalidateSchools(schoolIds: readonly string[], env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch) {
  const url = (env.QUADFILE_REVALIDATE_URL || env.COLLEGEDATA_REVALIDATE_URL || "").trim();
  const secret = env.REVALIDATE_SECRET ?? "";
  const result = { enabled: Boolean(url && secret), sent: 0, errors: 0 };
  if (!result.enabled || schoolIds.length === 0) return result;
  for (const batch of chunks([...new Set(schoolIds)].sort(), 100)) {
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify({ school_ids: batch }),
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) result.sent += batch.length; else result.errors += 1;
    } catch {
      result.errors += 1;
    }
  }
  return result;
}

// ---------------------------------------------------------------- run

export type RunDeps = {
  rest: Rest;
  client: OpenRouterClient | null;
  budget: Budget | null;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
};

/** Passing CDS years from fall 2022 on: what --min-cds-years counts. */
export function cdsYearsFrom2022(rows: readonly SchoolTrendYearRow[]): number {
  return new Set(rows.filter((r) => r.gate_status === "passed" && r.source === "cds" && Number(r.year_start) >= MIN_CDS_YEAR_START).map((r) => Number(r.year_start))).size;
}

const emptyQuality = () => ({
  judge_verdicts: { pass: 0, fail: 0, flagged: 0, skipped: 0 } as Record<string, number>,
  judge_errors: 0,
  writer_errors: 0,
  writer_fallbacks: 0,
  /** #634: live runs that shipped no paragraph because no LLM attempt passed. */
  no_paragraph_after_retries: 0,
  llm_attempts: 0,
  llm_first_try_pass: 0,
  llm_first_tries: 0,
});

export async function runInsights(options: RunOptions, deps: RunDeps) {
  const notes: string[] = [];
  const { rest } = deps;

  // Map file slugs to canonical ids before the empty check: a file of retired aliases is zero targets too.
  if (options.canonicalizeSchools && options.schools && options.schools.length > 0) {
    const crosswalk = await loadCrosswalk(rest);
    const canonical = [...new Set(options.schools.map((slug) => canonicalId(crosswalk, slug)).filter((id): id is string => Boolean(id)))];
    const dropped = options.schools.length - options.schools.filter((slug) => canonicalId(crosswalk, slug)).length;
    if (dropped) notes.push(`${dropped} retired alias slug(s) dropped`);
    options = { ...options, schools: canonical };
  }

  // An empty list is zero targets: no table reads, no model calls, no writes.
  if (options.schools && options.schools.length === 0) {
    notes.push("no target schools");
    return {
      generated_at: new Date().toISOString(),
      options: { ...options },
      summary: {
        targets: 0, processed: 0, skipped_unchanged: 0, fact_sheet_only: 0, written_drafts: 0, published: 0, unpublished: 0, kept_live: 0, kept_live_large_change: 0,
        failed_schools: 0, skipped_inputs: 0, skipped_min_cds_years: 0, stopped_by_budget: null as string | null, not_processed_due_to_budget: 0,
        budget: deps.budget?.summary() ?? null, revalidation: null as Awaited<ReturnType<typeof revalidateSchools>> | null,
        ...emptyQuality(), llm_first_try_pass_rate: null as number | null,
      },
      notes,
      skipped: [] as Inputs["skipped"],
      failures: [] as { school_id: string; error: string }[],
      results: [] as (Omit<SchoolResult, "bundle"> & { written?: string; review_status?: string; public_visible?: boolean; flags?: string[]; outage?: boolean })[],
    };
  }

  // One read of every passing row: the school list and the peer buckets (comparable windows need everyone's years).
  const select = SCHOOL_TREND_YEARS_SELECT.replace(/, refreshed_at$/, "");
  const all = options.noPeers && options.schools
    ? await byIds<SchoolTrendYearRow>(rest, "school_trend_years", "school_id", options.schools, `gate_status=eq.passed&select=${select}&order=school_id,metric_key,source,year_start`, options.delayMs)
    : await paged<SchoolTrendYearRow>(rest, `school_trend_years?gate_status=eq.passed&select=${select}&order=school_id,metric_key,source,year_start`, options.delayMs);
  const rowsBySchool = new Map<string, SchoolTrendYearRow[]>();
  for (const r of all) (rowsBySchool.get(r.school_id) ?? rowsBySchool.set(r.school_id, []).get(r.school_id)!).push(r);

  let targets = options.schools ?? [...rowsBySchool.keys()].sort();
  if (options.limit != null) targets = targets.slice(0, options.limit);

  let peers: PeerSchool[] = [];
  const peerIds = options.noPeers ? targets : [...rowsBySchool.keys()];
  const { inputs: peerInputs, skipped } = await loadInputs(rest, rowsBySchool, [...new Set([...peerIds, ...targets])], options.delayMs);
  if (!options.noPeers) peers = [...peerInputs.values()].map(peerSchool);
  else notes.push("--no-peers: signals ranked on fixed-scale magnitudes only");

  // --min-cds-years drops thin targets before the loop (so the budget count never sees them); peers keep everyone.
  let eligible = targets;
  if (options.minCdsYears > 0) {
    const reason = `fewer than ${options.minCdsYears} CDS years from ${MIN_CDS_YEAR_START} on`;
    eligible = targets.filter((id) => {
      if (!peerInputs.has(id)) return true; // already in `skipped`
      if (cdsYearsFrom2022(rowsBySchool.get(id) ?? []) >= options.minCdsYears) return true;
      skipped.push({ school_id: id, reason });
      return false;
    });
  }
  const minCdsSkipped = targets.length - eligible.length;

  const existing = await readExisting(rest, eligible, options.delayMs, notes);
  const names = new Map([...peerInputs.values()].map((i) => [i.schoolId, i.name]));
  const paragraphs = await readParagraphs(rest, names, options.delayMs, notes);

  const results: (Omit<SchoolResult, "bundle"> & { written?: string; review_status?: string; public_visible?: boolean; flags?: string[]; outage?: boolean })[] = [];
  const failures: { school_id: string; error: string }[] = [];
  const published: string[] = [];
  // Published now, or public before this run and now hidden or removed: the hub page must drop the old paragraph.
  const toRevalidate: string[] = [];
  // Results stored as a draft beside a public paragraph, which stays as it was (#715).
  let keptLive = 0;
  // Of those, drafts held for a very large move: the kept paragraph may quote figures that have since moved a lot.
  let keptLiveLargeChange = 0;
  let stoppedBy: string | null = null;
  let processed = 0;
  let attempted = 0;
  // Outcome counts, so a run whose judge or writer calls all errored cannot look like a success.
  const quality = emptyQuality();

  for (const id of eligible) {
    const input = peerInputs.get(id);
    if (!input) continue; // in `skipped`
    let result: SchoolResult;
    attempted++;
    try {
      const sheet = buildFactSheet(input);
      attachPeers(sheet, peers);
      result = await processSchool(sheet, existing.get(id) ?? { fact_sheet_hash: null, insight: null }, {
        client: deps.client,
        writerModel: options.writerModel,
        judge: { model: options.judgeModel, mode: options.judgeMode, minConfidence: options.minJudgeConfidence, escalateModel: options.escalateJudge, checkAddedValue: options.checkAddedValue },
        mode: options.mode,
        autoPublishMinConfidence: options.autoPublishConfidence,
        existingParagraphs: paragraphs,
        force: options.force,
        maxRetries: options.maxRetries,
        // Default (#634): a live run ships no paragraph rather than Writer A; --no-llm previews still use Writer A.
        ...(options.writerAFallback ? { fallbackToClauseComposer: true } : {}),
      });
    } catch (error) {
      if (error instanceof BudgetExceededError) { stoppedBy = error.message; attempted--; break; }
      failures.push({ school_id: id, error: (error as Error).message.slice(0, 500) });
      continue;
    }
    processed++;
    const summary: (typeof results)[number] = { action: result.action, school_id: result.school_id, input_hash: result.input_hash } as never;
    if (result.action === "skip_unchanged" && result.stale_draft && options.apply) {
      try {
        const read = existing.get(id)!;
        const dropped = await rest.rpc<number>("drop_stale_school_insight_draft", {
          p_school_id: id, p_current_hash: result.input_hash, p_draft_hash: read.draft_hash, p_draft_updated_at: read.draft_updated_at,
        });
        if (dropped) dropFromPool(paragraphs, id, true);
      } catch (error) {
        failures.push({ school_id: id, error: (error as Error).message.slice(0, 500) });
      }
    }
    if (result.action !== "skip_unchanged") {
      const insight = result.bundle.insight;
      // Belt and braces: launch-hidden never publishes, whatever pipeline.ts returned.
      if (insight && options.mode === "launch-hidden" && (insight.public_visible || insight.review_status === "approved")) {
        // No school id in the message: the console prints it, and the daily refresh's logs are public.
        throw new Error("refusing to publish in launch-hidden mode");
      }
      if (insight) {
        summary.review_status = insight.review_status;
        summary.public_visible = insight.public_visible;
        summary.flags = insight.flag_reasons;
      }
      // #715: a writer or provider outage is not a result. Nothing is stored, so the next run tries again.
      const outage = result.action === "fact_sheet_only" && Boolean(result.outage);
      if (outage) summary.outage = true;
      if (outage) failures.push({ school_id: id, error: `writer outage: ${(result as { reason: string }).reason}`.slice(0, 500) });
      let written: string | null = null;
      if (options.apply && !outage) {
        try {
          written = await rest.rpc<string>("replace_school_insight_bundle", { p_school_id: id, p_fact_sheet: result.bundle.fact_sheet, p_insight: insight });
          summary.written = written;
        } catch (error) {
          failures.push({ school_id: id, error: (error as Error).message.slice(0, 500) });
        }
      }
      if (written != null) {
        // What the database did decides, not insight.public_visible: an operator may have acted during the run.
        const beside = written === "draft" || written === "held_draft";
        if (written === "published") published.push(id);
        if (written === "published" || (!beside && written !== "blocked" && existing.get(id)?.insight?.public_visible)) toRevalidate.push(id);
        if (written === "draft") {
          keptLive++;
          if (insight?.flag_reasons.includes("large_change_review")) keptLiveLargeChange++;
        }
      }
      // Later schools compare against what is stored for this one. A dry run works out what would be; a failed or
      // blocked write and an outage change nothing.
      if (!outage && written !== "blocked" && (!options.apply || written != null)) {
        const beside = options.apply
          ? written === "draft" || written === "held_draft"
          : Boolean(existing.get(id)?.insight?.public_visible) && !insight?.public_visible;
        // Beside: the live paragraph stays and only the earlier draft is replaced.
        dropFromPool(paragraphs, id, beside);
        if (insight && insight.review_status !== "failed") paragraphs.push({ school_id: id, school_name: input.name, text: insight.paragraph_text, draft: beside });
      }
      if (!options.apply) (summary as Record<string, unknown>).bundle = result.bundle;
      if (result.action === "write") {
        const ins = result.bundle.insight;
        quality.judge_verdicts[ins.judge_verdict] = (quality.judge_verdicts[ins.judge_verdict] ?? 0) + 1;
        if (ins.writer_kind === "clause_composer" && ins.flag_reasons.includes("writer_fallback")) quality.writer_fallbacks++;
      }
      // Attempts count whether or not a paragraph shipped, so a run whose writer always failed cannot look better.
      const attempts = result.action === "write" ? result.attempts : result.attempts ?? [];
      if (attempts.length) {
        (summary as Record<string, unknown>).attempts = attempts.length;
        if (result.action === "fact_sheet_only" && attempts.some((a) => a.writer_kind === "llm")) {
          quality.no_paragraph_after_retries++;
          (summary as Record<string, unknown>).reason = result.reason;
        }
        for (const a of attempts) {
          if (a.writer_kind === "llm") quality.llm_attempts++;
          if (a.error) quality.writer_errors++;
          if (a.judge?.notes.some((n) => n.startsWith("judge error:"))) quality.judge_errors++;
        }
        const first = attempts[0];
        if (first?.writer_kind === "llm") {
          quality.llm_first_tries++;
          if (firstTryPassed(first)) quality.llm_first_try_pass++;
        }
      }
    }
    results.push(summary);
  }

  const revalidation = options.apply && toRevalidate.length ? await revalidateSchools(toRevalidate, deps.env ?? process.env, deps.fetchImpl) : null;
  // `attempted` counts each school once, whether it was processed, failed in processing, or failed at the write.
  const notProcessed = stoppedBy ? eligible.filter((id) => peerInputs.has(id)).length - attempted : 0;
  const count = (a: string) => results.filter((r) => r.action === a).length;
  return {
    generated_at: new Date().toISOString(),
    options: { ...options },
    summary: {
      targets: targets.length,
      processed,
      skipped_unchanged: count("skip_unchanged"),
      fact_sheet_only: results.filter((r) => r.action === "fact_sheet_only" && !r.outage).length,
      written_drafts: count("write"),
      published: published.length,
      unpublished: toRevalidate.length - published.length,
      kept_live: keptLive,
      kept_live_large_change: keptLiveLargeChange,
      failed_schools: failures.length,
      skipped_inputs: skipped.filter((s) => targets.includes(s.school_id)).length,
      skipped_min_cds_years: minCdsSkipped,
      stopped_by_budget: stoppedBy,
      not_processed_due_to_budget: Math.max(0, notProcessed),
      budget: deps.budget?.summary() ?? null,
      revalidation,
      ...quality,
      // PRD 041 success metric: 85% or more of LLM drafts pass checks and the judge on the first try.
      llm_first_try_pass_rate: quality.llm_first_tries ? Number((quality.llm_first_try_pass / quality.llm_first_tries).toFixed(3)) : null,
    },
    notes,
    skipped: skipped.filter((s) => targets.includes(s.school_id)),
    failures,
    results,
  };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  const baseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  if (!baseUrl) throw new Error("Set SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL).");
  // Hidden drafts are service-role only: a dry run without it cannot see stored hashes and treats every school as new.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? (options.apply ? undefined : process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  if (!key) throw new Error(options.apply ? "--apply needs SUPABASE_SERVICE_ROLE_KEY." : "Set SUPABASE_SERVICE_ROLE_KEY (or an anon key for a dry run).");
  const budget = options.noLlm ? null : new Budget({ maxCalls: options.maxCalls, maxUsd: options.maxUsd, fallbackUsdPerCall: options.fallbackUsdPerCall });
  const client = budget ? createOpenRouterClient({ apiKey: process.env.OPENROUTER_API_KEY ?? "", budget }) : null;

  const report = await runInsights(options, { rest: makeRest(baseUrl, key), client, budget, env: process.env });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) report.notes.push("read with the anon key: stored hashes are hidden, so no school was hash-skipped");

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const out = options.out ?? join(ROOT, "scratch", "insights", `run-${stamp}.json`);
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, `${JSON.stringify(report, null, 2)}\n`);
  const s = report.summary;
  console.log(
    `${options.apply ? "APPLY" : "DRY RUN"} ${options.mode}: ${s.processed}/${s.targets} schools; drafts ${s.written_drafts}, unchanged ${s.skipped_unchanged}, ` +
      `sheet only ${s.fact_sheet_only}, published ${s.published}, public paragraph kept with a draft beside it ${s.kept_live} (${s.kept_live_large_change} of them large_change_review), failed ${s.failed_schools}, ` +
      `skipped ${s.skipped_inputs} (${s.skipped_min_cds_years} under --min-cds-years)` +
      (s.budget ? `; calls ${s.budget.calls}/${s.budget.max_calls}, $${s.budget.spent_usd.toFixed(4)}/$${s.budget.max_usd} (${s.budget.calls_with_estimated_cost} estimated)` : "; no model calls (--no-llm)"),
  );
  console.log(
    `judge: ${Object.entries(s.judge_verdicts).map(([k, v]) => `${k} ${v}`).join(", ")}; writer fallbacks ${s.writer_fallbacks}; no paragraph after retries ${s.no_paragraph_after_retries}; ` +
      `LLM first-try pass ${s.llm_first_try_pass}/${s.llm_first_tries}${s.llm_first_try_pass_rate == null ? "" : ` (${Math.round(s.llm_first_try_pass_rate * 100)}%, target 85%)`}`,
  );
  if (s.judge_errors || s.writer_errors) {
    console.log(`MODEL CALL ERRORS: judge ${s.judge_errors}, writer ${s.writer_errors}. Affected drafts were flagged or fell back to Writer A; check the model slugs and the report's judge_details before trusting this run.`);
  }
  // The budget message ends "before writer:<school_id>:..."; the console line drops that label (the report keeps it).
  if (s.stopped_by_budget) console.log(`STOPPED BY BUDGET: ${s.stopped_by_budget.replace(/ before .*$/, "")}; ${s.not_processed_due_to_budget} school(s) not processed`);
  for (const n of report.notes) console.log(`note: ${n}`);
  console.log(`report: ${out}`);
  if (report.failures.length > 0 || s.stopped_by_budget || s.judge_errors || s.writer_errors) process.exitCode = 1;
}

// Run only as the entry script (tests import runInsights without starting a run).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    // Counts-only logs: an error's URL query can carry school ids (the full text is not needed to rerun).
    console.error(redactError(error));
    process.exit(1);
  });
}
