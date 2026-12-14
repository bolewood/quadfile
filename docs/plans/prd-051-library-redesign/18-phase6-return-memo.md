# Quadfile Library Redesign — Phase 6 & `M5B-Q1 B` Return Memo

**Sprint Branch / Worktree:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)  
**Scope:** Bounded Phase 5B Shortlist & Compare polish, owner-approved `M5B-Q1 B` Match graduation + school-profile reconciliation + MCP/API/backlog updates, and Phase 6 (`Scholarships`, `Early Index`, `Methodology`, `Recipes`).  
**Packet:** [`scratch/Quadfile-Library-Phase6-Visual-Packet.zip`](../../../scratch/Quadfile-Library-Phase6-Visual-Packet.zip)  
**Status:** Built, verified post-final-edit, visually inspected, and committed locally on `library-redesign`. Stopped before Phase 7 for design review (no production merge, push, or deployment).

---

## 1. Bounded Phase 5B Shortlist & Compare Polish

1. **Deduplicated selective cautions (`web/src/lib/shortlist-observations.ts`):**
   - When `highConcentration` holds, Shortlist emits **one** amber caution (`All N colleges admit under 15%` or `K of N colleges admit under 15%`) containing exact reported admit-rate bounds (e.g., `4.2% at Harvard University to 6.8% at Bowdoin College`), non-prediction wording, and a single `Compare your scores in Match →` action link.
   - The duplicate neutral `"selectivity"` card is omitted from `observations` whenever `highConcentration` is true, eliminating the three-times repetition seen in the five-school selective example.
2. **Cost observations lead with exact dollar gap:**
   - Replaced `"same sticker framework"` prose and rewrote `costSummary` to lead with exact dollar differences (`$15,214 gap in average net price`, or `$5,200 gap in average net price at $75–110k`), retaining inline `in-state` qualifiers on public institutions and `not personalized financial aid offers` safeguards.
3. **Storage vs comparison count reconciliation & mobile chrome polish (`ShortlistBriefing.tsx`, `discovery.css`):**
   - Reconciled `2–10` recommended comparison size with the `25`-college browser-local storage cap (`Save up to 25 colleges in this browser; compare 2 to 10 side by side...`, `Saved colleges · N of 25`).
   - Simplified the `0`-school empty state and removed the competing `Compare scores in Match` CTA there.
   - Added a compact mobile (`<= 560px`) **`Share & export`** disclosure button (`Escape` closes and restores focus to trigger) consolidating `Copy shareable link`, `Print or save PDF`, and `Download CSV` while keeping desktop buttons unchanged.
   - Added mobile (`<= 560px`) saved-college collapse after 3 chips with an accessible `Show all N colleges` / `Show fewer colleges` toggle (`aria-expanded` & `aria-controls`).
4. **Compare polish & 10-college mobile QA (`ShortlistBriefing.tsx`, `SchoolBrowser.tsx`):**
   - Replaced remaining technical wording (`"CDS comparison view"` → `"View as"`, drawer title `"Open non-modal inspection drawer"` → `"Show full figures for this college"`, `"CDS §C1"` / `"CDS §C9"` → `"CDS C1"` / `"CDS C9"`), applied `shortComparisonName` cleanly in `#dsc-reference-select`, saved chips, mobile Compare cards, and `shortlist-observations` while retaining unambiguous campus names and official source labels.
   - Added dedicated Playwright E2E coverage in `web/tests/mobile-browse-a11y.spec.ts` exercising **10 colleges on 375×812 mobile** across `Share & export`, 3-item collapse, bar charts, `Cards` view, horizontal `Table` view (`scrollWidth > clientWidth` with `0px` page overflow), `#dsc-reference-select` switching, and `Details` drawer open/close with `0` Axe WCAG 2.2 AA violations.

---

## 2. Match Graduation (`M5B-Q1 B`), School-Profile Reconciliation & Machine Contracts

1. **Additive separated-signal score-band engine (`web/src/lib/positioning.ts`):**
   - Implemented `ScoreBand` (`above_middle_50` | `within_middle_50` | `below_middle_50` | `no_comparable_range`), `classifyScoreBandForScore`, `evaluateScoreBands`, `scoreBandLabel`, and `scoreBandSubtitle`.
   - Enforced **inclusive 25th–75th boundaries** (`p25 <= score <= p75` → `Within the middle 50%`; `score > p75` → `Above the middle 50%`; `score < p25` → `Below the middle 50%`).
   - Handled tied anchors (`34/36/36`, `36/36/36`, `34/34/36`), very high scores (`1600`/`36`), partial missing `p50` (showing `Middle 50%` without fabricated interpolation), non-monotonic rows (`no_comparable_range`), zero-submit-share suppression (`satSubmitRate === 0` or `actSubmitRate === 0`), SAT+ACT agreement/disagreement (`determiningExam`), and independent `<50%` submit-share warnings for **both** SAT and ACT.
   - Removed redundant position phrasing (e.g., single concise `Below 25th` / `Above 75th` / `75th (tied 50th)` / `≈44th` with `sr-only` prose).
2. **Eliminated legacy fit inversion & cross-scale GPA sorting (`web/src/lib/list-builder.ts`):**
   - Added `rankMatchSchoolsByBand` and `groupByScoreBand`. Eliminated `strong_academic_fit` vs `above_range` inversion completely, and removed legacy `gpaTiebreaker` from UI grouping/sorting so incompatible GPAs (e.g., weighted `4.85` vs unweighted `2.9`) never distort result order.
   - Graduated production `/match` (`MatchListBuilder.tsx`, `SchoolListItem.tsx`, `match/page.tsx`, `match-share.ts`, `tokens.css`) with directly navigable `#match-band-*` jump groups, one concise percentile explanation, dual-exam placement note when both SAT & ACT are entered, honest GPA non-scoring/scale caveat, separated two-column signals (`Published score range · CDS C9` vs `Historical whole-college admit rate · CDS C1`), `?scope=shortlist` handoff, `?code=` non-destructive sharing, and removed deprecated `/ink-lab/match-alt`.
3. **Reconciled school profile positioning card (`web/src/components/PositioningCardProfile.tsx`):**
   - Replaced `§ TIER · STRONG FIT / LIKELY / LONG SHOT` and `TIER SUPPRESSED` with separated `Published score range · CDS C9` and `Historical overall admit rate · CDS C1`, visible `<15%`, `<50%` SAT/ACT submit-share, and stale-CDS cautions, plus scale-labeled GPA reference (`Your entered GPA 3.85 (weighted — scales vary)`). Updated `web/tests/e2e/positioning-card.spec.ts` accordingly.
4. **Preserved machine contracts, updated agent guidance & recorded `PRD-052`:**
   - Kept `rankedSchoolsCsv` columns, `POSITIONING_RULES`, `c9_scores`, `not_a_probability`, `/api/shortlist/positioning-bands` (staying within its `11.5 KiB` 15-school benchmark at `11,760 B`), and `get_positioning_bands` schemas intact.
   - Updated `POSITIONING_RECIPE`, `MCP_INSTRUCTIONS`, and `POSITIONING_BANDS_DESCRIPTION` identically in `web/src/lib/mcp/manifest.ts` and `packages/mcp-server/bin/collegedata-mcp.js` so agents never present `admissions_outlook` or `tier` as individualized admission probabilities or Likely/Possible/Reach judgments.
   - Added `/methodology/positioning#legacy-fields` and `/api` documentation detailing legacy compatibility calculations and limitations, and logged **`PRD-052 (Proposed)`** in [`04-tracking-issue.md`](04-tracking-issue.md) for future versioned retirement across CSV, API, MCP, OpenAPI, and PRDs.

---

## 3. Phase 6 — `Scholarships`, `Early Index`, `Methodology` & `Recipes`

1. **`/scholarships` (`S1`):** Removed decorative `§` kickers on `/scholarships/page.tsx` while keeping test-pinned `§ Other info` on `ScholarshipProgramsCard.tsx` and preserving all forbidden-word (`verified`/`best`/etc.) and CC BY-SA attribution checks. Restyled `.sch-types`, `.sch-filters` (`44px` tap targets, single-column below `520px`), sage `--paper-note` table headers, and mobile bordered card plates with `0px` horizontal overflow.
2. **`/early-index` (`E1`–`E2`):** Applied `E2` non-causal title/meta/lede copy (`Quadfile Early Index: ED vs. Non-ED Admit Rates`; comparing ED vs. non-ED admit rates without suggesting applying early causes individual odds changes), preserved `<= 1` em-dash (`0` added), `<= 65`-char title, `<= 155`-char description, all `66`-school data & `3` CSV routes, cleaned `CDS C1 · C21` label, and applied Library reading-plate tokens (`--paper-note` headers/citation bar, `--caution-bg` amber caution border on `#caveats`, forest filter chips).
3. **`/methodology` + 5 guides (`S2`, `R1`):** Removed decorative `§` prefixes, added unified `.meth-breadcrumb` navigation on all 5 guides, added `.meth-guide-card` hover states on `/methodology`, preserved every `wave-4-copy.test.ts` contract, and added `tabIndex={0} role="region"` to every `<pre>` `CodeBlock` after Axe flagged `scrollable-region-focusable` on mobile/desktop `/methodology/positioning`.
4. **`/recipes` + 5 analyses (`R1`):** Applied `"Research examples"` kicker on `/recipes` index while preserving all `/recipes` URLs, `wave-3-recipes-copy.test.ts` copy contracts, and `.xlsx` starter downloads; removed remaining `§` prefixes cleanly; fixed wrapping header grids (`.recipes-card__head`, `.cd-recipe-header`) so `375×812` mobile has `0px` overflow across `/recipes`, `/recipes/endowment-draw-rate`, `/recipes/waitlist-odds`, and `/recipes/test-optional-tracker`.

---

## 4. Verification Summary (All Run Post-Final-Edit on Clean Build)

| Check | Result | Notes |
|---|---|---|
| `cd web && npm run typecheck` | **Pass (`0` errors)** | Clean after `npx next typegen` |
| `cd web && npx tsc -p ../tools/insights/tsconfig.json --noEmit` | **Pass (`0` errors)** | — |
| `cd web && npm test` (Vitest) | **Pass (`215` files / `3,432` tests passed)** | `1` skipped file (`5` tests, baseline `acceptance-history.measure.test.ts`); `2` expected `.fails` baseline tests; `0` failures. Includes new `score-bands.test.ts` + updated `list-builder.test.ts`, `match-share.test.ts`, `SchoolListItem.test.tsx`, `shortlist-observations.test.ts`, `discovery-components.test.tsx`, `manifest-parity.test.ts`, `benchmark-15-schools.test.ts`, `wave-3`, `wave-4`, `early-index`, `scholarships-render`, `jsx-whitespace`. |
| `node --test` (MCP / CLI / snapshots) | **Pass (`66/66`, `15` suites)** | Hosted + bundled stdio fallback parity confirmed |
| Python runtime API host & ops tests | **Pass (`11/11` OK)** | `check_runtime_api_host.py` clean after staging removed `/ink-lab/match-alt` |
| `cd web && npm run build` | **Pass (`78` built routes)** | Clean static/ISR build; `/ink-lab/match-alt` removed |
| Full Playwright suite (`--workers=4`) | **Pass (`547` passed, `219` skipped, `0` failed)** | `766` total; `219` skipped = desktop/mobile viewport project filters and baseline feature-flag gates (never counted as verified). Includes new 10-college mobile Compare flow and desktop/mobile WCAG 2.2 AA + `0px` overflow scans across all 7 Phase 6 routes. |
| Visual packet & `p6-metrics.json` | **`28/28` after captures `0px` overflow** | Matched `before/` vs `after/` PNGs & `contact-sheet.png` self-inspected via `read_file` |

### Open Manual Accessibility Gates (Carried Forward for Final Sign-off)
Automated Axe WCAG 2.2 AA scans, keyboard Escape focus tests, and `0px` horizontal overflow checks pass, but do **not** establish complete accessibility on their own:
- Screen-reader announcement pass (VoiceOver / NVDA / JAWS) across mobile `Share & export`, saved-college collapse toggle, graduated `/match` bands, school-profile positioning card, and Phase 6 tables
- Native browser/OS `200%` and `400%` text-zoom reflow verification across 10-college Compare, `/match`, and Phase 6 pages
- Full keyboard-only end-to-end traversal across all interactive widgets (`#dsc-reference-select`, Compare `Cards | Table`, `Details` drawer, Match jump bar/filters, Scholarship filters, Early Index table sort & row disclosures)
- Windows High Contrast / `forced-colors` visual check on amber cautions, active filter pills, focus outlines, and SVG chart bars
