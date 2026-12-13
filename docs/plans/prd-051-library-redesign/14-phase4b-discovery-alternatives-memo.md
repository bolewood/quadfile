# PRD 051 — Phase 4B Return Memo: Discovery Experience Exploration (Alternative A vs. Alternative B)

**Branch:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)  
**Previous Checkpoints:** `8542fef` (Phase 3 refinements + Owner Decisions 1–2), `f4940c0` (Phase 4 Engineering Foundation)  
**Date:** `2026-12-13`  
**Scope Status:** Design exploration complete on isolated preview routes (`/ink-lab/browse-a` and `/ink-lab/browse-b`). **Production `/browse` (`web/src/app/browse/`, `web/src/components/discovery/`) is completely untouched (`git diff --stat f4940c0 -- web/src/app/browse web/src/components/discovery` is empty).** Stopped for design decision before modifying production `/browse` or beginning Phase 5. No merge, push, or deployment has been performed.

---

## 1. Executive Summary

Phase 4B re-imagines **how students and families encounter Quadfile's college discovery intelligence** without altering any underlying ranking math, filter eligibility, dataset loading, privacy boundaries, or URL sharing contracts.

Two reviewable, interactive Library alternatives are live locally against the full `1,608`-college core dataset and lazy extended catalog (`/data/discovery/v1/manifest.json`):

1. **Alternative A — Guided Discovery ([`/ink-lab/browse-a`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/browse-a/page.tsx)):**  
   Opens with an inviting editorial card (`"What matters to you?"`), puts a single primary action (`"Start with 3 quick questions →"`) cleanly above the fold on `375×812` mobile (`bottom: 562px`), teaches `Must have` vs. `Prioritize` via illustrated example searches with SVG motifs, and walks uncertain students through three calm steps before landing in a compact workspace (`YOUR SEARCH` + `Matching colleges`).

2. **Alternative B — Live Exploration ([`/ink-lab/browse-b`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/browse-b/page.tsx)):**  
   Opens directly into `"Explore four-year colleges"` with a side-by-side **`Must have`** (`DETERMINES WHO APPEARS`) and **`Prioritize`** (`DETERMINES WHO RANKS HIGHER`) workbench, compact example pills below, and immediately visible live-updating `1,608 four-year colleges` underneath — prioritizing zero-click immediacy on desktop while surfacing the exact vertical competition tradeoff on `375px` mobile (`controls bottom: 1195px`).

---

## 2. Computational & Architectural Integrity

Both preview routes import the **exact production calculation engine and components** rather than building synthetic mocks:
- **Ranking & Filters:** [`rankSchools`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-ranker.ts), `DEFAULT_FILTERS`, `DEFAULT_WEIGHTS`, [`activeRecipe`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-ui.ts), `visibleRows`, `briefingPath`, `shortlistKey`, and `STARTER_PRESETS` run unmodified in the browser tab.
- **Shared Presentation Layer (Scoped Under `/ink-lab/`):**
  - [`explore-helpers.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/browse-explore/explore-helpers.ts): `SELECTIVITY_PLAIN`, `LEVEL_WORDS`, `buildPlainChips`, `evidenceRoleTag`, and `computeRecoverySuggestions`.
  - [`ExploreShared.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/browse-explore/ExploreShared.tsx): `ExplorePreviewBar`, `ExampleMotifIcon`, `OptionalCommunitySection`, `PlainActiveSearchBar`, `ExploreQuickAdd`, `ExploreResultsHeader`, `ExploreResultCard`, `ExploreResultsTable`, `ExploreEmptyState`, `ExploreShortlistBar`, `ExploreAllControlsDrawer`, `ExploreCaveats`, and `ExplorePrivacyFooter`.
  - [`explore.css`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/browse-explore/explore.css): Canonical Library token styling (`B4-Q1` neutral `--ink` `.cd-segmented` toggle, warm sage `"HOW IT FITS WHAT YOU CHOSE"` cards, amber recovery/missing-data alerts, and mobile-first table/tray layout).
- **Production Isolation:** Both preview routes set `robots: { index: false, follow: false }`, live strictly inside `web/src/app/ink-lab/`, and leave existing production `/browse` parity tests intact.

---

## 3. Specific Design Problems & QA Evidence Resolution Ledger

| Requirement / Feedback Item | Phase 4B Resolution & Verified Evidence |
|---|---|
| **Opening mobile primary action above fold** | In Alternative A (`a-01-arrival-mobile.png`), `"Start with 3 quick questions →"` sits at `bottom: 562px` inside the `375×812` mobile viewport alongside secondary `"All controls"`, `"I already have a list"`, and `"Browse all 1,608 A–Z"`. |
| **Eliminate internal jargon** | Replaced `"Active recipe"`, `"Pro view"`, `"Why it surfaced"`, `"Unconstrained"`, and `"3–10 to unlock"` with `"Your search"`, `"All controls"`, `"How it fits what you chose"`, `"Include all selective colleges"`, and `"Compare side by side (3–10 makes a balanced list)"`. Zero occurrences of retired terms remain across `/ink-lab/browse-a` or `/ink-lab/browse-b`. |
| **Avoid repeated counts & instructions** | Consolidated result status into one `ExploreResultsHeader` summary (`"27 of 1,608 four-year colleges match"` + single selectivity explanation line) and one `PlainActiveSearchBar` legend (`"Must have narrows which colleges appear · Prioritize pushes matching colleges higher"`). |
| **Distinguish Requirements vs. Preferences vs. AI Export Topics** | `Must have` controls and white bordered `[MUST HAVE]` chips filter eligibility; `Prioritize` controls and filled forest `[PRIORITIZE]` chips affect rank order only (chips sorted `requirement` ahead of `preference` ahead of `research`); optional AI briefing notes sit separately under Step 3 / `"All controls"` with `"AI note"` chip badges in `PlainActiveSearchBar` and the separate `<AlsoAskPanel>` checklist inside Step 3 / `"All controls"`. |
| **Optional, private demographic group selection** | `OptionalCommunitySection` frames student community choices behind an optional expandable disclosure / Step 3 with inline privacy assurance: *"Optional · Student community & graduation outcomes. Stays strictly in this browser tab — never sent to Quadfile or stored. Federal records report groups separately, not combined, and omit religious or LGBTQ+ identity."* |
| **Preserve sage evidence panel & link inputs to evidence** | Every ranked card renders the Library sage ledger `"HOW IT FITS WHAT YOU CHOSE"` with per-metric badge pills (`[MUST HAVE]`, `[HIGH PRIORITY]`, `[NICE TO HAVE]`) generated by `evidenceRoleTag()` so families immediately see *why* a school earned its rank. |
| **Replace wide mobile Shortlist column with in-cell bookmark** | On `<= 640px`, `ExploreResultsTable` hides `.ex-col-pin` (`display: none`), keeps rank `#` unsticky (`28px`), and pins `School` at `150px` with an accessible `30×30px` bookmark ribbon inside the school cell (`bookmarkVisible: true`, `docOverflowPx: 0`), leaving `164px` initial (`191px` scrolled) strictly for numeric metrics. |
| **Default-collapsed compact mobile shortlist tray (2, 5, 10 schools)** | `ExploreShortlistBar` defaults collapsed on mobile and holds an identical **`60px`** single-row height at **`2`, `5`, AND `10`** saved schools (`mobile-tray-{2,5,10}-collapsed.png`) vs. `377px` when expanded at `5` schools (`mobile-tray-5-expanded.png`). |
| **Downstream Compare & AI positioning** | Tray copy leads with `"Saved (5) · Compare side by side (3–10 makes a balanced list). Export PDF, CSV, or AI prompt later."` and `"Compare (5) →"` instead of treating AI export as the primary discovery goal. |
| **Meaningful zero-results recovery** | `ExploreEmptyState` runs `computeRecoverySuggestions()` against the real browser catalog to offer concrete one-click escapes with exact live match counts (e.g., `HBCU + Rocky Mountains` displays `Remove “Rocky Mountains”` (`80 match`), `Remove “HBCU”` (`57 match`), plus `Clear all requirements (keep preferences)` in `zero-recovery-desktop.png` / `zero-recovery-mobile.png`). |
| **Degree-reported vs. first-year entry honesty** | Major pickers keep the subtitle *"A school qualifies if it awarded a bachelor's degree in any chosen major."* alongside `ExploreCaveats` amber notes (`"(degrees reported, confirm first-year entry)"`). |
| **QA Fix #1: Mobile `$75–110k` affordability** | Recaptured with live `$75–110k` bracket + `Net price: High priority` + `Grants: High priority` in `a-03-afford-75k-mobile.png` and `b-03-afford-75k-mobile.png`. |
| **QA Fix #2: Real missing/suppressed preference data** | Demonstrated via `Franklin W Olin College of Engineering` (`missing-data-olin-desktop.png` / `-mobile.png`) with `[HIGH PRIORITY] Graduation rate, Black students — 2016–18 entering classes · Fewer than 30 students in the window` and amber placement notice explaining why it sorts below schools with complete records. |
| **QA Fix #3: Reconcile `2+` Compare action vs. `3–10` guidance** | `Compare (N) →` enables immediately at `2+` saved schools while clarifying `"3–10 makes a balanced list"` as helpful advice rather than an artificial lock. |

---

## 4. Matched State Matrix (33 Full-Resolution PNGs in Packet)

Every required scenario was captured on both Desktop (`1280×800`) and Mobile (`375×812`) plus shared edge states:

| Scenario | Alternative A (`alt-a/`) | Alternative B (`alt-b/`) |
|---|---|---|
| **1. First arrival without preferences** | `a-01-arrival-desktop.png`, `a-01-arrival-mobile.png`, `a-01-guided-step1-mobile.png` | `b-01-arrival-desktop.png`, `b-01-arrival-mobile.png` |
| **2. Engineering major + geography** | `a-02-eng-geo-desktop.png`, `a-02-eng-geo-mobile.png` | `b-02-eng-geo-desktop.png`, `b-02-eng-geo-mobile.png` |
| **3. Family affordability (`$75–110k`)** | `a-03-afford-75k-desktop.png`, `a-03-afford-75k-mobile.png` | `b-03-afford-75k-desktop.png`, `b-03-afford-75k-mobile.png` |
| **4. Active, preference-ordered list** | `a-04-ordered-desktop.png`, `a-04-ordered-mobile.png`, `a-04-table-mobile.png` | `b-04-ordered-desktop.png`, `b-04-ordered-mobile.png`, `b-04-table-mobile.png` |
| **5. Saving & continuing research** | `a-05-saving-desktop.png` | `b-05-saving-desktop.png` |
| **6. Access to all advanced controls** | `a-06-all-controls-desktop.png`, `a-06-all-controls-mobile.png` | `b-06-all-controls-desktop.png`, `b-06-all-controls-mobile.png` |

**Shared Edge States & Mobile Tray (`shared-states/`):**
- Collapsed mobile tray scaling: `mobile-tray-2-collapsed.png` (`60px`), `mobile-tray-5-collapsed.png` (`60px`), `mobile-tray-10-collapsed.png` (`60px`), and expanded `mobile-tray-5-expanded.png` (`377px`).
- Zero-results recovery: `zero-recovery-desktop.png`, `zero-recovery-mobile.png`.
- Missing/suppressed preference data (`Olin College`): `missing-data-olin-desktop.png`, `missing-data-olin-mobile.png`.

---

## 5. Verification Summary (All Run Post-Final Edit)

| Check | Command / Tool | Observed Result |
|---|---|---|
| TypeScript | `npm run typecheck` | **0 errors** |
| Unit & Component Suite | `npm test` (`vitest run`) | **213 passed \| 1 skipped (214)** test files; **3,418 passed \| 2 expected fail \| 5 skipped (3,425)** tests (`acceptance-history.measure.test.ts` skipped because `ACCEPTANCE_MEASURE` env is unset; `jsx-whitespace.test.ts` clean across all new TSX) |
| Production Build | `npm run build` | **76/76** static routes built cleanly including `/ink-lab/browse-a` and `/ink-lab/browse-b` |
| Accessibility & Overflow | `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21aa`, `wcag22aa`, `label-content-name-mismatch`) + DOM metrics across 26 states | **26/26 Axe scans clean (0 violations)**; **`0px` horizontal document overflow** on every desktop & mobile viewport; ports `3100`/`8364` stopped cleanly |

*(Automated WCAG 2.2 AA scans cannot substitute for manual VoiceOver/TalkBack, `200%` text-zoom reflow, full keyboard tabbing across drawer/wizard boundaries, or `forced-colors` verification; those remain slated for production integration QA once an alternative is chosen.)*

---

## 6. Product Recommendation & Key Tradeoffs

### Recommendation: Hybrid Arrival (Alternative A's Welcoming Doorway → Alternative B's Two-Lane Workbench)

Pure **Alternative A** excels in the first 5 seconds — especially on phones (`375×812`), where its primary CTA sits comfortably at `562px` alongside scannable example paths (`"What matters to you?"`) instead of pushing college cards `1,195px` below the fold. Once criteria are chosen, however, pure **Alternative A** hides the live controls inside either `"← Edit guided questions"` or the `"All controls"` modal, requiring an extra navigation click to tweak a major or net-price bracket while watching rankings shift.

Conversely, pure **Alternative B** teaches the **`Must have`** vs. **`Prioritize`** distinction instantaneously on desktop (`1280×800`) and rewards rapid iteration (`0` extra modals to toggle income brackets or regions), but forces phone visitors through a wall of checkboxes before seeing a single college card or primary CTA.

**Recommended Production Direction:** Combine both strengths on `/browse`:
1. **Unconfigured Arrival (`0` criteria, `0` saved schools):** Lead with Alternative A's calm editorial header (`"What matters to you?"`), primary `"Start with 3 quick questions →"` CTA above the mobile fold, five illustrated example paths (`"Try an example"`), and a `"Skip to all 1,608 colleges"` link.
2. **Active Exploration (once any question step completes, an example is clicked, or a user arrives with existing parameters / `"Open workbench"`):** Transition smoothly into Alternative B's compact two-lane **`Must have`** | **`Prioritize`** workbench above the unified `PlainActiveSearchBar`, sage-evidence cards, in-cell bookmark table, and `60px` collapsed mobile tray.

---

### Three Meaningful Product Tradeoffs for Review

1. **First-Arrival Calm & Mobile Fold (`562px`) vs. Zero-Click Immediacy (`1,195px`):**  
   - *Alternative A* guarantees every mobile visitor immediately grasps *"start here, 3 quick questions, or pick an example"* within the opening viewport (`562px` CTA bottom), at the cost of deferring visible college cards behind Step 1–3 or an example click.  
   - *Alternative B* eliminates any interstitial funnel and lets power users filter immediately, at the cost of stacking `1,195px` of mobile controls above the first college card.

2. **Inline Filter-vs-Priority Editing vs. Step-by-Step Cognitive Relief:**  
   - *Alternative A* cleanly separates eligibility questions (Step 1), preference rankings (Step 2), and optional community/export topics (Step 3), reducing overwhelm for first-generation or hesitant students. Returning users who adjust multiple weights repeatedly must reopen the steps or the full `"All controls"` drawer.  
   - *Alternative B* surfaces top frequency controls inline (`Intended major`, `Quick region`, `Family income bracket`, `Lift colleges with`) so users see rankings react in real time, at the risk of first-time users mistaking checkboxes vs. pills if viewport width narrows.

3. **Mobile Table: `150px` Sticky School w/ In-Cell Bookmark vs. `110px` Sticky School (`Phase 4`) vs. Card Default:**  
   - Replacing the Phase 4 dedicated shortlist action column with an in-cell `30×30px` bookmark ribbon inside the pinned `School` column (`a-04-table-mobile.png`) removes a wide competing right-hand control column and keeps `Save` aligned with every school row. To prevent multi-line school names from crushing against the icon, `School` widened from Phase 4's `110px` to `150px` (`164px` initial scroll room vs. Phase 4's `204px`; `191px` once `#` scrolls out). Narrowing back toward `132px` is possible if multi-line names remain readable, or keeping `Cards` as default on mobile while preserving `Table` for numeric scanning.

---

## 7. Consequential Questions for Design Sign-Off (3 Max)

1. **`B4B-Q1` — Chosen Architecture for `/browse`:**  
   Do we proceed into Phase 4 production `/browse` integration with **(A)** Pure Guided Discovery, **(B)** Pure Live Exploration, or **(Recommended: C — Hybrid)** Alternative A's calm arrival + illustrated examples transitioning into Alternative B's inline two-lane workbench once exploration begins?

2. **`B4B-Q2` — Mobile Table Sticky Column Width (`132–150px`) w/ In-Cell Bookmark:**  
   In `ExploreResultsTable` on `375px` mobile, the `30×30px` in-cell bookmark sits cleanly inside a `150px` pinned `School` column (`164px` initial numeric width / `191px` scrolled). Confirm keeping the in-cell bookmark pattern (and whether to tune `School` to `136–150px` or keep `150px` for long institution names).

3. **`B4B-Q3` — Vocabulary Carryover to Downstream Pages (`Phase 5`):**  
   Should the retired jargon guardrails (`"Active recipe"` → `"Your search"`, `"Pro view"` → `"All controls"`, `"Why it surfaced"` → `"How it fits what you chose"`, plus explicit *"Requirements filter · Preferences reorder"*) apply only to `/browse`, or also align shared `/match` and `/compare` (`/browse?schools=`) chrome in Phase 5? *(Recommended: align `/compare` / briefing chrome for continuity while preserving every URL parameter.)*
