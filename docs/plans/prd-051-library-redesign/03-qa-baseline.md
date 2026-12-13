# Phase 0 QA Baseline · Library Redesign (PRD 051)

**Date:** 2026-12-13  
**Host / OS:** Linux (`bolewood-gpu-1`)  
**Repository root:** `/home/santhonys/code/quadfile` (`main` at `6965ed52dd30dfe1c68b5d19efbdd5213a1c03a5`, 0 ahead / 6 behind `origin/main`, untouched)  
**Dedicated sprint worktree:** `/home/santhonys/orca/workspaces/quadfile/library-redesign` (branch `library-redesign`, clean baseline)  
**Base SHA (`origin/main`):** `2335325c19da8b1c0c4df814ef61fee7036fd622` (`data: hold Notre Dame 2025-26 admitted (stored 4,899; file prints 3,320) (#752)`)  
**Designer handoff baseline:** `d7fc7a3bd657051a260d73bf11f1a86aa881f7ed` (0 ahead / 7 behind `origin/main`; precedes `6965ed5` PRD 041 A/E1 zero-share & net-price contracts plus 6 commits `a6d11c4..2335325`)  
**Prototype commit / packet verification:** `3303e30e5d9d0b8e8c91fc22b2fa4ab3af632a8` · `SHA256SUMS` `37` / `37` files `OK`  
**Toolchain (gitignored under `scratch/` and `web/node_modules/`):** Node `v22.24.0` (`node-v22.24.0-linux-x64.tar.xz` verified), `npm 10.9.9`, `npm ci` (`252` packages), Playwright Chromium `147.0.7727.15` (`chromium_headless_shell-1217`)

---

## 1. Environment Separation (Base vs Deployed Prod vs Mockup)

Per `brief/04-QA.md`, Phase 0 explicitly separates three targets:

| Target | Location | Build / Source Vintage | Data & Environment Mode | Status in Phase 0 |
|---|---|---|---|---|
| **Local base** | `http://127.0.0.1:3100` | Production Next.js build (`npm run build`, `CI=1`) from `2335325` | Read-only public `anon` Supabase key + local repo files; Formspree testform; `SUPABASE_SERVICE_ROLE_KEY` unset | **Executed & measured** (`next start`, Playwright, curl, axe) |
| **Deployed production** | `https://www.quadfile.org` | Live Vercel deployment | Live production service | **Not directly scraped/written** in Phase 0; local build reads current Supabase read-only `anon` rows |
| **Local prototype** | `http://127.0.0.1:8364` | Static HTTP server serving `Quadfile-Library/prototype/` (`d7fc7a3` snapshot) | Hardcoded 6-school fixtures (`Bowdoin`, `Swarthmore`, `Purdue`, `Howard`, `Princeton`, `UNC`) + stale `catalog.js` (`d7fc7a3`) | **Executed & measured** (Playwright, curl, axe) |

Ports `3100` and `8364` were verified closed immediately after captures (`PORTS_3100_8364_CLEAN`).

---

## 2. Verification Matrix (Clean Base `2335325`)

All logs are retained outside git tracking in `scratch/library-redesign-phase0/`.

| Check | Command | Exit | Result & Exact Counts | Notes / Scope | Log / Artifact |
|---|---|---|---|---|---|
| Web TypeScript | `npm run typecheck` | `0` | `tsc --noEmit` passed cleanly | Full `web/` project | `scratch/.../typecheck.log` |
| Insights CLI TypeScript | `./node_modules/.bin/tsc -p ../tools/insights/tsconfig.json` | `0` | Passed cleanly (`0` errors) | Governed insights toolchain | `scratch/.../insights-tsc.log` |
| Vitest unit & integration | `npm test` | `0` | **207 passed \| 1 skipped (208)** test files; **3,307 passed \| 2 expected fail \| 5 skipped (3,314)** tests | Skipped: `src/lib/acceptance-history.measure.test.ts` (5 opt-in live-read tests gated on `ACCEPTANCE_MEASURE`). Expected fail (`it.fails`): `web/src/lib/source-mismatch.test.ts:210, 216`. | `scratch/.../vitest.log` |
| Runtime API host check | `python3 tools/ops/check_runtime_api_host.py` | `0` | `ok: no runtime file names the custom API host` | Repo ops guard | Direct command output |
| Finder identity guard | `python3 tools/finder/identity_guard.py` | `0` | `2,978 matched, 0 excepted, 26 warnings, 0 errors` | Institution identity parity | Direct command output |
| Redirect guard | `python3 tools/finder/school_redirect_guard.py` | `0` | `Retired school redirect manifest verified.` | Redirect manifest check | Direct command output |
| Early rounds validate | `python3 tools/early_rounds/validate.py` | `0` | `ok: 66 schools (55 early decision, 11 early action), last verified 2026-12-12` | Early Index / ED cohort data | Direct command output |
| Next.js production build | `npm run build` (`CI=1`, anon key, Formspree testform) | `0` | Build completed; `Proxy (Middleware)`, static (`○`), SSG (`●`), dynamic (`ƒ`) routes built cleanly | `SUPABASE_SERVICE_ROLE_KEY` unset | `scratch/.../next-build.log` |
| Playwright smoke suite | `npm run test:smoke` (`PLAYWRIGHT_BASE_URL=http://127.0.0.1:3100`, `CI=1`) | `0` | **495 passed \| 215 skipped (1.6m)** across `22` spec files (`chromium`: `351` passed, `4` skipped; `mobile-chrome`: `144` passed, `211` skipped) | Uses `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE="ubuntu24.04-x64"`; headless Chromium `147.0.7727.15` | `scratch/.../playwright-smoke.log` |
| Raw no-JS HTTP audit | `raw-audit.py` (`curl` / Python HTTP client) | `0` | `RAW_AUDIT_OK 24` (+ `/design-system` verified `200 OK` vs `/design-system/` `308 -> /design-system`) | Verifies SSR HTML without JS, canonical, robots, headers, JSON-LD | `scratch/.../raw-html-audit.md` |
| Palette debt audit | `grep -rnE "(bg\|text\|border)-(blue\|gray)-\|bg-white" web/src` | — | `30` total lines: **`25` non-test lines** across 5 files (`MarkdownView.tsx` [19], `CopyButton.tsx:34` [1], `StatsBar.tsx:7-8` [2], `format.ts:83,88` [2], `privacy/page.tsx:65` [1]) + `5` test assertion lines | Documents baseline debt; `format.ts` & `privacy/page.tsx` not listed in `AGENTS.md` | `scratch/.../palette-debt-grep.log` |

---

## 3. Raw No-JS HTML, Headers & SEO Audit (`2335325` vs Prototype)

Measured with JavaScript disabled against `http://127.0.0.1:3100` (base) and `http://127.0.0.1:8364` (prototype):

| Route | Status | Cache-Control / Location | Title | H1 | Canonical | Robots | JSON-LD / Alternates | Bytes |
|---|---|---|---|---|---|---|---|---|
| `/` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Quadfile — Free college data, straight from the source` | `Real college data, straight from the schools.` | `https://www.quadfile.org` | `index` | `WebSite` | 40,563 |
| `/schools/bowdoin` | 200 | `s-maxage=604800, stale-while-revalidate=30931200` | `Bowdoin College Common Data Set \| Quadfile` | `Bowdoin College` | `https://www.quadfile.org/schools/bowdoin` | `index` | `CollegeOrUniversity, BreadcrumbList, DataCatalog`, RSS (`feed.xml`), JSON (`/api/schools/bowdoin/facts`) | 370,882 |
| `/schools/bowdoin/2025-26` | 200 | `s-maxage=604800, stale-while-revalidate=30931200` | `Bowdoin College Common Data Set 2025-26: 6.8% admit rate \| Quadfile` | `Bowdoin College 2025-26 Common Data Set` | `https://www.quadfile.org/schools/bowdoin/2025-26` | `index` | `Dataset, Dataset, BreadcrumbList`, RSS, JSON | 1,096,708 |
| `/schools/bowdoin/acceptance-rate` | 200 | `s-maxage=604800, stale-while-revalidate=30931200` | `Bowdoin College Acceptance Rate: 6.8% for Fall 2025 \| Quadfile` | `Bowdoin College acceptance rate` | `https://www.quadfile.org/schools/bowdoin/acceptance-rate` | `index, follow` | `BreadcrumbList` | 67,632 |
| `/schools/bowdoin/early-decision` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Bowdoin College Early Decision Rate: 14.9% for Fall 2025 \| Quadfile` | `Bowdoin College early decision acceptance rate` | `https://www.quadfile.org/schools/bowdoin/early-decision` | `index, follow` | `BreadcrumbList, WebPage` | 73,683 |
| `/schools/purdue` | 200 | `s-maxage=604800, stale-while-revalidate=30931200` | `Purdue University Common Data Set \| Quadfile` | `Purdue University` | `https://www.quadfile.org/schools/purdue` | `index` | `CollegeOrUniversity, BreadcrumbList, DataCatalog`, RSS, JSON | 324,230 |
| `/schools/swarthmore` | 200 | `s-maxage=604800, stale-while-revalidate=30931200` | `Swarthmore College Common Data Set \| Quadfile` | `Swarthmore College` | `https://www.quadfile.org/schools/swarthmore` | `index` | `CollegeOrUniversity, BreadcrumbList, DataCatalog`, RSS, JSON | 368,689 |
| `/browse` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Schools Discovery \| Quadfile` | `Find colleges that fit what matters to you` | `https://www.quadfile.org/browse` | `index` | `—` | 95,891 |
| `/match` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Match \| Quadfile` | `Build your college list from published numbers` | `https://www.quadfile.org/match` | `index` | `—` | 552,793 |
| `/scholarships` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Scholarship programs \| Quadfile` | `Named merit scholarships` | `https://www.quadfile.org/scholarships` | `index` | `—` | 213,489 |
| `/early-index` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Quadfile Early Index: Where Early Decision Changes the Odds \| Quadfile` | `Quadfile Early Index` | `https://www.quadfile.org/early-index` | `index` | `Dataset` | 321,617 |
| `/schools` | 200 | `s-maxage=3600, stale-while-revalidate=31532400` | `Schools \| Quadfile` | `Schools` | `https://www.quadfile.org/schools` | `index` | `—` | 782,792 |
| `/pipeline-observation` | 200 | `private, no-store, no-cache, max-age=0, must-revalidate` | `Pipeline status \| Quadfile` | `Pipeline status` | `https://www.quadfile.org/pipeline-observation` | `index` | `—` | 140,086 |
| `/pipeline-observation.json` | 200 | `private, no-store, no-cache, max-age=0, must-revalidate` | `—` | `—` | `—` | `index` | `—` | 24,928 |
| `/discover` | 308 | `Location: /browse` | `Quadfile — Free college data, straight from the source` | `—` | `https://www.quadfile.org` | `index` | `—` | 15,953 |
| `/pipeline` | 308 | `Location: /pipeline-observation` | `—` | `—` | `—` | `—` | `—` | 21 |
| `/schools/university-of-chicago` | 308 | `Location: /schools/uchicago` | `—` | `—` | `—` | `—` | `—` | 17 |
| `/changes` | 404 | `private, no-cache, no-store, max-age=0, must-revalidate` | `Quadfile — Free college data, straight from the source` | `—` | `https://www.quadfile.org` | `noindex` | `—` | 15,845 |
| `/design-system` | 200 | Direct check OK (rewrites to `/design-system/index.html`) | `—` | `—` | `—` | `—` | Static HTML guide | — |
| `/design-system/` | 308 | `Location: /design-system` | `—` | `—` | `—` | `—` | `—` | 14 |
| `/robots.txt` | 200 | `s-maxage=31536000` | `—` | `—` | `—` | `—` | Allows `/`; disallows `/ink-lab`, `/feedback` | 286 |
| `/sitemap.xml` | 200 | `public, max-age=0, must-revalidate` | `—` | `—` | `—` | `—` | `locs=7204` | 1,361,588 |
| `/llms.txt` | 200 | `public, s-maxage=3600, stale-while-revalidate=86400` | `—` | `—` | `—` | `—` | Machine index (lists `/changes` — inherited drift) | 9,479 |
| `/openapi.json` | 200 | `public, s-maxage=3600, stale-while-revalidate=86400` | `—` | `—` | `—` | `—` | OpenAPI 3.1 contract | 20,801 |
| **`PROTO /`** | 200 | Static asset | `Quadfile · The Reference Desk` | `—` | `—` | `—` | **Empty `<main id="view"></main>` (0 SSR content)** | 2,321 |

Key no-JS findings:
- Production delivers complete semantic SSR HTML (`40.6 KB` on `/`, `370.9 KB` on `/schools/bowdoin`, `1.10 MB` on `/schools/bowdoin/2025-26`, `552.8 KB` on `/match`, `782.8 KB` on `/schools`), canonical links, JSON-LD graphs, RSS/JSON `<link rel="alternate">` tags, and `7,204` sitemap URLs.
- Prototype `/` renders `2,321` bytes with an empty `<main id="view"></main>`, zero indexable route URLs (`#hash` SPA), and zero canonical/JSON-LD/RSS/sitemap output.

---

## 4. Automated Axe-Core & 3-Run Cold-Load Performance (`metrics-and-axe.json`)

### Automated axe-core WCAG 2.2 AA (Initial Desktop States Only)

All `6` initial desktop scans reported **`0` violations**:
- `base /`, `proto #home`, `base /schools/bowdoin`, `proto #bowdoin`, `base /browse`, `proto #find` -> `violationCount: 0`.
- Existing Playwright `accessibility.spec.ts` also passes across desktop + mobile + interactive popovers/modals/charts (included in the `495` passing smoke checks).

> **CRITICAL LIMITATION:** `violationCount: 0` on initial automated axe scans is **NOT WCAG 2.2 AA certification**. Screen readers (VoiceOver/Safari, NVDA), 200%/400% zoom, `forced-colors`, `prefers-reduced-motion`, 320px/768px/1440px reflow, and expanded modal/drawer/chart states remain required manual/automated gates (Section 7).

### 3-Run Cold-Load Performance Comparison (1280×800 Desktop)

| Target & Route | Reqs | Total Decoded Bytes | JS Decoded Bytes | DCL Range (ms) | Load Range (ms) | LCP Range (ms) | CLS Range | Horiz Overflow |
|---|---|---|---|---|---|---|---|---|
| **Base `/`** | `72` | `3,847,371` | `1,439,362` | `29–36` | `141–168` | `68–88` | **`0`** | `0 px` |
| **Proto `#home`** | `19` | `5,204,724` | **`4,721,396`** | `119–144` | `196–226` | `216–248` | **`0.1139–0.114`** | `0 px` |
| **Base `/schools/bowdoin`** | `60` | `3,389,233` | `1,574,314` | `34–94` | `160–176` | `164–176` | **`0`** | `0 px` |
| **Proto `#bowdoin`** | `19` | `5,097,742` | **`4,721,396`** | `93–113` | `162–189` | `172–204` | **`0.114`** | `0 px` |
| **Base `/browse`** | `56` | `6,428,246` | `1,439,362` | `25–35` | `113–131` | `40–56` | **`0`** | `0 px` |
| **Proto `#find`** | `18` | `4,953,770` | **`4,721,396`** | `105–108` | `175–186` | `184–192` | **`0.114`** | `0 px` |

Performance diagnosis:
- Prototype loads **`4.72 MB` of decoded JS on every view** because `catalog.js` is loaded eagerly on `#home` and `#bowdoin`, whereas production `/browse` lazy-loads `schools-core.d855b944fd7c.json` only on `/browse` (keeping `/` and `/schools/[school_id]` at `1.44–1.57 MB` decoded JS).
- Prototype triggers **`CLS 0.1139–0.114`** (exceeding Core Web Vitals `0.10` good threshold) due to hash client mounting and unsized font/DOM updates; production achieves **`CLS 0`** on every measured route (aided by SSR HTML, `next/font/local` swap, and pre-paint `<html data-shortlist>` sizing).
- **Proposed Phase 1–7 Budgets (lab baseline gates):** `CLS <= 0.05` (target `0`), decoded JS per route within `+5%` of base, `0` horizontal overflow at 375px and 1280px, preserve lazy Discovery JSON split and SSR HTML without JS.

---

## 5. Matched Visual Screenshot Index (`56` PNGs in `scratch/library-redesign-phase0/screenshots/`)

Captured by `capture.mjs` across `28` case/viewport/side entries (paired fold + full-page PNGs, `0 px` horizontal overflow across all 28):

- `home` (`1280x800` & `375x812`): `home-{desktop,mobile}-{base,proto}{,-full}.png`
- `school-bowdoin` (`1280x800` & `375x812`): `school-bowdoin-{desktop,mobile}-{base,proto}{,-full}.png` (Base H1 `Bowdoin College`; note `MetricBand` pushed below desktop/mobile fold by `school_insight` + 2-paragraph `Keep in mind` caution + `ArchiveLead`)
- `school-purdue` (`1280x800` & `375x812`): `school-purdue-{desktop,mobile}-{base,proto}{,-full}.png` (Base puts 8-cell `MetricBand` above fold; Prototype displays empty middle hero tile `"No binding ED"`)
- `browse` (`1280x800` & `375x812`): `browse-{desktop,mobile}-{base,proto}{,-full}.png` (Base H1 `Find colleges that fit what matters to you`; Proto H1 `What matters to you?`)
- `compare-shared` (`1280x800` & `375x812`): `compare-shared-{desktop,mobile}-{base,proto}{,-full}.png` (Base `/browse?schools=bowdoin,swarthmore&view=shortlist` H1 `A shared list, side by side`; Proto `#pair/swarthmore/bowdoin` H1 `Bowdoin & Swarthmore`)
- `shortlist-saved-2` (`1280x800` & `375x812`): `shortlist-saved-2-{desktop,mobile}-{base,proto}{,-full}.png` (Base H1 `Your shortlist, side by side` with `#1 ANCHOR`, `Make #1`, `SnapshotTable`; Proto H1 `My college list.`)
- `match` (`1280x800`): `match-desktop-{base,proto}{,-full}.png` (Base `/match` full builder; Proto `#scores` 6-school demo)
- `scholarships` (`1280x800`): `scholarships-desktop-{base,proto}{,-full}.png` (Base `/scholarships` 95-award directory; Proto `#awards` single Purdue anecdote)

---

## 6. Live-Write Safety Flags (Do Not Trigger in Sprint QA Without Isolation)

1. **`recordApiUsageEvent()` (`web/src/proxy.ts:67`, `web/src/app/api/mcp/route.ts:154`, `web/src/lib/api-usage.ts:192-207`)** — Inserts operational telemetry into live Supabase `api_usage_events` **if and only if `SUPABASE_SERVICE_ROLE_KEY` is set**. Rule: keep `SUPABASE_SERVICE_ROLE_KEY` unset during all redesign dev builds, local servers, and Playwright runs.
2. **`web/src/lib/acceptance-history.measure.test.ts`** — Queries live Supabase when `ACCEPTANCE_MEASURE` env var is set (5 tests skipped cleanly by default). Rule: leave `ACCEPTANCE_MEASURE` unset in local UI QA.
3. **`web/tests/community-feedback.spec.ts`** — Safe in test mode (`page.route` intercepts Formspree submissions), writes PNG artifacts into `../scratch/community-feedback/`. Never point `/feedback` tests at live Formspree endpoints.

---

## 7. Unrun & Manual Release QA Gates

| Check | Status in Phase 0 | Owner | Required Phase Gate |
|---|---|---|---|
| VoiceOver + Safari (macOS & iOS) | **Unrun** (Linux host) | Anthony / Release QA | Before Phase 7 release sign-off |
| NVDA + Windows Firefox/Edge | **Unrun** (Linux host) | Anthony / Release QA | Before Phase 7 release sign-off |
| `320px`, `768px`, `1440px` breakpoints | **Unrun** (`375px` & `1280px` captured) | Orca | Phases 1–3 & 7 |
| `200%` text resize & `400%` browser zoom | **Unrun** | Orca / Anthony | Phases 1, 3, 4 & 7 |
| `prefers-reduced-motion` & Windows `forced-colors` | **Unrun** | Orca / Release QA | Phases 1 & 7 |
| Expanded modal, drawer, error, & print CSS walkthroughs | Partial (Vitest + selected smoke specs pass; Library print/modal pass needed per slice) | Orca | Every milestone (Phases 1–7) |

---

## 8. Prototype QA Verification Leads & Inherited Baseline Backlog

These four verification leads and five inherited baseline items are reproduced from clean `origin/main` (`2335325`). Per `brief/02-IMPLEMENTATION-PRD.md` & `05-RETURN-TO-ANTHONY.md`, **data fixes and non-redesign baseline bugs are parked in a separate backlog (`X4`, `T2`, `T3`, `E1`)** so UI redesign work does not conflate data-integrity remediation with layout/voice decisions.

### Lead 1 · Bowdoin / Howard C21 Fall 2024 vs 2025–26 Edition (`E1`)
- **Bowdoin:** `data/early-rounds/schools.json:2313-2369` already classifies Bowdoin as `c21_cohort_status: "label_typo_verified"` (noting C21 page header printed Fall 2024 wording in the 2025–26 file; `verified_date` and `verified_cds_year` remain `null`). The prototype (`records.js:6,60`) ignores this verification classification and treats it as an unresolved conflict.
- **Howard:** Howard is absent from `data/early-rounds/schools.json` (`compare-15-schools.json` shows `2024–25: 348/172` vs `2025–26: 430/363`). Park `verified_date` backfill (Bowdoin) and independent C21 check (Howard) in Lead 1 data backlog.

### Lead 2 · Purdue 2024–25 C42 `30,272` vs `39,272` (`T3`, `X4`)
- **Reproduced & partially gated:** `data-quality/reports/2026-11-25.json` (`fed: ["s","l","m"]`, `sums: ["cant_check","off_more","doesnt"]`) and `prd-041-spike-report.md` (`ipeds_suppress`) confirm the `30,272` vs `39,272` anomaly (`C1_HUB_GATE` suppresses Purdue `2024-25` C1 on hubs/trends).
- **Two inherited gaps verified on `2335325`:**
  1. `purdue` has `0` rows in `verified_values.jsonl`, so commit `a076a17` year-page/download cell withholding does not yet fire on `/schools/purdue/2024-25` or raw CDS downloads.
  2. Static fixture `web/src/lib/pricing-power-recipe-data.ts:871` still publishes `cdsAcceptanceRate: 0.3638` and `cdsYieldRate: 0.3788` (`11,467 / 30,272`) on `/recipes/acceptance-vs-yield`.
- **Action:** Preserve repo gate architecture (reject prototype's UI-only `records.js:41,51` hack) and park Purdue `verified_values.jsonl` + static recipe cleanup in Backlog.

### Lead 3 · H2 Aid Periods (`H.101`) vs Report Cover Year & `J >= K` (`T2`, `X4`)
- **Genuine prototype catch (`plots.js:103`):** `tier4_cleaner.py` extracts `H.101`, but **nothing in `web/src/` reads `H.101` today**. `web/src/lib/trend-gates.ts:778-779` stamps `H.211` aid-trend series using the CDS document cover academic year rather than the H2 aid award period (final vs estimated). Additionally, `school_merit_profile` lacks `H.204`/`H.205` coverage and an explicit `J >= K` invariant check (visible on Purdue/UNC/Howard).
- **Action:** Keep production `$0`-axis `TrendPanelGroup` and `cpi-u.ts` (2015–2025), and park `H.101` period alignment + `J >= K` invariant in Data Integrity Backlog.

### Lead 4 · Swarthmore 2022 → 2025 Admissions Trends (`T1`)
- Exact 2022 → 2025 counts (`14,707 → 12,995` applicants, `1,019 → 977` admitted, `433 → 426` enrolled) compute exact changes of **`−11.64%`**, **`−4.12%`**, **`−1.62%`**.
- Prototype (`plots.js`) prints 1-decimal deltas (`−11.6%`, `−4.1%`, `−1.6%`); production `AdmissionsTrendPlot` (`formatPctChange`) rounds to whole percents (`−12%`, `−4%`, `−2%`) while exposing exact raw integer counts in the companion `<details>` table and keyboard `<select>`. Both are mathematically reconcilable.

### Additional Inherited Baseline Faults Verified on `2335325` (`X4`)
1. `web/src/lib/llms-txt.ts:78` advertises `/changes`, which currently returns HTTP `404` (`noindex`).
2. `web/src/components/SchoolBrowser.tsx:160-164` CSV export `csvEscape` lacks CWE-1236 formula-injection protection (`=`, `+`, `-`, `@`, `\t`, `\r` prefix guarding present in `discovery-csv.ts`).
3. `web/src/lib/format.ts:83,88` and `web/src/app/privacy/page.tsx:65` contain Tailwind `gray` classes not listed in `web/AGENTS.md`'s 3 legacy-debt files (`MarkdownView.tsx`, `CopyButton.tsx`, `StatsBar.tsx`).
4. `web/DESIGN_SYSTEM.md:164` (quotes italic homepage H1 whereas `web/src/app/page.tsx:111-119` does not italicize) and `web/VOICE.md:70,151-153` lag shipped copy.
5. `web/src/app/early-index/page.tsx:31,221` uses `"Changes the Odds"` in title/display heading despite `cautions.ts:87` anti-causal framing (mild wording polish queued for Phase 6).
6. `web/src/app/layout.tsx:74-79` lacks a Skip-to-content link (`A3` — recommended to **adopt** from prototype in Phase 1).
