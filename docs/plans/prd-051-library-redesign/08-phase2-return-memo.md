# Return Packet · Phase 2 Library Foundation Graduation (`D1 A`) & Homepage Redesign

**Phase / branch / provenance / date**  
Phase `2` (Global Token Graduation, Governing Docs Sync, Navigation & Search Polish, and Homepage Redesign) · branch `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`) · base `origin/main` SHA `2335325c19da8b1c0c4df814ef61fee7036fd622` · `origin/main` reconciled through `2fde0c8` (`fix: C9 submit shares read on the scale their count supports`, `#750`, touches C9/[year]/ribbon/trend-gates only with zero conflict on Phase 2 files; carried into Phase 3) · prior commits `0d34ce81` (Phase 0), `a5784409` (Phase 1) · rollback command `git revert a5784409..HEAD` · `2026-12-13`

**Verdict** · **Ready for Phase 2 review and Phase 3 authorization (`School Profile` family).** All `209` active Vitest suites (`3,318` passed), `4` Python repository guards, `typecheck`, `next build`, and `495` Playwright tests (`0` failures across `chromium` and `mobile-chrome` with `--workers=4` + `ipv4first`; `215` skipped tests explicitly audited in [09-phase2-qa-and-skip-audit.md](09-phase2-qa-and-skip-audit.md) and never counted as verified) pass after the final edits. Proposed `/` maintains `CLS = 0`, `+0.69%` JS bytes over production baseline (`-69.1%` vs prototype), `0 px` horizontal overflow across `1280×800`, `768×1024`, and `375×812`, zero placeholder truncation (`+53 px` spare room at `375×812`), and `0` WCAG 2.2 AA `axe-core` violations across `/` and all `11` representative public templates tested post-`D1 A`, with operator routes isolated on `#f1ece1`. Hardware screen-reader, real-device touch, physical Windows High Contrast, and browser page-level `200%`–`400%` zoom checks remain manual gates ahead of release.

---

## 1. Recorded Phase 1 Decisions & Phase 3 Carry-Forward Checklist

All Phase 1 decisions (`D1 A`, `P1-H A`, `P1-M A`) and amendments from Anthony's design review are locked in [PRD 051](../../prd/051-library-redesign.md):

1. **`D1 A` (Implemented in Phase 2):** Canonical Library palette graduated into `web/src/app/tokens.css`, `web/DESIGN_SYSTEM.md` & `web/VOICE.md` updated, `11` representative public templates audited after activation, `/pipeline-observation` (`.po-page`), `/data-quality` (`.dq-page`), and `/usage` (`.usage-page`) isolated on legacy warm cream `#f1ece1` / `#1c1e1b` / `#3f5b3a`, and no already-small supporting typography shrunk.
2. **`P1-H A` (Carry forward to Phase 3 — not applied to `/schools/*` yet):** Paper-first folio masthead with `4px` institutional ink stripe; move technical identifiers (IPEDS ID, Carnegie classification codes) out of primary family-facing metadata while keeping them available to researchers; foreground meaningful institutional characteristics; prefer `"View original report"` with year and accurate file type adjacent; never imply a federal directory record is an original institutional Common Data Set; preserve existing SEO terminology (`{name} Common Data Set`) in natural prose; recompose mobile `375×812` (including global nav) so the college name and acceptance rate (when available) appear above the fold without scrolling, without shrinking text or hiding essential qualifications.
3. **`P1-M A` (Carry forward to Phase 3 — not applied to `/schools/*` yet):** 2-tier 4 primary + supporting metrics; elevate Early Decision visually when binding ED exists (`0` empty ED space when absent; retain no-causal-inference & no-subtraction rules); preserve the reading-glasses + amber caution motif; keep a concise, meaningful caution visible and fold explanatory detail rather than hiding warnings behind `"Read methodology & cohort notes"` or nesting duplicate `Keep in mind` headings; replace interface-description labels (`"8 metrics"`, `"every cell carries its own source & year"`) with family-facing copy.
4. **Data, copy & `origin/main` discipline:** Preview copy in `/ink-lab/library` is explicitly flagged as an internal illustrative fixture separated from production copy (`LibraryComparisonSheet.tsx`). Before any Phase 3 reuse, review Purdue/Goshen descriptions, Goshen CTA, population qualifications, and Bowdoin acceptance-rate wording; never describe enrollment as `"available seats"` or explain admit-rate shifts with enrolled counts; carry `origin/main` `2fde0c8` (C9 submit-share scaling) forward cleanly into Phase 3 `[year]` / `SchoolFactRibbon` / `FieldsView` / `trend-gates`.

---

## 2. Foundation Graduation (`D1 A`) Summary

- **[tokens.css](../../../web/src/app/tokens.css):**
  - `:root` graduated to `--paper: #f7f5eb`, `--paper-card: #fffef8`, `--paper-note` / `--paper-2: #e9eddf`, `--paper-3: #d6dccb`, `--ink: #1e2822`, `--ink-2: #414d43`, `--ink-3: #4b594c`, `--forest: #254f39`, `--forest-2: #3c6b52`, `--forest-ink: #183626`, `--ochre: #96501c`, `--ochre-ink: #7a3e12`, `--caution-bg: #f6ead1`, `--line: #c9c9b9`.
  - Focus ring upgraded to `3px solid var(--forest)` + `2px` `--paper` halo + `@media (forced-colors: active) { outline: 3px solid Highlight; }`.
  - Universal `tabular-nums lining-nums` (`"tnum", "lnum"`) on `.nums`, `table`, `.stat-num`, and lining figures (`"lnum"`) on `h1`/`h2`/`.serif`.
  - Buttons updated (`.cd-btn` `--forest` fill + `3px` radius; `.cd-btn--ghost` `--paper-card` fill + `--forest` border/ink) while explicitly pinning `background: transparent` on `.school-record .cd-school-header .cd-btn--ghost` so dark inked school headers keep legible cream controls.
  - Operator isolation block pins `.po-page`, `.dq-page` ([data-quality/page.tsx](../../../web/src/app/data-quality/page.tsx)), and `.usage-page` (plus enclosing `html`/`body`) back to `#f1ece1` / `#faf6ec` / `#3f5b3a` without adding disallowed hexes inside `pipeline-observation.css` or `data-quality.css`.
- **Remaining hardcoded surface cleanup:** Replaced public `#faf6ec` hexes with `var(--paper-card)` in `tokens.css`, [discovery.css](../../../web/src/app/browse/discovery.css), and four `methodology/*/page.tsx` files, and updated [manifest.ts](../../../web/src/app/manifest.ts) ground to `#f7f5eb`. `derive-inks.ts` stays untouched (`PAPER = "#f1ece1"`, `HOUSE_A = "#3f5b3a"`) until Phase 3 (`P1-H A` masthead migration) so `derive-inks.test.ts` remains intact.
- **Governing docs & preview isolation:** Updated [DESIGN_SYSTEM.md](../../../web/DESIGN_SYSTEM.md) and [VOICE.md](../../../web/VOICE.md) to reflect `D1 A` tokens, focus/numeric specs, operator isolation, and the `V1 B` hybrid editorial voice. Pinned legacy Phase 0 CSS vars onto `.lab-specimen:not(.lab-specimen--library)` in [preview.css](../../../web/src/app/ink-lab/library/preview.css) so `/ink-lab/library` continues rendering accurate side-by-side specimens.

---

## 3. Homepage, Search & Navigation Redesign Summary

- **Welcoming reference-librarian hero ([page.tsx](../../../web/src/app/page.tsx), [home.css](../../../web/src/app/home.css)):**
  - Eyebrow `Open college reference` -> H1 `Let’s look <em>it up.</em>` (restrained forest italic accent). Removed unsubstantiated `"Independent & audited"` language.
  - Immediate lead names admissions, scholarships, college costs, annual college reports, and federal data, truthfully stating that *every archived school report* links back to the original file.
  - Family-facing shield trust line: `Free to use, with no account required. We never sell your information.` Preserves starter links (`Michigan · Purdue · UNC · Howard · Bowdoin`) and one-click `All schools A–Z` (`/schools`).
  - Preserves deterministic UTC `pickDailyQuad()` (`380` photos, WebP+JPEG, `width`/`height`, `fetchPriority="high"`, `creditedAuthor`, nullable `licenseUrl`) with a high-contrast `Quad of the day` tag.
- **Primary Search ([SchoolSearch.tsx](../../../web/src/components/SchoolSearch.tsx)):**
  - Server `search_institutions` RPC over `~6,322` institutions with `<SchoolGlyph />`, `<CoverageBadge />`, arrow/Enter/Escape keyboard support.
  - Placeholder `"College name or city"` fits cleanly with `+53 px` spare room at `375×812` (`151 px` measured inside `204 px` available width).
  - Fixed real stale-blur-timer race (`blurTimerRef` canceled on `onFocus`, including empty submit refocus), removed invalid `aria-expanded` on bare `input[type="search"]` (`accessibility.spec.ts`), and suppressed Chromium's default blue `::-webkit-search-cancel-button` (`08d` visual catch resolved). No-results state offers a clickable `browse all schools A–Z` link.
- **Start paths (`What brings you in today?`):** Four scannable Library cards with inline SVG illustrations linking `/browse` (`Browse schools`, keeping `about-source-pages.test.ts:51` happy), `/match` (`Check my scores`), `/scholarships` (`Find scholarships`), and `/schools` (`Read college reports`).
- **Live Early Index Band (`From the reference desk · Early Index`):** Introduced via a factual research question (`How much of the entering class is filled through early decision?`), live-computed from `loadEarlyIndexTrend()` (`26 of 32` comparable colleges rose since `2019–20`, median ED class share `47% -> 53%`, median ED multiple `2.6× -> 2.7×` rendered in a right-aligned tabular ledger), paired with non-causal pool caveat (`Early applicants and regular applicants are different pools, so a higher early rate does not measure an individual odds boost.`) and link to `/early-index`.
- **Founder story & Band 5 freshness:** Named Anthony portrait (`96×96` desktop / `64×64` mobile), `It started with a spreadsheet.`, honest Bolewood Group / open-source / no-paywall / no-sale disclosure, live `coverageSentence` keeping CDS (`750+`) and federal (`6,200+`) figures distinct, calm research/trust links (`/about`, `/methodology`, `/recipes`, `/privacy`, `/api`), and Band 5 `.cd-drain-row` recently added reports + update date + `/coverage`.
- **Navigation ([Nav.tsx](../../../web/src/components/Nav.tsx), [tokens.css](../../../web/src/app/tokens.css)):** Removed inline `navLinkStyle` overrides so Library active-tab forest underlines, `Shortlist (N)` `0/1/2+` zero-CLS outlined card pills, and `.cd-nav-more__panel` `#fffef8` popover states apply uniformly across desktop and mobile (`375px` wraps cleanly with compact `24px` lockup and zero overflow).

### Explicit Capability Removal Statement
**Proposed capability removals: `0`.**  
Every shipped homepage and navigation capability is preserved (`search_institutions` RPC across `~6,322` institutions, `QuadOfTheDay`, `/browse`, `/match`, `/scholarships`, `/schools` A–Z, live `Early Index`, founder story/archive scale, `.cd-drain-row` freshness links, `Footer`/`Lockup` governance, `Browse`/`Match`/conditional `Shortlist (N)` zero-CLS/`More`/`CmdKCatalog`/`HeaderSchoolSearch`, `homeJsonLd`). Visual adjustments are strictly presentational: replacing `"Three ways to start"` + duplicate hero route links with the 4-tile `"What brings you in today?"` strip + `"All schools A–Z"` in hero, and presenting live Early Index via a reference-desk question + tabular comparison.

---

## 4. Performance, Stability & Automated Accessibility Summary

| Metric (`1280×800` `/` 3-run cold load) | Original Option A Prototype (`#home`) | Existing Production (`2335325`) | Proposed Phase 2 (`/`) | Delta vs Production |
|---|---:|---:|---:|---|
| Requests | `19` | `73` | `78` | `+5` (`4` inline SVGs / CSS assets, fonts) |
| Decoded JS bytes | `4,721,396 B` | `1,447,390 B` | `1,457,325 B` | **`+9,935 B` (`+0.69%`, budget `<= +5%`)** |
| Total decoded bytes | `5,204,724 B` | `3,856,575 B` | `3,979,044 B` | `+122,469 B` (`+3.18%`) |
| `CLS` | `0.114` | `0` | **`0`** | **`0` (target met)** |
| `LCP` (runs 1–3) | `192–196 ms` | `36–40 ms` | `44–116 ms` (`44 ms` runs 2–3) | Within local variance |
| Horizontal overflow (`1280 / 768 / 375`) | `0 px` | `0 px` | **`0 px`** (`nav3MobileOverflow = 0 px`) | No regression |
| `axe-core` WCAG 2.2 AA (`/` + `11` public routes) | Baseline prototype | `0` violations | **`0` violations** (`11/11` public routes + interactive Home states) | Clean |

- **Keyboard, forced-colors, and scaling (`capture-phase2.mjs`):** `Tab -> Enter` on `.cd-skip-link` focuses `#main-content`; next `Tab` lands on `#home-school-search` with computed frame outline `rgb(37, 79, 57) solid 3px`. `emulateMedia({ forcedColors: "active" })` (`10e`) and `html { font-size: 200% }` (`10f`) both rendered with `0 px` horizontal overflow.
- **Outstanding manual QA gates (before release sign-off · Owner: Anthony / Release QA):**
  - [ ] Screen readers: VoiceOver + Safari (macOS/iOS) and NVDA across Home search suggestions, `QuadOfTheDay` alt/credits, `What brings you in today?` card links, and `More` popover.
  - [ ] Physical browser zoom (`200%` and `400%`) across Chrome/Safari/Firefox (since CSS uses `px` typography, DOM `fontSize = 200%` tested `rem` layout only, not browser zoom).
  - [ ] Physical Windows `forced-colors` and iOS Safari / Android Chrome touch keyboard open + tap behavior on mobile search.

---

## 5. Next Action / Phase 3 Readiness

Phase 2 is packaged in `scratch/library-redesign-phase2/Quadfile-Library-Phase2-Visual-Packet.zip` (43 original-resolution PNGs across `1280×800`, `768×1024`, `375×812`, interactive search/nav states, and `D1 A` templates, plus contact sheet PDF/HTML and [09-phase2-qa-and-skip-audit.md](09-phase2-qa-and-skip-audit.md)).

- **If Phase 2 visual & tone direction looks good:** reply to authorize **Phase 3 (School Profile Family — `/schools/[school_id]`, Year & Stat Pages)** carrying forward all `P1-H A` and `P1-M A` amendments and demonstrating Bowdoin, Purdue, and a genuinely sparse college.
- **If any Phase 2 homepage tweak is desired before Phase 3:** please note whether it touches hero density, Band 3 Early Index copy, or mobile fold composition.
