# Phase 4 Integration Memo — Hybrid `/browse` Discovery Experience

- **Sprint / Branch:** `prd-051-library-redesign` (`library-redesign` isolated worktree)
- **Approved Design Decisions Implemented:** `B4B-Q1: C (Hybrid)`, `B4B-Q2: Yes (In-cell mobile bookmark & unsticky rank)`, `B4B-Q3: Yes (Plain-language vocabulary throughout)`
- **Scope Boundary:** Production `/browse` integration only. **Phase 5 has not started.** No merge, push, or deployment has been performed. Ranking mathematics, filter eligibility rules, selectivity defaults (`balanced`), deep-link URL contracts (`?schools=`, `?view=shortlist`), shortlist storage (`quadfile.shortlist.v1`), and no-server-tracking privacy rules are preserved without modification.

---

## 1. Hybrid Three-State Architecture Integrated on `/browse`

| State | Entry & Exit Behavior | Verified Key Implementation Files |
| --- | --- | --- |
| **1. `welcome`** | Shown on clean arrival when no query, shared list, filters, priorities, or prior tab snapshot exist. Disappears immediately once the visitor clicks **Help me get started**, **Explore on my own**, a preset question, or imports an existing list — never stacked above the workbench or results. | [`DiscoveryStudio.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/DiscoveryStudio.tsx), [`StarterPresets.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/StarterPresets.tsx) |
| **2. `guided`** | Three progressive steps (*1. What do you already know?*, *2. What matters most to you?*, *3. Anything else you’d like to explore?*) with live matching-college counter (`dsc-guided-count`), early **See matching colleges** exit, contextual optional family income disclosure (default `Average`), and private tab-only student community groups separated from AI prompt topics. | [`GuidedWizard.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/GuidedWizard.tsx) |
| **3. `research`** | Desktop shows the live two-lane **Must have** / **What matters most** workbench (`ResearchWorkbench`) above **Your search** and matching results (`wbBottom: 544px`, `#1 cardTop: 728px` at `1280×800`). Phones (`<= 768px`) default to the compact **Your search** bar with **Edit search** so completed setups and starter questions open directly onto the `#1` matching college (`681px` on `375×812`). | [`ResearchWorkbench.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResearchWorkbench.tsx), [`RecipeBar.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/RecipeBar.tsx), [`ResultCard.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResultCard.tsx), [`ResultsTable.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResultsTable.tsx), [`ShortlistTray.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistTray.tsx) |

---

## 2. All 11 Integration Review Scenarios (Observed Captures & Telemetry)

All 27 screenshots in `Quadfile-Library-Phase4-Integration-Packet.zip` were captured directly from production `/browse` (`next start -p 3100`) with zero preview chrome.

1. **Fresh desktop and mobile arrival without preview chrome (`01-welcome-desktop.png`, `01-welcome-mobile.png`):**
   - Headline **“What matters *to you*?”** with primary **Help me get started →** (`primaryBottom: 407px` on `375×812`) and secondary **Explore on my own** (`secondaryBottom: 460px`), plus **I already have a list**, **Open the A–Z directory →**, **How this works & data sources**, **Must have** / **What matters most** legend box, and five homepage-illustrated first-person starter cards. Zero preview banners.
2. **Guided setup and independent exploration (`02-guided-step1-desktop.png`, `02-guided-step2-income-desktop.png`, `02-guided-step3-desktop.png`, `02-guided-step1-mobile.png`, `02-explore-own-desktop.png`, `02-explore-own-mobile.png`):**
   - Guided setup separates *1. What do you already know?* (intended major search showing historical-degree honesty note, region, size, control, setting, optional admit band), *2. What matters most to you?* (contextual optional family income defaulting to `Average`, clear `15%+ admit rate only` / `Remove the selectivity limit` wording), and *3. Anything else you’d like to explore?* (private tab-only community groups separate from AI export topics).
   - **Explore on my own** opens the desktop two-lane workbench immediately alongside `#1 Abilene Christian University`, while mobile defaults cleanly behind **Edit search**.
3. **Transition from completed setup / starter question into actual results (`03-transition-completed-desktop.png`, `03-transition-completed-mobile.png`):**
   - Completing the 3-step Nursing flow (desktop) or choosing *"Where can I study nursing without heavy debt?"* (mobile) leaves `welcome` and `guided` completely behind and places `#1 Duke University` (`ADMIT RATE 5.2%`) inside the initial `375×812` mobile viewport (`firstCardTop: 681px`) beneath compact grouped **Your search** chips (`Nursing (BSN) ×`, `Overall graduation: Very important ×`, `Lower net price ($0–48k): Very important ×`, `Lower debt: Nice to have ×`, `Balanced selectivity`).
4. **Configured Mechanical engineering + New England search (`04-eng-ne-desktop.png`, `04-eng-ne-mobile.png`):**
   - Shows `Mechanical engineering` + `New England` under **Must have:**, `Overall graduation: Very important` under **What matters most:**, **All search options** active count (`3 active`), and the sage **Why it’s on your list** evidence ledger on each result card.
5. **Configured family-income affordability search (`05-afford-75k-desktop.png`, `05-afford-75k-mobile.png`):**
   - Verified with `$75–110k` selected (`Lower net price ($75–110k): Very important`, `Grants from the college: Very important`). Mobile `#1` (`Princeton University`) confirms `Net price, family income $75–110k: $4,478 a year` and `Grants from the college: 66% of first-years, averaging $66,054` directly in the sage ledger (resolving Phase 4's capture bug where `$0–48k` had appeared).
6. **Live editing a requirement and seeing results change (`06-edit-req-before-desktop.png`, `06-edit-req-after-desktop.png`):**
   - Toggling `New England` inside the desktop workbench updates results immediately from `1,608 colleges match your filters; showing 20 in A–Z order` (`#1 Abilene Christian University`) to `129 colleges match your filters; showing 20 in A–Z order` (`#1 Albertus Magnus College`).
7. **Zero results and live recovery counts (`07-zero-recovery-desktop.png`, `07-zero-recovery-mobile.png`):**
   - Combining `Rocky Mountains` + `HBCU` triggers `0 colleges match your filters`, warm recovery heading **No colleges match every requirement together**, and live single-filter removal buttons **Remove “Rocky Mountains” — 80 match** and **Remove “HBCU” — 57 match**, preserving any active priorities/income/community picks.
8. **Missing-data explanation (`08-missing-olin-desktop.png`, `08-missing-olin-mobile.png`):**
   - Adding `Black students` to Mechanical engineering + New England + Small surfaces the warm amber banner on `Franklin W Olin College of Engineering` (**Missing or suppressed data for some of what you prioritized — shown below colleges with complete records for your choices**) and uses plain **reporting period** wording (`Fewer than 30 students in the reporting period`).
9. **Mobile table bookmark & shortlist tray at 2, 5, and 10 schools (`09-mobile-table-bookmark.png`, `09-tray-2-collapsed-mobile.png`, `09-tray-5-collapsed-mobile.png`, `09-tray-10-collapsed-mobile.png`, `09-tray-10-expanded-mobile.png`, `09-tray-10-expanded-zoom200-mobile.png`):**
   - Mobile table gives the pinned `School` cell `154px` containing a `36×36px` in-cell bookmark button, unsticks `#`, and leaves `160px` of visible scroll room displaying `Admit` and `Undergrads` before horizontal table scroll (`0px` page overflow).
   - Collapsed bottom tray stays **`58px` tall** (`<= 60px`) at `2`, `5`, and `10` saved schools, reads `Saved (N)` / `Show list ▾` / `Compare (N) →`, and expands into a scrollable list (`388px` height, `0px` horizontal overflow even under `documentElement.style.fontSize = "200%"`). Removed unsubstantiated `"3–10 makes a balanced list"` claim.
10. **Return from a school profile and restoration of search (`10-back-from-school-restored-desktop.png`):**
    - Clicking `#1` (`Harvard University`) from the Mechanical engineering + New England + Overall graduation search navigates to `/schools/harvard`, and pressing browser Back restores `/browse` directly in `research` state with `#1 Harvard University` and all three criteria intact via pure in-tab JS memory ([`discovery-tab-memory.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-tab-memory.ts)).
11. **Keyboard, accessibility, privacy, and behavioral parity:**
    - Automated WCAG 2.2 AA (`label-content-name-mismatch` enabled): `22 / 22` Axe scans across desktop and mobile states returned `0` violations and `0px` horizontal overflow (`integration-metrics.json`).
    - Privacy parity verified: removing criteria chips restores focus to the next chip or clear/edit button; `storageLeakedCriteria: false` confirms neither `localStorage` nor `sessionStorage` stores search criteria on Back navigation; all static source-scan privacy assertions in `discovery-components.test.tsx` pass (`localStorage`/`sessionStorage` forbidden inside `web/src/components/discovery/*.tsx`).

---

## 3. Preserved Capabilities vs. Intentional Phase 4B Differences

- **Preserved without modification:**
  - All filter fields (major, region, size, control, locale, mission, international aid, admit band), priority weights (`off`/`nice`/`very`), selectivity modes (`balanced`, `no_selectivity_limit`, `above_15`), net-price brackets, tab-only student community groups, and AI prompt topics ([`discovery-ui.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-ui.ts)).
  - Ranking engine, balanced under-15% cap, missing-data downgrade rules, and zero-match fallback calculation.
  - Deep-link URLs (`?schools=`, `?view=shortlist`), shortlist storage (`quadfile.shortlist.v1`), **Add a school you already have in mind** typeahead, Cards/Table views, and full `ShortlistBriefing` + CSV/AI prompt exports.
- **Intentional Hybrid UX & Vocabulary Refinements:**
  - Separated initial arrival into 3 non-stacked stages (`welcome` → `guided` → `research`) rather than stacking all controls and results on first visit.
  - Replaced internal/technical phrasing (`Active recipe`, `Pro view`, `Why it surfaced`, `Nice`, `Very`, `window`, `balanced 3–10` shortlist claim) with plain-language headings and labels (`Your search`, `Must have`, `What matters most`, `All search options`, `Why it’s on your list`, `Very important` / `Nice to have`, `Remove the selectivity limit`, `Compare saved colleges`, `reporting period`, explicit historical degree vs. current first-year entry notes).
  - Compact collapsed tray (`data-expanded="false"` default) across mobile and desktop, saving vertical viewport room until the visitor expands the saved list.
  - Added pure JS in-tab snapshot cache ([`discovery-tab-memory.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-tab-memory.ts)) so client-side navigation to a school profile + browser Back restores search state without persisting criteria to storage or URL parameters.

---

## 4. Verification Summary (All Run Post-Final-Edit)

| Check | Result | Notes & Disclosed Skips |
| --- | --- | --- |
| `npm run typecheck` | **Passed** (`0` errors) | Run in `web/` after final edits. |
| `npm test` (Vitest) | **`213` files passed, `1` skipped (`214`); `3,417` passed, `2` expected fail, `5` skipped (`3,424`)** | `src/lib/acceptance-history.measure.test.ts` (5 tests) skipped because `ACCEPTANCE_MEASURE` is intentionally unset. |
| `npm run build` (`next build`) | **Passed (`76/76` routes)** | Run offline with CI public anon env vars (`SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset; prints non-fatal `Failed to fetch institution_directory` in sandbox). |
| Python CI guards | **4 / 4 Passed** | `check_runtime_api_host.py`, `identity_guard.py` (`2,978 matched, 0 excepted, 26 warnings, 0 errors`), `school_redirect_guard.py`, `early_rounds/validate.py` (`66 schools ok`). |
| Full Playwright (`npx playwright test --workers=4`) | **`526` passed, `216` skipped, `0` failed (`1.9m`)** | Run against `next start -p 3100`. Skips are project/gate guards (`isMobile` desktop-vs-phone project splits in `smoke`, `accessibility`, `discovery-interactions`, `gpa-layout`, `early-decision-layout`, `acceptance-rate-layout`, `share-fallback`, `acceptance-rate-consistency`, `shared-shortlist`; plus closed build gate in `data-quality-hydration` and desktop-only filter in `data-quality-drill`). All mobile `/browse` specs ran and passed. |
| Standalone `capture-p4-int.mjs` Axe + overflow | **`22 / 22` scans passed, `0` violations, `0px` overflow** | Includes WCAG 2.2 AA + `label-content-name-mismatch`. |
| Text scale check (`fontSize = "200%"`) & Back round-trip | **Passed (`0px` overflow, `storageLeakedCriteria: false`)** | Root font scaling tested via Playwright on expanded 10-school mobile tray (`388px`). **Still open for release QA:** manual screen-reader navigation (VoiceOver/NVDA), OS-level 200% browser page zoom, full keyboard-only traversal audit, and forced-colors (`forced-colors: active`) manual inspection. |

---

## 5. Recorded Future Product Research Question (No Ranking Changes in PRD 051)

Recorded in [`04-tracking-issue.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/plans/prd-051-library-redesign/04-tracking-issue.md#L74-L75):
- Evaluate post-sprint how often highly selective institutions (`< 15%` admit rate) occupy the maximum 5 slots at the top of `Balanced` results for common student searches (e.g., Nursing, Engineering, cost-focused queries), and whether families would benefit from future ranking/exploration options that help them discover strong unfamiliar colleges outside the most selective tier. Zero ranking changes were made in PRD 051.
