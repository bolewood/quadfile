# PRD 051 — Phase 4 QA, Performance & Accessibility Report

**Worktree:** `/home/santhonys/orca/workspaces/quadfile/library-redesign`  
**Phase 3 Refinements Commit:** `8542fef`  
**Phase 4 Baseline (`origin/main`):** `d42118f`  
**Environment Discipline:** `SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset for all checks and captures. No production merge, push, or deployment executed.

---

## 1. Automated QA Verification Matrix (Post-Final-Edit)

All checks below ran cleanly after the final CSS and test edits (`tokens.css`, `discovery.css`, `discovery/components/*`, `mobile-browse-a11y.spec.ts`):

| Check | Command | Result | Observed Details |
|---|---|---|---|
| TypeScript check | `npm run typecheck` (`tsc --noEmit`) | **PASS** (`0` errors) | Clean across app, library modules, and discovery suite |
| Unit & SSR Suite | `npm test` (`vitest run`) | **PASS** (`213 passed \| 1 skipped` of `214` files) | `3,418 passed \| 2 expected fail \| 5 skipped` (`acceptance-history.measure.test.ts` skipped because `ACCEPTANCE_MEASURE` is unset). `0` failed. |
| Production Build | `npm run build` | **PASS** (`74/74` static routes built) | Verified both clean build and zero client-bundle regressions |
| Guard 1 (`check_runtime_api_host.py`) | `python3 tools/ops/check_runtime_api_host.py` | **PASS** (exit `0`) | `ok: no runtime file names the custom API host` |
| Guard 2 (`identity_guard.py`) | `python3 tools/finder/identity_guard.py` | **PASS** (exit `0`) | `School identity audit: 2,978 matched, 0 excepted, 26 warnings, 0 errors` |
| Guard 3 (`school_redirect_guard.py`) | `python3 tools/finder/school_redirect_guard.py` | **PASS** (exit `0`) | `Retired school redirect manifest verified.` |
| Guard 4 (`early_rounds/validate.py`) | `python3 tools/early_rounds/validate.py` | **PASS** (exit `0`) | `ok: 66 schools (55 early decision, 11 early action), last verified 2026-12-12` |
| Operator Isolation | Live `next start -p 3100` check on `/pipeline-observation`, `/data-quality`, `/usage` | **PASS** (`HTTP 200` on all 3) | `/pipeline-observation` computed `hasPoPage: true`, `bodyBg: rgb(241, 236, 225)` (legacy `#f1ece1` isolated from Library palette) |
| Bowdoin Mobile Quad Load | Playwright `375×812` scroll-to-image check on `/schools/bowdoin` | **PASS** | `.cd-school-quad img`: `complete: true`, `naturalWidth: 960`, `naturalHeight: 640` (`bowdoin.aff30c89.webp`) |
| Full Playwright Suite | `PLAYWRIGHT_BASE_URL="http://127.0.0.1:3100" npx playwright test --workers=4` | **PASS** (`521 passed`, `215 skipped`, `0 failed`) | Duration `1.8m` across `chromium` and `mobile-chrome` (`736` total) |

---

## 2. Playwright Skip Coverage Disclosure (Do Not Count Skipped Tests as Verified)

Out of `736` scheduled Playwright test invocations across `chromium` and `mobile-chrome`, **`215` were skipped** by explicit pre-existing `test.skip(...)` guards and **are not counted as verified on the skipped platform**:

| Spec File | Skip Condition in Source | What It Means |
|---|---|---|
| `mobile-browse-a11y.spec.ts` (**new Phase 4**) | *None* (`0` skipped) | **`12/12` passed** across both `chromium` (`375×812`) and `mobile-chrome` (`375×812`) with WCAG 2.2 AA Axe + `label-content-name-mismatch`. |
| `mobile-school-a11y.spec.ts` | *None* (`0` skipped) | **`14/14` passed** across both `chromium` and `mobile-chrome`. |
| `discovery-interactions.spec.ts` | `info.project.name !== "chromium"` (2 desktop layout specs); `info.project.name === "chromium"` (1 phone briefing card spec) | Phone briefing check runs on `mobile-chrome` only; desktop `1440px` briefing row height check runs on `chromium` only. Interactive Discover/Pro/Wizard/Table/Shortlist tests run on **both** projects (`0` failures). |
| `acceptance-rate-consistency.spec.ts` | `({ isMobile })` | Skips `mobile-chrome` project; verified on `chromium`. |
| `acceptance-rate-layout.spec.ts`, `early-decision-layout.spec.ts`, `gpa-layout.spec.ts`, `accessibility.spec.ts`, `share-fallback.spec.ts`, `shared-shortlist.spec.ts` | `({ isMobile })` (desktop-only sub-blocks) | Mobile checks in `shared-shortlist.spec.ts` and `smoke.spec.ts` (`!isMobile`) execute on `mobile-chrome`; desktop-only blocks skip `mobile-chrome`. *(Note: during Phase 4 QA, `shared-shortlist.spec.ts:433` caught `wcag258` 24px target-size violations on `/schools/emory` jump links before we upgraded them to `28px+` buttons.)* |
| `data-quality-drill.spec.ts`, `data-quality-hydration.spec.ts` | `gateIsOpen` / `width !== 1280` / `PLAYWRIGHT_DEV_SERVER` | Conditional data-gate checks skipped where `data_quality` gate is closed. |

---

## 3. Baseline (`origin/main` `d42118f`) vs. Proposed (`/browse`) Telemetry & SSR Comparison

Measured via `capture-baseline-p4.mjs` and `capture-proposed-p4.mjs` against production `next start -p 3100` (3 cold runs each):

| Metric | Baseline (`d42118f`) Desktop | Proposed Desktop | Baseline (`d42118f`) Mobile | Proposed Mobile |
|---|---|---|---|---|
| SSR `<title>` | `Schools Discovery \| Quadfile` | `Schools Discovery \| Quadfile` | — | — |
| SSR `<h1>` count / Canonical URL | `1` / `https://www.quadfile.org/browse` | `1` / `https://www.quadfile.org/browse` | — | — |
| SSR HTML size (`ssr-browse.html`) | `95,997 B` | `99,521 B` (`+3.7%` for pill role metadata) | — | — |
| Cold transfer size (`transferKB`) | `24 KB` | `24 KB` | `24 KB` | `24 KB` |
| DOM node count (`/browse` initial) | `617` | `679` | `616` | `678` |
| Cold CLS (runs 1–3) | `0, 0, 0` | `0, 0, 0` | `0, 0, 0` | `0, 0, 0` |
| Cold DCL median | `18 ms` | `18 ms` | `15 ms` | `16 ms` |
| Cold `load` range | `66–114 ms` | `68–96 ms` | `72–110 ms` | `93–112 ms` |

### Mobile Results Table Sticky Geometry (`375×812` viewport, `wrapClientWidth = 341px`)

| Measurement | Baseline (`d42118f`) | Proposed Phase 4 | Improvement |
|---|---|---|---|
| Page horizontal overflow (`scrollWidth - innerWidth`) | `0 px` | `0 px` | Clean |
| `#` Rank column `position` / `width` | `sticky` / `52 px` | **`static` / `28 px`** | Unstuck on swipe |
| `School` sticky `width` / `left` at rest | `135 px` (`left: 53 px`) | **`110 px` (`left: 29 px` at rest, `0 px` on scroll)** | `-25 px` sticky column |
| Unobstructed scrollable data width at `scrollLeft = 0` | `155 px` | **`204 px` (`+49 px`, `231 px` scrolled past `#`)** | **`+31.6%` visible data room** |

---

## 4. Automated vs. Outstanding Manual Accessibility Checklist

### Automated Passes (Verified Post-Final-Edit)
- **WCAG 2.2 AA (`@axe-core/playwright` + `label-content-name-mismatch`):** `0` violations across `chromium` desktop and `375×812` mobile (`accessibility.spec.ts`, `shared-shortlist.spec.ts`, `nav-more-menu.spec.ts`, `mobile-school-a11y.spec.ts`, `mobile-browse-a11y.spec.ts`).
- **Caught & Fixed During Phase 4 QA:**
  - `wcag258` `target-size` on `.qf-section-jump__links a` (`/schools/emory`) — fixed with `min-height: 28px` + `padding: 3px 9px` + bordered tab styling.
  - `wcag258` `target-size` on `a[href$="unc"]` inside `/browse?schools=unc,umich,duke` mobile Briefing — fixed with `min-block-size: 24px` + `margin-top: 6px` separation above `Remove`.
  - Chromium search-clear suppression in `QuickAdd.tsx` — paired with explicit `Clear school search` button that returns focus to the input.
- **Keyboard Focus Restoration:** `RecipeBar` pill removal -> next pill or `Edit priorities & filters`; `ProDrawer` close -> `All filters (Pro view)`; `QuickAdd` clear -> search input.

### Outstanding Manual Checks (Required Before Final Production Release Sign-off — Phase 7)
Because headless Linux Playwright cannot authenticate macOS/Windows native assistive tech stacks or OS zoom/high-contrast modes, the following remain **NOT VERIFIED** by automation and queued for release QA:
1. **VoiceOver + Safari (macOS & iOS):** Verify `RecipeBar` live removal announcements (`role="status"`), `GuidedWizard` step focus movement, `ResultsTable` sticky column announcement, and `On this page` anchor focus behavior.
2. **NVDA + Firefox/Chrome (Windows):** Verify `ProDrawer` native `<dialog>` focus trapping, `QuickAdd` live hit count announcements, and `NetPriceDetails` `<details>` toggles.
3. **Browser `200%` & `400%` Zoom Reflow (`WCAG 1.4.4 / 1.4.10`):** Verify `320px` equivalent viewport width on `/browse`, `/schools/bowdoin`, `/schools/purdue`, and `/browse?schools=...` without overlapping sticky cells or clipped drawer actions.
4. **Windows High Contrast / `forced-colors: active`:** Confirm active `border-color`/`Highlight` distinction on `[FILTER]` vs `[ORDER]` pills, `.dsc-seg` checked radio inputs, `.dsc-pin[aria-pressed="true"]`, and focus rings when background fills are stripped.
