# Quadfile Library Redesign (`PRD 051`) — Phase 7 Release Candidate Memo

**Branch / Worktree:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)  
**Reconciled `origin/main`:** `4c12345` (`#750`, `#754/#756`, `#755`; merged cleanly via `a4dd29c`)  
**Phase 7B Consistency Audit & RC2 Ledger:** [`20-phase7b-visual-consistency-audit.md`](20-phase7b-visual-consistency-audit.md) · [`21-rc2-acceptance-ledger.md`](21-rc2-acceptance-ledger.md)  
**Private Review Preview:** `http://100.102.12.66:3101` (Tailscale read-only `next start`; `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset)  
**Portable Review Packets:** [`scratch/Quadfile-Library-Phase7-RC-Packet.zip`](../../../scratch/Quadfile-Library-Phase7-RC-Packet.zip) (Phase 7) & [`scratch/Quadfile-Library-Phase7B-RC2-Packet.zip`](../../../scratch/Quadfile-Library-Phase7B-RC2-Packet.zip) (Final RC2: Phase 7B `42` Before + `44` After PNGs + desktop/mobile/forced-colors contact sheets + `49` updated RC visitor-journey screenshots)

## Release-Readiness Verdict

**CONDITIONAL GO — RC2 Ready for Owner Manual Walkthrough & Final Approval (`21-rc2-acceptance-ledger.md`).**  
All automated unit, type, security/privacy, withholding, SEO/structured-data, performance-budget, Playwright (`563` passed, `219` viewport/env-skipped, `0` failed), 9-journey end-to-end (`9/9`, `49` screenshots), and Phase 7B cross-site visual consistency checks (`56/56` audited desktop/mobile rows with `0` legacy token/Tailwind leaks and `0` Axe serious/critical violations) pass against the clean final production build. Production merge and public release remain held pending explicit owner sign-off on:
1. Manual physical-device assistive-technology and zoom checks that headless Linux Chromium cannot verify (Section 6).
2. Data-owner PRD 050 Scorecard attribution remediation sequencing (`49+3` public paragraphs & `257` `source_summary` rows in Supabase `school_insights`, separate from frontend deployment) and standalone `@quadfile/mcp-server` `v0.3.0` npm publish authorization post-deploy (Section 7).

---

## 1. Bounded Phase 7 Refinements & `origin/main` Reconciliation

### A. `origin/main` Reconciliation (`4c12345`)
- Reconciled `2335325..4c12345` (`#750` C9 submit-share scaling, `#756`/`#754` security headers + `/.well-known/mcp*` + JSON-LD `@id` links, `#755` submit-count-over-class gating).
- Verified `web/src/lib/trend-gates.ts` retains both `IPEDS_HIDDEN_QUALITY` and `#755` `submitCountOverClass` / `TREND_GATE_REASONS.c9SubmitCountOverClass`. Post-merge verification passed (`148/148` Vitest across `submit-share`, `reconstructed-tables`, `trend-gates`; `164/164` Python `tools/browser_backend` unit tests).

### B. Surface Refinements Completed
1. **Shortlist (`shortlist-observations.ts`, `ShortlistBriefing.tsx`, `DiscoveryStudio.tsx`, `discovery.css`):**
   - Removed duplicate `"under 15%"` repetition inside `.dsc-shortlist-caution` (`Reported institutional admit rates span ... These historical institutional rates do not predict individual outcomes.`) and removed duplicate parenthetical school-name lists from Early Decision / Early Action prose where linked pills (`Bowdoin College (ED I+II) →`) already name them.
   - Added supported `Explore colleges admitting 50%+ in Browse →` action inside the selectivity concentration caution (`admitBand: { min: 50, max: null }`, keeping zero-PII Browse privacy invariants intact).
2. **Match & School Positioning (`positioning.ts`, `SchoolListItem.tsx`, `PositioningCard.tsx`, `PositioningCardProfile.tsx`, `MatchListBuilder.tsx`, `tokens.css`):**
   - Combined SAT + ACT low-submission cautions into one sentence (`formatLowSubmitCaution`) whenever both submit rates are below `50%` (`Only 35% of enrolled students submitted SAT scores and 17% submitted ACT scores — published score ranges reflect submitters only.`), while preserving single-exam fallbacks.
   - Replaced `"Where you'd land in this school's entering class."` with `"How your scores compare at {school.schoolName}."` in `PositioningCard.tsx` and aligned admit-rate rounding (`<10%` at `0.1%`, e.g., `6.8%` on Bowdoin) with `PositioningCardProfile.tsx`.
   - Shortened `/match` mobile header copy, placed GPA non-scoring/scale caveat directly beneath the GPA/scale inputs, tightened privacy disclosure (`Saved locally in this browser only — never stored on Quadfile servers...`), and fixed an execution-discovered desktop usability bug where tall sticky `.match-builder__panel` pushed `Export CSV` / `Print` / `Share` off-screen on `<=1120px`-tall viewports.
   - Verified legacy CSV/API/MCP compatibility schemas remain intact without breaking changes (`school_name,school_url,academic_fit,admissions_outlook,tier,...`); noted standalone [`@quadfile/mcp-server`](../../../packages/mcp-server/package.json) (`v0.3.0`) npm publish dependency (bundled stdio instructions carry non-prediction guidance alongside hosted `/api/mcp`).
3. **Scholarships (`scholarships/page.tsx`, `ScholarshipIndex.tsx`, `tokens.css`):**
   - Header and `.sch-count` now clearly distinguish unique programs from college-specific listings (`95 unique programs (96 college listings across 74 schools)`).
   - Enriched the `Deadline` column with `.sch-deadline-note` distinguishing current-cycle dates vs passed cycles vs `Recurring · no cycle year` vs undated entries, with direct official-source confirmation links (`Confirm next cycle ↗`, `Confirm date ↗`, `Check official page ↗`) carrying WCAG 2.5.3 compliant `aria-label`s and WCAG 2.5.8 `min-height: 24px` tap targets.
   - Moved school-type composition metadata below `.sch-filters` inside a collapsed `<details className="sch-types sch-types-disclosure">`.
4. **Early Index (`EarlyIndexTrendChart.tsx`, `EarlyIndexTrendSection.tsx`, `EarlyIndexExplorer.tsx`, `early-index/page.tsx`, `opengraph-image.tsx`, `EarlyRoundPage.tsx`):**
   - Replaced `"SAME ODDS"` reference-line label with `"EQUAL ADMIT RATES"`; removed remaining causal phrasing (`"changes the odds"` in `opengraph-image.tsx` and `EarlyRoundPage.tsx` summary; kept test-locked `"7.04× odds"` ratio text on `EarlyRoundPage.tsx` table cell).
   - Added `.ei-hero__qual` visible applicant-pool qualification (`0` added em-dashes) above the exploration table, and labeled chart y-axis/tooltips transparently (`ED share of class (est. unless exact)`, distinguishing exact C21 counts from `est. at 95% yield`).
5. **Methodology & Research (`methodology/*/page.tsx`, `coverage/page.tsx`, `api/page.tsx`):**
   - Updated `/methodology` H1 to `"How we read the numbers"` and replaced `"chance-me"` / software-component jargon (`"the card"`, `"serving table"`) on `/methodology/positioning`.
   - Fixed nested `<main>` landmarks across all five `/methodology/*` subpages and added keyboard-scrollable `tabIndex={0} role="region"` wrappers on `/api` `<pre>` blocks and `/about/common-data-set` `.cd-story-table-wrap`.
6. **Voice & Cleanup (`web/VOICE.md`, `web/src/app/ink-lab/`, `web/src/app/tokens.css`, `not-found.tsx`, `error.tsx`):**
   - Added [`web/VOICE.md`](../../../web/VOICE.md) **`## Our North Star`** immediately below `# Quadfile — Voice`, preserving Anthony's wording and capitalization (`THRILLED`).
   - Removed all temporary sprint preview routes (`/ink-lab/library`, `/ink-lab/browse-a`, `/ink-lab/browse-b`, `/ink-lab/browse-explore`; verified HTTP `404` `noindex`). Preserved operator route isolation (`.po-page`, `.dq-page`, `.usage-page`), `serif` H1 styling on `404`/`error` templates, and Library print stylesheet rules.
   - Added viewport `prefetch={false}` on home and school-hub/metric navigation links to prevent heavy downstream chunk preloads on initial load.

---

## 2. Post-Final-Edit Verification Results

All checks below ran cleanly **after the final Phase 7B RC2 edits** (`run-full-rc2.sh`, `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset):

| Gate | Command / Artifact | Exact Result | Notes |
|---|---|---|---|
| Web TypeScript | `cd web && next typegen && npm run typecheck` | **Pass (`0` errors)** | Clean build types |
| Insights TypeScript | `web/node_modules/.bin/tsc -p tools/insights/tsconfig.json` | **Pass (`0` errors)** | Worker type parity OK |
| Package & Snapshot Node tests | `node --test packages/mcp-server/... cli/... snapshots/...` | **Pass (`66/66`, `15` suites)** | `0` failed, `0` skipped |
| Python Guards & Projection | `early_rounds/validate`, `identity_guard`, `school_redirect_guard`, `browser_backend unittest` | **Pass (`164/164` unittest)** | `2,978` identities matched (`0` errors, `26` baseline missing-official-record warnings) |
| Web Unit Tests (Vitest) | `cd web && npm test` ([`vitest-rc2.log`](../../../scratch/phase7b-sweep/vitest-rc2.log)) | **`215` files / `3,445` tests passed** | `1` skipped file (`5` live-Supabase tests in `acceptance-history.measure.test.ts` with `ACCEPTANCE_MEASURE` unset); `2` baseline `expected fail`; `0` failures |
| Production Next Build | `cd web && CI=1 npm run build` ([`build-rc2.log`](../../../scratch/phase7b-sweep/build-rc2.log)) | **Pass (`73/73` pages, exit `0`)** | Temporary `/ink-lab/*` sprint dirs excluded |
| Raw HTTP / SEO / Redirect Audit | `raw-rc-audit.py` ([`rc-raw-audit.md`](../../../scratch/phase7-rc/rc-raw-audit.md)) | **`51/51` routes OK** | `/schools/goshen-college` `noindex, follow`; `308`/`404` & `no-store` checks verified; `/api/shortlist/positioning-bands` returns `200` (`4,172 B`) and rejects `sat=1500` with `400` |
| Full Playwright Suite | `npx playwright test --workers=2` ([`playwright-rc2.log`](../../../scratch/phase7b-sweep/playwright-rc2.log)) | **`563 passed \| 0 failed \| 0 flaky`** | **`219` skipped** across Chromium + Mobile Chrome (never counted as verified; see breakdown below) |
| 9 Visitor Journeys & Phase 7B Sweep | `run-rc-journeys.mjs` & `capture-and-audit.mjs after` ([`audit-after.json`](../../../scratch/phase7b-sweep/audit-after.json)) | **`9/9` journeys (`49` PNGs); `56/56` rows clean** | `0` legacy styles/classes, `0` Axe serious/critical violations on desktop & mobile (`41` desktop + `15` mobile audited, `5` `forced-colors` captures) |

### Honest Disclosure of the `219` Skipped Playwright Tests
Per release rules, skipped checks are never counted as verified. The `219` skips in [`playwright-rc.log`](../../../scratch/phase7-rc/playwright-rc.log) consist strictly of:
- Desktop-width specs intentionally gated out on the `mobile-chrome` (`375px`) Playwright project: `acceptance-rate-consistency.spec.ts` (`57`), `acceptance-rate-layout.spec.ts` (`102`), `early-decision-layout.spec.ts` (`16`), `gpa-layout.spec.ts` (`6`), `shared-shortlist.spec.ts` (`13`), `share-fallback.spec.ts` (`2`).
- Mobile-only / feature-flag-gated specs intentionally skipped on desktop `chromium` or unmet env flags: `accessibility.spec.ts` (`14`), `data-quality-hydration.spec.ts` (`4`), `discovery-interactions.spec.ts` (`4`), `smoke.spec.ts` (`1`).

---

## 3. Cold-Load Performance Comparison vs Phase 0 (`1280×800`, 3 Runs)

Measured with `perf-rc.mjs` ([`rc-perf-comparison.json`](../../../scratch/phase7-rc/rc-perf-comparison.json)) against Phase 0 baselines (`03-qa-baseline.md`; budget: `CLS <= 0.05`, decoded JS within `+5%` of Phase 0 base, `0px` overflow):

| Route | Phase 0 Decoded JS | Phase 7B RC2 Decoded JS | Delta vs Base | RC2 LCP Range | RC2 CLS | Overflow |
|---|---:|---:|---:|---:|---:|---:|
| `/` | `1,439,362 B` | `1,456,502 B` | **`+1.19%`** | `160–268 ms` | **`0`** | `0 px` |
| `/schools/bowdoin` | `1,574,314 B` | `1,503,024 B` | **`-4.53%`** | `168–272 ms` | **`0`** | `0 px` |
| `/browse` | `1,439,362 B` | `1,456,502 B` | **`+1.19%`** | `44–48 ms` | **`0`** | `0 px` |
| `/match` | — | `1,451,944 B` | Baseline | `56–64 ms` | **`0`** | `0 px` |
| `/early-index` | — | `1,577,191 B` | Baseline | `64–68 ms` | **`0`** | `0 px` |
| `/scholarships` | — | `1,509,302 B` | Baseline | `56–64 ms` | **`0`** | `0 px` |

*(Note: During initial RC testing, default Next.js `<Link>` viewport prefetching had pulled `/early-index` (`122.8 KB`) and `react-markdown` (`145 KB`) onto `/schools/bowdoin` (`+13.76%`) and `ShareButton`/`ScholarshipIndex` onto `/` (`+5.12%`). Adding `prefetch={false}` on landing/profile links resolved both inside budget.)*

---

## 4. End-to-End Task Assessment Across Nine Visitor Journeys

All nine visitor journeys passed end-to-end (`rc-journey-evidence.json`) and were visually verified across the [`contact-sheet.png`](../../../scratch/phase7-rc/contact-sheet.png) and full-resolution captures:

1. **New student discovery (`/ → /browse` Hybrid Guided Setup):** Opens `"Let’s look it up."`, transitions to `/browse` Welcome (`"What matters to you?"`), filters `Nursing (BSN)` + prioritizes `Overall graduation rate: Very important`, surfaces ranked results with `"HOW IT FITS YOUR SEARCH"` (`VERY IMPORTANT` + `MUST HAVE`) and program qualification banner, pins 2 schools into the compact footer tray (`0px` overflow). *Observation:* Note that `"How it fits your search"` only appears when at least one preference is chosen (`ordered && reasons.length`), which is accurate behavior when results are A–Z unranked.
2. **Cost-conscious parent (`/browse` `$75–110k` preset → Shortlist → `/schools/purdue`):** Applies generosity/residential preset, opens Shortlist showing exact `$ gap in average net price` with inline `in-state` qualifier for Purdue, and loads `/schools/purdue` with `"Average in-state net price"` (`$14,600`), `"View original report 2025-26 XLSX ↗"`, `On this page` anchors, and `43.4%` opening-viewport metric (`0px` overflow desktop & `375px` mobile).
3. **Test-score comparison with genuine SAT/ACT disagreement (`SAT 1540` + `ACT 24`, `3.85 weighted` on `/match` & `/schools/bowdoin`):**
   - `/match` surfaces **64 visible disagreement rows** under `<25%` admit filter. First card (`Trinity University`) visibly reads `Above 75th · Grouped by SAT (Above the middle 50% on SAT; Below the middle 50% on ACT)`, places GPA `3.85 (weighted — scales vary)` as non-scoring reference, shows combined low-submission caution (`39% ... SAT and 14% ... ACT`), and separates `Historical whole-college admit rate · CDS C1 25%`.
   - `/schools/bowdoin` `PositioningCard` title reads `"How your scores compare at Bowdoin College."`, displays `Grouped by SAT (Within the middle 50% on SAT; Below the middle 50% on ACT)`, consistent `6.8%` admit rate across stats and signal panel, and single combined `35% SAT / 17% ACT` low-submission caution (`1` alert, zero duplicate warnings). Confirmed zero score values in network request URLs (`matchNoScoreNetworkLeak: true`).
4. **Early Decision research (`/schools/bowdoin/early-decision` → `/early-index`):** Renders `bowdoin/early-decision` cleanly on both `1280×800` desktop (`rc-j4-bowdoin-ed-desktop.png` + `rc-j4-bowdoin-ed-card-desktop.png`) and `375×812` mobile (`rc-j4-bowdoin-ed-mobile.png`) with `0px` overflow and past-due `Dec 11` copy (`"were scheduled on Dec 11, 2026"`, `"Awaiting confirmation"`, `"Expected date passed"`); `/early-index` shows `"awaiting confirmation"` in WatchStrip, visible applicant-pool qualification banner below intro, `"EQUAL ADMIT RATES"` chart reference line (no `"SAME ODDS"`), and a wrapped, WCAG AA contrast-compliant Amherst tooltip (`320px` box, `0px` text overflow, `17.0px` dot separation clear of the `5px` `:focus-visible` outline, `0` Axe contrast violations).
5. **Scholarship discovery (`/scholarships` desktop & `375px` mobile):** Header distinguishes `95 unique programs (96 college listings across 74 schools)`, `.sch-count` reflects live filter reductions (`24 of 96 college listings`), school-type composition `<details>` sits collapsed below `.sch-filters`, and `46` recurring-deadline rows display `Recurring · no cycle year · Confirm date ↗` (`0` WCAG 2.5.3 / 2.5.8 Axe violations).
6. **Counselor sharing & export (`Harvard/Yale/Bowdoin/Duke/MIT` Shortlist + shared links + CSVs):** Single non-repetitive selectivity caution (`1` `"under 15%"` mention, with `Explore colleges admitting 50%+ in Browse →` transitioning cleanly to `Admit rate 50%+` Browse results), linked ED/EA pills without duplicate school lists, non-destructive `/browse?schools=harvard,bowdoin` preserving saved `stanford`, and working CSV downloads on Shortlist (`Download CSV`) and Match (`Export CSV`, preserving counselor schema headers).
7. **Journalist source verification (`/methodology`, `/methodology/positioning`, `/recipes/endowment-draw-rate`, `/schools/bowdoin/2025-26`):** `/methodology` opens with `"How we read the numbers"`, `/methodology/positioning` contains `0` `"chance-me"` occurrences and documents `#legacy-fields`, and year/recipe pages preserve reconstructed tables and `.xlsx` / `.csv` downloads.
8. **Returning mobile visitor (`375×812` & `320×568`, `10` saved schools):** Header shows `Shortlist (10)` with `0px` overflow; `/browse?view=shortlist` collapses after 3 chips (`Show all 10 colleges`), toggles cleanly from `Cards` to horizontally scrollable `Table` (`scrollWidth > clientWidth` inside `.browser-table-wrap`), and `/match?scope=shortlist` filters to the saved shortlist; `320×568` home/scholarships/early-index retain `0px` overflow.
9. **AI-agent data interpretation (`/api/mcp`, `/api/shortlist/positioning-bands`, `/llms.txt`, `/about`):** Hosted Streamable HTTP `initialize` (`200`), `tools/list` (`200`), and `get_positioning_bands` (`200`) carry explicit non-prediction guidance (`never present [legacy] admissions_outlook ...`); `/api/shortlist/positioning-bands?schools=bowdoin,purdue` returns `200` (`4,172 B`) and rejects `sat=1500` with `400`; `/llms.txt` and `/about` both answer `200` with zero `collegedata.fyi` occurrences while preserving `X-CollegeData-Client` compatibility guidance.

---

## 5. Prioritized Remaining Defects & Parked Follow-Up Work

All RC2 closeout items are reconciled in [`21-rc2-acceptance-ledger.md`](21-rc2-acceptance-ledger.md) (Amherst Early Index tooltip sizing/contrast/focus clearance and past-due Early Decision time-boundary handling are verified fixed).

### Parked PRDs & Separate Workstreams (Excluded from PRD 051 Scope)
- **`PRD-052` (Proposed):** Versioned retirement of legacy `/match` classification fields (`academic_fit`, `admissions_outlook`, `tier`, legacy cross-scale `gpaTiebreaker`) across counselor CSV, API v2, OpenAPI, MCP, `/llms.txt`, and PRDs `016`/`017`/`046`/`048`.
- **`PRD-053` (Proposed — New Phase 6/7 Gate):** Scholarships Discovery redesign — question-driven starter filters (major/merit/deadline/automatic vs competitive), improved mobile card scanning beyond table-card stacking, and current-cycle deadline calendar workflows. Also retire frozen `scholarships-v1.json` `dataset_id` (`collegedata-scholarships-v1-ad404057ba3f`) on `v2` release.
- **Research Examples Question-First Follow-Up (`/recipes`):** Keep existing analysis methodology and `.xlsx` downloads intact while reframing top-level index/guide intros around reader questions.
- **Standalone `@quadfile/mcp-server` (`v0.3.0`) npm Publish Dependency:** [`packages/mcp-server`](../../../packages/mcp-server) (`v0.3.0`) has synchronized bundled guidance in this branch, but `npx @quadfile/mcp-server` users on npm receive the previous published tarball until Anthony explicitly runs/authorizes `npm publish` after deployment.
- **Inherited Data-Owner Items (Logged in `04-tracking-issue.md` & [`21-rc2-acceptance-ledger.md`](21-rc2-acceptance-ledger.md)):** Scorecard year attribution sync across `257/258` public `school_insights` `source_summary` lines and `49+3` paragraphs (`docs/prd/050-scorecard-field-provenance.md`), Admissions chart `"enrolled seats"` wording (`T1`), Leads `1–3` (`H.101`, `purdue` `verified_values.jsonl`, `pricing-power-recipe-data.ts:871`), `B4-Q3` directory-only `OutcomesSection` deduplication, and `/changes` cleanup in `llms-txt.ts:78`.

---

## 6. Automated vs. Manual Assistive-Technology Gates (Strictly Separated)

### Automated & Emulated Checks Passed
- Deque `axe-core` WCAG 2.2 AA (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`) across Playwright suite + `11` responsive matrix scans (`375px`, `768px`, `1440px`), all reporting `0` violations and `0px` horizontal overflow.
- Headless Chromium `forcedColors: "active"` emulation (`/` , `/scholarships`, `/match`: `0px` overflow) and automated Escape/focus-restoration & Enter/Arrow tests.

### Required Owner / Physical-Device Sign-Off Gates Before Production Release
Automated checks **do not** verify assistive-technology announcements, OS zoom typography reflow, or real Windows High Contrast rendering:
1. **Screen Readers:** VoiceOver + Safari (macOS & iOS) and NVDA + Windows Firefox/Edge across Home search & clear control, `/schools/bowdoin` `On this page` & `PositioningCardProfile`, `/browse` 3-step Wizard & `Show list` tray, `/browse?view=shortlist` mobile `Share & export` & `Details` drawer, `/match` jump links & disagreement cards, `/scholarships` filter & deadline links, and `/early-index` keyboard chart navigation.
2. **OS / Browser Magnification:** `200%` text enlargement and `400%` browser zoom reflow across `/` (`320px`-equivalent), `/schools/bowdoin`, `/browse`, `/match`, and `/scholarships`.
3. **Physical Windows High Contrast:** Confirm `forced-colors` borders, `--caution-bg` amber notices, focus outlines (`:focus-visible`), and SVG chart strokes on native Windows.

---

## 7. Compact Owner Walkthrough, Deployment Checklist & Rollback Plan

### Compact Owner Walkthrough (Private Preview: `http://100.102.12.66:3101`)
1. **Homepage (`/`):** Check `"The reference desk"` / `"Let’s look it up."`, search box + clear button, dynamic scale line, `"Free to use. No account required. No paid placement."`, and Early Index class-share ledger.
2. **School Profiles (`/schools/bowdoin`, `/schools/purdue`, `/schools/goshen-college`):** Check mobile opening viewport identity + admit rate + `"View original report"` CTA, `On this page:` jump pills, Purdue `"Average in-state net price"` + out-of-state gap, Bowdoin 3-metric ED spotlight, and Bowdoin `PositioningCardProfile` with entered scores (`1540 SAT`, `24 ACT`).
3. **Discovery & Shortlist (`/browse` → `Help me get started` → Shortlist):** Verify Welcome disappears after setup, `"How it fits your search"` badge clarity, single selectivity caution with `"Explore colleges admitting 50%+ in Browse →"`, linked ED pills, mobile `Share & export` menu, and `10`-school collapse/table scroll.
4. **Match (`/match`), Scholarships (`/scholarships`), Early Index (`/early-index`), Methodology (`/methodology`):** Enter `SAT 1540` + `ACT 24` (`3.85 weighted`) to verify Trinity/Bowdoin disagreement cards and non-sticky `Export CSV` access; check Scholarships unique-vs-listing counts + collapsed school-type disclosure; check Early Index `"EQUAL ADMIT RATES"`; verify `/methodology` `"How we read the numbers"` and `/ink-lab/library` `404`.

### Deployment & Rollback Plan
1. **Pre-merge checks:** Run Vercel Preview build against latest `main` (`origin/main` currently `4c12345`), confirm runtime environment variables (`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, Formspree, optional `SUPABASE_SERVICE_ROLE_KEY`), verify operational status lamps (`.po-page`) and telemetry headers (`private, no-store, no-cache`), and confirm post-deploy smoke checks on `/api/mcp`, `/schools/bowdoin`, `/browse`, `/match`, `/pipeline-observation`, `/data-quality`, `/usage`, and `/api`.
2. **Optional Separate Package Release:** Only if/when authorized by owner post-deploy, publish `packages/mcp-server` (`v0.3.0`) cleanly (`npm publish` runs `prepublishOnly` `node --test`) so `npx` users get updated offline fallback instructions.
3. **Instant Rollback:** If any post-deploy regression appears on Vercel, trigger an instant Vercel production promotion back to the previous `main` deployment (`4c12345`), or `git revert` the squash/merge commit cleanly (`library-redesign` preserves atomic phase commits and zero schema/DB migrations).
