# PRD 042: Early Decision Pages and the Quadfile Early Index

**Status:** Ready for execution (rev 2, 2026-12-08) — revised after analytics, codebase, and math review for immediate launch ahead of the December 10–20 decision window.
**Created:** 2026-12-08
**Author:** Anthony Showalter
**Related:** [PRD 031](031-school-stat-pages.md) (early-decision pilot and acceptance-rate stat pages), [PRD 040](040-data-quality-page.md) (CSV download and CC BY license header contract), [PRD 041](041-school-page-trends-and-insights.md) (school hub trends and AI summary narrative), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (CC BY 4.0 derived dataset), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md), [bolewood/quadfile#651](https://github.com/bolewood/quadfile/issues/651)

---

## What changed in rev 2 (launch-day review)

- **Timeline pulled forward to launch December 8–11 instead of December 17.** `quadfile.org` is already live and indexed (removing the December 15 domain-switch blocker). Shipping the **Quadfile Early Index** before peak December 11–16 decisions puts the hub in front of journalists while they are filing early-round stories, rather than after.
- **Analytics baseline corrected.** Replaced the "~2,000 real unique visitors on Dec 7" figure with the verified bot-filtered baseline (~1,468 total visitors and ~250–300 clean Google organic visitors/day; earlier 2,000+ days included the `/feedback` spam wave fixed in `#644` and a Dec 5–6 desktop-Chrome burst).
- **Early Index math caveat fixed and top-5 PDF verification added.** Corrected the EA-in-the-denominator explanation (blending EA into non-ED can move the ratio in either direction depending on EA vs. RD rates) and added a mandatory pre-launch PDF audit on the top 5 rows (especially Northeastern at 11.2x).
- **Codebase contracts specified for fast execution.** Curated Layer 2 + Layer 3 announcements live in git under `data/early-rounds/` (matching `data/scholarships/`) so every verified December update triggers an instant Vercel redeploy past the 7-day ISR cache; existing `early-decision-pilot.ts` gates are relaxed; EA/REA/SCEA-only schools get plan-aware titles/H1s and a `/early-action` route sharing the same component.
- **All four open questions resolved.** Single canonical `/early-index` hub with a separate EA/REA section; all four metrics shown together on every row; watcher covers all 63 schools; journalist-ready CC BY 4.0 CSV download + "Last verified" stamp added to the hub.

---

## Summary

Quadfile will ship an early-round subpage for every selective school where applying early matters, plus a branded hub ranking, the **Quadfile Early Index** (`/early-index`). Each school subpage stacks four layers: multi-year Common Data Set (CDS) history, a sourced box of last December's announced numbers (Class of 2030), a live slot for this December's announcements (Class of 2031), and a bidirectional link to the Index.

The timing is set by the calendar. Most selective schools release first-round early results between December 10 and 20, and searches for each school's early numbers spike in that window. Quadfile's clean organic search baseline is growing steadily (~250–300 clean Google organic visitors/day, ~67 mobile Google organic/day, and 59 AI-search referrals in Dec 1–8), so pages shipped and indexed today (December 8–10) can capture peak decision-week search demand and journalist links.

## Goals and non-goals

Goals:

- Ship early-round subpages starting **today (December 8)**, covering all in-scope schools before the December 2026 announcement window peaks (December 11–16).
- Launch the **Quadfile Early Index** (`/early-index`) by **December 10–11** as a single, citable hub designed to earn backlinks from journalists, counselors, and AI answer engines.
- Become the most trusted source for early admit rates by labeling exactly what each number counts (QuestBridge, in-state, combined rounds) and linking directly to the primary source.
- Turn transparency gaps (schools that publish nothing in December) into honest, structured content instead of empty states.

Non-goals:

- Predicting any individual applicant's chance of admission.
- Fully automated publishing of new announcements: a human confirms every December number and footnote before it goes live.
- Covering schools where early rounds do not materially change admissions dynamics (open-admission and most rolling-admission schools).

## Users and competitive landscape

Primary readers are high school seniors and parents awaiting December decisions, juniors deciding whether to apply early next fall, and counselors who quote early rates to families. Higher-education journalists covering decision season (*Inside Higher Ed*, *Chronicle of Higher Education*, *Higher Ed Dive*, *New York Times*) are a high-leverage secondary audience and the likeliest source of authoritative backlinks.

The main competitor is the [College Transitions early-results tracker](https://www.collegetransitions.com/blog/early-decision-acceptance-rates/), launched December 3, 2026. It records sourced Class of 2030 numbers for 26 colleges and adds Class of 2031 results as they arrive. Quadfile's edge:

- **Coverage.** College Transitions covers 26 schools and barely touches liberal arts colleges; Quadfile's tracker already covers 63.
- **History underneath.** Every Quadfile page sits on multi-year Common Data Set early-round data, so a school that withholds December announcements still gets a substantive, sourced page.
- **Accuracy.** College Transitions lists Williams as having no December figures, whereas [The Williams Record](https://williamsrecord.com/471370/news/college-admits-25-2-percent-of-early-decision-applicants-to-class-of-2030/) reported 258 admitted from 1,023 (25.2%).

Other sites (Oriel Admissions, AdmissionSight, Ivy Coach, Crimson Education) publish per-school early-rate articles with conflicting figures and no footnotes explaining what is counted.

---

## Layer 1: the school's early-round subpage

Each in-scope school gets an early-round subpage under its school hub, parallel to the existing `/acceptance-rate` trend pages (`PRD 031`).

### Routing and plan-aware naming (codebase contract)

The existing pilot at `web/src/app/schools/[school_id]/early-decision/page.tsx` hardcodes `"early decision acceptance rate"` in its `<h1>` and metadata, and `web/src/lib/early-decision-pilot.ts` excludes REA/SCEA schools while requiring a school-written C21 details note. To cover all 63 schools cleanly without misleading counselors or search engines:

- **Binding ED schools (ED, ED I/II, and ED + EA hybrids):** serve at `/schools/[school_id]/early-decision`.
- **EA / REA / SCEA-only schools** (Harvard, Yale, Princeton, Stanford, MIT, Georgetown, Notre Dame, Georgia Tech, UGA, etc.): serve at `/schools/[school_id]/early-action` via a thin route wrapper sharing the exact same page component and data loader.
- **Plan-aware copy everywhere:** `<title>`, `<h1>`, meta description, and breadcrumb label must match the school's actual early plan (e.g., `"Harvard Restrictive Early Action (REA) acceptance rate"`, `"Georgia Tech Early Action acceptance rate"`, `"Duke Early Decision acceptance rate"`). Never render `"early decision"` on an EA/REA/SCEA-only school.
- **Relaxed eligibility gate:** Remove the `early-decision-pilot.ts` requirement for a school-written C21 details note (`edEligibility`), and allow degraded / announcement-only rendering when a school is REA/SCEA-only or temporarily held out of CDS charts pending `#651` data fixes.

### Multi-year CDS core

Where C21/C1 data exists, the page's core displays:

- **Early decision applicants and admitted (`C21`)**, giving the ED admit rate per year.
- **Total applicants and admitted (`C1`)**, giving the non-early-decision rate: `(total admitted − ED admitted) ÷ (total applicants − ED applicants)`.
- **Early decision share of all admits (`ED admitted ÷ total admitted`)**, showing how much of the admitted class is filled early.
- **Early action offered (`C22`)**, surfaced as a plan badge: `ED`, `ED I/II`, `EA`, `REA`, or `SCEA` (plus new-for-2026–27 plan-change callouts where applicable).

Requirements:

- Show a multi-year chart when at least 3 CDS years from the last 5 are available; with fewer, display the available years as a clean table.
- Every CDS figure links directly to its archived source document and canonical year.
- Show a visible `"Last verified: YYYY-MM-DD"` freshness label and populate `dateModified` in structured data.
- Where PRD 041's school summary paragraph is active, append an early-round sentence when the ED/non-ED gap is notable (can follow in Wave 2 if it would delay Dec 8–10 shipping).
- Schools with REA/SCEA/EA only (Harvard, Yale, Princeton, Stanford, MIT, Georgetown, etc.) render Layers 2 and 3 prominently alongside overall C1 admission trends, with an explicit note that the Common Data Set does not report Early Action / REA applicant counts.

---

## Layer 2: last December's announcement box (Class of 2030)

A curated box shows what the school announced in December 2025 for the Class of 2030. Duke's release is the editorial model: Duke Today led with 847 admits, the application count was added later, and the 847 included 116 QuestBridge matches—so the rate is **13.8%** as Duke reports it and **11.9%** for ED alone.

Box fields:

| Field | Notes |
| --- | --- |
| Release date | Exact date where stated, otherwise month/year |
| Plan | `ED`, `ED I`, `EA`, `REA`, `SCEA`, or residency-specific round (e.g., `EA 1 (Georgia residents)`) |
| Applications | Blank (`—`) if not released |
| Admitted | Blank (`—`) if not released |
| Early admit rate | Calculated by Quadfile from counts, or the school's own rounded figure, explicitly labeled |
| Footnote | What the numbers include (QuestBridge matches, in-state only, ED I + II combined, deferred pool notes) |
| Change from prior year | Only when both years are strictly like-for-like |
| Source | Direct link + source type badge (`Admissions / Newsroom` or `Student paper`) |

Sourcing rules:

- **Primary sources only:** the school's own newsroom/admissions office first, then its student newspaper (often non-`.edu`, e.g., Duke's *Chronicle*, *The Williams Record*), explicitly labeled on the box.
- **Zero consultant or aggregator figures.**
- **Honest non-disclosure states:** A school that released nothing displays an explicit status—`"Did not publish"`, `"Withheld"`, or `"Combined rounds only (February)"`—with the date checked and a pointer to the CDS history below. In the research for this PRD, only 12 of 63 schools published full December figures, making transparent non-disclosure the norm.

The researched baseline for all 63 schools, with sources, is in the [Early Round Tracker](https://claude.ai/artifact/PpdVt56xUTgkmYjAicPxY2).

---

## Layer 3: the Class of 2031 watcher & curated git store

### Storage and cache invalidation (codebase contract)

`early-decision/page.tsx` currently sets `export const revalidate = 604800` (7-day ISR cache), which would violate the 24-hour freshness target if announcements were edited only in Supabase without explicit revalidation.

- **Store curated Layer 2 (Class of 2030), Layer 3 (Class of 2031), and watcher source URLs in versioned files under `data/early-rounds/`** (following the `data/scholarships/` and `data/watchlists/` pattern in `CLAUDE.md`, validated by a schema test in CI).
- **Instant cache bust on publish:** Merging/pushing a confirmed Class of 2031 update to `main` triggers a fast Vercel production deploy that rebuilds static pages immediately with a full git diff audit trail and zero new database migrations.
- When Supabase CDS fixes (`#651`) land separately, run `python tools/ops/revalidate_pages.py --all` (or set `revalidate = 3600` on early-round pages during December 8–23).

### Daily watcher workflow (all 63 schools)

Scope decision: **watch all 63 schools**, not only the 12 that announced last year. Checking 63 feeds daily is cheap, and the highest-value scoops come from newly announcing schools (UF, FSU, USC's new ED rounds) or student newspapers reporting figures that an admissions office officially withheld.

1. Store each school's `newsroom_url` and `student_paper_url` in `data/early-rounds/`.
2. From December 8 to 23, run a lightweight daily check across all 63 schools (and higher frequency on known release dates below).
3. Flag new posts mentioning `"early decision"`, `"early action"`, `"restrictive early action"`, or `"Class of 2031"`.
4. Extract candidate release date, applications, admits, and source URL into a local review queue (`scratch/early-watcher/`).
5. A person verifies the primary post, writes the footnote, updates `data/early-rounds/`, and deploys.
6. If a school has not announced by December 23, the Class of 2031 slot shows `"Not announced"` with `"Last checked: Dec 23, 2026"`.

Known dates and results so far (December 2026):

- **Georgia Tech (EA 1, Georgia residents):** released December 4, 2026 — 2,900 admitted of 9,810 (29.6%).
- **University of Georgia:** in-state EA November 20; out-of-state EA December 11.
- **Johns Hopkins (ED I):** December 11 (scheduled).
- **University of Florida (first-year ED):** by December 11.
- **Florida State (first-year ED):** December 17.
- **UChicago (ED I and EA):** mid-December.
- **WashU (new Early Action round):** by December 23.

Plan changes this cycle to call out explicitly on school subpages and the hub: **Florida** and **Florida State** added binding ED, **USC** added ED alongside EA, and **WashU** added EA.

---

## Layer 4: the Quadfile Early Index (`/early-index`)

The **Quadfile Early Index** is a single canonical hub ranking where binding Early Decision changes the odds most, linking out to every school's early-round subpage (and linked back from every school hub, `/acceptance-rate`, and `/early-decision`/`/early-action` page).

### Formula

```latex
\text{Early Index} = \frac{ED_{admitted} / ED_{applicants}}{(Admitted - ED_{admitted}) / (Applicants - ED_{applicants})}
```

### Hub layout and required columns

Always display **all four metrics side-by-side** on every ranked row so readers see both the multiplier and the underlying odds:

| Column | Notes |
| --- | --- |
| Rank & School | Links to `/schools/[school_id]/early-decision` |
| **Early Index** | `ED rate ÷ non-ED rate` (e.g., `5.7x`) |
| **ED admit rate** | Raw C21 rate + counts tooltip/secondary line |
| **Non-ED admit rate** | `(C1 admitted − C21 admitted) ÷ (C1 applied − C21 applied)` |
| **ED share of admits** | `C21 admitted ÷ C1 admitted` (the figure journalists quote most alongside the ratio) |
| **CDS year & source** | Canonical year + direct link to archived CDS source |
| **Dec 2026 status** | Live badge (`Class of 2031 announced`, `Withheld`, `Pending`) |

- **One hub URL, two clear sections:** Concentrating all links on `/early-index` avoids splitting backlink authority.
  1. **Primary ranked table:** Binding Early Decision schools with verified CDS C1/C21 data (37+ schools at launch, growing as `#651` fixes land).
  2. **Second section on the same page — Early Action & Restrictive Early Action Schools:** Harvard, Yale, Princeton, Stanford, MIT, Georgetown, Notre Dame, Georgia Tech, UGA, etc., showing announced Class of 2030 / Class of 2031 figures and links to `/schools/[school_id]/early-action`, explicitly labeled as **not ranked by CDS ratio** because the Common Data Set does not collect EA/REA counts.
  3. **Transparent holdout footer:** Explicitly lists schools temporarily excluded pending `#651` verification (e.g., Duke, Penn, UVA, Cornell, Wake Forest, Middlebury, Colby, and bad-year rows) with a link to the public issue.

### Mandatory pre-publish PDF audit

The draft Index built from Quadfile CDS data for 37 schools is in the [Early Round Tracker](https://claude.ai/artifact/PpdVt56xUTgkmYjAicPxY2), with top five **Northeastern (11.2x), Dartmouth (5.7x), Barnard (5.2x), Tulane (5.1x), and Tufts (3.8x)**, and Rice, Trinity, and Lafayette at the bottom.

**Pre-launch gate:** Before publishing `/early-index`, hand-verify the **top 5 rows** (especially **Northeastern at 11.2x**, nearly double #2) against the archived source PDFs to confirm C1 and C21 count the exact same campus/program population (e.g., N.U.in, Global Scholars, Oakland campus). Any school whose C1 and C21 scopes mismatch must be footnoted or held out until reconciled.

### Required caveats (displayed directly on `/early-index`)

- **Pool composition:** Early pools include recruited athletes, legacies, and QuestBridge matches, so the raw ratio overstates the boost any single unhooked applicant receives.
- **Schools with both ED and EA:** At schools that also run Early Action (e.g., Northeastern, Tulane, Villanova, UChicago), the non-ED denominator blends EA and RD applicants together, so the ratio compares ED against all non-ED applicants rather than RD alone (which can shift the ratio up or down depending on the school's EA rate relative to RD).
- **Mixed CDS vintages:** The Index uses each school's latest verified Common Data Set year, which differs by school; the canonical year is shown on every row.
- **Data integrity holdouts:** Rows with suspect or missing C21 counts (`#651`) are held out rather than guessed.

### Journalist & citation features (backlink lever)

- **1-click CSV download (CC BY 4.0):** Header on row 1, following PRD 040's license `Link` header contract, including `school_id`, `school_name`, `early_index`, `ed_rate`, `non_ed_rate`, `ed_share_of_admits`, `cds_year`, `cds_source_url`, `dec_2025_status`, `dec_2026_status`, `announcement_source_url`, and `footnote`.
- **Visible `"Last verified: YYYY-MM-DD"` stamp** and a compact copyable `"Cite this table"` attribution line (`Quadfile Early Index, CC BY 4.0, https://www.quadfile.org/early-index`).

### Naming & trademark check

`"The Early Edge"` was dropped due to an admissions consultancy course trademark claim. Always brand publicly as **"Quadfile Early Index"**; run a quick USPTO Trademark Search for `"Early Index"` before publishing `/early-index`.

---

## Data requirements and known issues (`#651`)

The Index and Layer 1 charts require four CDS fields per school-year: `applied`, `admitted`, `ed_applicants`, and `ed_admitted` (with source document and canonical year).

Issues filed in [bolewood/quadfile#651](https://github.com/bolewood/quadfile/issues/651):

1. **Unknown school IDs return empty rows (`compareSchools` in `web/src/lib/public-data.ts`).** Mistyped slugs looked like real schools with missing data; must mark unresolved IDs explicitly (`found: false` / `unknown_school_ids`) and never fail a whole batch on one bad ID.
2. **Field dictionary error (`web/src/lib/public-data.ts:293`).** `wait_list_offered` cites `C.2101` (early decision) instead of `C.202` (wait list).
3. **`ed_offered = false` for binding-ED schools:** `uchicago`, `nyu`, `pomona-college`, `bryn-mawr-college`, `denison-university`, `university-of-richmond`, and `cornell` (which also shows an implausible `ed_admitted: 10057`).
4. **Missing ED counts where ED is offered:** `duke`, `upenn`, `uva` (2024–25), `wake-forest`, `middlebury` (admits only), and `colby` (no admissions data).
5. **Bad canonical years:** `carnegie-mellon` and `lafayette-college` labeled `2026-27`; `vanderbilt`, `boston-university`, and `swarthmore` have `unknown` years.

**Launch rule:** Items 1 and 2 are small code fixes and ship today. Items 3–5 are fixed in parallel where fast; any school still affected at hub launch is cleanly held out of the ranked table (with an explicit holdout note) while its subpage serves Layers 2 and 3.

---

## Rollout plan (same-day start, Dec 8–23)

1. **Today — December 8 (Wave 1 launch):**
   - Fix `#651` items 1 & 2 (unknown-ID handling + `wait_list_offered` field dictionary).
   - Seed `data/early-rounds/` from the 63-school Early Round Tracker (Class of 2030 baseline + Georgia Tech Class of 2031 EA 1 result + newsroom/student-paper URLs).
   - Update `web/src/lib/early-decision-pilot.ts`, make `early-decision/page.tsx` plan-aware, add `/schools/[school_id]/early-action` wrapper for EA/REA/SCEA-only schools, and wire hub/acceptance-rate internal links + sitemap entries.
   - Publish Wave 1 subpages: the 12 full-announcement schools first + all clean CDS-backed schools from the 63-school list; submit updated sitemap in Google Search Console.
2. **December 9–10 (Index audit + full 63-school coverage):**
   - Run USPTO Trademark Search for `"Early Index"`.
   - Complete the top-5 PDF verification (especially Northeastern `11.2x`), fix fast `#651` rows (bad years + top-profile missing ED counts like Duke/Penn/UVA/Cornell where source PDFs are clean).
   - Publish remaining subpages so all 63 in-scope schools are live and indexed before December 11.
3. **December 10–11 (Quadfile Early Index launch — ahead of peak Ivy/top-30 decisions):**
   - Ship `/early-index` with ranked ED table, EA/REA section, required caveats, transparent `#651` holdout list, CC BY 4.0 CSV download, and internal links from all 63 subpages and school hubs.
   - Share cleanly with higher-ed journalists / relevant communities once live and verified.
4. **December 10–23 (Live Class of 2031 window):**
   - Run the daily watcher across all 63 schools (higher cadence on Dec 11, 15, 17, 18); verify and publish confirmed Class of 2031 announcements via git commits to `data/early-rounds/` within 24 hours.
5. **February 2027:**
   - Add combined ED I + ED II releases (Vanderbilt, Bowdoin, Swarthmore, etc.) and refresh `#651` schools as new 2025–26/2026–27 CDS files arrive.

---

## Success metrics

Measured from **December 8, 2026 to January 15, 2027**, against the bot-filtered early-December baseline (~1,468 total visitors/day on Dec 7; ~250–300 clean Google organic visitors/day; ~67 mobile Google organic/day; 59 AI-search referrals/week):

| Metric | Target |
| --- | --- |
| In-scope early subpages indexed in Google Search Console | All 63 live by Dec 10; indexed before Dec 15 |
| Organic + AI-search visits to early subpages and `/early-index` | Benchmark set after first 7 clean days (Dec 8–15) |
| Class of 2031 announcements published within 24 hours of release | ≥ 90% of announcing schools in the 63-school set |
| Published December figures later found wrong or mislabeled | Zero |
| Backlinks / citations to `/early-index` | First referring domains from higher-ed press, counselors, or AI search |

---

## Pre-launch checklist & risks

Pre-launch gates:

- [ ] Run USPTO Trademark Search for `"Early Index"` (brand publicly as **Quadfile Early Index**).
- [ ] Hand-verify top 5 Index rows (especially Northeastern `11.2x`) against archived CDS source PDFs.
- [ ] Fix `#651` items 1 & 2 before Wave 1 deploy.
- [ ] Verify EA/REA/SCEA schools render plan-accurate `<title>`, `<h1>`, and `/early-action` URLs with zero `"early decision"` mislabeling.

Risks:

- **Wrong or mislabeled numbers on day one.** Announcements routinely blend QuestBridge, in-state pools, or multi-campus admits; one sloppy figure undercuts the entire trust pitch. Mitigated by human verification, mandatory footnotes, and primary-source links.
- **Data fixes slip (`#651`).** If Duke, Penn, UVA, or Cornell aren't repaired by December 10–11, launch `/early-index` on time anyway, hold them out cleanly with an explicit note, and promote them as soon as verified.
- **Ratio misinterpretation.** Showing `ED admit rate`, `Non-ED admit rate`, and `ED share of admits` beside `Early Index`—plus inline pool-composition caveats directly on `/early-index`—prevents readers from treating the multiplier as an individual odds guarantee.
