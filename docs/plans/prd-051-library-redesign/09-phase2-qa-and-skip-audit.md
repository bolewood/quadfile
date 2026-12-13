# Phase 2 QA Results & Playwright `215`-Test Skip Audit

**Commit state verified:** Clean `library-redesign` working tree after final edits (`SchoolSearch.tsx` blur-timer guard & `home.css` search-cancel suppression). All checks ran with `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset, `CI=1`, Node `v22.24.0`, and Chromium `147.0.7727.15`.

---

## 1. Automated Verification Matrix

| Check | Exact Command & Environment | Result | Scope & Honest Exceptions |
|---|---|---|---|
| TypeScript (`web`) | `npm run typecheck` | **PASS** (exit `0`) | Full `web/` Next.js + test types |
| TypeScript (`tools/insights`) | `./node_modules/.bin/tsc -p ../tools/insights/tsconfig.json` | **PASS** (exit `0`) | Zero errors |
| Vitest unit & integration suite | `npm test` | **PASS** (`209 passed \| 1 skipped (210)` files; `3,318 passed \| 2 expected fail \| 5 skipped (3,325)` tests) | Includes `library-foundation.test.ts` (`10/10`), `brand.test.tsx`, `about-source-pages.test.ts`, `pipeline-observation.test.ts`, `DataQualityDrill.test.tsx`, `jsx-whitespace.test.ts`; skipped: 5 opt-in live tests in `acceptance-history.measure.test.ts`; xfail: `source-mismatch.test.ts:210,216` |
| Python repository & data guards | `check_runtime_api_host.py`, `identity_guard.py`, `school_redirect_guard.py`, `early_rounds/validate.py` | **PASS** (all exit `0`) | Zero regressions |
| Production Next.js build | `npm run build` (`CI=1`, read-only anon key, Formspree testform) | **PASS** (exit `0`) | All `72/72` static routes prerendered cleanly |
| Playwright verification suite | `PLAYWRIGHT_BASE_URL=http://127.0.0.1:3100 NODE_OPTIONS="--dns-result-order=ipv4first" ./node_modules/.bin/playwright test --workers=4 --reporter=list,json` | **PASS** (`495 passed \| 215 skipped (1.6m)`, `0` failures) | `351` `chromium` + `144` `mobile-chrome` passed. Initial `8`-worker default run without `--dns-result-order=ipv4first` hit a transient IPv6 `ENETUNREACH` / Supabase `ETIMEDOUT` burst across uncached SSR routes; re-running with `--workers=4` + `ipv4first` resolved all `20` timeouts cleanly (`0` code/test regressions). |
| Custom Phase 2 Perf + A11y + Capture script | `node scratch/library-redesign-phase2/capture-phase2.mjs` | **PASS** (exit `0`) | Measured 3-run cold perf, `375px` placeholder width (`151/204 px`), `axe-core` WCAG 2.2 AA (`label-content-name-mismatch` enabled), forced colors, `200%` CSS rem test, and `43` full-res PNGs |

---

## 2. Post-`D1 A` Representative Public Template & Operator Isolation Audit

Measured at `1280×800` via `capture-phase2.mjs` (plus `/` at `768×1024` and `375×812` and interactive search/nav states):

| Route | Role | HTTP | `Cache-Control` | `body` Background / Ink | Overflow | `axe-core` WCAG 2.2 AA |
|---|---|---:|---|---|---:|---|
| `/` (`1280`, `768`, `375`) | Public Library Home | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** (incl. results, 0-results, More, Shortlist (3) desktop & mobile) |
| `/schools/bowdoin` | CDS Hub (ED + Photo + Insights) | `200` | `s-maxage=604800` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/schools/purdue` | CDS Hub (Public, No ED, Held C1) | `200` | `s-maxage=604800` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/schools/goshen-college` | Directory-Only College | `200` | `s-maxage=604800` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/schools/bowdoin/2024-25` | Year Reconstructed Tables | `200` | `s-maxage=604800` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/browse` | Discovery Studio (`1,608` core) | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/match` | Match List Builder | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/scholarships` | Curated Award Directory | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/early-index` | Early Index Research Hub | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/about` | Story & Project Origin | `200` | `s-maxage=3600` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/coverage` | Archive Coverage Table | `200` | `s-maxage=900` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/methodology` | Methods Index | `200` | `s-maxage=31536000` | `rgb(247, 245, 235)` / `rgb(30, 40, 34)` | `0 px` | **`0` violations** |
| `/data-quality` | **Isolated Operator Surface** | `200` | `s-maxage=31536000` | `rgb(241, 236, 225)` / `rgb(28, 30, 27)` | `0 px` | **`0` violations** (unchanged `#f1ece1`) |
| `/usage` | **Isolated Operator Surface** | `200` | `s-maxage=3600` | `rgb(241, 236, 225)` / `rgb(28, 30, 27)` | `0 px` | **`0` violations** (unchanged `#f1ece1`) |
| `/pipeline-observation` | **Isolated Operator Surface** | `200` | `private, no-store, no-cache, max-age=0, must-revalidate` | `rgb(241, 236, 225)` / `rgb(28, 30, 27)` | `0 px` | Unchanged vs `2335325` baseline (pre-existing `.po-tile-id` contrast item) |

---

## 3. Complete `215`-Test Playwright Skip Audit

Parsed programmatically from `scratch/library-redesign-phase2/playwright-results.json` (`495` passed: `351` `chromium`, `144` `mobile-chrome`; `215` skipped: `211` `mobile-chrome`, `4` `chromium`). **None of the `215` skipped executions count as verified.**

| Spec File | Project | Skipped | Source Line(s) | Skip Annotation | Coverage Classification & Gap Note |
|---|---|---:|---|---|---|
| `acceptance-rate-layout.spec.ts` | `mobile-chrome` | `102` | `11` | `desktop widths only` | **Desktop-only width spec.** Checks acceptance-rate table column fit across `51` schools at `1440px`/`1024px`. Mobile table rendering is **not verified** by this spec (covered visually in Phase 3 mobile QA). |
| `acceptance-rate-consistency.spec.ts` | `mobile-chrome` | `57` | `88, 116` | `desktop only` | **Desktop-only data consistency spec.** Verifies SSR text parity between school hubs & year/stat pages; HTML is identical across viewports, though `mobile-chrome` skips executing it. |
| `early-decision-layout.spec.ts` | `mobile-chrome` | `16` | `24` | `desktop widths only` | **Desktop-only layout spec.** Checks ED table fit across `8` pilot schools at `1440px`/`1024px`. Mobile layout **unverified** by this spec (will verify directly in Phase 3/6). |
| `accessibility.spec.ts` | `mobile-chrome` | `12` | `33, 48, 63, 69, 75, 85, 104, 116, 128` | `desktop viewport scan` | **Real mobile axe gap (`12` whole-page scans skipped on `mobile-chrome`).** Phase 2 compensated on `/` + `Shortlist (3)` via `capture-phase2.mjs` (`0` violations at `375×812`), while mobile whole-page axe scans for `/schools/*`, `/coverage`, `/browse`, `/match`, and briefing drawers must be added explicitly before release QA. |
| `shared-shortlist.spec.ts` | `mobile-chrome` | `10` | `56, 183, 196, 218, 226, 248, 262, 292, 327, 348` | `desktop journey; mobile layout has its own test` | **Partial mobile gap:** Layout overflow + mobile pin test exists (`375px loop`, `433+`), **but** full multi-step `?schools=` Adopt/Replace/Undo + `25`-school full shortlist mobile journey is skipped on `mobile-chrome`; target for Phase 5 mobile E2E coverage. |
| `gpa-layout.spec.ts` | `mobile-chrome` | `6` | `9` | `desktop widths only` | **Desktop-only layout spec.** Checks `/gpa` table fit across `3` schools at `1440px`/`1024px`; mobile layout **unverified** by this spec. |
| `data-quality-hydration.spec.ts` | `chromium` | `2` | `104` | `Desktop check; the phone chip is covered by the chip-tap test.` | Covered by `chromium`'s desktop tests + `mobile-chrome`'s phone chip-tap check (only `width === 1280` subset skipped at `375px` harness widths). |
| `data-quality-hydration.spec.ts` | `mobile-chrome` | `2` | `104` | `Desktop check; the phone chip is covered by the chip-tap test.` | Covered by sibling `chip-tap` test on `mobile-chrome`. |
| `discovery-interactions.spec.ts` | `mobile-chrome` | `2` | `299, 376` | `desktop layout check` | **Desktop-only layout check.** Sibling `mobile-chrome` card-mode briefing check runs at line `344`; mobile Guided Setup layout remains an explicit mobile test gap until Phase 4. |
| `share-fallback.spec.ts` | `mobile-chrome` | `2` | `21, 36` | `desktop popover` | **Real mobile gap:** `ShareButton` clipboard-fallback popover is skipped on touch viewports (`isMobile`) because touch browsers typically invoke native share (`navigator.share`); browsers lacking `navigator.share` on narrow screens should still be tested at `375px` before release QA. |
| `shared-shortlist.spec.ts` | `mobile-chrome` | `2` | `383, 417` | `desktop layout; the 375px loop below covers phones` | **Partially covered by `375px` loop (`line 433`),** though CSS `1440×900` pin-invariance check specifically asserts desktop grid geometry. |
| `discovery-interactions.spec.ts` | `chromium` | `1` | `344` | `phone layout check` | **Covered on `mobile-chrome`** (phone briefing card layout). |
| `smoke.spec.ts` | `chromium` | `1` | `401` | `mobile project only` | **Covered on `mobile-chrome`** (`mobile launch surfaces do not overflow`). |

### Pre-Release Mobile QA Action Plan (Carries Into Phases 3–7)
1. **Phases 3–6:** Capture and run explicit `375×812` `axe-core` WCAG 2.2 AA scans on every redesigned route family (`/schools/*`, `/browse`, `/match`, `/scholarships`, `/early-index`), closing the `12` skipped `accessibility.spec.ts` mobile scans before Phase 7 release QA.
2. **Phase 5:** Add a dedicated mobile (`375×812`) `shared-shortlist` & `ShareButton` fallback test without relying on desktop skips.
3. **Phase 7:** Confirm manual VoiceOver+Safari iOS and Android Chrome verification on all stat tables (`acceptance-rate`, `early-decision`, `gpa`) and mobile Guided Setup controls.
