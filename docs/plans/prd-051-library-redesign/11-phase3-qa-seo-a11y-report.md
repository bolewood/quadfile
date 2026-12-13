# Phase 3 QA, SEO Parity & Mobile Accessibility Report

**Verified post-final-edit state:** Branch `library-redesign` after all Phase 3 visual, navigation, contrast, spacing, and metadata fixes (`school-profile-meta.ts`, `SchoolOriginalReportLink.tsx`, `MetricBand.tsx`, `ArchiveLead.tsx`, `schools/[school_id]/page.tsx`, `[year]/page.tsx`, `acceptance-rate/page.tsx`, `gpa/page.tsx`, `EarlyRoundPage.tsx`, `FieldsView.tsx`, `Nav.tsx`, `app/page.tsx`, `tokens.css`, `tests/mobile-school-a11y.spec.ts`, `tests/smoke.spec.ts`). Environment: Node `v22.24.0`, `NODE_OPTIONS="--dns-result-order=ipv4first"`, read-only anon key, `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset.

---

## 1. Automated Verification Summary (All Run Post-Final-Edit)

| Check | Command | Result | Exact Notes |
|---|---|---|---|
| TypeScript (`web`) | `npm run typecheck` | **PASS** (exit `0`) | `0` errors across app + test files |
| Vitest unit & integration | `npm test` (`vitest run`) | **PASS** (exit `0`) | **`213 passed \| 1 skipped (214)` files; `3,412 passed \| 2 expected fail \| 5 skipped (3,419)` tests** (incl. `school-profile-meta.test.ts` `8/8`, `MetricBand.test.tsx`, `jsx-whitespace.test.ts`, `brand.test.tsx`; skipped: 5 opt-in live tests in `acceptance-history.measure.test.ts`; xfail: `source-mismatch.test.ts:210,216`) |
| Production Next.js build | `npm run build` | **PASS** (exit `0`) | **`74/74`** static & SSG routes compiled cleanly |
| Python repo & data guards | `check_runtime_api_host.py`, `identity_guard.py`, `school_redirect_guard.py`, `validate.py` | **PASS** (all exit `0`) | `ok: no runtime file names the custom API host`; `2,978 matched, 0 excepted, 26 warnings, 0 errors`; retired redirects verified; `66` early-round schools (`55` ED, `11` EA, verified `2026-12-12`) |
| Operator route isolation | Live `next start` check via Playwright (`domcontentloaded`) | **PASS** (exit `0`) | `/pipeline-observation`, `/data-quality`, `/usage` all `status=200`, `body` `rgb(241, 236, 225)`, `.school-record` count `0` |
| Full Playwright suite | `PLAYWRIGHT_BASE_URL="http://127.0.0.1:3100" npx playwright test --workers=4` | **PASS** (exit `0`, `1.8m`) | **`509 passed \| 215 skipped \| 0 failed`** (`724` total across `chromium` & `mobile-chrome`, incl. `14/14` in `mobile-school-a11y.spec.ts`, `shared-shortlist.spec.ts`, `early-decision-layout.spec.ts`, `acceptance-rate-layout.spec.ts`, `accessibility.spec.ts`, `nav-more-menu.spec.ts`, `smoke.spec.ts`) |

---

## 2. Mobile `375×812` Accessibility & Opening-Viewport Results ([mobile-school-a11y.spec.ts](../../../web/tests/mobile-school-a11y.spec.ts))

Executed in BOTH `chromium` and `mobile-chrome` Playwright projects (`14` test runs total, `0` skipped), enforcing `AxeBuilder` (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa` + experimental `label-content-name-mismatch`) and `scrollWidth <= window.innerWidth`:

| Route (`375×812`) | HTTP | `chromium` & `mobile-chrome` Axe Violations | Horizontal Overflow | First-Screen Metric Measurement |
|---|---:|---:|---:|---|
| `/schools/bowdoin` | `200` | `0` | `0 px` | `h1Bottom = 221 px < 812`; masthead `admitBottom = 327 px < 812` |
| `/schools/purdue` | `200` | `0` | `0 px` | `h1Bottom = 221 px < 812`; masthead `admitBottom = 327 px < 812` |
| `/schools/goshen-college` | `200` | `0` | `0 px` | `h1Bottom = 221 px < 812` (Directory-only, no CDS admit box) |
| `/schools/bowdoin/2025-26` | `200` | `0` | **`0 px`** (down from **`278 px`** on `d42118f`) | `h1Bottom = 244 px < 812` |
| `/schools/bowdoin/acceptance-rate` | `200` | `0` | `0 px` | `h1Bottom = 291 px < 812` |
| `/schools/bowdoin/early-decision` | `200` | `0` | `0 px` | `h1Bottom = 358 px < 812` |
| `/schools/princeton/gpa` | `200` | `0` | `0 px` | `h1Bottom = 328 px < 812` |

### Playwright `215`-Test Skip Disclosure (None Counted as Verified)
- Adding `mobile-school-a11y.spec.ts` (`14/14` passed, `0` skipped) closed the `375×812` mobile school-profile `axe-core` gap carried forward from Phase 2 (`accessibility.spec.ts` remains skipped under `isMobile` for non-school routes).
- The remaining `215` skipped runs match the baseline Phase 2 skip guards across `web/tests/*.ts` (never counted as verified):
  - `desktop only` / `desktop widths only` / `desktop viewport scan` on `mobile-chrome`: `acceptance-rate-layout.spec.ts`, `acceptance-rate-consistency.spec.ts`, `early-decision-layout.spec.ts`, `accessibility.spec.ts`, `gpa-layout.spec.ts`, `shared-shortlist.spec.ts` (`desktop journey`), `share-fallback.spec.ts`, and `discovery-interactions.spec.ts` (`desktop layout check`).
  - `mobile project only` / `phone layout check` on `chromium`: `smoke.spec.ts:402` and `discovery-interactions.spec.ts:345`.
  - Conditional `dataQualityLaunched()` (`DATA_QUALITY_LAUNCHED` built gate) / width skips in `data-quality-drill.spec.ts` and `data-quality-hydration.spec.ts`.

### Automated vs. Outstanding Manual Accessibility Gates
- **Automated passes (verified here):** Desktop (`1280×900`) and Mobile (`375×812`) `axe-core` WCAG 2.2 AA (`label-content-name-mismatch` enabled), interactive chart keyboard navigation (`EarlyDecisionPlot` arrow keys, `<select>` / tab-focusable `TrendPanelGroup`), open `Share` popover & `More` popover focus/Escape behavior, `0 px` horizontal overflow on desktop/tablet/mobile (`375×812`), and CSS `@media (forced-colors: active)` focus outlines.
- **Outstanding manual checks required before production release (not executable on headless Linux):**
  - Real VoiceOver (macOS/iOS Safari) and NVDA (Windows) screen-reader walkthrough of the Paper Folio masthead, Reading Glasses cautions, Two-Tier `MetricBand`, ED spotlight, and exact-data `<details>` tables.
  - Physical Windows High Contrast (`forced-colors`) verification on `.cd-cautions`, `.qf-lib-ed-spotlight`, and `SchoolOriginalReportLink`.
  - Browser page-level `200%`–`400%` text enlargement & zoom check across narrow (`320 px`–`375 px`) viewports.

---

## 3. SSR HTML SEO Parity Comparison (`d42118f` Baseline vs. `library-redesign`)

Captured via Node `fetch()` directly against SSR responses (`baseline/html/` vs `proposed/html/`):

| Route | HTTP | Title Parity | Meta Desc Parity | Canonical Parity | `<h1>` Text Parity | JSON-LD (`count` / `@type` / `@id` / `license`) | HTML `<table>` Count |
|---|---:|---|---|---|---|---|---|
| `/schools/bowdoin` | `200` | Exact match | Exact match | Exact match | Exact match (`Bowdoin College`) | `1` / Exact match | `14 -> 14` |
| `/schools/purdue` | `200` | Exact match | Exact match | Exact match | Exact match (`Purdue University`) | `1` / Exact match | `13 -> 13` |
| `/schools/goshen-college` | `200` | Exact match | Exact match | Exact match | Exact match (`Goshen College`) | `1` / Exact match | `10 -> 10` |
| `/schools/southern-utah-university` | `200` | Exact match | Exact match | Exact match | Exact match (`Southern Utah University`) | `1` / Exact match | `10 -> 10` |
| `/schools/georgia-tech/2022-23` | `200` | Exact match | Exact match | Exact match | Exact match | `1` / Exact match | `22 -> 22` |
| `/schools/bowdoin/2025-26` | `200` | Exact match | Exact match | Exact match | Exact match | `1` / Exact match | `22 -> 22` |
| `/schools/bowdoin/acceptance-rate` | `200` | Exact match | Exact match | Exact match | Exact match | `1` / Exact match | `1 -> 1` |
| `/schools/bowdoin/early-decision` | `200` | Exact match | Exact match | Exact match | Exact match | `1` / Exact match | `1 -> 1` |
| `/schools/princeton/gpa` | `200` | Exact match | Exact match | Exact match | Exact match | `1` / Exact match | `1 -> 1` |
| `/` (Homepage) | `200` | Intentional Addendum update (`Quadfile — College Admissions, Costs & Common Data Sets`) | Exact match | Exact match | Intentional Phase 2 update (`Let’s look it up.`) | `1` / Exact match | `0 -> 1` (Early Index table) |

---

## 4. Layout Stability (`CLS`) & Cold Performance Medians (3 Runs, `1280×800`)

Measured on `next start -p 3100` cleanly before shutdown (`baseline-metrics.json` vs `proposed-metrics.json`):

| Route | Baseline TTFB -> Proposed | Baseline DOM Interactive -> Proposed | Baseline Load -> Proposed | Baseline Max CLS -> Proposed | Baseline JS Bytes -> Proposed |
|---|---:|---:|---:|---:|---:|
| `/` *(Proposed only)* | `— -> 2 ms` | `— -> 13 ms` | `— -> 96 ms` | `— -> 0` | `— -> 441,476 B` |
| `/schools/bowdoin` | `5 -> 5 ms` | `22 -> 23 ms` | `266 -> 163 ms` | `0 -> 0` | `455,624 -> 508,478 B` |
| `/schools/purdue` | `5 -> 4 ms` | `20 -> 22 ms` | `105 -> 111 ms` | `0 -> 0` | `479,710 -> 485,186 B` |
| `/schools/goshen-college` | `4 -> 4 ms` | `18 -> 18 ms` | `96 -> 99 ms` | `0 -> 0` | `430,496 -> 437,808 B` |
| `/schools/bowdoin/2025-26` | `7 -> 7 ms` | `79 -> 80 ms` | `131 -> 138 ms` | `0 -> 0` | `485,769 -> 491,257 B` |
| `/schools/bowdoin/early-decision` | `3 -> 3 ms` | `14 -> 14 ms` | `73 -> 75 ms` | `0 -> 0` | `455,624 -> 461,100 B` |

*(Note: `+5.5 KB` to `+52.8 KB` uncompressed resource bytes on school routes vs `d42118f` reflect inclusion of `Origin/Main` reconciliation chunks + client analytics handler on `SchoolOriginalReportLink`; load latencies stayed `75–163 ms` with `CLS = 0` on every route and viewport.)*
