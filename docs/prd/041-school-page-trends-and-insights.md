# PRD 041: School page trends and multi-year insights

**Status:** Rev 3 (2026-12-04), built; 258 summaries public on 2026-12-12.
**Amendment A (draft, 2026-12-12):** interpretation and cautions in the summary. Editorial direction for owner review; implementation held. See [Amendment A](#amendment-a-draft-interpretation-and-cautions).
**Created:** 2026-12-04
**Author:** Anthony Showalter (with Claude)
**Related:** [PRD 019](019-cds-change-intelligence.md) (change intelligence), [PRD 023](023-admission-visualization-upgrades.md) (admission visuals; Phase 3 trend strip not built), [PRD 027](027-endowment-financial-health.md) (endowment health; Phase 2 view not built), [PRD 031](031-school-stat-pages.md) (gated acceptance history), [PRD 035](035-calibrated-information-density.md) (hub ribbon), [PRD 040](040-data-quality-page.md) (data-quality snapshot), [ADR 0008](../decisions/0008-takedown-process.md) (takedowns), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (data license), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## What changed in rev 3

A second red-team pass found five gaps. Changes:

- **SAT and ACT score ranges stay in the band.** The 25th–75th ranges that
  `SchoolFactRibbon` shows today remain; the submit share becomes each cell's
  caption and sparkline. The band is capped at eight cells.
- **One implementation of the gates.** The `school_trend_years` builder is a
  Node script that imports `web/src/lib/c1-hub-gate.ts` and the PRD 031
  history code directly (like `tools/snapshots/build_public_snapshots.mjs`).
  Hub, `/acceptance-rate` and year pages then read the table, with a parity
  test during cutover. No Python copy of the gate.
- **Writer rules tightened** from traps in rev 2's own example: no "over the
  same years" across sources with different spans; no approximate fractions;
  need-based grant always says who receives it and never sits where a reader
  could subtract it from sticker price.
- **"Five-year" renamed "multi-year."** v1 covers fall 2022 onward: three to
  four CDS years at most, fewer for schools whose latest file is 2024–25.
- **Review gate clarified.** Manual approval applies to the hidden launch; in
  steady state, drafts that pass every check publish automatically and only
  failed or flagged drafts go to review.
- **Nits:** `dateModified` goes on the existing `DataCatalog` node (schema.org
  has no `dateModified` on organizations); ADR 0008 link fixed.

## What changed in rev 2

Rev 1 was red-teamed against migrations, loaders, web code and earlier PRDs.
Changes:

- **Metrics narrowed to series that actually have history.** `scorecard_summary`
  is one snapshot per school (`ipeds_id` primary key), and `ipeds_facts` does
  not map IPEDS average net price. Net price and Scorecard earnings are now
  level-only comparisons, not trends. Cost trends use IPEDS sticker price and
  CDS H.211 average need-based grant.
- **Endowment draw is gated on PRD 027 Phase 2.** Raw Part H rows load
  verbatim, about 15% of FY2020–21 filers report the opposite sign, and the
  normalized `school_endowment_health` view was never built. Only FASB private
  filers (form F2) are loaded; GASB publics (F1A) have no draw data. The 7%
  line is never framed as a federal flag (PRD 027's UPMIFA rule).
- **One gated number everywhere.** Trend data reuses the C1 gate
  (`c1-hub-gate.ts`) and PRD 031 history (`acceptance-history-data.ts`) through
  a shared materialized projection, not a new unmaterialized SQL view.
- **No duplicate metrics above the fold.** `SchoolFactRibbon` and the trend
  strip merge into one metric band; full charts move below the documents
  ledger.
- **Voice and SEO contracts kept.** Hub copy stays in the product voice layer
  (no "yield" or "draw rate"), and `hubMetadataDescription` keeps its
  "{School} Common Data Set" lead.
- **Correct API.** `/api/schools/{school_id}/facts`, not the deprecated
  `/api/facts/{school_id}`.
- **Realistic scope.** A few hundred CDS schools with 3+ consecutive years, not
  "thousands." IPEDS-only pages are `noindex` and out of v1.
- **Writer decided by the spike.** The spike compares an LLM writer with a
  deterministic clause composer on the same fact sheets.

## Summary

The school hub page (`/schools/[school_id]`) should show where a school has
been heading over the last several years, not only which files exist. This
PRD adds:

1. **A unified metric band** that replaces `SchoolFactRibbon`: each cell shows
   the latest value, and where real history exists, a sparkline and the change
   over its own source's years.
2. **A short multi-year summary paragraph** above the documents ledger,
   generated from computed facts and regenerated when a school publishes a new
   CDS. It ships only if the spike and hand review show it reads as real,
   distinct analysis.
3. **Trend charts below the ledger** for admissions, cost and aid, and (for
   private colleges, once PRD 027 Phase 2 exists) endowment spending.

Every number traces to a gated value already in the database, and each source
is labeled with its own year range. v1 covers fall 2022 onward, so a school
shows three to four CDS years at most.

## Problem

The hub page lists each year's CDS file and shows the latest facts. Multi-year
CDS and IPEDS data already exist for many schools, but a reader has to open
several year pages to see a trend.

- **Readers miss the direction.** A family cannot tell whether a school is
  getting more selective or more expensive.
- **The pieces are scattered.** Admissions history is in CDS extracts and PRD
  031's gated history; sticker price and aid history in IPEDS; endowment detail
  in raw IPEDS Finance Part H.
- **Hub pages carry little unique prose.** The `ArchiveLead` is useful but
  similar across schools.

## Goals and non-goals

**Goals**

- A reader sees a school's multi-year direction in under 30 seconds without
  scrolling past the documents ledger to find it.
- Every number shown matches the same gated number used elsewhere on the site.
- If the paragraph ships, each school's reads as its own: Harvard's should not
  read like Earlham's.
- Zero unsupported claims in generated text.

**Non-goals**

- Rankings, grades or verdicts on schools.
- Predictions, or explanations of *why* something changed.
- Trends for metrics without stored history (net price, Scorecard earnings).
- Paragraphs for IPEDS-only (`noindex`) schools in v1.
- Live, on-request generation.

## Users and use cases

| Reader | What they want from the hub | What this adds |
| --- | --- | --- |
| Families and students | Is this school getting harder to get into or more expensive? | Admit-rate and sticker-price trends in plain English |
| School counselors | Quick context before advising on a list | Multi-year direction at a glance |
| IR offices | How their published numbers are presented | Same gated numbers everywhere, source links, `/feedback` |
| Journalists and researchers | Notable shifts worth a story | Peer-relative signals, labeled sources |
| Search and AI answer engines | Quotable, dated, sourced facts | Plain sentences with years and sources |

## Page layout

Top to bottom:

1. **Header** (existing): name, glyph, colors, share button.
2. **Lead** (existing `ArchiveLead`), followed directly by the **summary
   paragraph** when one is approved, so the page has one prose block, not two.
3. **Unified metric band** (replaces `SchoolFactRibbon`): one cell per metric,
   no metric shown twice.
4. **Documents ledger** (existing, position preserved near the top).
5. **Trend charts** (new), then `WhatChangedCard` and existing cards.

## Metric band

Each cell shows the metric in plain words, its latest value with year and
source, and, where history exists, a sparkline plus the change over that
source's own years. Rates show change in percentage points ("down 9 points
since fall 2022"), never as a percent change.

| Cell (plain-English label) | Source | Trend in v1? | Notes |
| --- | --- | --- | --- |
| Share of applicants admitted | CDS C1 via `c1-hub-gate.ts` | Yes | PRD 031 gated history |
| Share of admitted students who enrolled | CDS C1, same gate | Yes | Not labeled "yield" on the hub |
| SAT 25th–75th | CDS C9 | Range latest; submit share trend | Range bar as today; caption and sparkline show share submitting SAT (C.901) |
| ACT 25th–75th | CDS C9 | Range latest; submit share trend | Same, with share submitting ACT (C.902); SAT and ACT shares never summed |
| First-year students who return | CDS B22, else IPEDS | Yes, after B22 gate | Line breaks on a source switch |
| Sticker price | IPEDS `total_price_in_state_on_campus` / `out_of_state` | Yes | Nominal dollars; IPEDS year labeled |
| Average need-based grant, students receiving need-based aid | CDS H.211 | Yes, after H gate | Not placed next to sticker price; label always names who receives it |
| Average net price | Scorecard | No (level only) | Scorecard release named |
| Median earnings 10 years after entry | Scorecard | No (level only) | Federal-aid recipients; release named |

Applicants, admits and enrolled counts appear in the admissions chart below
the ledger rather than as a band cell.

**Rules.**

- **At most eight cells** above the ledger. Cells without a value for a school
  are dropped, not shown empty.
- A sparkline needs at least three QA-passing years; otherwise the cell shows
  the latest value only.
- Missing years break the line; nothing is interpolated.
- A source or definition change (CDS template change, CDS to IPEDS) breaks the
  line and adds a note.
- Combined-campus and sub-institutional filings (`campus-filings.ts`) and
  administrative-unit suppression follow the existing hub rules.
- Values suppressed by any gate are excluded from cells, charts and the
  paragraph.

## Trend charts

Below the documents ledger:

1. **Admissions over time:** applicants, admits and enrolled (indexed or log
   scale), with admit rate and the enrolled share on a second panel. Builds the
   PRD 023 Phase 3 data from the shared projection.
2. **Cost and aid:** IPEDS sticker price and CDS average need-based grant in
   separate panels with their own year axes (IPEDS runs a year behind CDS), and
   the grant labeled "for students receiving need-based aid." Nominal dollars by
   default; an inflation-adjusted toggle names its deflator
   (CPI-U) and base year.
3. **Endowment spending (private colleges only):** shown only after PRD 027
   Phase 2 (`school_endowment_health`, sign-normalized) ships. Any threshold
   line follows PRD 027's UPMIFA wording: some states' statutes presume
   imprudence above 7% on a three-year average; never a federal flag or a
   per-school claim. Public colleges show no endowment chart.

## Summary paragraph

About 60 to 120 words, covering fall 2022 onward, regenerated when a school publishes a new CDS. Code
decides what is true and what matters; text generation only phrases it.

```mermaid
flowchart LR
  A[New CDS release<br/>extracted, gated] --> B[Fact sheet - code<br/>per-source windows, signals ranked]
  B --> C[Writer<br/>LLM or clause composer]
  C --> D[Code checks + judge]
  D --> E{Every claim traced?}
  E -- yes --> F[Hub page<br/>hidden during launch review]
  E -- no --> G[Retry once, then no paragraph]
```

**1. Fact sheet (deterministic).** Per school, from the shared projection:
each metric by year, its change over its own source's window, its position in
a peer bucket, and suppression flags. Each fact carries an id, unit (points,
percent, dollars, count), source and year range, and whether the series is
monotonic.

**2. Signal ranking (deterministic).**

- **Peer buckets:** control (public/private) + Carnegie Basic + selectivity
  band, minimum 20 schools; fall back to Carnegie + control.
- **Change size:** z-scores within the peer bucket, on logit scale for rates
  and log scale for counts, so Harvard's 4.0% → 3.2% registers as a real move.
- **Comparable windows only:** a school's change is compared only with
  changes over the same number of years.
- **Baseline:** default to fall 2022 or later; never anchor on fall 2021 alone
  (COVID and test-optional shock year).
- **Trend breaks and unusual levels** as in rev 1. Cross-source pairs use only
  metrics with real history.

**3. Writer.** The spike runs two writers on the same 20 fact sheets:

- **LLM writer:** ranked signals, fact sheet and `VOICE.md` product-layer rules;
  every number tagged with its fact id.
- **Clause composer:** deterministic sentences in the style of
  `school-summary.ts`.

Anthony picks one from the side-by-side read. If the LLM writer wins, the judge
uses a different provider.

**4. Checks.** Code checks run first and catch what a judge misses:

- Every number matches a fact, with the right **unit**: a rate change is in
  points; "percent" appears only for relative changes of counts or dollars.
- Metric labels match the fact the number came from.
- "Each year," "every year," "steadily" and similar only when the fact's
  monotonic flag is true.
- Dollar trends say nominal or inflation-adjusted.
- Every source mention carries its own year range. "Over the same years,"
  "meanwhile" and similar never join sources with different spans (IPEDS
  typically ends a year before CDS).
- No approximate fractions ("about a third," "3 in 10"): only the rounded
  figures in the fact sheet (34%, 30%), so every number can be checked.
- Need-based grant always names who receives it and never appears in the same
  sentence as sticker price.
- Scorecard figures name the release and the federal-aid caveat.

The judge then reviews each sentence and fails the draft on unsupported
comparisons, causes or motives, predictions, loaded labels ("struggling,"
"elite"), or analytical terms outside the product voice ("yield," "draw
rate," "Carnegie").

**5. Gate and review.**

- **During the hidden launch (Rollout step 4):** every passing draft is stored
  with `public_visible=false` until the 100-paragraph review passes.
- **In steady state:** drafts that pass the code checks and the judge, and
  carry no large-change flag, publish automatically. Failed drafts and
  flagged drafts (very large changes, first paragraph for a school) wait in
  review.
- A small CLI (`tools/insights/review.py`) lists waiting and failed drafts
  with judge notes and supports approve, edit and suppress. A monthly audit
  of 20 random published paragraphs continues. On publish the worker calls `/api/revalidate` for that
school (hub pages otherwise revalidate every 7 days).

**Illustrative example** (invented numbers and school):

> Example College has become harder to get into: it admitted 24% of applicants
> for fall 2025, down 7 points from 31% for fall 2022, while applications rose
> 34% (Common Data Set). Among admitted students, 30% enrolled in both fall
> 2022 and fall 2025. The published in-state sticker price rose from $71,200
> for 2022–23 to $79,800 for 2024–25 (IPEDS, nominal dollars).

## SEO and AI search

- **Server-rendered text** for the paragraph and metric band.
- **Quotable sentences:** school, metric, years, value and source in each.
- **Visible freshness:** "Updated with the 2025–26 Common Data Set" plus the
  date, and `dateModified` on the page's existing `DataCatalog` node (not on
  `CollegeOrUniversity`, which has no such property).
- **Metadata unchanged:** `hubMetadataDescription` keeps its "{School} Common
  Data Set" lead (`school-seo.ts`); the paragraph does not replace it.
- **No new `Dataset` JSON-LD in v1.** Mixed CDS, IPEDS and Scorecard data cannot
  carry one CC BY 4.0 license (ADR 0009), and a `Dataset` block without a
  license field draws a Search Console warning.
- **Scaled-content risk.** Charts and the metric band ship first and carry the
  page's value. The paragraph ships only if the 100-paragraph review finds it
  distinct; the distinctness check compares sentence structure, not only
  openings.
- **Machine access:** add `trends` and `insight` to
  `/api/schools/{school_id}/facts` and the MCP `get_school_facts` tool. Open
  question below on the license for generated text.

## Data, architecture and API

| Piece | Change |
| --- | --- |
| `school_trend_years` table | **Materialized**, built by a Node script in `tools/` that imports the TypeScript gates (pattern: `tools/snapshots/build_public_snapshots.mjs`), refreshed in batch (like `school_browser_rows` and `ipeds_current_facts_cache`); a live view over `ipeds_facts` would exceed PostgREST's 8-second timeout. One row per school, metric and year, with source, year label, unit and gate status. |
| Shared gate | One implementation: `c1-hub-gate.ts`, PRD 031 history and `campus-filings.ts`, imported by the builder, never reimplemented in Python. After the table exists, the hub, `/acceptance-rate` and year pages read it, with a parity test during cutover. Per-metric gates for B22, C9 and H2 defined before their cells show trends. |
| `school_fact_sheets` | JSON fact sheet, ranked signals, input hash, build date. |
| `school_insights` | Text, fact-id tags, writer type and versions, verdicts, `public_visible`, `published_at`. |
| Takedowns | ADR 0008 `participation_status` withdrawals delete or hide fact sheets and insights at once. |
| Insight worker | Job in `tools/` that reads `school_trend_years` (it never recomputes gates), run from the ops runner after extraction for a new canonical CDS year; per-run cost cap and retry with backoff. Same hash, no regeneration. |
| Hub page | New `MetricBand` (replaces `SchoolFactRibbon` content), `SchoolSummary` and `TrendCharts`; reuse `Sparkline`. |
| API and MCP | `trends`, `insight` on `/api/schools/{school_id}/facts`. |

## Success metrics

| Metric | Target | How measured |
| --- | --- | --- |
| Band and charts match other surfaces | 100% agreement | Test comparing band values with `/acceptance-rate` and the year page |
| Check pass rate, first try (if paragraph ships) | 85% or more | `school_insights` verdicts |
| Factual errors after publish | 0 per 100 audited | Monthly audit of 20 random paragraphs |
| Hub pages with a multi-year band | 80% of schools with 3+ gated CDS years | Coverage query |
| Organic clicks to hub pages | Up vs. 8 weeks before launch | Search Console |
| Correction requests | Resolved within 7 days | `/feedback` |

## Rollout

1. **Spike (2 days).** 20 schools, including Harvard, Earlham, Goshen, UNC (a
   public with no endowment draw data), a school with suppressed C1 years, a
   combined-campus filer and a stable school. Build fact sheets and signals,
   then run both writers side by side.
2. **Shared projection and metric band.** Materialized `school_trend_years`
   with the shared gates; merged metric band. No generated text.
3. **Trend charts** for admissions and cost and aid.
4. **Paragraph, hidden.** Generate for eligible schools, review 100 with the
   CLI, tune. Nothing publishes in this step.
5. **Paragraph launch** only if the review passes; from then on, passing
   drafts publish automatically and only failed or flagged drafts wait.
6. **Endowment chart** after PRD 027 Phase 2 ships.

## Risks and open questions

**Risks**

- **A wrong number.** Mitigated by the shared gate, unit-aware code checks,
  hidden rollout, and `/feedback`.
- **Tone that reads as a verdict** to a school's IR office. Product-voice rules,
  banned labels, and quick corrections.
- **Bad source data becomes the headline.** Only gated values enter; very large
  changes need a second source or operator sign-off.
- **Definition breaks** across CDS templates and IPEDS variables.
- **Generated prose that reads as mass-produced.** The paragraph is optional;
  the band and charts stand on their own.

**Open questions**

- [ ] LLM writer or clause composer (decided by the spike)?
- [ ] How is generated text licensed under `DATA_LICENSE.md`?
- [ ] Should sticker price show in-state, out-of-state, or both for publics?
- [ ] Add an IPEDS average net price mapping and backfill later (public in-state
  Title IV vs. private definitions differ)?
- [ ] Exact gates for B22, C9 and H2 before their cells show trends.
- [ ] No pre-publish preview for IR offices (proposed); confirm.
- [ ] Allow a pre-2020 anchor year when a school has one, or keep v1 strictly
  fall 2022 onward?

---

## Amendment A (draft): interpretation and cautions

**Status:** Draft for editorial review, 2026-12-12. Nothing in this amendment is built. It extends
the pipeline above (fact sheet, signals, writer, checks, judge, review); it does not add a second
rules engine. Prompted by an external UX critique (tracking issue #698).

### Why

Today the summary says *what changed*. Families also need *what it means* and *what to be careful
about*, and the current rules forbid both: the writer prompt bans "because", "due to" and "as a
result" (`tools/insights/writer.ts:36`), and the judge fails any sentence that explains a change
(`tools/insights/judge.ts:67-74`). Those bans are right for causes and motives that no data shows.
They also block arithmetic that the data proves.

Bowdoin's published paragraph today (live API, 2026-12-12):

> Bowdoin College's applications rose 50% from 9,376 in fall 2022 to 14,045 in fall 2025, while its
> acceptance rate fell 2.4 points, from 9.2% in fall 2022 to 6.8% in fall 2025. The share of admitted
> students who enrolled went from 59% in fall 2022 to 54% in fall 2025. College Scorecard's 2022–23
> release puts the average net price at $14,398 for 2022–23, counting only students who received
> federal aid.

A reader can't tell from it that Bowdoin admitted *more* students (862 → 957), or that the entering
class stayed the same size (508 → 515). The falling rate and falling enrolled share come from the
counts, and the counts are in the fact sheet already. (The Scorecard sentence's "2022–23" is wrong;
see [PRD 050](050-scorecard-field-provenance.md).)

### Three jobs, three mechanisms

| Job | What it says | Made by | Checked by |
|---|---|---|---|
| What changed | the ranked signals (as now) | writer | code checks + judge (as now) |
| What it means | arithmetic between linked figures: the counts behind a rate, a rate split by round | **code** computes derived facts; writer may phrase them | code checks (numbers) + judge (new rule below) |
| What to be careful about | limits on reading a figure | **code** selects from a fixed caution catalog; text is owner-approved, not generated | trigger tests; no judge needed |

### 1. What it means: derived facts

The fact sheet gains derived facts. Each one is an identity between figures the CDS reports, so it
can be checked as arithmetic:

| Derived fact | Identity | Bowdoin, fall 2022 → fall 2025 |
|---|---|---|
| `admitted_change` | admits behind the acceptance rate (C1) | 862 → 957 (+95, +11%) while applications rose 50% |
| `class_size_change` | first-year enrolled (C1) | 508 → 515 |
| `rate_driver` | acceptance rate = admitted ÷ applications; which side moved more | applications +50%, admits +11% |
| `early_round_split` | rate inside and outside early decision (C21 against C1) | fall 2025: 14.9% of early decision applicants admitted (296 of 1,985); 5.5% of everyone else (661 of 12,060); 31% of admits came through early decision |
| `enrolled_from_admits` | enrolled share = enrolled ÷ admitted | 59% → 54%, with 95 more admits and 7 more enrolled |

Allowed wording joins only figures linked by an identity in this table, and only the way the
identity runs: "admitted 95 more students, but applications grew much faster, so the acceptance
rate fell". Causes outside the arithmetic stay banned: why applications rose, why the college
admitted more, what the college intended.

**Proposed Bowdoin paragraph** (illustrative; every number is in the fact sheet or table above):

> Bowdoin College's applications rose 50%, from 9,376 for fall 2022 to 14,045 for fall 2025. It
> admitted 957 students for fall 2025, 95 more than for fall 2022, but applications grew much
> faster, so the acceptance rate fell from 9.2% to 6.8%. A smaller share of admitted students
> enrolled (54%, down from 59%), and the entering class stayed about the same size: 515 students,
> against 508.

**Changes to the existing stages:**

- **Fact sheet:** add the derived facts with ids, units and the identity they come from; they get
  ranked with the other signals, so a paragraph cites one only when it matters.
- **Writer prompt:** replace the blanket ban on "because / as a result / so" with: use them only
  between figures whose derived fact names the identity; never for anything else.
- **Code checks:** a sentence that uses a linking word must cite two fact ids that share an identity
  (an `identity_id` on the derived fact); otherwise fail.
- **Judge:** split `causal_or_motive` into two rules: `arithmetic_link` (passes when the stated link
  is the identity) and `outside_cause` (fails any reason, motive or strategy not in the facts,
  unchanged from today).

### 2. What to be careful about: a fixed caution catalog

Cautions are not generated. Each is a fixed sentence with a deterministic trigger, written once
and reviewed by the owner, with figures filled from the fact sheet. At most two show per school,
in catalog order. Proposed starting catalog (wording for review):

| id | Trigger | Text |
|---|---|---|
| `test_scores_minority` | latest SAT submit rate under 50% (checked per test; students can send both, so the rates are never added) | "{share} of enrolled students sent SAT scores, so the published SAT range describes only those students." |
| `test_share_moved` | SAT or ACT submit rate moved 20+ points in the window | "The share of students sending test scores changed a lot over these years (SAT: {from} to {to}), so score ranges from different years don't compare directly." |
| `early_round_heavy` | early decision admits are 30%+ of admits | "{share} of admitted students came through early decision. Outside early decision the college admitted {rate} of applicants, below its overall rate." |
| `small_class` | first-year class under 300 | "With an entering class of {n}, a few students can move these rates by several points." |
| `net_price_population` | a Scorecard net price is cited | "Net price is an average for first-time, full-time students who received federal aid{, paying in-state tuition}. Your price depends on your family's finances; the college's net price calculator gives a personal estimate." |
| `sticker_not_price` | a sticker price is cited and no net price is | "The published price is before grants. Many families pay less; the college's net price calculator gives a personal estimate." |

Bowdoin today triggers three: `test_scores_minority` (35% sent SAT scores), `test_share_moved`
(SAT 58% → 35%) and `early_round_heavy` (31% of admits; 5.5% outside early decision against 6.8%
overall). With a two-caution cap in catalog order it would show the two test cautions and drop the
early decision one, which is arguably the more useful. Order and cap are owner decision 5. `net_price_population` reuses the strings from the net
price captions PR, so the two never drift apart.

**Rules for the catalog:**

- Every trigger is a pure function of the fact sheet, with a test per trigger.
- A caution never names a cause, never predicts, and never ranks.
- Adding or rewording a caution is a PR that the owner reviews, like any public copy.
- Before building, count how often each trigger fires across the 258 published schools. Cut or
  tighten any caution that fires on most schools: a warning everyone sees, nobody reads.

### 3. Placement

The paragraph stays where the layout above puts it (after the lead). Cautions sit directly under
it, set apart from the prose, as a short list in `--ink-2` at body size, with a heading the owner
picks (options below). They're also exposed in the API and MCP `insight` object as
`cautions: [{id, text}]`, so agents quote them with the paragraph.

### 4. How it lands without hiding published text

- **Cautions first, alone.** They render outside the paragraph and don't enter `inputHash`, so they
  ship without rewriting any published summary.
- **Derived facts with the PRD 050 regeneration.** Adding facts changes `inputHash` for every school.
  So they ride along with the single regeneration PRD 050 already plans (its step 4, with old text
  kept public until the new one is approved). That way summaries are regenerated once, not twice.
- **Spike before the change.** Rerun the writer on the PRD's 20 spike schools with derived facts
  on, and read them side by side with today's paragraphs before the prompt change goes to all
  schools.

### Owner decisions (editorial direction)

1. **Scope of "what it means".** (a) Arithmetic between linked CDS figures only, as above
   [recommended]; (b) also peer context from the existing peer buckets ("a larger rise than most
   similar colleges"); (c) also outside context such as policy changes, cited from school sources.
2. **Who writes cautions.** (a) A fixed catalog with owner-approved text [recommended]; (b) the
   writer phrases cautions from catalog ids, checked by the judge.
3. **Caution heading.** (a) "Keep in mind" [recommended]; (b) "Reading these numbers"; (c) no
   heading, a muted list only.
4. **Linking words.** (a) Allow "so" and "but ... so" for identity-linked facts only, enforced in
   code [recommended]; (b) keep the full ban and put interpretation only in cautions.
5. **Caution cap and order.** (a) At most two, ordered by a priority the owner sets per caution,
   with the two test cautions merged into one sentence when both fire [recommended]; (b) at most
   two in fixed catalog order; (c) no cap.

### Acceptance criteria (for the implementation PRs)

- Derived facts: each has a unit test showing its identity holds on the fixture schools, and the
  code check fails a sentence that links two facts with no shared identity.
- Cautions: each trigger has a positive and a negative test. Trigger counts over the 258 published
  schools are in the PR body.
- Bowdoin's regenerated paragraph states the admit count, and its cautions follow the order and cap from decision 5.
- No published paragraph is hidden by this change. Public count before and after, from
  `school_insights where public_visible`, is in the PR body.
