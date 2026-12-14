# PRD 051 RC2 Acceptance Ledger

**Branch / Worktree:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)  
**Private Review Preview:** `http://100.102.12.66:3101` (read-only production build; `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset)  
**Supporting Memos & Evidence:** [`19-phase7-release-candidate-memo.md`](19-phase7-release-candidate-memo.md) · [`20-phase7b-visual-consistency-audit.md`](20-phase7b-visual-consistency-audit.md) · [`scratch/phase7-rc/rc-journey-evidence.json`](../../../scratch/phase7-rc/rc-journey-evidence.json)

---

## 1. Former-Brand Owner Decisions

| Item | Status | Evidence & Notes |
|---|---|---|
| Remove historical former-domain prose from `/about` | **Verified complete** | Removed `"was called collegedata.fyi until November 2026..."` and unused `FORMER_NAME` import from [`web/src/app/about/page.tsx`](../../../web/src/app/about/page.tsx); verified in `brand.test.tsx`, `run-rc-journeys.mjs` (`aboutNoFormerDomain: true`), and [`rc-longtail-about-desktop.png`](../../../scratch/phase7-rc/screenshots/rc-longtail-about-desktop.png). |
| Remove former-domain transition notice from `/llms.txt` | **Verified complete** | Removed `"Quadfile was formerly collegedata.fyi..."` and unused `FORMER_NAME` import from [`web/src/lib/llms-txt.ts`](../../../web/src/lib/llms-txt.ts) while retaining the technical `X-CollegeData-Client` compatibility note; verified in `brand.test.tsx`, `crawler-discovery.test.ts`, and `run-rc-journeys.mjs` (`llmsNoFormerDomain: true`). |
| Remove former-brand opening from `README.md` | **Verified complete** | Removed `*Formerly collegedata.fyi...*` opening line from [`README.md`](../../../README.md); verified in `brand.test.tsx`. |
| Preserve frozen `scholarships-v1.json` dataset identifier & log `v2` retirement | **Verified complete** | Kept `"dataset_id": "collegedata-scholarships-v1-ad404057ba3f"` untouched in [`web/public/data/scholarships-v1.json`](../../../web/public/data/scholarships-v1.json) for checksum/consumer compatibility and recorded its scheduled `v2` retirement in [`ADR 0010`](../../decisions/0010-canonical-domain-quadfile-org.md), [`04-tracking-issue.md`](04-tracking-issue.md), and [`20-phase7b-visual-consistency-audit.md`](20-phase7b-visual-consistency-audit.md). |
| Preserve redirects, storage keys & historical records | **Verified complete** | `old-site-redirect.ts` (`301`/`308`), `old-api-host.ts`, `proxy.ts`, `cdfyi.*` browser storage keys, `X-CollegeData-Client` docs, and historical ADR Decision 7 preserved cleanly (`51/51` raw audit, `domain-hygiene.test.ts`, `brand.test.tsx`). |

---

## 2. Reconciled Phase 7 Correction Requests

| Item | Status | Evidence & Notes |
|---|---|---|
| Amherst Early Index tooltip sizing, contrast & keyboard-focus clearance | **Verified complete** | Enabled wrapping & `320px` maxWidth inside `.eit-tip dd.ei-num` ([`tokens.css`](../../../web/src/app/tokens.css), [`ChartHoverTooltip.tsx`](../../../web/src/components/ChartHoverTooltip.tsx)), switched `.eit-tip dt` and `.eit-tip__hint` on `#1e2822` to `var(--paper-3)` (`10.9:1` contrast), and set `gap={28}` in [`EarlyIndexTrendChart.tsx`](../../../web/src/components/EarlyIndexTrendChart.tsx). Verified via [`chart-tooltip-placement.test.ts`](../../../web/src/lib/chart-tooltip-placement.test.ts), Playwright [`early-index.spec.ts`](../../../web/tests/early-index.spec.ts), `run-rc-journeys.mjs` (`scrollWidth: 320 === clientWidth: 320`, `sepGap: 17.0px` clear of dot box / `>12px` outside `5px` focus outline, `0` Axe `color-contrast` violations), and [`rc-j4-early-index-chart-tooltip.png`](../../../scratch/phase7-rc/screenshots/rc-j4-early-index-chart-tooltip.png). |
| Past-due Early Decision announcement wording & time-boundary handling | **Verified complete** | Added `dec2026ScheduleState(round, asOf?)` in [`early-rounds.ts`](../../../web/src/lib/early-rounds.ts) covering exact ET/PT/CT/MT timestamps, calendar-day ET date-only schedules, multi-date compound schedules (`partial_passed`), and month-only ranges; updated `dec2026StatusLabel`, [`early-decision-copy.ts`](../../../web/src/lib/early-decision-copy.ts), [`EarlyRoundPage.tsx`](../../../web/src/components/EarlyRoundPage.tsx) (`"Awaiting confirmation"`, `"Expected date passed"`, past-due copy), and [`early-index/page.tsx`](../../../web/src/app/early-index/page.tsx) (`WatchStrip` `"· awaiting confirmation"`). Verified by `early-decision-copy.test.ts`, `early-decision-page.test.tsx` (live Bowdoin render & 66-school `LEDE_MAX_*` checks), and `rc-j4-bowdoin-ed-desktop.png` / `rc-j4-bowdoin-ed-card-desktop.png` / `rc-j4-bowdoin-ed-mobile.png`. |
| Incorrect Scorecard year attribution in published summaries & data-owner remediation plan | **Blocked (separate data-owner PRD 050 DB remediation)** + **Requires explicit owner acceptance** | Confirmed [`ArchiveLead.tsx`](../../../web/src/components/ArchiveLead.tsx) renders published Supabase `school_insights` rows directly with no UI rewrite (honoring no-DB-writes/no-editorial-generator sprint rules). Root cause & scope are documented in [`docs/prd/050-scorecard-field-provenance.md`](../../prd/050-scorecard-field-provenance.md): [`tools/insights/writer.ts`](../../../tools/insights/writer.ts) (`L266–274`) stamped `scorecard_data_year` (`"2022–23"`), affecting `257/258` public `source_summary` lines and `49+3` public summary paragraphs (including Bowdoin's). **Dependency:** Requires data-owner execution of PRD 050 Steps 1–5 (notably Step 3 `tools/insights/review.py edit` with `SUPABASE_SERVICE_ROLE_KEY` to strip the wrong year in Supabase without dropping paragraphs, followed by Step 4–5 staged November per-field provenance regeneration). **Owner decision needed:** Ship PRD 051 UI cleanly while PRD 050 Step 3 patches Supabase independently, or hold launch until Step 3 completes. |
| Supplemental visitor-journey evidence requested during Phase 7 review | **Verified complete** | Updated [`run-rc-journeys.mjs`](../../../scratch/phase7-rc/run-rc-journeys.mjs): corrected `rc-j4-bowdoin-ed-desktop.png` to true `1280×800` desktop (`375×812` moved to `rc-j4-bowdoin-ed-mobile.png`) plus `rc-j4-bowdoin-ed-card-desktop.png`, upgraded J4 Amherst tooltip geometry/contrast checks, and added `rc-j1-browse-guided-step-desktop.png`, `rc-j2-browse-affordability-desktop.png`, `rc-j6-shared-shortlist-desktop.png`, `rc-j7-methodology-positioning-desktop.png`, `rc-j8-compare10-mobile-drawer.png`, and J9 `/llms.txt` + `/about` assertions. All `9/9` journeys passed (`49` screenshots, `11` responsive matrix scans, `0` Axe violations, `0px` overflow) in [`rc-journey-evidence.json`](../../../scratch/phase7-rc/rc-journey-evidence.json) and [`contact-sheet.png`](../../../scratch/phase7-rc/contact-sheet.png). |

---

## 3. Release-Blocking Owner & Assistive-Technology Gates

| Gate | Status | Details |
|---|---|---|
| Physical VoiceOver (macOS/iOS) & NVDA (Windows) screen-reader pass | **Requires explicit owner acceptance** | Automated `axe-core` WCAG 2.2 AA (`0` violations) does not verify screen-reader announcements or reading order (`19-phase7-release-candidate-memo.md` Section 6). |
| `200%` text enlargement & `400%` browser zoom reflow | **Requires explicit owner acceptance** | Manual browser/OS magnification verification across `/`, `/schools/bowdoin`, `/browse`, `/match`, and `/scholarships`. |
| Native Windows High Contrast (`forced-colors`) verification | **Requires explicit owner acceptance** | Headless Chromium `forcedColors: "active"` passed (`contact-sheet-forced-colors.png`), which does not substitute for native Windows hardware rendering. |
| Standalone `@quadfile/mcp-server` `v0.3.0` npm publish | **Blocked (awaiting post-web-deploy owner authorization)** | Repo package tests (`66/66` Node) are green; public npm tarball stays on prior release until owner runs/authorizes `npm publish` after web launch. |

---

## 4. Final Build Verification Summary (Executed Cleanly on Final Source Code)

- Static Tailwind/legacy RGBA greps: **0 hits** · `web` + `tools/insights` TypeScript: **0 errors** · Node tests: **66/66** (`15` suites)
- Python `identity_guard`, `school_redirect_guard` & `browser_backend`: **164/164** unittest
- Vitest full suite: **215 files / 3,445 passed** (`1` skipped live-DB file / `5` tests, `2` expected fail, `0` failed)
- `CI=1 next build`: **73/73 pages** · Raw HTTP/SEO/redirect audit: **51/51 OK** · 3-run perf: **`CLS=0`, `0px` overflow** (`/` `+1.19%`, `/schools/bowdoin` `-4.53%`)
- Playwright (`--workers=2`): **563 passed | 219 viewport/env-skipped | 0 failed** · 9 journeys: **9/9 (`49` PNGs)** · Phase 7B after audit: **56/56 clean (`44` PNGs)**
