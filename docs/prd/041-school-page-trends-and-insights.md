# PRD 041: School page trends and five-year insights

**Status:** Draft (2026-12-04). Nothing built.
**Created:** 2026-12-04
**Author:** Anthony Showalter (with Claude)
**Related:** [PRD 019](019-cds-change-intelligence.md) (change intelligence and the operator review workflow), [PRD 023](023-admission-visualization-upgrades.md) (admission visuals; its Phase 3 trend strip is not built), [PRD 027](027-endowment-financial-health.md) (endowment health facts), [PRD 035](035-calibrated-information-density.md) (information density, hub ribbon sparklines), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## Summary

The school hub page (`/schools/[school_id]`) should answer "what is this
school's story over the last five years?" in one screen. Today it answers
"which files do you have?" This PRD adds three things above the documents
ledger:

1. **A five-year insight paragraph** written by a model from computed facts,
   checked by a second model, and regenerated once per new CDS release.
2. **A sparkline strip** of about eight headline metrics, each with its latest
   value and five-year change.
3. **A small set of trend charts** for admissions, cost and aid, and financial
   health.

Every number on the page, including every number in the paragraph, traces to
a CDS, IPEDS or College Scorecard value already in the database.

## Problem

The hub page lists each year's CDS file and shows the latest year's facts. The
multi-year data already exists, but a reader has to open several year pages
and compare them by hand to see a trend.

- **Readers miss the story.** A family cannot tell whether a school is getting
  more selective, more expensive or financially weaker.
- **The pieces are scattered.** Admissions history lives in CDS extracts,
  endowment draw in IPEDS Finance Part H (FY2020 to FY2024), and earnings in
  Scorecard. No surface puts them side by side.
- **Hub pages read alike.** Thousands of pages share one template and differ
  mostly in numbers, which limits search value.

## Goals and non-goals

**Goals**

- A reader understands a school's five-year direction in under 30 seconds.
- Each school gets its own paragraph: Harvard's should read nothing like
  Earlham's, because their data says different things.
- The paragraph covers admissions, cost and aid, financial health and
  outcomes, and leads with whatever moved most.
- Zero unsupported claims. Every number and comparison in the paragraph is
  checked against the fact list before it ships.
- Hub pages become distinct, citable pages for search engines and AI answer
  engines.

**Non-goals**

- Rankings, grades or "buy/avoid" verdicts on schools.
- Predictions about future admit rates or finances.
- Explaining *why* something changed (policy, leadership, strategy). The
  paragraph reports what the data shows.
- Live, on-request generation. Text is generated in batch and served as static
  content.

## Users and use cases

| Reader | What they want from the hub | What this adds |
| --- | --- | --- |
| Families and students | Is this school getting harder to get into or more expensive? | Admit-rate and net-price trends, plain-English paragraph |
| School counselors | Quick context before advising on a list | Five-year direction across many schools at a glance |
| IR offices | How their published numbers are presented | Source links on every value; a reason to keep CDS current |
| Journalists and researchers | Notable shifts worth a story | Cross-source signals (admissions vs. endowment vs. earnings) |
| Search and AI answer engines | Quotable, dated, sourced facts | Plain sentences with years and sources, structured data |

## Page layout

The new blocks sit between the existing header and the documents ledger, in
this order from top to bottom:

1. **Header** (existing): name, glyph, brand colors, share button,
   `SchoolFactRibbon`.
2. **Five-year story** (new): the insight paragraph, a "Based on CDS 2021–22
   to 2025–26, IPEDS and College Scorecard" line, and a generated date. Hidden
   when no approved paragraph exists.
3. **Trend strip** (new): eight sparkline tiles in a 4×2 grid on desktop and a
   2×4 grid on mobile.
4. **Trend charts** (new): three charts in tabs or stacked sections, collapsed
   below the fold on mobile.
5. **What changed** (existing `WhatChangedCard`, PRD 019): stays as the
   year-over-year detail.
6. **Documents ledger and existing cards** (unchanged).

The ribbon's 3-year sparklines from PRD 035 move into the new strip so the
page does not show two sets of sparklines.

## Charts and sparklines

**Sparkline tiles.** Each tile shows the metric name, its latest value with
year, a five-year sparkline, and the change over the window ("−9 pts since
2021–22"). Tiles link to the year page or the source section.

| Tile | Source | Notes |
| --- | --- | --- |
| Applicants | CDS C1 | Count |
| Admit rate | CDS C1 | Admits ÷ applicants |
| Yield | CDS C1 | Enrolled ÷ admits |
| SAT/ACT submit rate | CDS C9 | Test-optional signal |
| Average net price | Scorecard / IPEDS | Labeled with source and vintage |
| First-year retention | CDS B22, else IPEDS | Source shown on tile |
| Endowment draw rate | IPEDS Finance Part H | FASB filers only, FY2020 on |
| Median earnings, 10 yr | Scorecard | Vintage noted; federal-aid recipients only |

**Trend charts.**

1. **Admissions funnel over time:** applicants, admits and enrolled as lines on
   a log or indexed scale, with admit rate and yield on a secondary panel.
   Reuses PRD 023 Phase 3 data (`school_admission_strategy_years`), which this
   PRD would build.
2. **Cost and aid:** sticker cost of attendance next to average net price and
   average need-based grant, in nominal dollars with an inflation-adjusted
   toggle.
3. **Financial health:** endowment value and draw rate by fiscal year, with the
   5% and 7% draw lines marked (matching the endowment draw-rate recipe).

**Rules for gaps.**

- A tile needs at least three of the five years to show a sparkline; otherwise
  it shows the latest value only.
- Missing years render as breaks in the line, never as interpolated values.
- A change in source or definition between years (for example, retention
  switching from CDS to IPEDS) breaks the line and adds a note.
- Values flagged by extraction QA are excluded from charts and from the
  paragraph.

## Five-year insight paragraph

One paragraph of 90 to 140 words per school, regenerated each time that school
publishes a new CDS. Code decides what is true and what matters; the model
only writes it up, and a second pass checks it.

```mermaid
flowchart LR
  A[New CDS release<br/>extracted, passes QA] --> B[Fact sheet - code<br/>5 years, signals ranked]
  B --> C[Writer model<br/>one paragraph, facts only]
  C --> D[Checks + judge model]
  D --> E{Every claim traced?}
  E -- yes --> F[Publish to hub page]
  E -- no --> G[Retry once, then charts only]
```

A failed check never shows on the page; the school falls back to charts only
and lands in the operator review queue.

**1. Fact sheet (deterministic).** For each school, code builds a JSON fact
sheet: each metric by year, its five-year change, its percentile against a
Carnegie peer bucket, and data-quality flags. Each fact has an id (for example
`f_admit_rate_5yr_change`).

**2. Signal ranking (deterministic).** Code scores what stands out, so each
school's paragraph leads with its own story:

- **Size of change** compared with how much that metric typically moves across
  all schools (a z-score), not raw points.
- **Trend breaks**, such as yield falling after three years of growth.
- **Cross-source pairs**, such as flat applications with a rising endowment
  draw, or net price up while median earnings stay flat.
- **Unusual levels**, such as top or bottom 5% of the peer bucket.

The top three to five signals, with their facts, go to the writer. A stable
school gets a short paragraph saying so, which is a finding too.

**3. Writer.** The writer gets the ranked signals, the fact sheet and the
rules from `VOICE.md`. It tags every number with its fact id; tags are
stripped before display.

**4. Checks and judge.** First, code pulls every number out of the draft and
matches it to a fact (with fixed rounding rules). Then a separate judge model
reviews each sentence against the fact sheet and fails the draft on any of
these:

- A number, year or direction word that does not match its fact.
- A comparison or ranking the fact sheet does not support.
- Cause or motive ("because," "in response to," "to boost rankings").
- Predictions, advice, or loaded labels such as "struggling" or "elite."
- Scorecard earnings presented without the federal-aid and vintage caveat.

**5. Gate.** On pass, the paragraph is stored with the fact-sheet hash, both
model versions and the date. On fail, the writer gets one retry with the
judge's notes; a second fail means no paragraph and an entry in the PRD 019
operator review queue.

**Illustrative example** (invented numbers, Example College):

> Example College drew more applicants and admitted a smaller share each year
> since 2021–22: applications rose 41% and the admit rate fell from 38% to
> 24%. Yield held near 30%. Cost moved the other way for families, with average
> net price up 18% to $31,400, faster than at most similar colleges. The
> endowment draw rate stayed between 4% and 5% each year, below the 7% line
> federal data often flags. Ten years after entry, graduates who received
> federal aid earn a median $58,000, about level with peers.

## SEO and AI search

The paragraph is the first block of unique prose on each hub page, so it
carries most of the search value.

- **Server-rendered text.** The paragraph is in the HTML, not loaded by
  script, so crawlers and AI agents read it.
- **Quotable sentences.** Each sentence names the school, the metric, the
  years and the value, so it stands alone when an answer engine lifts it.
- **Visible freshness.** "Updated with the 2025–26 CDS on Nov 28, 2026" sits
  under the paragraph and in `dateModified`.
- **Structured data.** Add `Dataset` JSON-LD for the trend data (with
  `temporalCoverage` and source `citation`s) next to the existing
  `CollegeOrUniversity` markup.
- **Meta description.** Use the paragraph's first sentence when it fits within
  160 characters, through `hubMetadataDescription`.
- **Distinctness check.** Before publish, compare each paragraph's opening
  against all others; reject near-duplicates so thousands of pages do not read
  as templated.
- **Machine access.** Expose the paragraph and fact sheet in
  `/api/facts/{school_id}` and the MCP `get_school_facts` tool, and list them
  in `/llms.txt`.

## Data, architecture and API

| Piece | Change |
| --- | --- |
| `school_trend_years` view | One row per school, metric and year across CDS, IPEDS and Scorecard, with source, vintage and QA flag. Absorbs PRD 023's `school_admission_strategy_years`. |
| `school_fact_sheets` table | The JSON fact sheet, ranked signals, input hash and build date per school. |
| `school_insights` table | Paragraph text, fact-id tags, writer and judge model versions, judge verdict, `public_visible`, `published_at`. |
| Insight worker | Python job in `tools/`, triggered after extraction finishes for a new canonical CDS year, plus a full re-run after each IPEDS or Scorecard release. |
| Hub page | New `SchoolStory`, `TrendStrip` and `TrendCharts` components; reuse `Sparkline` and the existing chart styles. Static with revalidation on publish. |
| API and MCP | `trends` and `insight` blocks on `/api/facts/{school_id}`; same fields in the MCP facts tool. |
| Operator review | Failed or flagged paragraphs appear in the PRD 019 review workflow. |

The fact sheet is hashed; if a re-run produces the same hash, the existing
paragraph stays and no model call is made.

## Success metrics

| Metric | Target | How measured |
| --- | --- | --- |
| Judge pass rate, first try | 85% or more | `school_insights` verdicts |
| Factual errors found after publish | 0 per 100 audited | Monthly hand audit of 20 random paragraphs |
| Hub pages with a paragraph | 80% of schools with 3+ CDS years | Coverage query |
| Organic clicks to hub pages | Up vs. 8 weeks before launch | Google Search Console |
| AI referrals and citations | Tracked from launch | Referrer analytics, spot checks in answer engines |
| Correction requests from IR offices | Logged and resolved within 7 days | `/feedback` |

## Rollout

1. **Spike (2 days).** Build fact sheets and signal ranking for 20 schools
   across types, including Harvard, Earlham, Goshen, UNC and a small private
   college with a high endowment draw. Write paragraphs by hand from the ranked
   signals to check the signals are interesting.
2. **Charts and sparklines.** Ship `school_trend_years`, the trend strip and
   the three charts. No model calls yet.
3. **Insight pipeline, hidden.** Run writer and judge for all eligible schools
   with `public_visible=false`. Hand-review 100 paragraphs and tune prompts and
   checks.
4. **Public launch.** Turn on paragraphs for schools that pass; add JSON-LD,
   meta descriptions and API fields.
5. **Steady state.** Regenerate on each new CDS release and after federal data
   releases; monthly audit of 20 random paragraphs.

## Risks and open questions

**Risks**

- **A wrong number on a school's page.** Mitigated by code-level number
  matching, the judge, the hidden rollout and a "Spot something wrong?" link to
  `/feedback`.
- **Tone that reads as a verdict.** A paragraph about rising endowment draws
  can feel like an accusation to the school. The banned-language list and
  neutral phrasing rules apply, and IR offices can flag wording.
- **Bad source data drives the story.** An extraction error can become the
  "biggest change." Only QA-passing values enter the fact sheet, and very large
  changes need a second source or operator sign-off.
- **Definition changes over time.** CDS templates and IPEDS variables shift;
  the fact sheet must not compare values across a definition break.
- **Templated feel at scale.** Mitigated by signal-led openings and the
  distinctness check.

**Open questions**

- [ ] Which model pair to use for writer and judge, and should they come from
  different providers?
- [ ] Five CDS years, or five fiscal years for IPEDS finance? They do not line
  up.
- [ ] How to word Scorecard earnings briefly while keeping the federal-aid and
  vintage caveat?
- [ ] Should IR offices be able to preview or comment on their paragraph before
  it publishes?
- [ ] Do we show the paragraph on schools with only IPEDS data (no CDS)?
- [ ] Peer buckets: Carnegie classification alone, or Carnegie plus size and
  selectivity bands?
