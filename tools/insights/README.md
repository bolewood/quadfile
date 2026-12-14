# School insights (PRD 041 Rollout step 4)

Generates the short multi-year summary paragraph on each school's hub page
([PRD 041](../../docs/prd/041-school-page-trends-and-insights.md), "Summary
paragraph"), keeps it **hidden** until an operator reviews it, and serves
published paragraphs as the `insight` block of `/api/schools/{school_id}/facts`
and MCP `get_school_facts`, licensed CC BY 4.0 ([`DATA_LICENSE.md`](../../DATA_LICENSE.md), decision D5).

Code decides what is true and what matters; the model only phrases it.

```
school_trend_years (gated rows only)
  → fact_sheet.ts   facts, changes, flags, peer z, ranked signals, input_hash
  → same hash as stored? skip: no model calls
  → writer.ts       Writer B: LLM on OpenRouter Chat Completions
  → checks.ts       21 deterministic rules on the tagged draft
  → judge.ts        TypeSafe Jev (Decisions API) or a chat judge; four
                    questions (#634's added_value is opt-in: --check-added-value)
  → distinctness.ts sentence-skeleton and trigram overlap with stored paragraphs
  → failed any of them? rewrite with the exact violations, judge notes and
    colliding phrases, up to --max-retries 2 (three attempts in all)
  → none passed? no paragraph (fact sheet only); Writer A (deterministic
    clause composer) only with --writer-a-fallback or in --no-llm previews
  → pipeline.ts     flags, review_status, public_visible
  → run_insights.ts replace_school_insight_bundle() (only with --apply)
  → review.py       list / show / approve / edit / reject / suppress
```

`tools/insights/spike/` is the 20-school spike that chose this design (PR #626). It
is kept unchanged as the record; its outputs double as a regression set in
`checks.test.ts`.

## Files

| File | Role |
| --- | --- |
| `fact_sheet.ts` | Fact sheet and signal ranking from **passing** `school_trend_years` rows, through `web/src/lib/trend-years.ts` `trendSeries()`. Never re-reads a CDS cell or recomputes a C1, B22, C9 or H2 gate. Fall 2022 onward (D4); Scorecard levels have no floor. Selectivity band checks the newest IPEDS `open_admissions_policy` year first. `inputHash()` is SHA-256 over key-sorted JSON of the underlying fact inputs and signal order (no peer z-scores, so other schools' refreshes do not regenerate this one). |
| `checks.ts` | The spike's 18 rules plus four hardenings from the PR #626 round 2 review: `school_name_in_opening`, direction words after a fact's last tag (to the next clause boundary), `value_year_membership` (a single endpoint next to the wrong year), and a multi-campus cue for the combined-filing disclosure. #634: 45 to 115 words; `dollar_basis` fails only a false inflation-adjusted, real or constant-dollar claim (the source line says "nominal dollars" once); `need_grant_recipients` accepts natural recipient wording; `stock_phrases` fails "per/according to the Common Data Set for". Approximate fractions stay banned. |
| `distinctness.ts` | A draft whose sentence skeletons or word trigrams mostly match another paragraph (trigram Jaccard over 0.40, or over half its sentence skeletons) is rewritten, and the rewrite is told which phrases and patterns collided. A Writer A draft only carries `not_distinct` (blocks auto-publish). |
| `openrouter.ts` | Native `fetch` client: Chat Completions and Decisions, retry on 408/429/5xx (honours `Retry-After`), one shared budget. |
| `writer.ts` | Writer B prompt and call (`SYSTEM_PROMPT`; `LEGACY_SYSTEM_PROMPT` retains the 06fce655 style for comparison with current Scorecard rules); Writer A clause composer. |
| `judge.ts` | Jev Decisions questions and verdict rules; chat judge with defensive JSON parsing; optional escalation. |
| `pipeline.ts` | The per-school flow above. Pure: the client and stored state are passed in. |
| `run_insights.ts` | The worker CLI: reads, peers, budget, `--apply`, revalidation, JSON report in `scratch/insights/`. |
| `compare_arms.ts` | #634 blind A/B/C comparison on the spike's 20 fact sheets: Arm A the prompt as of 06fce655, Arm B the style rewrite, Arm C the rewrite plus the added_value and distinctness loop. Writes `results.json`, `blind-read.md` (no arm labels, seeded order) and `answer-key.md` to `scratch/insights/compare-634/`. No database reads or writes. |
| `check_text.ts` | Runs `checks.ts` on one paragraph (used by `review.py edit`). |
| `review.py` | Operator CLI, standard library only. |
| `run_drafts_sql.py` | Staged publication (#715) on a throwaway Postgres. |

**#634 blind read.** Two independent readers (Codex, Grok 4.7) read all 20
schools: Arm B won 21 of 40 picks, Arm C 18, Arm A 1 (rated worst 36 of 40),
with 16 of 20 schools in exact agreement. Arm C's `added_value` question blanked
schools the readers preferred (Purdue, Michigan), so it is opt-in
(`--check-added-value`). The production defaults keep the style prompt, the
distinctness retry, `--max-retries 2` and no Writer A on live runs. The readers'
polish is in `SYSTEM_PROMPT`: open on a shift a family would notice (not a
one- or two-point move in a minor figure), join applications with the
acceptance rate when they moved together, no detached College Scorecard
sentence at the end (rule 20), and a combined-campus disclosure before the
first CDS figure (rule 14). Rate and point displays drop a machine ".0"
("5%", "up 1 point").

Storage: `supabase/migrations/20261204130000_school_insights.sql`
(`school_fact_sheets`, `school_insights`, `replace_school_insight_bundle`, ADR
0008 takedown trigger). **Not applied to production**: the owner applies it from
`main` after the PR merges, after `20261204120000_school_trend_years.sql`. Until
then the API returns `"trends": null, "insight": null` and the worker's dry run
notes that the tables are missing.

## Models (D7): one key, swap by slug

Everything goes through `OPENROUTER_API_KEY`. Models are OpenRouter slugs, set
by environment or flag:

| Role | Env | Flag | Default | Endpoint |
| --- | --- | --- | --- | --- |
| Writer | `INSIGHT_WRITER_MODEL` | `--writer-model` | `anthropic/claude-sonnet-4.5` | `POST https://openrouter.ai/api/v1/chat/completions` |
| Judge | `INSIGHT_JUDGE_MODEL` | `--judge-model` | `~typesafe/jev-latest` | see below |
| Escalation | `INSIGHT_ESCALATE_JUDGE_MODEL` | `--escalate-judge` | none | chat completions |

The judge endpoint follows the slug (`--judge-mode auto`): a `~typesafe/…` (or
`typesafe/…`) or `…/jev…` slug calls the **Decisions API**, `POST https://openrouter.ai/api/alpha/decisions`,
never chat completions; any other slug (`google/gemini-2.5-flash`,
`google/gemini-2.5-pro`, …) is a **chat judge** asked for
`{"pass", "confidence", "violations"}`. `--judge-mode decisions|chat` forces one;
`--judge-mode off` runs code checks only (verdict `skipped`, never auto-published).
OpenRouter's TypeSafe Jev alias needs the leading `~`: `typesafe/jev-latest`
returns HTTP 400 (model does not exist), `~typesafe/jev-latest` resolves to the
current dated Jev release. The writer and chat judge send `max_tokens: 4000`
with `reasoning: { effort: "low" }`, because reasoning models spend the token
budget thinking first; a cutoff shows as `no message content (finish_reason=length,
reasoning_tokens=…)` in the run report.

Jev is sent the fact sheet and paragraph as `state` and four `choice`
questions (`unsupported_claim`, `causal_or_motive`, `prediction_or_verdict`,
`product_voice`), each with `pass`/`fail` criteria. A draft **fails** if any
answer is `fail`, and is **flagged** for review if any confidence is below
`--min-judge-confidence` (`INSIGHT_MIN_JUDGE_CONFIDENCE`, default 0.75) or an
answer is missing. Confidence is read from the answer, else the response's top
level, else the probability the answer gives its own chosen label (never the
largest probability across choices). Every figure must lie on [0, 1]; anything
else counts as missing. With `--escalate-judge`, a flagged
Jev verdict goes to that chat model, which decides pass or fail; the row keeps
Jev's low confidence, so an escalated pass never auto-publishes.

To try another writer, for example: `--writer-model openai/gpt-5` or
`--writer-model google/gemini-2.5-pro`. Keep the judge on a different provider
from the writer (PRD 041).

## Run

Dry run is the default: nothing is written, a JSON report (with each bundle) goes
to `scratch/insights/`. Mode `launch-hidden` is the default: **every row is
stored `public_visible = false`** (pending or failed) until the 100-paragraph
launch review passes. The worker refuses to write a public row in that mode.

Offline preview, no model calls (Writer A + code checks only):

```sh
cd "$(git rev-parse --show-toplevel)"
set -a && source .env && set +a
node --import ./tools/trends/register-ts.mjs tools/insights/run_insights.ts \
  --schools harvard,earlham-college,unc --no-llm
```

With models, still a dry run, capped:

```sh
cd "$(git rev-parse --show-toplevel)"
set -a && source .env && set +a
node --import ./tools/trends/register-ts.mjs tools/insights/run_insights.ts \
  --schools harvard,earlham-college,unc --max-calls 12 --max-usd 0.50
```

Write hidden drafts (owner, after the migration is applied from `main`):

```sh
cd "$(git rev-parse --show-toplevel)"
set -a && source .env && set +a
node --import ./tools/trends/register-ts.mjs tools/insights/run_insights.ts \
  --apply --limit 100 --max-calls 400 --max-usd 20
```

`--mode steady-state` (only after the launch review) publishes a draft without
review when **all** of these hold: Writer B wrote it, it passed every code
check, the judge passed it with confidence at or above
`--auto-publish-confidence` (default 0.9), and it carries no flag. Flags:
`first_paragraph` (the school never had a published paragraph),
`large_change_review` (a very large one-step move, held out of the text),
`writer_fallback`, `writer_error`, `judge_low_confidence`, `judge_skipped`,
`not_distinct`, `previously_suppressed`. Published schools are then sent to
`/api/revalidate` (`QUADFILE_REVALIDATE_URL`, `REVALIDATE_SECRET`). A run
that stores a draft beside a public paragraph changes nothing on the site
(summary `kept_live`; `kept_live_large_change` counts those whose draft is
flagged `large_change_review`).

### Staged publication (#715)

Approved content stays live until its replacement is approved, unless it is
materially wrong. `school_insights` is the live row the site reads;
`school_insight_drafts` (service role only) holds at most one replacement per
school, with its own fact sheet. `replace_school_insight_bundle` decides:

| Result | Public live row | No public live row |
| --- | --- | --- |
| Auto-published | replaces it, clears the draft | written, public |
| Pending or failed paragraph | draft; live row untouched | written hidden, as before |
| No paragraph | `failed` draft with no text; live row untouched | hidden row removed, unless suppressed or held (then: draft) |

A writer or provider outage (every attempt errored) writes nothing: the school
counts in `failed_schools` and the next run tries again.

An operator can act while a run is in progress. If the run then tries to
publish over a suppressed row or a hidden `source_file_changed` hold, the result
becomes a draft instead (`failed` for a hold); over a takedown it is dropped.

A run whose input hash equals the draft's hash calls no model. If the data goes
back to the live sheet's hash, the run deletes the stale draft.

**The trade-off.** A kept paragraph can quote figures that the charts and bands
beside it no longer show, including when the new data supports no paragraph at
all. Nothing removes it automatically: check `review.py list` (`failed` and
`pending` drafts) and use `suppress` when a kept paragraph is materially wrong.

**Costs and caps.** Each school costs one writer call and one judge call when
the first draft passes, up to six calls (three writer, three judge) when it
does not, plus one escalation call per borderline Jev verdict. One budget covers all of them: `--max-calls` (default 40) and
`--max-usd` (default $2). A response without `usage.cost` is charged
`--fallback-usd-per-call` (default $0.05), which is also assumed before each
call, and the report counts those estimated calls. When a cap is reached the run
stops **between** schools (nothing half-written), prints `STOPPED BY BUDGET`,
reports how many schools were not processed, and exits 1. A default dry run
therefore spends at most $2 and 40 calls; `--no-llm` spends nothing.

**Did it work?** The summary line counts judge verdicts, judge and writer call
errors, Writer A fallbacks, schools left with no paragraph after every rewrite
failed (`no_paragraph_after_retries`) and the LLM first-try pass rate (PRD target 85%): a
first try counts only when its checks pass and the judge says `pass`; a flagged
(low-confidence or errored) or skipped judge is not a pass. Any
judge or writer call error prints `MODEL CALL ERRORS` and exits 1: affected
drafts are safely flagged or fall back to Writer A, but a run where the judge
never answered is not a working run (check the slugs first).

Reads: one paged read of passing `school_trend_years` rows (the peer buckets
need every school), then `institution_directory`, `scorecard_summary`
(Carnegie) and `ipeds_facts` (`open_admissions_policy`) in chunks of 100,
spaced `--delay-ms` apart (default 500; the production database is small).
`--no-peers` with `--schools` reads only those schools.

### Daily refresh (#622)

The [daily page sweep](../../.github/workflows/ops-page-refresh.yml) skips
summary generation unless the repository variable `ENABLE_INSIGHTS` is exactly
`true`. A manual run can also skip it with `skip_insights`. Page refreshes
and trend rebuilds can proceed while generation is paused.

When enabled, the worker targets schools with CDS changes in the
[sweep window](../ops/README.md). It can run even if the trend rebuild
times out. A summary failure does not extend the next window, so review
the failed run before assuming a school will be retried. The usual live
arguments are
`--schools-file <runner temp file> --mode steady-state --min-cds-years 3
--apply`, capped by the `INSIGHT_DAILY_MAX_USD` (default 1.50) and
`INSIGHT_DAILY_MAX_CALLS` (default 120) repository variables.

- `--schools-file PATH`: one slug per line (or comma-separated). Slugs map to
  canonical school ids; retired aliases drop out. An empty file is zero
  targets: no reads, no model calls, no writes.
- `--min-cds-years N`: skip targets with fewer than N passing CDS years from
  fall 2022 on (PRD 041's narratable window). Skipped schools still count as
  peers.
- The console prints counts only (the workflow's logs are public); the JSON
  report names schools and stays on the runner.
- Until the `OPENROUTER_API_KEY` secret is set, the step logs
  `insights refresh skipped: OPENROUTER_API_KEY secret is not configured`
  and passes.

### Blind comparison (#634)

Runs the three writer setups on the spike's 20 cohort fact sheets, school by
school (the arm order rotates), within one budget. Each arm keeps its own
corpus, so its distinctness figures compare its own paragraphs. A budget stop
still writes all three files, with what it did not reach marked not run.

```sh
cd "$(git rev-parse --show-toplevel)"
node --env-file=.env --import ./tools/trends/register-ts.mjs tools/insights/compare_arms.ts \
  --max-calls 180 --max-usd 2.50 --seed 634
```

Flags: `--schools a,b`, `--limit N`, `--arms a,b,c`, `--writer-model`,
`--judge-model`, `--escalate-judge`, `--out-dir` (default
`scratch/insights/compare-634`). Read `blind-read.md` before opening
`answer-key.md`.

## Review (`review.py`)

Needs `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (drafts are invisible to the
anon key). Every write command is a dry run unless `--apply`.

```sh
cd "$(git rev-parse --show-toplevel)"
set -a && source .env && set +a
python tools/insights/review.py list --status flagged --limit 20     # pending|failed|flagged|approved|edited|suppressed
python tools/insights/review.py show harvard                          # paragraph, judge notes, checks, flags, facts, signals
python tools/insights/review.py approve harvard --apply --revalidate
python tools/insights/review.py edit harvard --text-file /tmp/harvard.txt --apply --revalidate
python tools/insights/review.py suppress harvard --reason "IPEDS price looks wrong" --apply --revalidate
```

- When the school has a draft, `approve` and `edit` act on it: it replaces the
  live paragraph and fact sheet in one transaction
  (`promote_school_insight_draft`). A `failed` draft needs `--force` to
  approve. They refuse a rejected draft, and `approve` refuses one with no
  paragraph (`edit` writes it). `--live` acts on the live paragraph instead and
  leaves the draft alone.
- `reject` marks the draft `rejected` and leaves the live paragraph alone.
- `approve` publishes (`approved`, `public_visible = true`, `published_at = now()`).
  It refuses a `failed` draft, or a suppressed or taken-down paragraph, without
  `--force`, and a live paragraph whose fact sheet is gone (after a hold or a
  takedown: `--force` does not override that, wait for the next worker run).
- `edit` takes the paragraph **with fact tags** (`24%{admit_rate}`, copy the
  tagged text from `show`), runs the worker's own `checks.ts` on it through
  `check_text.ts`, and refuses an edit that fails unless `--force`. It stores
  `edited`, public, with the tagged text as the audit trail. `--skip-checks`
  stores plain text unchecked and records `operator_edit_unchecked`.
- `suppress` hides the paragraph at once, records the reason in `flag_reasons`,
  and a trigger rejects the school's draft.
- `approve` and `edit` require the same `input_hash` and `updated_at` on
  the selected row. An intervening editorial edit can preserve the hash.
- During PRD 050 step 3, the worker retains the raw snapshot label for
  hashing but omits it from Scorecard prose, model inputs and source lines.
  CDS and IPEDS keep their dates. A missing fact sheet for a public paragraph
  with unchanged inputs skips generation. A changed hash without a sheet
  stops that school for investigation unless regeneration is explicitly forced.
- Use the current `review.py` for approvals. It blocks stale Scorecard years
  in paragraphs and in the source line that promotion would publish,
  including fallback values, even with `--force` or `--skip-checks`. Review
  dated drafts separately. The underlying service-role RPC does not enforce
  this editorial rule. Replace the temporary rule in both the worker and
  the review tool when step 4 supplies verified per-field periods.
- `--revalidate` (with `--apply`) expires the school page through
  `tools/extraction_worker/revalidate_notify.py`.

## Takedowns (ADR 0008)

When a `cds_documents` row is withdrawn, marked verified absent, or removed,
the trigger hides the paragraph (`suppressed`, flag `takedown`) of the school
that files it **and** of any school whose fact sheet quoted it, and deletes
those fact sheets at once, with any draft written from them or quoting the
document. This is wider than "the school has no public document
left": a paragraph can quote the withdrawn year while other years remain. The
next worker run rebuilds the sheet from what is left and writes a new hidden
draft.

## Tests

All offline (no network, no keys):

```sh
cd "$(git rev-parse --show-toplevel)/web"
npx vitest run ../tools/insights/                  # checks, fact sheet, client, judge, pipeline, worker
node_modules/.bin/tsc -p ../tools/insights/tsconfig.json
cd ..
python -m pytest tools/insights/test_review.py -q
python tools/insights/run_drafts_sql.py            # needs initdb, pg_ctl, psql
```

`pipeline.test.ts` replaces the global `fetch` with one that throws and gives
each client a recording mock, so it proves:

- the writer uses `/api/v1/chat/completions`;
- Jev uses `/api/alpha/decisions` only;
- low confidence flags a draft;
- non-Jev slugs use the chat judge;
- `429` is retried and the call and dollar caps hold;
- three failed attempts ship no paragraph, and Writer A takes over only when asked;
- a draft that is not distinct is rewritten with the colliding phrases;
- an unchanged hash makes zero calls;
- `launch-hidden` never publishes.
