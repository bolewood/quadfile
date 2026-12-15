# PRD 051 · Library Redesign (Student & Family Research Experience with Full Source Parity)

**Current scope (14 December 2026)** — The owner accepted the Library design through RC2 (`cccbc1a`). The Product Director owns bounded corrections, acceptance and readiness. Launch awaits the verified Scorecard repair. The owner approved direct release to main with targeted verification and immediate production checks. The acceptance ledger and subsequent candidate evidence supersede historical estimates and phase stops.

**Historical status:** **Phase 2 Authorized** (`D1 A`, `P1-H A`, `P1-M A` with amendments · 2026-12-13). Reconciled `origin/main` through `2fde0c8` (`Fix C9 submit shares`, `#750` — touches year/ribbon/FieldsView/trend-gates only; does not conflict with Phase 2 Foundation or Homepage files, carried into Phase 3).  
**Owner:** Anthony (product decisions) · Orca (worktree, implementation, QA verification)  
**Dedicated Sprint Branch / Worktree:** `library-redesign` at `/home/santhonys/orca/workspaces/quadfile/library-redesign`  
**Base SHA (`origin/main`):** `2335325c19da8b1c0c4df814ef61fee7036fd622`  
**Design Handoff Baseline / Prototype Commit:** `d7fc7a3bd657051a260d73bf11f1a86aa881f7ed` / `3303e30e5d9d0b8e8c91fc22b2fa4ab3af632a8`  
**Supporting Phase 0 & Phase 1 Packet:**  
- [Decision Memo](../plans/prd-051-library-redesign/00-decision-memo.md)  
- [Parity Ledger (62 rows)](../plans/prd-051-library-redesign/01-parity-ledger.csv)  
- [Routes & Assets Inventory (97 entries)](../plans/prd-051-library-redesign/02-routes-inventory.csv)  
- [QA Baseline](../plans/prd-051-library-redesign/03-qa-baseline.md)  
- [Proposed Tracking Issue (Unpublished Draft)](../plans/prd-051-library-redesign/04-tracking-issue.md)  
- [Independent Challenge Appendix](../plans/prd-051-library-redesign/05-independent-challenge-appendix.md)
- [Phase 1 Foundation Proposal](../plans/prd-051-library-redesign/06-phase1-foundation-proposal.md)
- [Phase 1 Return Memo](../plans/prd-051-library-redesign/07-phase1-return-memo.md)
- [Phase 2 Return Memo](../plans/prd-051-library-redesign/08-phase2-return-memo.md)
- [Phase 2 QA & Mobile Skip Audit](../plans/prd-051-library-redesign/09-phase2-qa-and-skip-audit.md)

---

## 1. Outcome, North Star & Authorized Design Direction (2026-12-13)

A high school student can start with a plain question, see what a number measures, and open the school's original report. A parent can follow real prices and compare colleges side by side without falling into false precision or marketing spin. A high school counselor, journalist, or institutional researcher can still retrieve exact CDS vintages, share lists, export audit-safe spreadsheets, and query open API/MCP/snapshot contracts.

**North star & redesign mandate:** We are undertaking a **meaningful visual and experiential redesign** modeled on the **Option A Library prototype** (warmth, editorial character, typography, generous whitespace, and hierarchy) rather than a conservative reskin of existing widgets. Existing visual presentation is *not* treated as an immutable constraint. Production remains strictly authoritative for shipped capabilities, factual definitions, data behavior, privacy, licensing, source access, accessibility, and URL/API contracts.

### Explicit Decisions & Permissions (`P1 A`, `N1 B`, `V1 B`, `D1 A`, `P1-H A`, `P1-M A`)
- **`P1 A` (School Profiles):** Preserve all 8 metrics, institutional metadata, SEO intent, rich multi-series charts, historical data, chart controls, exact tables, original-source access, and 1-click latest valid original file in the header. **Explicit permission to evolve the visual presentation, grouping, and prominence of the 8 metrics** (preserving all 8 without requiring the old uniform 8-cell box) with **zero empty ED real estate** on colleges without ED. Phase 3 must demonstrate Bowdoin, Purdue, and a genuinely sparse college.
- **`N1 B` (Navigation & Homepage):** Preserve Browse, Match, conditional Shortlist, More, cross-school search, `/schools` A–Z, Early Index, `/scholarships`, and existing research destinations, plus the capabilities of Homepage Bands 3–5. **Redesign Bands 3–5 layout, density, and visual hierarchy cleanly** so students and parents get the prototype's welcoming front door without equal-weight element stacking; counselors/journalists/developers still find secondary destinations easily.
- **`V1 B` (Voice & Design System):** Hybrid editorial voice (expressive invitation on Home, plain task-oriented utility H1s, precise analytical wording, restrained italics, universal `tabular-nums`, accessible contrast). **Deliver Phase 1 side-by-side real-component comparison (`/ink-lab/library`)** before broad rollout across templates or rewriting `web/DESIGN_SYSTEM.md` / `web/VOICE.md` / global `:root` tokens.
- **`D1 A` (Global Foundation Graduation — Phase 2):** Graduate canonical Library tokens into `web/src/app/tokens.css`, update `web/DESIGN_SYSTEM.md` and `web/VOICE.md`, test representative existing public templates before/after activation for unintended contrast/chart/table/focus/layout regressions, keep operator surfaces (`/pipeline-observation`, `/data-quality`, `/usage`) strictly isolated, and never shrink already-small supporting typography to fix layout issues.
- **`P1-H A` (School Masthead — Carry Forward to Phase 3):** Approve paper-first folio + institutional ink stripe. Move technical identifiers (IPEDS ID, Carnegie codes) out of primary family-facing metadata while keeping them available to researchers; foreground meaningful institutional characteristics; prefer `"View original report"` with year and accurate file type adjacent; never imply a federal directory record is an original institutional CDS; preserve existing SEO terminology (`{name} Common Data Set`) in natural prose; recompose mobile (`375×812` including global nav) so school name and acceptance rate (when available) appear without scrolling, without shrinking text or hiding essential qualifications.
- **`P1-M A` (Metrics & Cautions — Carry Forward to Phase 3):** Approve 4 primary + supporting metrics; elevate Early Decision visually when binding ED is available (`0` empty ED real estate when absent, retain no-causal-inference & no-subtraction rules); preserve the reading-glasses + amber caution motif; keep a concise, meaningful caution visible and fold only explanatory detail (never fold essential warnings into generic `"Read methodology & cohort notes"` or nest duplicate `Keep in mind` headings); replace interface-description labels (`"8 metrics"`, `"every cell carries its own source & year"`) with family-facing language.
- **Data, Copy & Evidence (All Phases):** Strictly separate illustrative comparison fixtures from production copy; review Purdue/Goshen descriptions, Goshen CTA, population qualifications, and Bowdoin admit-rate explanation before any Phase 3 reuse; never describe enrollment as `"available seats"` or use enrolled counts to explain a change in acceptance rate. Keep an access-controlled, team-readable evidence directory outside the worktree under `$QUADFILE_RELEASE_ROOT/<full-commit-sha>/` (Orca default `~/.local/share/quadfile/release/`). Record the baseline, exact build, original captures, checks, omissions, decisions, checksums and superseded revision. Keep private data and restoration files separate from shareable evidence. Produce a sanitized portable packet only for external review, owner request or archival needs. Always audit and explain skipped mobile Playwright tests before release QA without counting skipped workflows as verified.

**Explicitly out of scope for PRD 051:**
- Rebuilding document ingestion, tier extractors, or upstream Supabase tables.
- Importing prototype static code (`prototype/engine.js`, `prototype/catalog.js`, `prototype/records.js`, `prototype/plots.js`, `prototype/library.js`, `prototype/research.js`, `prototype/app.js`).
- Rewriting ranking, net-price, positioning, early-round, or insight verification pipelines.
- Replacing or rebranding operator surfaces (`/pipeline-observation`, `/data-quality`, `/usage`).
- Adding user tracking, telemetry, or analytics events to validate the redesign.
- Implementing separate unbuilt scope (PRDs `043`, `044`, `045`, `048 PR 2`, and `050` ingestion step 1) inside UI styling passes.

---

## 2. Shipped vs Partial vs Draft/Unbuilt PRD Reality Table (Verified at `2335325`)

The design brief (`d7fc7a3`) cited several unbuilt draft PRDs as if they were production behavior while omitting shipped capabilities and post-`d7fc7a3` commits (`6965ed5`–`2335325`). Every slice in this sprint builds strictly against verified code in `2335325`:

| PRD Range / ID | Title / Area | Real Status at `2335325` | Phase 0 Audit Guardrail |
|---|---|---|---|
| `015` | Institution Directory & CDS Coverage (`/schools`, `/coverage`) | **Shipped** | Preserve crawlable `/schools` A–Z index and `/coverage` portal |
| `016`, `016B` | `PositioningCard` & `AdmissionStrategyCard` | **Shipped** | Preserve both cards, sub-15% suppression, waitlist/demonstrated-interest details (dropped by prototype) |
| `017` | `MatchListBuilder` (`/match`) | **Shipped** | Preserve full SAT+ACT+GPA builder, savecodes, CSV, no-PII guarantees (`M1`, `M2`) |
| `018`, `020`, `021` | Open Fit Data, Accessible CDS Tables, IPEDS Layer | **Shipped** | Preserve `SchoolYear` `/[school_id]/[year]` reconstructed tables, `#sec-*` anchors, `FederalBaselineTable` |
| `019`, `024`, `025` | YoY Changes (`WhatChangedCard`), `ShareButton`, Spreadsheet Export | **Shipped** | Preserve all three on school hubs and compare views |
| `030`, `032`, `033`, `040` | Operator & API Telemetry Surfaces (`/pipeline-observation`, `/usage`, `/data-quality`) | **Shipped** | Preserve strict CSS/cache isolation (`R2`, `.po-page`) and telemetry safety flags |
| `031`, `036` | School Stat Pages (`51` schools) & Named Scholarships (`95` awards / `74` schools) | **Shipped** | Preserve `/acceptance-rate`, `/gpa`, `/scholarships`, `ScholarshipProgramsCard`, methodology pages (`S1`, `S2`) |
| `041` + `6965ed5` + `99231b3` + `9ca6884` + `a076a17` | Trends, Insights Gate, Zero-Share SAT, Net-Price Details, C1 Withholding, Notre Dame `2335325` | **Shipped** | Prototype missed `6965ed5`–`2335325`. Preserve fail-closed `ENABLE_INSIGHTS`, deterministic cautions, `NetPriceDetails`, `outOfStateGap`, zero-share SAT gating, and repo holds |
| `042` | Early Round Pages (`66` schools) & `/early-index` Dec 2026 Live Watch | **Shipped** | Preserve `/early-decision`, `/early-action`, `/early-index`, 3 CSV endpoints, `check_c21_cohort.py` (`E1`, `E2`) |
| `046` | Shortlist Dossier (`ComparisonDossier`, `SchoolBrowser`, MCP v0.3.0) | **Shipped** | Preserve full comparison synthesis and MCP contract (`L1`, `X2`) |
| `048 PR 1` | Match List Builder baseline (`/match`) | **Shipped** | Preserve shipped `/match` (`M1`); **PR 2 (CIP major-aware Match shards)** remains **Draft / Unbuilt** |
| `049` | Personalized Discovery & Browse Unification (`1,608` core + `514` extended) | **Shipped** | Preserve `DiscoveryStudio`, `GuidedWizard`, `ProDrawer`, `ShortlistBriefing`, `AiPromptStudio`, `discovery-csv` (`B1`–`B5`, `L1`–`L4`) |
| **`050`** | **Scorecard Field Provenance** | **Partial** | Migrations + Python + `RetainedScorecardNote` + interim no-year `ScorecardVintageNote` shipped; **per-field `scorecard-provenance.ts` and `NPCURL` remain unbuilt** (`F2`, `P11`) |
| **`043`** | **School Page Action Row & `school-peers.json`** | **Draft / Unbuilt** | Reject prototype's hardcoded Swarthmore/Bowdoin link (`P3`); keep shipped `ShareButton` + `ShortlistPinControl` |
| **`044`** | **Three Prices (`/prices`, `/prices/local`)** | **Draft / Unbuilt** | Do not mimic `/prices` in UI copy; protect shipped `6965ed5` `NetPriceDetails` & `outOfStateGap` (`F1`) |
| **`045`** | **Student Experience (`school_campus_life`)** | **Draft / Unbuilt** | No schema backing in `2335325`; keep out of PRD 051 UI sprint |

---

## 3. Non-Negotiable Architecture & Safety Guardrails

1. **Production engines and datasets are invariant:** `discovery-ranker.ts`, `schools-core.d855b944fd7c.json`, `schools-extended.76efc985e009.json`, `positioning.ts`, `list-builder.ts`, `admissions-change.ts`, `trend-gates.ts`, `shortlist-storage.ts`, and `c1-hub-gate.ts` remain authoritative.
2. **Server HTML & SEO contract parity (`X1`, `P2`):** Keep App Router SSR/ISR pages, `generateMetadata`, canonical tags, JSON-LD graphs (`CollegeOrUniversity`, `BreadcrumbList`, `DataCatalog`, `Dataset`), RSS/JSON `<link rel="alternate">`, `/robots.txt`, `/sitemap.xml` (`7,204` URLs), and `301`/`308` redirects (`discover -> browse`, `pipeline -> pipeline-observation`, retired school aliases).
3. **API, MCP & Snapshot contract parity (`X2`):** Preserve all 11 API/snapshot routes, `/openapi.json`, `/llms.txt`, and `manifest-parity.test.ts` (including zero-PII parameter rejection and `outputFileTracingIncludes`).
4. **Source integrity & privacy truthfulness (`P10`, `F1`, `F2`, `PR1`):** Never ship unverified handcrafted school anecdotes (`app.js:27-33`). Never assert false client privacy (`"Your score stays in this tab"` contradicts `localStorage` on `/match` and `PositioningCard`) or misrepresent federal IPEDS/Scorecard Browse data under `CC BY 4.0`.
5. **Operator & style isolation (`R2`, `D2`, `D3`):** Maintain `.po-page` token isolation on `/pipeline-observation` (`ALLOWED_HEX`), keep `--forest` accessible focus indicators (reject prototype's contradictory `#bd6a24` orange / `#104aa6 !important` blue overrides), and enforce `tabular-nums` across all tables and numeric cards.
6. **Performance & local fonts (`X3`):** Keep `next/font/local` (`swap`), lazy `/browse` data loading, `CLS <= 0.05` (target `0`), and decoded JS budgets within `+5%` of base `2335325`.

---

## 4. Phased Implementation Plan (0–7)

> Implementation is **blocked until Anthony returns answers to `P1`, `N1`, and `V1`** in [00-decision-memo.md](../plans/prd-051-library-redesign/00-decision-memo.md).

### Phase 0 · Audit & Baseline (Current Phase — Complete)
- Establish clean sprint worktree `library-redesign` from `2335325`.
- Run offline checks, build, Playwright smoke suite (`495 passed | 215 skipped`), raw no-JS curl audit (`24` checks + `/design-system`), axe-core + 3-run cold-load performance metrics, and `56` paired desktop/mobile screenshots.
- Produce `00-decision-memo.md`, `01-parity-ledger.csv` (`62` rows), `02-routes-inventory.csv` (`97` entries), `03-qa-baseline.md`, `04-tracking-issue.md`, `05-independent-challenge-appendix.md`, and PRD 051.
- **Stop rule:** No code, test, CSS, or governing doc changes until decisions are recorded.

### Phase 1 · Shared Visual Tokens, Skip Link & Component Reference Sheet (`V1`, `D1`–`D3`, `A3`)
- **Scope:** Implement approved token deltas (`#f1ece1`/`#3f5b3a` vs Library `#f7f5eb`/`#254f39` side-by-side comparison per `V1` first), add accessible Skip-to-content link + `#main-content` target in `web/src/app/layout.tsx` (`A3`), enforce `--forest` 3px focus indicators (`D2`) and `tabular-nums` (`D3`), build a local side-by-side reference sheet (`web/src/app/ink-lab` or dev/reference state consistent with `robots.txt` + `/design-system`), and update `DESIGN_SYSTEM.md` / `VOICE.md` only after token sign-off.
- **Keep scoped:** `/pipeline-observation` `.po-page` styles untouched (`R2`).
- **Exit gate:** Side-by-side token comparison signed off; `typecheck`, `npm test`, `accessibility.spec.ts`, and `pipeline-observation.test.ts` pass; `CLS = 0`.

### Phase 2 · Homepage (`H1`–`H8`, `V1`, `N1`)
- **Scope:** Apply approved Library hero framing & search bar chrome around **live `SchoolSearch` RPC** (`6,322` institutions, `CoverageBadge`, `SchoolGlyph`, `H7`), keep **starter schools + A–Z `/schools` link** (`H1`), keep deterministic **`QuadOfTheDay`** (`380` photos, WebP+JPEG, `width`/`height`, nullable `license_url` `creditedAuthor`, `H2`, `H8`), preserve **Band 3 live Early Index** (`H3`, `H4`), **Band 4 founder/scale/trust links** (`H5`), and **Band 5 freshness line** (`H6`, `smoke.spec.ts:71`). Remove/avoid any handcrafted unverified anecdotes (`P10`).
- **Exit gate:** Desktop `1280x800` & mobile `375x812` fold verification; `CLS = 0`; decoded JS <= `+5%`; `smoke.spec.ts:52,71` pass.

### Phase 3 · School Family (`/schools/[school_id]`, Year & Stat Pages) (`P1`–`P11`, `T1`–`T3`, `F1`–`F3`)
- **Scope:** Apply approved `P1` layout decisions on Bowdoin, Swarthmore, Purdue, and a directory-only college (`P8`):
  - Keep `.school-record` WCAG institutional ink header + `SchoolGlyph` or approved evolution, plus 1-click latest original report link in header (`P1`) without inventing `#page=N` or `NPCURL` links (`P11`).
  - Keep `ShareButton`, `ShortlistPinControl` (`P3`), governed `ArchiveLead` (`P10`), qualified `MetricBand` (`P9`), `PositioningCard` (`P4`), `AdmissionStrategyCard` (`P5`), `ScholarshipProgramsCard`, `WhatChangedCard` (`P6`), `OutcomesSection`, `FederalBaselineTable` (`P7`), `MeritProfileCard` (`F3`), and `6965ed5` / PRD 050 aid guards (`F1`, `F2`).
  - Keep SSR SVG `AdmissionsTrendPlot` (`T1`) and `$0`-axis `TrendPanelGroup` + `cpi-u.ts` (`T2`), optional leader-line ticks only if additive and accessible (`A2`).
  - Keep `SchoolYear` `/[school_id]/[year]` (`#sec-*`, reconstructed tables, CSV/XLSX downloads, RSS, JSON-LD, SEO titles) intact (`P2`, `T3`).
- **Exit gate:** Bowdoin, Swarthmore, Purdue, Goshen (directory-only), plus `/acceptance-rate`, `/early-decision`, `/gpa`, `/[year]` desktop/mobile screenshots, `school-seo.test.ts`, `essential-qualifications.test.tsx`, and keyboard/SR chart tests pass.

### Phase 4 · Browse (`DiscoveryStudio`) (`B1`–`B5`, `N1`, `V1`)
- **Scope:** Style `DiscoveryStudio`, 5 intent cards, folded `GuidedWizard`, `ProDrawer`, `FilterPanel` (`MajorPicker`, `AlsoAskPanel`, custom admit inputs), `ResultCard`, and 9-column sortable `ResultsTable` without replacing React state/ranker (`B1`–`B5`).
- **Verify:** Identical ordered school IDs against fixed golden presets (`discovery-ranker.test.ts`), zero-results recovery, lazy loading preserved (`schools-core.d855b944fd7c.json`), and `discovery-interactions.spec.ts` green.

### Phase 5 · Shortlist Briefing, Compare & Match (`L1`–`L4`, `M1`–`M2`, `N2`, `PR1`)
- **Scope:** Apply Library styling to `ShortlistBriefing` (`#1 Anchor`, `Make #1`, `SnapshotTable`), `ComparisonDossier`, `SchoolBrowser`, `AiPromptStudio` (optionally add `Save text` `.txt` export, keep 2,000-char notes & income selector, `L2`), `SharedListBanner` (`Add`/`Replace`/`Undo`, `L4`), and full `MatchListBuilder` (`M1`, `M2`). Fix privacy wording accurately everywhere (`PR1`). Preserve `quadfile-shortlist.csv` scope and federal vs `CC BY 4.0` license split (`L3`).
- **Exit gate:** `shared-shortlist.spec.ts`, `positioning-card.spec.ts`, `discovery-csv.test.ts`, `discovery-prompt.test.ts`, and `queries-match-builder.test.ts` pass.

### Phase 6 · Scholarships, Early Index, Methodology & Recipes (`S1`–`S2`, `E1`–`E2`, `R1`)
- **Scope:** Style `/scholarships`, `/early-index` (polish `"Changes the Odds"` wording gently toward non-causal framing if approved while preserving WatchStrip, 66-school explorer, 3 CSV endpoints, and `cautions.ts`), `/methodology/*`, and `/recipes/*`. Keep `EarlyRoundPage` (`66` schools) intact (`E1`).
- **Exit gate:** Review 1 named award (`Purdue Presidential`), 1 unlisted school, and 1 ED comparison end-to-end; `early-index.spec.ts` and `scholarships-render.test.tsx` pass.

### Phase 7 · Remaining Long-Tail Routes, Chrome & Release Verification (`N1`–`N6`, `R1`–`R2`, `A1`–`A2`, `X1`–`X3`)
- **Scope:** Apply approved nav/footer rules (`Footer.tsx`, `Lockup.tsx`, `HeaderSchoolSearch`, `More` menu, `CmdKCatalog`, `N1`–`N6`), polish `/schools`, `/about`, `/privacy`, `/feedback`, `/coverage`, `/api`, `not-found.tsx`, print rules, and verify `/pipeline-observation` + `/data-quality` remain visually scoped and untouched functionally.
- **Release decision, 14 December 2026.** Reuse verified results for unchanged code. Run targeted checks on affected visitor journeys. Track physical VoiceOver, NVDA, zoom, high contrast and touch testing as follow-up. Resolve known critical access failures before launch.

---

## 5. Release and recovery

- Preserve the reviewed RC2 history and its private evidence. Maintain one integrated successor and preview. The Product Director may release the Library directly to main after the Scorecard hold clears. A hosted preview and PR are optional.
- Ship recurrence prevention before the separately authorized data correction. Verify affected identities, restoration, editorial protections, cache refresh and served output. Keep scheduled generation disabled.
- Record the previous deployment and candidate revision. Immediately after release check discovery, Match, comparison, original sources, scholarship details and corrected attribution. On a material regression stop rollout and restore the last working deployment within recovery authority. Web rollback leaves data intact.

### Decision log · 2026-12-15 · Library invitation and report counts

- **Home and About.** The reviewed 15 December 2026 snapshot supports 6,500+ reports and 750+ schools. Start with the public sources snapshot and document hashes. Remove unknown editions, filings classified as `other`, sub-institutional filings, missing hashes and every member of a repeated hash group. Count distinct school and edition pairs (6,541), then distinct schools (750). Raw manifest counts cannot validate this claim. Keep the date on About and in the Home coverage note. The federal snapshot contains 6,272 institutions. Cap the federal floor at 6,200+ and omit the count if the current total is missing or invalid. Recheck all counts before release.
- **Preservation.** The Home invitation leads to the About mission and a find on page 2 of the University of Florida’s 1997–98 PDF. The goal describes the collection we want to build. Keep the original link and report date together.

---

## 6. Parked Separate Backlog (Out of Scope for PRD 051 UI Redesign)

Tracked independently from PRD 051 so UI changes never block on or mask data/infra fixes:
1. **Lead 1 (`E1`, `X4`):** Backfill Bowdoin `verified_date`/`verified_cds_year` in `data/early-rounds/schools.json:2313-2369` and audit Howard `2024–25` vs `2025–26` C21 in originals.
2. **Lead 2 (`T3`, `X4`):** Add `purdue` `verified_values.jsonl` records so `a076a17` withholding propagates to `/schools/purdue/2024-25` & downloads; update stale static `pricing-power-recipe-data.ts:871` (`0.3638`/`0.3788`).
3. **Lead 3 (`T2`, `X4`):** Wire extracted `H.101` aid-period metadata into `web/src/lib/trend-gates.ts:778-779` and enforce `H.204`/`H.205` & `J >= K` invariant on `school_merit_profile`.
4. **PRD 050 step 1 (`F2`, `P11`):** Ship `scorecard-provenance.ts` + `NPCURL` ingestion (and clean up older `school_insights` 2022–23 references while `ENABLE_INSIGHTS` is gated).
5. **Inherited repo debt (`X4`):** Remove stale `/changes` entry in `llms-txt.ts:78`; add CWE-1236 formula guard to `SchoolBrowser.tsx:160-164`; resolve unlisted `gray` classes in `format.ts:83,88` and `privacy/page.tsx:65`; align `DESIGN_SYSTEM.md:164` & `VOICE.md:70,151-153` with shipped H1s (or after `V1`).
