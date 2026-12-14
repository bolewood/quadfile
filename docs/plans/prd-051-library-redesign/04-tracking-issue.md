> **UNPUBLISHED DRAFT (Phase 0 Only)** — Proposed tracking issue title and body per `02-IMPLEMENTATION-PRD.md`. **Do NOT publish to GitHub** or open PRs until Anthony authorizes Phase 1+.

# Proposed Title

`Library redesign for students and families, with research and source parity`

---

# Proposed Body

### Pinned References
- **PRD:** [051-library-redesign.md](../../prd/051-library-redesign.md)
- **Integration Branch / Worktree:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)
- **Base `origin/main` SHA:** `2335325c19da8b1c0c4df814ef61fee7036fd622`
- **Designer Brief Baseline / Prototype SHA:** `d7fc7a3bd657051a260d73bf11f1a86aa881f7ed` / `3303e30e5d9d0b8e8c91fc22b2fa4ab3af632a8`
- **Decision Memo:** [00-decision-memo.md](00-decision-memo.md)
- **Parity Ledger (`62` rows):** [01-parity-ledger.csv](01-parity-ledger.csv)
- **Routes & Assets Inventory (`97` entries):** [02-routes-inventory.csv](02-routes-inventory.csv)
- **QA Baseline:** [03-qa-baseline.md](03-qa-baseline.md)
- **Independent Challenge Appendix:** [05-independent-challenge-appendix.md](05-independent-challenge-appendix.md)

### Decision Log (Blocking Phase 1 Entry)

| ID | Decision | Status | Owner | Answer / Date | Covered Ledger IDs |
|---|---|---|---|---|---|
| `P1` | School hub hierarchy, `.school-record` header, `MetricBand`, & 1-click source access | Decided | Anthony | `P1 A` · 2026-12-13 (evolve 8-metric grouping/presentation; zero empty ED space) | `P1`, `P3`, `F1`, `P9`, `P11` |
| `N1` | Top navigation labels, `More` / `HeaderSchoolSearch`, `Shortlist` 0/1/2+, & Home Bands 3–5 | Decided | Anthony | `N1 B` · 2026-12-13 (preserve capabilities; redesign Bands 3–5 density/sequence) | `N1`, `N2`, `N3`, `H1`, `H3`, `S1`, `H4`, `H5`, `N4` |
| `V1` | Scope of conversational voice, split italics, & Library token sheet validation | Decided | Anthony | `V1 B` · 2026-12-13 (hybrid voice; Option A Library visual evolution) | `V1`, `V2`, `D1` (+ `V3`) |

| `D1` | Global `:root` token graduation, governing docs & operator isolation | Decided | Anthony | `D1 A` · 2026-12-13 | `D1`, `D2`, `D3`, `R2` |
| `P1-H` | Paper-first folio masthead & Phase 3 amendments | Decided | Anthony | `P1-H A` · 2026-12-13 (demote IPEDS/Carnegie, `"View original report"`, 375px admit-rate fold) | `P1`, `P2`, `P8` |
| `P1-M` | 2-tier metrics, ED elevation & caution folding rules | Decided | Anthony | `P1-M A` · 2026-12-13 (visible concise caution, folded detail, family copy) | `P1`, `P9`, `F1` |
| `B4-Q1` | Segmented toggle accent (`Cards \| Table`) | Decided | Anthony | `Keep neutral ink` · 2026-12-13 (reserve `--forest` for primary actions/priority state) | `B1`, `D1` |
| `B4-Q2` | Mobile table `#` rank & wide shortlist column | Decided | Anthony | `Keep unsticky #; explore compact in-cell bookmark in Phase 4B` · 2026-12-13 | `B5` |
| `B4-Q3` | Directory-only `OutcomesSection` overlap deduping | Decided | Anthony | `Queue bounded follow-up keeping unique info/qualifications/source links/a11y` · 2026-12-13 | `P7`, `P8` |
| `B4B-Q1` | Hybrid Discovery Experience (Welcome → Guided 3 steps → Live Workbench) | Decided | Anthony | `C — Hybrid` · 2026-12-13 (integrate directly into `/browse`) | `B1`–`B5`, `N1`, `V1` |
| `B4B-Q2` | In-cell mobile bookmark + unsticky rank (`150px` pinned `School`) | Decided | Anthony | `Yes` · 2026-12-13 | `B5` |
| `B4B-Q3` | Extend plain-language vocabulary (`Very important` / `Nice to have`, etc.) across Phase 5 | Decided | Anthony | `Yes` · 2026-12-13 | `L1`–`L4`, `M1`–`M2` |
| `M5B-Q1` | Match separated published score ranges vs historical admit rates (`Above/Within/Below middle 50%`, no `Likely`/`Reach`/`Strong fit`) | Decided | Anthony | `B — Graduate Separated Signals` · 2026-12-14 (with inclusive 25–75th bounds, school-profile reconciliation, & `PRD-052` retirement plan) | `M1`, `M2`, `P2`, `A1` |

### Milestones & Exit Gates
*Milestone completion requires: reviewed preview commit SHA, desktop (`1280x800`), tablet (`768x1024`) + mobile (`375x812`) screenshots at matched states, portable ZIP visual packet, ledger row IDs verified, full applicable checks from `03-qa-baseline.md`, mobile skip audit, honest exceptions, and reversible commit range.*

- [x] **Phase 0 · Phase 0 Audit & Decision Packet** (Base `2335325`; 62 ledger rows, 97 routes, 495 Playwright smoke passed, 3,307 Vitest passed, 24+ raw curl checks, 28 matched screenshot pairs, `CLS=0` on base vs `0.114` prototype). **Accepted 2026-12-13 (`P1 A`, `N1 B`, `V1 B`).**
- [x] **Phase 1 · Shared Visual Tokens, Skip Link & Reference Sheet** (`a5784409`; `D1 A`, `P1-H A`, `P1-M A` decided 2026-12-13 with portable ZIP packet `Quadfile-Library-Phase1-Visual-Packet.zip`).
- [x] **Phase 2 · Global Token Graduation (`D1 A`) & Homepage (`H1`–`H8`, `V1 B`, `N1 B`)** (`63b2ab2`, bounded polish & Addendum `626a781` · `origin/main` reconciled at `142a479`)
  - Graduated canonical Library tokens in `tokens.css` (isolated `.po-page`/`.dq-page`/`.usage-page` on `#f1ece1`), synced `DESIGN_SYSTEM.md` & `VOICE.md`, restored `"The reference desk"` / `"Let’s look it up."`, descriptive homepage `<title>`, hero live scale line distinguishing CDS (`6,600+` reports / `750+` schools) vs federal (`6,200+`), plain-language search availability + `Clear search` control, `768px` 2-col hero retention, Early Index single-row class-share table, audience-grouped `Footer` (keeping `"Formerly collegedata.fyi"` flagged per ADR 0010 Decision 7), and single-active nav underlines (`Browse` vs `More`).
- [x] **Phase 3 · School Family (`/schools/[school_id]`, Year & Stat Pages)** (`P1`–`P11`, `T1`–`T3`, `F1`–`F3`, **`E1`**) — **Approved (`0608961`), Decisions 1–2 & Bounded Refinements Applied (`8542fef`)**
  - Applied `P1 A`, `P1-H A`, `P1-M A`, plus Owner Decisions 1–2 (`Footer` retired `"Formerly collegedata.fyi."` + `0010` amendment; ED `"Share of admission offers made through ED"` + `edApps <= apps` test + deduped caution copy) and Bounded Refinements 1–5 (conditional `On this page` jump nav with `28px+` WCAG 2.5.8 targets, concise `archiveLead` with `hasApprovedInsight`, `"Average in-state net price"` + visible out-of-state gap on public schools, federal IPEDS/Scorecard top-line metrics on directory-only pages, and Bowdoin mobile quad image `complete && naturalWidth: 960` verification). Parked 3 separate data-owner findings cleanly below.
- [x] **Phase 4 Foundation · Browse Engineering & QA Foundation** (`B1`–`B5`, `f4940c0`) — **Engineering Foundation Approved (`2026-12-13`)**
  - Preserved all PRD 049 rank math, privacy contracts, and controls while establishing mobile table/card improvements and `web/tests/mobile-browse-a11y.spec.ts`. Phase 5 held pending Phase 4B design exploration.
- [x] **Phase 4B · Discovery Experience Design Exploration (`browse-a` Guided Discovery vs `browse-b` Live Exploration)** (`B1`–`B5`, `N1`, `V1`, `28af4ee`) — **Approved (`2026-12-13`: `B4B-Q1: C`, `B4B-Q2: Yes`, `B4B-Q3: Yes`)**
  - Previewed Guided Discovery vs Live Exploration (`14-phase4b-discovery-alternatives-memo.md`, `Quadfile-Library-Phase4B-Visual-Packet.zip`); integrated 3-state Hybrid flow (`Welcome` → `Guided setup` → `Research`), refined plain-language vocabulary, contextual family income, live zero-result recovery, in-cell mobile bookmark, and compact `<= 60px` collapsed tray into production `/browse`.
- [x] **Phase 4 Integration · Hybrid `/browse` Production Integration** (`B1`–`B5`, `N1`, `V1`, `A1`) — **Built, Automated QA Verified (`2026-12-13`), Packaged for Integration Review**
  - Production `/browse` integration (`15-phase4-browse-integration-memo.md`, `Quadfile-Library-Phase4-Integration-Packet.zip`): pure RAM tab restoration (`discovery-tab-memory.ts`), desktop two-lane `ResearchWorkbench`, mobile compact summary & in-cell `36px` bookmark, `58px` collapsed tray across `2`/`5`/`10` schools, live zero-match recovery counts, `22/22` Axe WCAG 2.2 AA (`0` violations), Vitest `213 passed | 1 skipped`, Playwright `526 passed | 216 skipped | 0 failed`.
  - **Stop gate:** Stopped for compact Phase 4 integration review before beginning Phase 5 (`Compare`, `Match`, `Directory`, `Early Index`, `Scholarships`, `About`, `Footer`).
- [x] **Phase 4 Polish · Bounded Browse Polish Pass** (`48e086b`, verified 2026-12-13)
  - Reduced mobile vertical overhead so `#1` evidence appears in the initial `375×812` viewport (`0` & `2` saved), renamed `"Why it’s on your list"` → `"How it fits your search"`, standardized `"Average net price"`, attached `twoOrMoreNote` inside the demographic `<dd>` on Olin, simplified zero-match recovery copy (`"80 colleges"`), and verified deep-list Back scroll (`2025px → 2025px`) + criteria restoration.
- [x] **Phase 5 · Shortlist Briefing, Compare & Match** (`L1`–`L4`, `M1`–`M2`, `N2`, `PR1` — **Built, Verified & Packaged for Review `2026-12-13`**)
  - Organized Browse / Shortlist / Compare / Match around the four user questions ([`16-phase5-shortlist-compare-match-memo.md`](16-phase5-shortlist-compare-match-memo.md), `Quadfile-Library-Phase5-Visual-Packet.zip`), added deterministic [`shortlist-observations.ts`](../../../web/src/lib/shortlist-observations.ts) + Library glasses/amber caution + 66-school ED/EA Index links, 1-school readiness + inline `QuickAdd`, `Download .txt` prompt export, CWE-1236 Compare CSV neutralization, WCAG 2.5.3 `Details`/`Close` fixes, and fixed all 4 live Match bugs (controlled inputs, non-destructive `?code=` share links + Undo, `Clear scores` + `/privacy` sync, clean telemetry, non-redundant metrics with `0.00` GPA guard & `Only my saved shortlist (N)` filter). Stopped for Phase 5 design review (`P5-Q1`–`P5-Q3`) before Phase 6.
- [x] **Phase 5B · Bounded Shortlist, Compare & Match Refinement + Match Audit** (`L1`–`L4`, `M1`–`M2` — **Approved `2026-12-14` (`P5-Q1 B`, `P5-Q2 A`, `P5-Q3 A`, `M5B-Q1 B`)**)
  - Executed bounded Phase 5B refinements ([`17-phase5b-refinement-and-match-audit-memo.md`](17-phase5b-refinement-and-match-audit-memo.md), `Quadfile-Library-Phase5B-Visual-Packet.zip`), then completed owner-mandated follow-up refinements & `M5B-Q1 B` graduation inside Phase 6 ([`18-phase6-return-memo.md`](18-phase6-return-memo.md)): deduplicated `<15%` caution, dollar-gap cost headline, removed `"same sticker framework"`, reconciled `2–10` vs `25` limit, mobile `Share & export` menu + 3-item collapse + 0-school empty CTA cleanup, 10-college mobile Compare verification (`Cards | Table`, `#dsc-reference-select`, `Details` drawer), graduated separated-signal `/match` (inclusive 25–75th bounds, dual-exam grouping indicator, GPA non-scoring, low-submit cautions for SAT & ACT), reconciled school-profile `PositioningCardProfile`, updated MCP/API guidance, and logged `PRD-052`.
- [x] **Phase 6 · Scholarships, Early Index, Methodology & Recipes** (`S1`–`S2`, `E1`–`E2`, `R1` — **Built, Verified & Packaged for Review `2026-12-14`**)
  - Preserved `95`-award `/scholarships`, `66`-school `EarlyRoundPage`, `/early-index` + `3` CSVs, `/methodology` + 5 guides, and `/recipes` + 5 analyses (`XLSX` starter); removed decorative `§` kickers (retaining test-locked `§ Other info` on `ScholarshipProgramsCard`), applied Library reading plates and `44px` mobile filter touch targets on `/scholarships`, applied `E2` non-causal framing and amber Library caution styling on `/early-index` (`0` added em-dashes), added `/methodology/*` breadcrumbs + keyboard-focusable `<pre>` code blocks + `#legacy-fields`, relabeled `/recipes` kicker `"Research examples"` + mobile `.cd-recipe-header` stacking, verified `215` Vitest files / `547` Playwright tests / `78` routes, and packaged [`Quadfile-Library-Phase6-Visual-Packet.zip`](../../../scratch/Quadfile-Library-Phase6-Visual-Packet.zip). Stopped for Phase 6 design review before Phase 7.
- [ ] **Phase 7 · Long-Tail Routes, Chrome & Full Release Sign-off** (`N1`–`N6`, `R1`–`R2`, `A1`–`A2`, `X1`–`X3`)
  - Polish `/schools`, `/about`, `/privacy`, `/feedback`, `/coverage`, `/api`, print & error states; complete manual VoiceOver/NVDA, 200%/400% zoom, `forced-colors`, `320/768/1440` verification before release approval.

### Separate Parked Follow-Up Backlog (Do Not Mix Into UI Redesign PRs)
- **Data Integrity (Lead 1 · `E1`):** Backfill Bowdoin `verified_date` / `verified_cds_year` in `data/early-rounds/schools.json`; independently audit Howard `2024–25` vs `2025–26` C21.
- **Data Integrity (Lead 2 · `T3`, `X4`):** Populate `purdue` entries in `verified_values.jsonl` (`a076a17` year/download withholding) and fix static `pricing-power-recipe-data.ts:871` (`0.3638` / `0.3788` from suspect `30,272`).
- **Data Integrity (Lead 3 · `T2`, `X4`):** Consume extracted `H.101` aid-period metadata in `trend-gates.ts:778-779` and enforce `H.204`/`H.205` & `J >= K` checks on `school_merit_profile`.
- **PRD 050 Completion (`F2`, `P11`):** Build per-field `scorecard-provenance.ts` + `NPCURL` ingestion pipeline.
- **PRD 050 Attribution Sync (`F2`):** Reconcile Bowdoin's approved summary & attribution citing College Scorecard's 2022–23 release and period against PRD 050 before public release.
- **Early Rounds Status State (`E1`):** Add an expected-date-passed / awaiting-confirmation state on EarlyRoundPage (e.g., Bowdoin Dec 11 expected release date paired with a Dec 12 verification date).
- **Admissions Chart Copy (`T1`):** Replace `"enrolled seats"` wording (`AdmissionsTrendPlot.tsx` / `TrendCharts.test.tsx`) with factual language describing applicants, admitted students, and enrollment.
- **Repo Maintenance (`X4`):** Remove 404 `/changes` entry in `llms-txt.ts:78`; clean up unlisted Tailwind `gray` in `format.ts:83,88` (`privacy/page.tsx:65` resolved and `SchoolBrowser.tsx` CWE-1236 resolved in Phase 5); sync `DESIGN_SYSTEM.md:164` & `VOICE.md` after `V1`.
- **Directory-Only Outcomes Cleanup (`B4-Q3` · `P7`, `P8`):** Deduplicate overlapping net price / graduation summary tiles in `OutcomesSection` on directory-only school profiles (e.g., `/schools/goshen-college`) while preserving all unique information, qualifications, source links, accessibility, and updating `school-hub-consolidation.test.tsx`.
- **PRD-052 (Proposed): Versioned Retirement of Legacy Match & Positioning Classification Fields (`M5B-Q1 B` Follow-up):** Plan and execute a versioned, non-surprise retirement of `academic_fit` (including the `strong_academic_fit` vs `above_range` delta inversion), `admissions_outlook` (`likely` / `possible` / `reach` / `high_reach`), `tier`, and legacy cross-scale `gpaTiebreaker` in `rankMatchSchools` across all machine-readable and prose surfaces:
  - **Surfaces & Consumers:** Match CSV export (`rankedSchoolsCsv` columns in `web/src/lib/list-builder.ts` for counselor spreadsheets), HTTP API (`GET /api/shortlist/positioning-bands` `rules` & `wording` in `web/src/lib/shortlist/positioning-bands.ts`), OpenAPI spec (`web/src/app/openapi.json/route.ts`), hosted/stdio MCP (`get_positioning_bands` in `web/src/lib/mcp/manifest.ts` and `packages/mcp-server/bin/collegedata-mcp.js`), `/llms.txt`, and governing docs/tests (PRDs `016`, `017`, `046`, `048`, `benchmark-15-schools.test.ts`, `positioning-bands.test.ts`, `positioning.test.ts`, `list-builder.test.ts`, `match-share.test.ts`).
  - **Replacement Fields & Migration Guidance:** Introduce versioned `v2` CSV export and `v2` positioning-bands payload exposing separated `score_band` (`above_middle_50` | `within_middle_50` | `below_middle_50` | `no_comparable_range`), `determining_exam`, `sat_band`, `act_band`, raw `acceptance_rate`, `low_sat_submit` / `low_act_submit`, and `sub_15_admit_rate`, with a documented sunset window and deprecation headers on `v1` endpoints before removing `v1` fields.

### Future Product Research Questions (Post-Sprint — No Ranking Changes in PRD 051)
- **Discovery Selectivity & Unfamiliar College Discovery (`B2`, `Ranker`):** Audit how often highly selective institutions dominate the top five results even when `Balanced` mode is active (`BALANCED_MAX_SELECTIVE = 5` in `TOP_N = 20`), and evaluate whether families are discovering unfamiliar well-matched colleges rather than only seeing the same national brands. Keep current ranking engine, thresholds, and selectivity defaults completely unchanged in PRD 051.

### Acceptance Rule
Zero silent feature retirements. Close only when all checks in `03-qa-baseline.md` and `04-QA.md` (including manual screen-reader/zoom gates owned by Anthony / Release QA) pass on the final candidate commit or carry signed-off exceptions.
