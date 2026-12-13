# Return Packet · Phase 1 Library Foundation & Side-by-Side Comparison

**Phase / branch / base SHA / origin/main reconciliation / preview / date**  
Phase `1` (Shared Visual Foundation, Skip Link & Real-Component Comparison) · branch `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`) · base `origin/main` SHA `2335325c19da8b1c0c4df814ef61fee7036fd622` (`0` new commits on `origin/main` since Phase 0 as of final check) · Phase 0 docs commit `0d34ce814f5a2260674b7155b85865117569d599` · local preview route `/ink-lab/library` (`noindex, nofollow`; `Disallow: /ink-lab`) · `2026-12-13`

**Verdict** · **Ready for Phase 1 sign-off** before applying tokens broadly across Phase 2–7 templates. All `209` active Vitest suites (`3,314` passed), `495` Playwright smoke tests (`0` failures), `4` Python repository guards, and interactive WCAG 2.2 AA `axe-core` scans (`0` violations across `1280×800` desktop and `375×812` mobile) pass after the final edits, with `CLS = 0`, `0 px` horizontal overflow, and `/pipeline-observation` confirmed visually and cache-isolated. Hardware screen-reader, zoom, physical keyboard, and `forced-colors` manual checks remain outstanding for release QA.

---

## 1. What Was Built in Phase 1 (Production-Native Architecture)

1. **Skip-to-content accessibility fix (`A3`) — live globally:**
   - [layout.tsx](../../../web/src/app/layout.tsx): Renders `<a href="#main-content" className="cd-skip-link">Skip to main content</a>` ahead of `<Nav />` targeting `<main id="main-content" tabIndex={-1}>`.
   - [tokens.css](../../../web/src/app/tokens.css) & [skip-link.test.tsx](../../../web/src/app/skip-link.test.tsx): Focus-visible high-contrast pill using existing `--forest` / `--paper` (`forced-colors: Highlight` supported); live browser Tab -> Enter verified focus moves to `#main-content`.
2. **Strictly scoped Option A Library foundation (`library-tokens.css`):**
   - [library-tokens.css](../../../web/src/app/library-tokens.css): Scoped 100% under `.qf-library` (zero `:root` or bare `body` edits; zero blue `#104aa6` or orange `#bd6a24` leaks).
   - Palette & verified WCAG contrast: `#f7f5eb` ground, `#fffef8` card plate, `#e9eddf` sage note tint, `#1e2822` primary ink (`13.91:1`), `#4b594c` muted meta (`6.78:1` on paper / `6.23:1` on note), `#254f39` primary forest (`8.52:1` on paper / `9.21:1` on card), `#f6ead1` caution background with `#96501c` border & `#7a3e12` eyebrow (`6.97:1`), universal `tabular-nums lining-nums`, and crisp `3px solid #254f39` focus ring + halo.
3. **Reconsidered 2-tier 8-metric grouping (`LibraryMetricBand.tsx`):**
   - [LibraryMetricBand.tsx](../../../web/src/components/library-preview/LibraryMetricBand.tsx): Consumes real `MetricBandCell[]` and promotes 4 key metrics (`Acceptance rate`, `Sticker price` with equal-weight In-state/Out-of-state lines, `Average net price` with `NetPriceDetails` ⓘ + `outOfStateGap`, and `6-yr graduation rate`) to Newsreader display scale, moves remaining enrollment/yield/SAT/ACT cells into a supporting archival ledger, shows Early Decision **only** when binding ED data exists (`0` empty ED space on Purdue & Goshen), and enforces the anti-subtraction guard (`need_grant` never adjacent to `sticker`).
4. **Reviewable side-by-side real-component comparison (`/ink-lab/library`):**
   - [page.tsx](../../../web/src/app/ink-lab/library/page.tsx), [LibraryComparisonSheet.tsx](../../../web/src/components/library-preview/LibraryComparisonSheet.tsx), [preview.css](../../../web/src/app/ink-lab/library/preview.css): Interactive `Compare Both | Existing Only | Proposed Library Only` and `Bowdoin (ED) | Purdue (Public, No ED) | Goshen (Sparse)` switchers using real `SchoolSearch`, `FilterPanel`, `ResultsTable` (live `rankSchools()` over 8 schools sliced at build time from `schools-core.d855b944fd7c.json`), `AdmissionsTrendPlot` (live `buildAdmissionsChange()` on Bowdoin 2022–2025), `MetricBand`, `ArchiveLead`, `SchoolDocumentsLedger`, `ShareButton`, `ShortlistPinControl`, and `SchoolQuadFigure` (plus optional backward-compatible `inputId`/`variant` on `SchoolSearch` and `headingId` on `FilterPanel`).
5. **Visual foundation proposal & unit tests:**
   - [06-phase1-foundation-proposal.md](06-phase1-foundation-proposal.md) & [library-foundation.test.ts](../../../web/src/lib/library-foundation.test.ts) (`6/6` tests passing).

---

## 2. QA & Accessibility Checklist (Automated vs Manual)

### Automated Passes (Verified After Final Edit, `SUPABASE_SERVICE_ROLE_KEY` unset, `CI=1`)
| Check | Scope & Command | Outcome | Notes |
|---|---|---|---|
| TypeScript (`web` + `tools/insights`) | `npm run typecheck` · `tsc -p ../tools/insights/tsconfig.json` | **PASS** (exit `0`) | Zero errors |
| Vitest unit & integration suite | `npm test` | **PASS** (`209 passed \| 1 skipped (210)` files; `3,314 passed \| 2 expected fail \| 5 skipped (3,321)`) | Includes `skip-link.test.tsx`, `library-foundation.test.ts`, `pipeline-observation.test.ts`, `jsx-whitespace.test.ts`; skipped: 5 opt-in `acceptance-history.measure.test.ts` live reads; xfail: `source-mismatch.test.ts:210,216` |
| Python repo & data guards | `check_runtime_api_host.py`, `identity_guard.py`, `school_redirect_guard.py`, `early_rounds/validate.py` | **PASS** (all exit `0`) | `2,978 matched, 0 excepted, 26 warnings`; `66 schools (55 ED, 11 EA)` |
| Production Next.js build | `npm run build` (`CI=1`, anon key, Formspree testform) | **PASS** (exit `0`) | `/ink-lab/library` prerendered static `○`; transient `Failed to fetch institution_directory` warning logged on one worker, build completed `72/72` cleanly |
| Playwright smoke suite | `npm run test:smoke` (`PLAYWRIGHT_BASE_URL=http://127.0.0.1:3100`) | **PASS** (`495 passed \| 215 skipped (1.1m)` across `22` specs) | Zero regressions on existing production routes |
| Interactive `/ink-lab/library` a11y & perf | `capture-phase1.mjs` (`1280×800` & `375×812`) | **PASS** (`0` axe violations on all 4 scans) | Tested desktop initial, interactive (Goshen switch, Purdue `NetPriceDetails` ⓘ open, chart year `<select>`, table sort), mobile initial, & folded caution open. `CLS = 0`, `overflowPx = 0`, `robots = noindex, nofollow`, `pageErrors = 0` (`2` expected local `404` requests to `/_vercel/insights/script.js`) |
| Skip-link runtime test | Playwright `Tab` -> `Enter` on `/` | **PASS** | `a[href="#main-content"]` visible on Tab focus; `Enter` moves active focus to `#main-content` |
| Operator isolation (`/pipeline-observation`) | Playwright response + computed CSS check | **PASS** | HTTP `200`, `Cache-Control: private, no-store, no-cache, max-age=0, must-revalidate`, ground `rgb(241, 236, 225)` (`#f1ece1`), `.po-page` present, `0 px` overflow |

### Outstanding Manual QA Gates (Required Before Broad Release Sign-Off · Owner: Anthony / Release QA)
- [ ] **Screen readers:** VoiceOver + Safari (macOS/iOS) and NVDA + Windows browser walkthrough across Library comparison specimens, `<AdmissionsTrendPlot />` `<select>` + live announcements, and `NetPriceDetails` ⓘ disclosures.
- [ ] **Hardware keyboard-only walkthrough:** Full `Tab` / `Shift+Tab` / arrow-key / `Escape` navigation across all interactive disclosures, filters, table headers, and charts without focus traps.
- [ ] **200% text resize & 400% browser zoom:** Verify zero clipped controls or horizontal page scrolling in Tier 1 serif metric tiles, `.qf-lib-folio`, and `.dsc-table-wrap`.
- [ ] **Windows `forced-colors` & `prefers-reduced-motion`:** Physical OS verification beyond CSS media-query declarations.

### Visual Capture Index (`21` PNGs in `scratch/library-redesign-phase1/screenshots/`, visually inspected)
- `01-home-nav-{desktop,mobile}.png`, `skip-link-focused-desktop.png`, `pipeline-observation-desktop.png`
- `02-school-masthead-bowdoin-{desktop,mobile}.png`, `02b-school-masthead-purdue-desktop.png`
- `03-metrics-bowdoin-{desktop,mobile}.png`, `03b-metrics-purdue-{desktop,mobile}.png`, `03c-metrics-goshen-desktop.png`
- `04-admissions-chart-{desktop,mobile}.png`, `05-browse-table-filters-{desktop,mobile}.png`
- `06-caution-{desktop,mobile}.png`, `07-source-citation-desktop.png`, `08-controls-focus-{desktop,mobile}.png`

---

## 3. Recommended Phase 1 Foundation & 3 Decisions Before Broad Application

**Recommended foundation:** Promote the scoped `.qf-library` token system (`#f7f5eb` / `#fffef8` / `#e9eddf` / `#254f39` / `#4b594c` / `--forest` 3px focus / universal `tabular-nums`), the 2-tier `<LibraryMetricBand />` with conditional ED callout, and the paper-first folio masthead with a `4px` WCAG institutional ink accent stripe + 1-click `"Latest original file"` CTA (`01`–`08` screenshots). Visual inspection in Step 6 caught and resolved `24px` mobile `target-size` spacing (`NetPriceDetails` vs source link), grid-cell minimum width clipping on mobile `FilterPanel`, Library hero mobile stacking, chart title uppercase inheritance, and `--brick` chip specificity.

### **D1 · Graduate the Library palette, surface tokens, and typography into global `:root` / `tokens.css` and update `DESIGN_SYSTEM.md` & `VOICE.md` for Phase 2+?**
> Anthony, choosing **Yes (Option A)** gives **every student and parent surface** `#f7f5eb` ground warmth, `#fffef8` card separation, `#254f39` forest contrast (`8.52:1`, up from `6.44:1`), AA-safe `#4b594c` secondary labels (`6.23:1`–`6.78:1`), `#f6ead1` archival caution framing, and `3px` `--forest` focus visibility while preserving `/pipeline-observation` `.po-page` hex rules. It also costs **updating existing token expectations in `DESIGN_SYSTEM.md`, `VOICE.md`, and screenshot baselines across non-redesign utility routes** for **maintainers during intermediate PRs**.

- **Today** — Global `:root` uses `#f1ece1` / `#faf6ec` / `#3f5b3a` (`6.44:1`); `tokens.css` & `DESIGN_SYSTEM.md:164` retain older hexes and focus sizes (`2px`); Library rules are sandboxed to `.qf-library`.
- **Proposed** — `web/src/app/library-tokens.css` demonstrated on `01-home-nav-desktop.png`, `04-admissions-chart-desktop.png`, `05-browse-table-filters-desktop.png`, `08-controls-focus-desktop.png`.
- **Options:** **A · Graduate approved Library tokens globally into `tokens.css` & sync `DESIGN_SYSTEM.md`/`VOICE.md` cleanly at Phase 2 start** · **B · Keep scoping `.qf-library` per route section-by-section** (avoids utility-page token shifts mid-sprint but creates dual-cream inconsistencies between Header/Footer and redesigned pages).
- **Recommendation** — **Choose A** (graduating tokens cleanly into `:root` with `/pipeline-observation` guarded by `pipeline-observation.test.ts`, while reserving split-italic editorial tone strictly for Phase 2 Homepage per `V1 B`).
- **Reply** — `"D1 A"` (or B).

### **P1-H · School Masthead Treatment: Paper-first Library folio (`4px` institutional ink bar) vs Restyled full-bleed dark `.school-record` header?**
> Anthony, choosing **Option A (Paper-first Library folio with `4px` WCAG institutional ink accent stripe + `SchoolGlyph` + 1-click PDF CTA)** gives **readers, mobile visitors, and users of dark-accent schools** instant Library visual continuity from Home -> School without dark contrast strain, elevates `"Latest 2025–26 original file (PDF)"` as the unmistakable primary green CTA, and keeps the full page calm (`02-school-masthead-bowdoin-{desktop,mobile}.png`). It also costs **softening each school's bold full-width dark school-color banner identity into a top accent stripe + glyph** for **visitors who loved the bespoke dark institutional header slab**.

- **Today** — `.school-record` wraps the entire upper masthead in dark derived school color `inks.a` (`derive-inks.ts`) with inverted cream actions.
- **Proposed** — Dual options interactive in Section 2 (`/ink-lab/library#sec-masthead`); screenshots show Bowdoin & Purdue under the paper-first folio.
- **Options:** **A · Paper-first Library folio (`4px` `inks.a` top border + `SchoolGlyph` + `#254f39` original-PDF CTA)** · **B · Retain full-bleed `.school-record` dark banner with updated spacing and 1-click original-PDF button**.
- **Recommendation** — **Choose A** (preserves all automated `derive-inks.ts` / `SchoolGlyph` work and improves visual unity across Homepage, Browse, and School pages).
- **Reply** — `"P1-H A"` (or B).

### **P1-M · Eight-Metric Presentation & Mobile Caution Folding: Adopt the 2-tier `<LibraryMetricBand />` + conditional ED callout and mobile `<details>` caution option for Phase 3?**
> Anthony, choosing **Option A (2-tier `LibraryMetricBand` + folded mobile `Keep in mind` caution when `school_insight` is present)** gives **first-time families and mobile users** human-scale editorial prominence for admit rate, in-state/out-of-state sticker, federal net price (`NetPriceDetails` ⓘ + `outOfStateGap`), and 6-year graduation rate, guarantees **zero empty ED boxes** on ~85% of colleges (`Purdue`, `Goshen`), preserves all 8 metrics + anti-subtraction protections, and pulls mobile KPIs & actions toward the first screen (`03b-metrics-purdue-{desktop,mobile}.png`, `06-caution-mobile.png`). It also costs **one tap on `<details>` to expand multi-paragraph caution copy on mobile** for **readers scanning directly for methodology caveats**.

- **Today** — Uniform 8-cell monospace grid (`MetricBand`); on Bowdoin mobile, long inline caution paragraphs push `MetricBand` & action buttons down.
- **Proposed** — `LibraryMetricBand.tsx` + toggled mobile `<details>` caution in Sections 3 & 6 (`/ink-lab/library`).
- **Options:** **A · Adopt 2-tier `LibraryMetricBand` (zero empty ED tile) + compact folded mobile caution (`<details>` on narrow widths, open inline on desktop)** · **B · Adopt 2-tier `LibraryMetricBand` with cautions always expanded inline on mobile too**.
- **Recommendation** — **Choose A** (solves both empty ED space and Phase 0's Bowdoin mobile fold crowding without hiding caution availability).
- **Reply** — `"P1-M A"` (or B).

---

## Decision Log

| ID | Decision | Status | Owner | Answer / Date |
|---|---|---|---|---|
| `P1` | School hub parity, 1-click original, no empty ED | **Decided (`P1 A`)** | Anthony | `P1 A` · 2026-12-13 |
| `N1` | Navigation, conditional Shortlist, Homepage Bands 3–5 | **Decided (`N1 B`)** | Anthony | `N1 B` · 2026-12-13 |
| `V1` | Hybrid editorial voice + Library visual evolution | **Decided (`V1 B`)** | Anthony | `V1 B` · 2026-12-13 |
| **`D1`** | Global `:root` token graduation vs per-route `.qf-library` scope | **Decided (`D1 A`)** | Anthony | `D1 A` · 2026-12-13 (graduate globally with operator isolation, public template tests, no smaller type) |
| **`P1-H`** | Paper-first folio masthead (`4px` accent) vs dark `.school-record` slab | **Decided (`P1-H A`)** | Anthony | `P1-H A` · 2026-12-13 (with Phase 3 amendments: demote IPEDS/Carnegie, `"View original report"`, mobile above-fold admit rate) |
| **`P1-M`** | 2-tier `LibraryMetricBand` + compact folded mobile cautions | **Decided (`P1-M A`)** | Anthony | `P1-M A` · 2026-12-13 (with Phase 3 amendments: elevate ED, visible concise caution + folded detail, no nested headings, family copy) |

### Decision Record (2026-12-13)
Anthony reviewed the 42-file portable Phase 1 packet and authorized **Phase 2 (`D1 A`, `P1-H A`, `P1-M A` with amendments)**. Phase 3 school-profile amendments (`P1-H A`, `P1-M A`, and data/copy guardrails against describing enrollment as available seats or using enrolled counts to explain acceptance-rate changes) are recorded in [PRD 051](../../prd/051-library-redesign.md) and carried forward to Phase 3 without expanding Phase 2 scope.
