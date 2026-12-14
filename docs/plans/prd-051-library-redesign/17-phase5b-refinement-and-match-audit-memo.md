# Phase 5B Memo — Bounded Shortlist, Compare & Match Refinement + Match Audit

- **Sprint / Branch:** `prd-051-library-redesign` (`library-redesign` isolated worktree: `/home/santhonys/orca/workspaces/quadfile/library-redesign`)
- **Base Phase 5 Commit:** `f68d89d` (*Phase 5: Shortlist observations, Compare accessibility & Match positioning upgrades*)
- **Applied Owner Decisions:** `P5-Q1: B` (welcoming direct empty Shortlist state at `/browse?view=shortlist`), `P5-Q2: A` (keep Shortlist strictly score-free with explicit `Compare scores in Match →` handoff), `P5-Q3: A` (preserve `rankedSchoolsCsv` public counselor contract untouched)
- **Scope Boundary:** Bounded Phase 5B refinements to Shortlist (`0`, `1`, `2`, `5`, `10`, and federal-only lists), Compare (`ComparisonDossier` & `SchoolBrowser`), and Match (`/match` copy/scoping + `/ink-lab/match-alt` visual preview + full audit). **Phase 6 has not started.** No merge, push, or deployment has been performed. Ranking math, positioning math/thresholds, CSV counselor schemas, `?schools=` / `?view=shortlist` / `?code=` URL contracts, `quadfile.shortlist.v1`, and `cdfyi.matchProfile.v1` remain intact.

---

## 1. Shortlist Hierarchy, Direct Onboarding & Naming Refinements

1. **Direct Empty Shortlist Onboarding (`P5-Q1: B` — [`browse/page.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/browse/page.tsx), [`DiscoveryStudio.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/DiscoveryStudio.tsx), [`ShortlistBriefing.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistBriefing.tsx)):**
   - Pre-paint `DEEP_LINK_SCRIPT` now hides `.dsc-studio` on any `/browse?view=shortlist` visit (without reading `localStorage`), and `DiscoveryStudio` stays in `mode === "briefing"` at `0` saved colleges instead of redirecting back to Browse Welcome (and keeps personal unpinning down to `0` on `?view=shortlist`, while `?schools=` shared lists emptied of all schools return cleanly to Browse with `QuickAdd` focused as tested).
   - Direct empty state displays `Start your college shortlist`, `Browse colleges →`, `Compare scores in Match`, inline [`QuickAdd`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/QuickAdd.tsx), and a plain privacy explanation (`Saved only in this browser — no account is required, and Quadfile does not store your shortlist on its servers.`).
2. **Saved-First Opening Screen & Quiet Export Controls ([`ShortlistBriefing.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistBriefing.tsx), [`discovery.css`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/browse/discovery.css)):**
   - Renamed `← Back to Discovery` → `← Back to Browse` and compacted `Copy shareable link`, `Print or save PDF`, and `Download CSV` into the secondary topbar (`.dsc-briefing__topbar`) with status/share feedback kept reliably live in the DOM.
   - Added `[data-testid="dsc-saved-strip"]` showing numbered saved college links, active `Reference` pill, accessible `26×26px` `×` removal buttons, and inline expandable `+ Add a college (N of 25 saved)` before jump links and `"A few things worth noticing."`.
   - Moved `#shortlist-ai` (`Optional · AI Prompt Studio` — `Use this shortlist with your own AI assistant` + `Build custom AI prompt →`) below the entire Common Data Set comparison section, retaining all four output styles, `Download .txt`, local notes (`Personal notes for your AI`), and print support.
3. **One-School Readiness Without `"side by side"` ([`ShortlistBriefing.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistBriefing.tsx), [`ComparisonDossier.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/ComparisonDossier.tsx)):**
   - At `n === 1` (personal or shared), the page `<h1>` prominently displays the saved college name (`Bowdoin College`), jump nav reads `Common Data Set report`, `#dsc-single-readiness` invites adding another college inline, and `ComparisonDossier` renders `Common Data Set overview` / `Selected college, at a glance` when `selectedSchools.length <= 1` so zero instances of `"side by side"` appear when only one school is saved (`single_desktop_hasSideBySide: false`, `single_mobile_hasSideBySide: false`).

---

## 2. Finding-First Editorial Observations & Caution Separation

Refactored [`shortlist-observations.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/shortlist-observations.ts) and [`ShortlistBriefing.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistBriefing.tsx):
- **Headline & Structure:** Replaced `"Shortlist overview · Deterministic summary across N loaded colleges"` / `"What you’re learning across this list"` with `Shortlist notes` / `A few things worth noticing.` Leading each observation card with an eyebrow, bold finding-first headline, exact figures, source/population qualification, and contextual next step (`/match?scope=shortlist`, `#dsc-brief-fed`, `/early-index`).
- **Separated Amber Cautions (`cautions[]`):** Only material comparability warnings render in Library glasses + amber caution boxes above the neutral cards: selectivity concentration (`>= 2` all under `15%` or `>= 4` with `>= 75%` under `15%`), differing CDS cycles across saved colleges, partial federal-only coverage (e.g., `Goshen College`), and federal vs. CDS housing definition divergence.
- **Quiet Routine Coverage & Public In-State Qualification:** Routine single-year coverage (`routineCoverageNote`) renders quietly alongside federal/CC BY 4.0 attributions in `#dsc-brief-fed`. In mixed public/private cost comparisons, public college net prices explicitly read **`in-state`** inline (e.g., `$11,655 in-state at University of North Carolina at Chapel Hill`), paired with explicit qualification that figures are published averages and not personalized financial aid offers.

---

## 3. Compare Clarification & Mobile Experience

Updated [`ComparisonDossier.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/ComparisonDossier.tsx), [`SchoolBrowser.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolBrowser.tsx), [`format.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/format.ts), and [`tokens.css`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/tokens.css):
- **Explicit Reference College Switching:** Headings use `Compare your N colleges` (`Common Data Set report` when `n === 1`), paired with `[data-testid="dsc-reference-select"]` (`Reference college` dropdown in `ShortlistBriefing`), clickable non-reference chip buttons in `ComparisonDossier` (with `minWidth/Height >= 26px` WCAG 2.5.8 touch targets), active `Reference` badges in `BriefingTable` / chips, and live synchronization back to shortlist order.
- **Plain Vocabulary:** Replaced `"Filter, sort, and choose columns"` for workbench controls, `plainSourceLabel` (`"Original PDF"`, `"Original Excel"`, `"Original file"` instead of `"Flat PDF source"` / `"Scanned PDF source"` — retaining `formatBadgeLabel` on historical school archive surfaces), and `"School page →"` instead of `"School hub →"`.
- **Mobile Compare (`375×812`):** Added mobile `.browser-mobile-viewbar` (`Cards | Table` toggle below `560px`) and refined `.cd-browser-drawer` full-bleed mobile viewport bounds (`12px` inset), verified across `2`, `5`, and `10` saved colleges including mobile reference switching and `Details` drawer inspection.

---

## 4. Match Audit (Inputs, Thresholds, Edge Cases & Code Inventory) + `/ink-lab/match-alt`

### A. Audited Classification Inputs & Thresholds ([`positioning.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/positioning.ts), [`list-builder.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/list-builder.ts), [`positioning-bands.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/shortlist/positioning-bands.ts))

1. **`academicFit` (`Strong academic fit` / `Above typical range` / `In range` / `Below range` / `Unknown`):**
   - Inputs: Entered `sat` (`400–1600`) and `act` (`1–36`), tested independently per exam against monotonic published CDS Section C9 anchors (`hasMonotonicAnchors`: `p25 <= p50 && p50 <= p75 && p25 < p75`) with `ABOVE_RANGE_DELTA = { sat: 100, act: 2 }`:
     - `score >= p75 + delta` → `above_range` (`"Above typical range"`)
     - `score >= p75` → `strong_academic_fit` (`"Strong academic fit"`)
     - `score >= p25` → `in_range` (`"In range"`)
     - `score < p25` → `below_range` (`"Below range"`)
     - Missing / non-monotonic anchors → `unknown` (`"Unknown"`)
   - **Verified Bucket Inversion Bug/Artifact:** Both [`positioning.ts#L384-L390`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/positioning.ts#L384-L390) (`classifyAcademicFit` multi-test priority) and [`list-builder.ts#L67-L73`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/list-builder.ts#L67-L73) (`ACADEMIC_FIT_ORDER` group sequence) assign `strong_academic_fit: 0` ahead of `above_range: 1`. Consequently, a student scoring **100+ SAT points above a college's 75th percentile** (e.g., `1600` at a school with `p75 = 1450`) is placed in the *second* UI section (`Above typical range`), behind schools where they sit right at `p75` (`Strong academic fit`).
2. **`admissionsOutlook` (`High reach` / `Reach` / `Possible` / `Likely` / `Unknown`):**
   - Function: [`classifyAdmissionsOutlook`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/positioning.ts#L404-L410) uses **strictly** institutional `acceptanceRate` (`OUTLOOK_ADMIT_RATE = { highReachBelow: 0.10, reachBelow: 0.25, possibleBelow: 0.50 }`):
     - `< 10%` → `"High reach"` (`high_reach`)
     - `10% to < 25%` → `"Reach"` (`reach`)
     - `25% to < 50%` → `"Possible"` (`possible`)
     - `>= 50%` → `"Likely"` (`likely`)
     - `null` → `"Unknown"` (`unknown`)
   - **Verified Contradiction (`Below range · Likely`):** Because `admissionsOutlook` ignores student scores entirely, an applicant with `SAT 800` at a school admitting `>= 50%` with SAT `25th = 1180` is labeled **`Below range · Likely`** (and even sorted ahead of unknown-admit-rate matches inside `Below range`).
3. **`tier` (`Likely` / `Strong fit` / `Possible` / `Unlikely` / `Long shot` / `Unknown`):**
   - [`classifyTier`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/positioning.ts#L170-L186) combines `bestPct = max(satPercentile, actPercentile)` and `acceptanceRate` using the same `OUTLOOK_ADMIT_RATE` cutoffs, suppressing `tier` to `"unknown"` (`sub_15_admit_rate_suppression`) when `acceptanceRate < 0.15` (`SUB_15_ADMIT_RATE = 0.15`) and `25 <= bestPct <= 75`. `/match` does **not** render `tier` in the UI (`SchoolListItem` renders `academicFit · admissionsOutlook`), whereas [`PositioningCardProfile.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/PositioningCardProfile.tsx) on `/schools/[school_id]` and `rankedSchoolsCsv` still output `tier`.
4. **Low Submit Rates & GPA Handling:**
   - **Submit-rate asymmetry:** Client `scorePosition()` in [`positioning.ts#L437`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/positioning.ts#L437) only emits `low_sat_submit_rate` when `(satSubmitRate ?? 1) < 0.5`, **never emits `low_act_submit_rate`** (confirmed in type comment lines 58–59), and treats `null` as `1`. [`SchoolListItem.tsx#L79-L83`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolListItem.tsx#L79-L83) likewise filters caveats using only `low_sat_submit_rate`. By contrast, the public backend endpoint [`positioning-bands.ts#L231-L232`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/shortlist/positioning-bands.ts#L231-L232) emits both `low_sat_submit_rate` and `low_act_submit_rate` whenever non-null `< 0.5`. Both strip bands at `0%` submit share upstream.
   - **Missing / entered GPA:** GPA never affects `academicFit`, `admissionsOutlook`, `tier`, or `scorePosition()` (as documented on [`/methodology/positioning`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/methodology/positioning/page.tsx)); in `/match`, `rankMatchSchools` applies `gpaTiebreaker = clamp((profile.gpa - school.avgHsGpa) * 2, -2, +2)` only as a secondary tiebreaker on `rankScore`, and invalid `<= 0` GPAs are filtered upstream by `readGpa()`.
5. **Inventory of Occurrences Across Codebase & PRDs:**
   - **Web UI:** [`MatchListBuilder.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/MatchListBuilder.tsx), [`SchoolListItem.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolListItem.tsx), [`match-share.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/match-share.ts) (`"Strong fit"`, `"Above range"`, `"In range"`, `"Below range"`, `"Unknown"`), [`PositioningCardProfile.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/PositioningCardProfile.tsx), [`/methodology/positioning`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/methodology/positioning/page.tsx).
   - **Exports, API & MCP:** [`list-builder.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/list-builder.ts) (`rankedSchoolsCsv` columns `academic_fit,admissions_outlook,tier`), [`/api/shortlist/positioning-bands`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/api/shortlist/positioning-bands/route.ts) (`POSITIONING_RULES`), [`packages/mcp-server/bin/collegedata-mcp.js`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/packages/mcp-server/bin/collegedata-mcp.js) (`get_positioning_bands`).
   - **Governing PRDs:** [`016-academic-positioning-card.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/prd/016-academic-positioning-card.md), [`017-match-list-builder.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/prd/017-match-list-builder.md), [`046-shortlist-dossier-and-agent-mcp-expansion.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/prd/046-shortlist-dossier-and-agent-mcp-expansion.md), [`048-major-aware-match-list-builder.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/prd/048-major-aware-match-list-builder.md).

### B. Production Match Refinements & `/ink-lab/match-alt` Alternative

- **Production `/match` Refinements ([`match/page.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/match/page.tsx), [`MatchListBuilder.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/MatchListBuilder.tsx)):**
  - Shortened hero copy and explicitly separated local persistence (`cdfyi.matchProfile.v1`), opt-in URL `?code=` share links, and zero server profile storage (passing [`wave-2-product-copy.test.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/wave-2-product-copy.test.ts)).
  - Added client-side `?scope=shortlist` auto-scoping when arriving from Shortlist (`[data-testid="match-shortlist-scope-banner"]` with `Show all colleges` and `← Back to Shortlist`), preserving existing entered scores untouched and preserving `Export CSV` schema (`P5-Q3: A`).
- **Non-Indexed Visual Alternative ([`/ink-lab/match-alt`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/match-alt/page.tsx), [`MatchAlternativePreview.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/ink-lab/match-alt/MatchAlternativePreview.tsx)):**
  - Groups colleges strictly by published score band (`Above published 75th percentile`, `Within published middle 50% (25th–75th)`, `Below published 25th percentile`, `Score band not published`) — eliminating the `100+`-point bucket inversion.
  - Displays two explicitly separate side-by-side panels per college — **Published score positioning** (with <50% submit-share cautions for *both* SAT and ACT and un-scored GPA context) alongside **Historical institutional admit rate** (with `<15%` caution when selectively under 15%) — with zero `"Likely"` / `"Reach"` / `"High reach"` / `"Strong academic fit"` judgments.

---

## 5. Verification Summary (All Run Strictly Post-Final-Edit)

| Check | Exact Observed Result | Notes & Disclosed Skips |
| --- | --- | --- |
| Python CI guards | **Passed (`exit 0`)** | [`tools/ops/check_runtime_api_host.py`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/tools/ops/check_runtime_api_host.py) (`ok`); `unittest tools.ops.test_check_runtime_api_host tools.browser_backend.submit_share_test` (`20 tests OK`). |
| TypeScript checks | **Passed (`0` errors)** | `npm run typecheck` + `node_modules/.bin/tsc -p ../tools/insights/tsconfig.json`. |
| `npm test` (Vitest) | **`214` files passed, `1` skipped (`215`); `3,424` passed, `2` expected fail, `5` skipped (`3,431`)** | `src/lib/acceptance-history.measure.test.ts` (5 tests) skipped cleanly because `ACCEPTANCE_MEASURE` is unset. |
| `npm run build` (`next build`) | **Passed (`77/77` routes)** | Offline build with CI public env vars (`SUPABASE_SERVICE_ROLE_KEY` & `ACCEPTANCE_MEASURE` unset); includes non-indexed `/ink-lab/match-alt`. |
| Full Playwright (`--workers=4`) | **`531` passed, `219` skipped, `0` failed (`750` total, `2.1m`)** | Against `next start -p 3100`; includes `P5-Q1 B` empty `?view=shortlist` check, `#dsc-reference-select`, `?scope=shortlist` Match handoff preserving saved scores, and WCAG 2.2 AA scans on all new Phase 5B states + `/ink-lab/match-alt`. |
| `capture-p5b.mjs` Axe & overflow | **`19 / 19` scans passed, `0` WCAG 2.2 AA violations, `0px` max overflow** | Includes `label-content-name-mismatch` across desktop (`1440×900`) and mobile (`375×812`) Shortlist, Compare, Match, and `/ink-lab/match-alt`. |
| `build-contact-sheet.mjs` | **`27` after + `35` before PNGs; matched `contact-sheet.png` generated & inspected** | Visually inspected via `read_file` across desktop and `375px` mobile. |

### Exact Playwright Skip Breakdown (`219` skipped out of `750`)
- **`chromium` (`4` skips):** `#217`, `#229` (`data-quality-hydration.spec.ts` mobile viewport checks), `#254` (`discovery-interactions.spec.ts` phone card layout check), and `#370` (`smoke.spec.ts:402` mobile launch surface check).
- **`mobile-chrome` (`215` skips):** Desktop-only suites explicitly guarded with `test.skip(({ isMobile }) => isMobile)` across `acceptance-rate-layout`, `acceptance-rate-consistency`, `early-decision-layout`, `accessibility` (desktop scans; mobile accessibility covered by `mobile-browse-a11y`, `mobile-school-a11y`, and `shared-shortlist`), `shared-shortlist`, `gpa-layout`, `discovery-interactions`, `data-quality-hydration`, and `share-fallback`.

---

## 6. Open Manual Accessibility Gates (Carried Forward for Release QA)

Automated Axe scans (`0` violations) and geometry assertions do **not** establish complete release accessibility. The following manual gates remain **open / unverified**:
1. Screen-reader walkthrough (VoiceOver / NVDA) across empty/1-school/multi-school Shortlist, `#dsc-reference-select`, `BriefingTable`, `SchoolBrowser` mobile `Cards | Table` toggle + `Details` drawer, Match `?scope=shortlist` banner, and live announcements.
2. True OS / browser `200%` and `400%` zoom reflow checks across Shortlist, Compare, and Match.
3. Full keyboard-only traversal (`Tab` / `Shift+Tab` / `Enter` / `Escape`) across chip reference switching, `Details` drawer, and disclosures.
4. High-contrast (`forced-colors: active`) inspection across glasses/amber cautions, reference tags, and Match signal columns.

---

## 7. Consequential Owner Decision Pending Review (`M5B-Q1`)

- **`M5B-Q1` — Match Classification Labels (`academicFit` & `admissionsOutlook`) vs. Separated Published Signals (`/ink-lab/match-alt`):**
  - *Context:* Audit Sections 4A–4B confirm that current `/match` produces counterintuitive ordering (`Above typical range` sorted after `Strong academic fit` when `score >= p75 + delta`), contradicts score bands on high-admit-rate campuses (`Below range · Likely` for `SAT 800`), omits client `low_act_submit_rate` caveats, and carries judgmental outlook labels across UI, CSV, `/api/shortlist/positioning-bands`, MCP `get_positioning_bands`, and PRDs `016`/`017`/`046`/`048`.
  - *Options:*
    - **A — Keep current classification rules & outlook labels** across `/match`, `/schools/[id]`, CSV, and API/MCP (preserving all existing contracts unchanged, fixing only non-breaking client `low_act_submit_rate` caveat omission in a future PR if desired).
    - **B (Recommended for Phase 6 / Follow-up) — Adopt separated signals in `/match` UI while preserving/versioning CSV & API contracts:** Replace `/match` card/group judgment labels with `/ink-lab/match-alt`’s explicit published score bands + separate historical admit rate (eliminating the `p75 + delta` bucket inversion, eliminating `"Below range · Likely"`, and displaying both SAT and ACT `<50%` submit-share cautions), while either keeping `academic_fit` / `admissions_outlook` / `tier` columns in `rankedSchoolsCsv` & `/api/shortlist/positioning-bands` as documented legacy counselor/agent contract fields or versioning them explicitly under a separate PRD.
    - **C — Full deprecation across UI, CSV, API, MCP & PRDs:** Retire `admissionsOutlook`, `Strong academic fit`, and `tier` everywhere in a dedicated breaking-change / schema-migration PRD (`016`/`017`/`046` revision).
