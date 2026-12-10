# PRD 049: Personalized College Discovery & `/browse` Modernization

**Status:** Draft rev 2 (2026-12-09) — revised after 3-model review (Opus 5.5, Grok 4.7, GPT-6.2-Sol); ready for implementation in a dedicated worktree.
**Created:** 2026-12-09
**Author:** Anthony Showalter
**Supersedes / Reconciles:** Supersedes [PRD 047](047-custom-lenses-and-black-student-outcomes.md)'s standalone microsite/studio scope (incorporating all of its Step 0 IPEDS findings) and retires the soft-launched single-domain `/discover` pilot ([PRD 026](026-guided-college-discovery.md)).
**Related:** [PRD 010](010-queryable-data-browser.md) (legacy `/browse`), [PRD 015](015-institution-directory-and-cds-coverage.md) (institution directory), [PRD 021](021-ipeds-coverage-layer.md) (IPEDS baseline), [PRD 040](040-data-quality-page.md) (CSV & CC BY 4.0 header contract), [PRD 043](043-school-page-action-row-and-peers.md) (school-page action row & peers), [PRD 044](044-three-prices-not-one-average.md) (three prices), [PRD 045](045-student-experience-and-staying-power.md) (Campus life CDS §F/§I-3), [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) (MCP Surface A), [PRD 048](048-major-aware-match-list-builder.md) (major-aware `/match`), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (derived dataset license), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## Summary

Today, Quadfile's two browsing surfaces underperform:
- **`/browse` ("Compare")** covers only ~578 CDS-filing schools (`school_browser_rows`), opens with numeric cutoff filters (`Min enrollment`, `Max acceptance rate`), and defaults to **`Lowest acceptance rate`** — turning an open-data archive into a mirror of U.S. News (Stanford 3.8%, Harvard 4.2%, Princeton 4.4%…).
- **`/schools`** (currently the primary header nav target) is a flat alphabetical directory of ~751 schools that offers no way to discover colleges by priorities, outcomes, or major — though it serves an important SEO/crawl hub of server-rendered `/schools/[slug]` links.
- **`/discover` (PRD 026)** soft-launched (`noindex`, unlinked) around one hand-authored climate/environment lake and never generalized across majors or student priorities.

This PRD **modernizes `/browse` into Quadfile's primary open-ended college discovery and shortlist studio** (and points the header's `Schools` link to `/browse` while keeping `/schools` alive as a crawlable A–Z directory) — answering the question neither U.S. News nor `/match` answers:

> **"Here is who I am *beyond* my grades and test scores — order 1,600+ U.S. colleges by what matters to me, surface schools I never would have thought of, and enrich my shortlist with verified, source-linked ratios."**

Key design choices — grounded in our completed empirical spike (`scratch/prd047-step0/REPORT.md` & `DISCOVERY_TEST_REPORT.md`) and hardened by three independent reviews:

1. **100% deterministic, zero server-side LLM (no Haiku endpoint):** Users start from **intent-based Starter Presets** (never race-plus-major stereotypes) or combine **hard Must-have filters** with simple **`Off` / `Nice` / `High` priority weights** across 5 verified dimensions — **Community & Outcomes**, **Intended Major**, **Campus Life & Feel**, **Cost & Outcomes**, and **Selectivity & Universe**. Zero LLM API keys, zero server-side intake of sensitive student text, `<10 ms` client-side re-ordering.
2. **Nationwide federal-first scoring (1,608 clean traditional 4-year colleges; 2,122 with specialty/online/tiny toggle):** Breaks out of the 578-school CDS silo by scoring strictly on **universal federal data** (IPEDS `GR`, `EF*A`, `GR*_PELL_SSL`, `C2024_A` completions, `COST1_2024.ROOMCAP`, `EF2024D.STUFACR`, `SFA` institutional grants, `HD`/`IC`/`DRVADM`, plus College Scorecard net price, debt, 10-yr earnings, first-gen, MSI flags). Quadfile's CDS fields (`§F1` housing/Greek, `§I-3` `<20` classes, `§H2A` non-need merit, `§H6` international aid) appear as **source-dated detail badges and opt-in hard filters — never scored with missing-data priors**.
3. **Anti-U.S.-News discovery by default — with no fake numeric grade:** A built-in **Balanced Selectivity** mode (capping `<15.0%` admit schools to max 5 of the Top 20, plus an **"Exclude `<15%` admit schools"** option) breaks the prestige wall. Discovery Mode **hides the raw `0–100` score** on cards — showing rank order, per-axis visual indicators, and exact *"Why it surfaced"* verified ratios, with the underlying fixed-universe percentile math inspectable in an expandable *"How your list is ordered"* drawer.
4. **Transparent, auditable statistics:** Fixed-universe percentiles precomputed at build time (filters never trigger rank reversals), `N < 30` nulled before serialization, continuous group-specific empirical-Bayes shrinkage (`k = 15`) on subgroup graduation rates, **Gap displayed as context only (never scored)** and gated on both sides `N >= 90`, and faculty share kept out of main rows and scoring.
5. **Reuses `/browse?schools=` Compare & preserves Table view:** Pinning 2–25 schools (or opening any existing `/browse?schools=a,b,c` link) opens an as-entered, score-free **Shortlist Briefing** — extending the existing Compare dossier with active federal outcome columns, formula-safe CSV export (`lib/spreadsheet.ts`), `@media print`, and a 1-click **"Copy verified data + prompt for Claude / ChatGPT / Gemini"** button (validated `12/12` across Claude, GPT, Gemini, and Grok in Step 0). Legacy `/browse` power users keep a sortable **`Table`** view toggle (defaulting to user priority order or alphabetical, never lowest acceptance rate).
6. **Zero new production Postgres tables in v1 (Option A — static checked-in dataset):** All 1,608 clean schools pack into a single content-hashed static JSON (`~310–350 KB` gzipped), with the 514 specialty/online/tiny schools in a lazy-loaded sibling JSON file toggled on demand. Regenerated manually / on deploy whenever annual federal releases land or a fresh CDS snapshot is desired — zero weekly cron, zero DB load, and ready for Phase 2 in-memory serving in `/api/mcp` once [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) Surface A ships.

---

## Decisions Locked From Rev 1 Review

| Decision | Locked Choice for v1 | Why |
| :--- | :--- | :--- |
| **Primary nav & `/schools` route** | Keep primary nav label **`Schools`**, pointing to `/browse` (`alsoActiveOn: ["/schools"]`). **Keep `/schools` live** as a crawlable A–Z directory (do **not** 308 `/schools` in v1). Redirect `/discover` → `/browse` (308). | Preserves `VOICE.md` clarity ("Explore"/"Discover" are vague) and protects `/schools`'s 751 server-rendered crawlable `/schools/[slug]` links (`sitemap` priority `0.9`) while `/browse` stays client-hydrated. |
| **Static vs. live CDS overlay** | **Option A: single static checked-in JSON** (annual federal core + CDS snapshot regenerated manually / on deploy), with **CDS excluded from ranking math**. | Zero takedowns in practice (and a redeploy swaps the content-hashed file immediately); keeping CDS out of scoring guarantees snapshot lag or missingness never distorts ranks, with zero cron or API ceremony. |
| **Payload split** | `schools-core.json` (1,608 clean 4-year colleges) + lazy `schools-extended.json` (514 specialty/online/tiny schools loaded only when toggled). Skip Discovery fetch completely on direct `/browse?schools=` loads unless user switches to Discovery. | Keeps initial fetch lean without leaking demographic/major selection over the network (never shard by demographic group or major). |
| **Legacy `/browse` table** | **Keep it** as a **`Table`** view toggle alongside Discovery cards (with SAT, yield, retention, CSV), defaulting to priority order or alphabetical — never lowest acceptance rate. | Zero regression for counselors and power users who rely on sortable tabular comparison. |
| **Show numeric `83.2` score?** | **No — hide it.** Show rank order, per-axis bars/tags, and exact verified ratios; put exact percentile arithmetic inside the *"How your list is ordered"* drawer. | Unanimous across all three reviewers and consistent with [PRD 026](026-guided-college-discovery.md) & [PRD 047](047-custom-lenses-and-black-student-outcomes.md) — prevents screenshots of a fake Quadfile verdict. |
| **Separate pre-build re-rank spike?** | **Skip standalone spike.** Bake a **6-persona sanity-check report** (the 5 original personas + 1 adversarial `"CS + high earnings"` persona) into Step 1 of the production data-build script for founder eyeball verification before wiring the UI. | Core viability is already empirically proven (`scratch/prd047-step0/`); checking the corrected Top-20s as Step 1 of the build takes ~15 minutes without an extra branch cycle. |

---

## Route, Navigation & Information Architecture

### Unifying the Browsing Experience Without Breaking SEO or Bookmarks

| Route / Nav Item | Current State | New State in PRD 049 (v1) |
| :--- | :--- | :--- |
| **`/browse`** | Legacy 578-school CDS table (`Lowest acceptance rate` default) + `/browse?schools=` Compare dossier | **Flagship Discovery & Shortlist Studio** over 1,608 clean traditional 4-year colleges (2,122 with specialty/online/tiny toggle), plus a **`Table`** view switch for sortable raw columns. Opening `/browse?schools=a,b,c` goes straight into **Shortlist Briefing Mode** (preserving existing links, out-of-universe slugs, retired aliases, and PRD 043 peer handoffs without fetching Discovery JSON first). |
| **`/schools`** *(index only)* | Flat alphabetical directory (`sitemap` priority `0.9`, 751 crawlable links) | **Kept live as a crawlable A–Z directory** (linked from footer, `/browse` footer, and sitemap). Adds a compact top banner pointing visitors to `/browse` (*"Looking to narrow schools by outcomes, major, cost, or campus feel? Open Schools Discovery →"*). *(Revisit 308 only if `/browse` later server-renders crawlable school links.)* |
| **`/schools/[school_id]`** & **`/schools/[school_id]/[year]`** | Individual school hubs, stat pages, and CDS year dossiers | **100% unchanged.** Breadcrumbs pointing to `"Schools"` continue to resolve cleanly. |
| **Header Primary Nav (`Nav.tsx`, `nav-links.ts`)** | `Match / Schools (/schools) / API` (`Compare` hidden in `More`) | **`Match / Schools (/browse) / API`**, keeping `alsoActiveOn: ["/schools"]` so both `/schools` and individual school hubs highlight `Schools`. Remove duplicate `Compare` from `More`. |
| **`/discover` (PRD 026)** | Soft-launched `noindex` single-lake pilot | **308 Permanent Redirect to `/browse`** (retiring the unlinked climate pilot cleanly). |

### Two Seamless Modes on `/browse`

#### Mode 1: Discover ("Order Colleges by What Matters to You")
1. **Intent-Based Starter Presets strip (above the fold — zero blank-page paralysis, zero stereotyping):**
   Five 1-click presets named strictly by **family intent / goal** (never combining a race/ethnicity with a major):
   - *"Strong outcomes for students like me"* (opens Community & Outcomes chips **unselected** with a 1-click inline prompt to pick your group, plus Balanced Selectivity)
   - *"An affordable nursing degree"* (Nursing BSN + `$0–$48k` net price + low debt)
   - *"High-earning CS & engineering"* (CS + 10-yr median earnings + net price)
   - *"Aid & support for international students"* (International outcomes + CDS `§H6` aid filter)
   - *"Generous grants & small-city residential campuses"* (Institutional grants + `$75k–$110k` net price + residential + Small city or town + 25–75% admit)
   - Plus **"Start blank"** and **"I already have a list → Search or paste schools"**.
2. **Clean Two-Tier Controls (Hard Filters vs. Priority Weights):**
   Avoid a 4-state control wall (`Off / Nice / High / Must-have` on continuous metrics without defined cutoffs). Separate controls cleanly inside collapsible `<details>` / `<fieldset>` groups:
   - **Hard Filters (predicates — include/exclude only, never re-score):**
     - **Intended Major *(optional plain-English combobox)*:** ~21 audited major concepts in v1 (reusing [PRD 048](048-major-aware-match-list-builder.md)'s concept mappings — e.g., Sport Management mapped to `31.05xx` rather than `31.0504` alone so schools like UNC aren't dropped; full 1,159 CIP-2020 search in Phase 2).
     - **Mission / Affiliation badges:** `HBCU`, `HSI`, `Catholic / Religiously Affiliated` (`IC.RELAFFIL` — explicitly labeled *institutional affiliation, not student religious share*), `Women's College`.
     - **Campus Setting & Size:** `City` (`LOCALE 11–12`), `Suburb` (`21–23`), **`Small city or town (Census)`** (`LOCALE 13, 31–33` — explicitly labeled as Census locale, NOT "College town", so users aren't surprised when Ann Arbor, Charlottesville, or Kenyon fall outside it), `Rural` (`41–43`); size buckets (`Small <3k`, `Mid 3–15k`, `Large 15k+`); Public / Private; U.S. Region.
     - **Selectivity & Universe:** Segmented control defaulting to **`Balanced (max 5 under-15% admit in Top 20)`** · **`Exclude <15% admit schools`** · **`Unconstrained`**; optional admit-rate band presets (`25%–75%`, `50%+`); default-on **`Exclude specialty, online-only & tiny (<250 UG) campuses`** (retains engineering institutes `C21BASIC=28` like MIT, Caltech, Harvey Mudd, Rose-Hulman; excludes for-profits `CONTROL=3` by default).
     - **Optional CDS Detail Filters (opt-in):** `Has published CDS merit aid (§H2A)`, `Has published international aid (§H6 >= $1,000)`, `At least 50% classes under 20 (§I-3)`.
   - **Priority Weights (`Off` · `Nice` · `High` — plain-English segmented radios, no `1×`/`2×` jargon, no auto-renormalizing sliders):**
     - **Community & Outcomes *(multi-select, Core 4 + Asian in v1)*:** `Black students` · `Hispanic / Latino students` · `Pell recipients` · `International (U.S. Nonresident)` · `Asian students`. Selecting a group activates two clean federal axes: **Subgroup 6-year graduation rate** and **Campus community size & share**. *(Deferred to Phase 2: NHPI [only 54 schools `N>=30`], AIAN [137 schools], Veterans `SFAV`, Transfers `OM`.)*
       - **Permanent inline note beside Community chips:** *"Federal records report groups separately, not combined, and do not track religious or LGBTQ+ identity."*
     - **Major Depth:** Scores on log bachelor's completions (`C2024_A`) within the chosen major concept (eliminating the small-school share distortion that put Elon #1 ahead of Michigan). Always displays inline caveat: *"Bachelor's degrees awarded (NCES); confirm first-year direct entry (some fields such as nursing include accelerated second-degree tracks)."*
     - **Campus Life & Feel (universal federal proxies):**
       - `Residential campus` (federal `IPEDS COST1_2024.ROOMCAP / EF2024A.EFTOTLT`, labeled honestly *"housing capacity relative to undergrads (federal)"*, flagging grad-heavy campuses where `grad_share > 35%` and displaying CDS `F.112` alongside when available).
       - `Smaller classes / faculty access` (federal IPEDS `EF2024D.STUFACR` student-to-faculty ratio, `>98%` coverage; CDS `§I-3` `% classes under 20` shown as detail badge when available).
     - **Cost, Grants & Outcomes (universal federal proxies):**
       - Family income bracket net price (`$0–$48k` / `$48k–$75k` / `$75k–$110k` / `$110k+` / `Average`, College Scorecard).
       - `Institutional grant generosity` (federal IPEDS `SFA` institutional grant share & average grant — universal proxy across all 1,608 schools; CDS `§H2A` non-need merit shown as verified detail badge when available, clearly distinguished as non-need merit).
       - `Low student debt` (Scorecard median grad debt).
       - `10-year median earnings` (Scorecard).
   - **Separate "Also Ask Your AI / Visit Checklist (Not in Federal Data)" group *(distinct `<fieldset>`, never mixed with data controls)*:**
     - `Jewish Campus Life` (links to Hillel College Guide & Brandeis CMJS; explains `RELAFFIL=80` limit), `LGBTQ+ Campus Life` (links to Campus Pride Index), `Campus Vibe / Happiness` (links to [PRD 045](045-student-experience-and-staying-power.md) boundaries). Selecting these **never alters the table or ordering**; it shows direct trusted links and appends honest separation rules to the clipboard prompt.
3. **Ranked Discovery Results + Sortable `Table` View Toggle:**
   - **Cards view (default):** Each card shows **Rank #** (labeled *"Ordered by your selected priorities — not a Quadfile grade"* — **no numeric `83.2` score**), school name + `/schools/[slug]` link, state, control, mission badges, admit rate (1 decimal below 20%, e.g., `14.8%`, matching the `<15.0%` cap!), exact **"Why it surfaced" verified ratios with sources & vintages**, CDS detail badges (`§H2A` merit, `§I-3` `<20` classes, `§H6` intl aid when published — no warning badge unless user enabled a CDS filter), expandable **"How your list is ordered"** drawer (showing fixed-universe per-axis percentiles + faculty share `S2024_IS` / `EAP2024` medical-school share, **never in the main card or score**), and a **Pin to Shortlist** button.
   - **`Table` view toggle:** Renders the same filtered rows in a sortable data table (including SAT 25–75, yield, retention, net price, and active federal columns), defaulting to priority order (or alphabetical when no priorities are set — never lowest acceptance rate).
   - **Quick-add search bar above results:** Client-side search across all 2,122 schools to pin any school already on the user's mind alongside discovered schools — **zero `school_id` analytics**.

#### Mode 2: My Shortlist Briefing (Pinned Schools + `/browse?schools=...` Handoff)
When a user pins 2–25 schools or arrives via `/browse?schools=a,b,c`:
- **Extends the existing Compare dossier (`SchoolBrowser.tsx` `?schools=` flow)** rather than rebuilding it from scratch in v1 — keeping effort inside 8–12 days while preserving every existing bookmark, retired alias, and out-of-universe slug.
- **As-entered order by default, ZERO composite score.** Shows raw, source-dated numbers for the active columns (entering cohort years `2016–18 entering classes`, `N`, plain-English small-group wording *"88% of 43 students — small group, a few students either way moves this several points"*, `—` for `N < 30` or suppressed gaps, headcount beside `%` + Two-or-more-races, and source links).
- **Four clean actions:**
  1. **Print / Save PDF** (`@media print` multi-page table + permanent *"What the numbers don't show"* & data-anchored campus-visit questions).
  2. **Download CSV** (imports `csvEscape` directly from `web/src/lib/spreadsheet.ts` — preserving signed negative numbers like `-3.5 pts` while neutralizing formula strings — UTF-8 BOM, clean first-row header per PRD 040, mixed public-domain federal / CC BY 4.0 license note, `n_3yr` & `confidence_tier` columns preserved).
  3. **Copy Verified Data + Prompt for Claude / ChatGPT / Gemini** (100% browser-local; compact ~8 KB TSV/Markdown packet validated `12/12` across Claude, GPT, Gemini, and Grok in Step 0; optional **browser-local free-text notes box** appended *only* to the clipboard prompt — never sent to Quadfile).
  4. **Copy Shareable Shortlist Link** (carries **only** school slugs via `?schools=`; never encodes sensitive identity chips or personal notes).

---

## Ranking Math & Statistical Contracts

Every federal rule below was verified against 2020–2024 IPEDS Access releases (`100.0%` single-year reconciliation, `0` mismatches across 12 `GR` groups, `GR_PELL_SSL`, and 9 `EF2024A` shares):

1. **Fixed 3-Year Entering Window (`2016–2018` = `GR2022–2024`, Access Final/Provisional):**
   - Always label column headers **`2016–18 entering classes`**.
   - Reconcile each latest single cohort year against `DRVGR{year}.GBA6RT*` (`GRTYPE=8` adjusted bachelor's cohort, `GRTYPE=12` 150% bachelor's completers; absent `GRTYPE=12` when `GRTYPE=8` exists = `0` completers). Ignore NCES's `DRVGR2024` metadata typo (empirically proved to be cohort 2018).
   - Drop any school-year where `FLAGS{year}.STAT_GR in (2, 4)` (catches 100% of item-imputed `GRBKAAT`/`GRTOTLT` rows even when Access omits `X*` columns); pool remaining years cleanly with a `"2 of 3 yrs"` note when partial.
   - Hard-fail the build script if NCES adopts OMB SPD-15 race/ethnicity changes across pooled years, OR if any third-party proprietary field (such as a `usn` flag) appears in the output schema.
2. **Pre-Serialization Suppression & Continuous Group-Specific Shrinkage:**
   - **`N < 30` (3-yr pooled):** Raw rate, completers, and gap are **nulled BEFORE JSON serialization** (`TOO_FEW` — never recoverable from client JSON, never floats to the top).
   - **`30 <= N < 90`:** Displayed with plain-English uncertainty (*"88% of 43 students — small group, a few students either way moves this several points"* — **never** `"historical range"` or `"likely between"`).
   - **Continuous empirical-Bayes shrinkage (ordering only):** For every `N >= 30` subgroup cohort, compute the shrunk ordering rate as $\frac{n \cdot r + k \cdot \mu_g}{n + k}$ with **`k = 15`** and **`μ_g` = that group's median graduation rate across the clean 1,608-school universe**. Applying shrinkage continuously removes any cliff at `N=89→90`, and using a group-specific prior avoids unfairly dragging small 90% LAC cohorts toward a flat 65% floor. **Always display the exact unshrunk pooled IPEDS rate** in cards and tables.
3. **Subgroup Gap Displayed as Context Only (Never Scored!):**
   - **Why not scored:** Scoring `(group_rate − rest_rate)` rewards a 40%/40% school (`0` gap) over an 85%/92% school and double-counts own-rate on majority cohorts. Discovery orders on **shrunk subgroup graduation rate**; Gap appears as contextual evidence right next to the rate.
   - **Formula (Race/Ethnicity & International):** $\text{Subgroup Rate} - \frac{\sum (\text{GRTOTLT}_{12} - \text{GR\{GRP\}T}_{12})}{\sum (\text{GRTOTLT}_{8} - \text{GR\{GRP\}T}_{8})}$. Defined inline: *"Difference vs. everyone else in the same entering bachelor's cohort (including international, multiracial, and unknown race)."* Campus overall rate stays in the expanded drawer for College Navigator parity.
   - **True Non-Pell Formula (`GR*_PELL_SSL`, `PSGRTYPE=2`):** Compare `PGCMBAC / PGADJCT` against **`(SSCMBAC + NRCMBAC) / (SSADJCT + NRADJCT)`** — **never `NR` alone** (Step 0 proved `NR`-only inflated gaps by `≥1 pt` at `53.6%` of schools, median `+1.21 pts`).
   - **Clean Gap Gates (Fixes Both HSI & Pell Majority Bugs):**
     - Require **`subgroup_n >= 90` AND `rest_n >= 90`** to publish any gap.
     - Suppress Black gap with mission badge at **`HD.HBCU = 1` or `PBI = 1`** (intra-campus Black-vs-non-Black gap is structurally uninformative at Black-serving institutions).
     - Suppress race/ethnicity/international gap only when **`subgroup_cohort_share >= 75%`** (extreme majority; preserves meaningful gaps at 25–49% HSIs like UCLA/UCSD/UCI/Cal Poly SLO/Texas A&M **and** never suppresses Pell gaps at majority-Pell schools like CUNY Hunter [56.2%] or Lehman [75.4%], where `rest_n >= 90` cleanly governs!).
4. **Fixed-Universe Percentiles & Federal-Only Scoring (Zero `neutral_prior_35` Distortion):**
   - Precompute direction-aware percentile ranks `[0, 100]` at **build time across the clean 1,608-school universe** for every federal scored axis (lower net price / lower debt / lower student-faculty ratio = higher percentile).
   - At runtime in the browser: apply hard filters (include/exclude only — never re-compute percentiles!), then compute the weighted average of active axes (`Nice = 1`, `High = 2`). Missing values on a rare federal column (e.g., an institution lacking Scorecard earnings) are excluded only from that school's active weight if ≥50% of active weight is present; otherwise the school is flagged *"Missing key data for your priorities"* and sorted below complete matches.
   - **CDS fields (`§H2A` merit, `§I-3` `<20` classes, `§H6` international aid `>= $1,000`, `§F.112` housing) are NEVER scored in v1.** Published `$0` merit stays explicitly displayed as `$0 non-need merit (CDS)` (never confused with missing CDS), and `H.6 < $1,000` is filtered out during snapshot export to catch headcount-as-dollar parse glitches (also file a separate extractor bug per `CLAUDE.md`).
   - **Residential divergence guardrail:** When both CDS `F.112` and IPEDS `ROOMCAP/UG` exist and diverge by `>25 percentage points` (e.g., Clemson CDS `8%` vs IPEDS `35%`), display both with source dates and flag *"Campus housing definitions differ"*; cap displayed `ROOMCAP/UG` at `100%` with explicit `grad_share > 35%` caveat when graduate beds inflate the ratio.
   - **Balanced Selectivity (default):** Deterministic display rule preserving rank order while capping schools with `admit_rate < 15.0%` to at most 5 of the Top 20 (labeled *"Showing up to 5 under-15% admit schools in Top 20 · Switch to Unconstrained"*).
5. **Faculty Share Stays Out of Main Cards & Scoring:**
   - Step 0 proved `S2024_IS` covers `85.4%` of 4-year schools and 183 of 210 `MEDICAL=1` universities bundle medical staff (median `36.75%` medical-school share). Faculty share appears strictly in the expanded drawer and exported prompt/CSV with human-readable `"0% (separate medical campus)"` (never `0%_this_unitid`).

---

## Technical Architecture & Data Pipeline

### Build Pipeline (Option A — Zero New Production Postgres Tables)

```mermaid
flowchart LR
  A["NCES IPEDS Access Releases<br/>2022–24 GR, GR_PELL_SSL, EF2024A,<br/>EF2024D, SFA, S2024_IS, EAP2024, HD/IC/ADM/COST1"] --> D["tools/discovery_v2/build_discovery_dataset.py<br/>100% reconciliation, schema & 6-persona sanity gates"]
  B["NCES C2024_A.zip<br/>(PRD 048 concept mappings)"] --> D
  C["College Scorecard + CDS Read-Only Snapshot<br/>(browser_rows, merit_profile, cds_fields F/I/H6)"] --> D
  D --> E["scratch/discovery_v2/audit-report.md<br/>(reconciliation, coverage, 6-persona Top-20s)"]
  D --> F["web/public/data/discovery/v1/<br/>schools-core.{hash}.json (~330 KB gz, 1,608)<br/>schools-extended.{hash}.json (~70 KB gz, 514)<br/>+ manifest.json"]
  F --> G["/browse Client Discovery Engine<br/>(<10ms JS ordering, zero DB load, 100% Python parity)"]
  F -. "Phase 2 (with PRD 046 Surface A)" .-> H["/api/mcp & /api/compare<br/>(in-memory read, zero DB load)"]
```

- **Client loading & caching:**
  - `schools-core.{hash}.json` (`~330 KB` gzipped, 1,608 clean 4-year colleges) is fetched once on `/browse` Discovery mount (`Cache-Control: public, max-age=86400, immutable` keyed by content hash in `manifest.json`), keeping `/browse` HTML/RSC lean and ISR `revalidate = 3600`.
  - `schools-extended.{hash}.json` (514 specialty/online/tiny schools) loads lazily only if the user unchecks `"Exclude specialty, online-only & tiny campuses"`.
  - Direct `/browse?schools=a,b,c` Compare links load only `/api/browse/schools` + the small needed rows without blocking on Discovery UI.
- **Step 1 Verification Gate & Parity Test:**
  - Before wiring UI, `build_discovery_dataset.py` emits a readable **6-persona sanity-check report** (the 5 original personas + 1 adversarial `"CS + high earnings"` persona) under `scratch/discovery_v2/audit-report.md` so we eyeball the fixed Top-20s in 15 minutes (verifying Elon/Michigan, UNC Sport Mgmt, Duke nursing caveat, CUNY Hunter/Lehman Pell gaps, Wellesley precision, and zero `usn` field).
  - Ship a Vitest + Pytest fixture test asserting **100% Top-20 parity** between Python and `web/src/lib/discovery-ranker.ts` across all 6 personas × 3 selectivity modes.
- **Refresh Cadence (Low Ceremony):**
  - Federal IPEDS/Scorecard/`C2024_A` refresh runs annually via the existing `ipeds-release-probe.yml` runbook.
  - CDS snapshot fields (`§F1`, `§I-3`, `§H2A`, `§H6`, admit rates) refresh whenever desired via a single CLI command + normal deploy — zero weekly cron, and any future CDS withdrawal is cleared on redeploy.
- **Phase 2 MCP Integration Path:**
  - Once [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) Surface A ships `compact` + `view`, `/api/mcp` and `/api/compare` read `schools-core.{hash}.json` in memory (matching PRD 042's `early-rounds.json` precedent) with zero Postgres queries.

---

## Accessibility, Privacy & Security

### Accessibility (WCAG 2.1 AA)
- **Native interactive controls:** Priority weights use native `<fieldset>`/`<legend>` + `<input type="radio">` groups with visible focus rings and non-color selected states (new interactive pill variant in `DESIGN_SYSTEM.md`, keeping `.cd-chip` strictly for non-interactive status stamps).
- **Responsive & screen-reader parity (320px & 400% zoom):** Stacked cards on mobile and desktop Discovery view; semantic `<table>` for `Table` view and Mode 2 Shortlist Briefing with named horizontal scroll container, `aria-sort` on active column only, single concise `aria-live="polite"` update on filter/pin change (e.g., *"194 colleges match your filters; showing Top 20 in Balanced mode"*), and `break-inside: avoid` multi-page `@media print`.
- **Palette & Voice (`DESIGN_SYSTEM.md`, `VOICE.md`):** Strict paper/ink/forest palette (zero blue), `--ochre-ink` only on `--paper`/`--paper-2` (never `--paper-3`), plain-English Product-layer copy (zero `GRTYPE`/`SISCAT`/`LOCALE`/`C21BASIC`/`STUFACR` codes on `/browse`; technical definitions live on `/methodology/discovery`).

### Privacy & Security
1. **Honest, accurate privacy contract:**
   - **Zero server-side LLM / zero free-text intake:** Selected priorities, community chips, optional clipboard notes, and pinned shortlists stay **100% inside the browser** against the single static core dataset — no network request reveals which demographic chip or major was chosen.
   - **Shareable URLs carry only school slugs:** Copy-link shares `?schools=a,b,c` only; community chips and personal notes stay in React memory (never `location.search`, `location.hash`, or analytics).
   - **Telemetry & Sentry hygiene:** Update `communityAnalyticsUrl` (`web/src/lib/community-privacy.ts`) and `scrubSensitiveUrl` (`web/src/lib/sentry.ts`) to strip `url.hash` and `schools` where appropriate, with unit tests; do **not** reuse `HeaderSchoolSearch` / `SchoolSearch` (which emit `school_id` to analytics). **Do NOT log `discovery_starter_selected`, demographic chips, pill combos, or school IDs.** Log only coarse, non-joinable UI counters (`discovery_priority_changed`, `discovery_pin_action`, `discovery_copy_prompt`, `discovery_csv_download`) and privacy-safe admit-rate buckets (`<15%`, `15–50%`, `50%+`) on outbound school clicks.
   - **Plain-English disclosure on `/browse` & `/privacy`:** Clicking through to `/schools/[slug]` or opening a `?schools=` URL is a normal HTTP page view, and pasting the copied packet into Claude/ChatGPT/Gemini sends it to that AI provider under their terms.
2. **Export & Prompt Safety:**
   - **CSV formula safety (CWE-1236):** Import `csvEscape` from `web/src/lib/spreadsheet.ts` directly (preserves signed negative numbers like `-3.5 pts` while safely escaping formula strings).
   - **Pre-serialization `N < 30` nulling:** Suppressed cohort numerators/rates are stripped in Python so they never ship in JSON or copy-paste prompts.
   - **Pink-elephant-free prompt template:** Preserve Step 0's `12/12`-passing prompt structure (banning composite grades and reach/target/likely forecasting, replacing `0%_this_unitid` with `0% (separate medical campus)`).

---

## Phased Rollout, Effort & 60-Day Success Criteria

| Phase | Scope | Rough Effort |
| --- | --- | --- |
| **Phase 1: Production Static Pipeline + `/browse` Discovery & Table + Shortlist Briefing (v1)** | 1. Productionize `tools/discovery_v2/build_discovery_dataset.py` (fixed-universe federal percentiles, continuous `k=15` group-specific shrinkage, `N>=90` both-sides gap gate + HBCU/PBI + `>=75%` race majority rules, PRD 048 major concepts, `H.6 >= $1,000` gate, zero `usn` guard, `100%` reconciliation tests, 6-persona sanity report) → checked-in `web/public/data/discovery/v1/`.<br/>2. Build `web/src/lib/discovery-ranker.ts` + Python↔JS parity test.<br/>3. Upgrade `/browse` with **Discovery Mode** (5 intent-named Starter Presets, hard filters + `Off`/`Nice`/`High` federal priority weights, Balanced Selectivity default, score-free cards with *"Why it surfaced"* + *"How your list is ordered"* drawer, client-only quick-add search, Tier C links) + **`Table` view toggle** + **Shortlist Briefing Mode** (extending existing `/browse?schools=` Compare dossier with active federal outcomes columns, `spreadsheet.ts` CSV export, `@media print`, and `12/12`-verified **"Copy verified data + prompt"** with clipboard-only notes).<br/>4. Point primary nav `Schools` → `/browse` (keeping `/schools` live with top Discovery banner + `/discover` 308 redirect), remove duplicate `Compare` from `More`, add `/methodology/discovery`, and ship Sentry/analytics scrubber updates + unit tests. | **8–12 focused days** |
| **Phase 2: MCP Plug-in + Expanded Majors & Tier B (gated on v1 usage)** | Wire `schools-core.{hash}.json` in-memory into PRD 046 Surface A `/api/mcp` & `/api/compare`; expand major combobox to full 1,159 CIP-2020 titles (via PRD 048 2-digit shards); add **Veterans (`SFAV`)** and **Transfer (`OM` + CDS §D)** controls; wire **PRD 043** school-page action row straight into `/browse?schools=`. | **3–5 days (gated)** |

### 60-Day Success & Kill Criteria
Capture a 2-week pre-launch baseline on `/browse` first (historical baseline is low, ~43 visits/week per PRD 043), then evaluate at 60 days using **absolute counts and privacy-safe admit-rate buckets** (zero `school_id` logging):
- **Keep & invest in Phase 2** if within 60 days we observe:
  - `≥ 150` sessions adjusting priorities or filters on `/browse`,
  - `≥ 40` Shortlist Briefing sessions with `≥ 2` pinned schools,
  - `≥ 15` combined prompt copies or CSV downloads, AND
  - Outbound `/schools/[slug]` clicks from `/browse` are **no longer majority `<15%` admit-rate schools**.
- **Re-examine entry & UX** if usage misses those marks after 60 days — keeping the clean static dataset available for `/api/mcp` and school pages regardless.
