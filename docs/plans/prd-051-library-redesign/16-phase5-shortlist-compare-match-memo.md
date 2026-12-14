# Phase 5 Memo — Shortlist Briefing, Compare, Match & Phase 4 Browse Polish Proof

- **Sprint / Branch:** `prd-051-library-redesign` (`library-redesign` isolated worktree: `/home/santhonys/orca/workspaces/quadfile/library-redesign`)
- **Base Phase 4 Polish Commit:** `48e086b` (*fix(prd-051): bounded Phase 4 Browse polish pass*)
- **Scope Boundary:** Phase 4 bounded polish proof + Phase 5 Shortlist Briefing, Compare, Match & `/privacy` updates only. **Phase 6 has not started.** No merge, push, or deployment has been performed. Ranking mathematics, filter eligibility rules, selectivity defaults (`balanced`), positioning math/thresholds, deep-link URL contracts (`?schools=`, `?view=shortlist`, `?code=`), shortlist storage (`quadfile.shortlist.v1`), and privacy/analytics restrictions remain intact.

---

## 1. Four-Question Product Architecture

Phase 5 organizes Discovery, Shortlist, Compare, and Match around four distinct questions families actually ask, without predictions, composite scores, or unapproved insights engines:

| Surface | User Question Answered | Role & Safeguards |
| --- | --- | --- |
| **Browse** (`/browse`) | *What colleges should I know about?* | Requirement filtering (`Must have`), preference ordering (`What matters most`), balanced selectivity default, plain-language qualifications, zero admission probability claims. |
| **Shortlist** (`/browse?view=shortlist`) | *What am I learning about the colleges I’ve saved?* | Deterministic source-backed overview (`buildShortlistObservations`), 1-school readiness + inline `QuickAdd`, jump nav + handoff to Match, federal outcomes table, qualitative visit questions, and local CSV / PDF / AI prompt `.txt` + copy exports. |
| **Compare** (Comparison Dossier & Full CDS Table inside Shortlist) | *What are the important differences between these colleges?* | Side-by-side Common Data Set metrics against the anchor college, non-modal `Details` inspection drawer (`CDS §C1` / `§C9` + Scorecard/IPEDS), 0%-submit score suppression, `"under 1% sub"`, and CWE-1236 CSV protection. |
| **Match** (`/match`) | *How does my academic profile compare with enrolled students?* | Campus-wide positioning against published middle-50% CDS score bands (`MATCH_WHOLE_COLLEGE_NOTE`), non-redundant `Vs. enrolled` / `SAT 25–75` / `ACT 25–75` / `Avg HS GPA` / `Admit rate` tiles, `Only my saved shortlist` filter, `Clear scores`, and non-destructive `?code=` share links. |

---

## 2. Phase 4 Bounded Polish Proof (`48e086b`, Items 1–7)

1. **Mobile evidence above the fold with 0 and 2 saved colleges (`p4-polish-mobile-0saved.png`, `p4-polish-mobile-2saved.png`):**
   - Collapsed ordering disclosure (`How we order results`) and collapsible `Add a college you already have in mind`, leaving first-result evidence (`How it fits your search` → `VERY IMPORTANT` → `Overall 6-year graduation rate`) visible inside the `375×812` opening viewport: `p4Mobile0SavedFirstEvidenceBottom: 775px` (`<= 812px`), and with 2 saved schools Duke’s card header, admit rate, and opening evidence appear above the `58px` collapsed bottom tray (`trayTop: 754px`, `evidenceBottom: 809px` under the fixed tray edge).
2. **List wording reserved for saved schools:** Renamed `"Why it’s on your list"` → `"How it fits your search"`, `"How your list is ordered"` → `"How this result is ordered"`, and `"stay in the list"` → `"appear in results"` across [`ResultCard.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResultCard.tsx) and [`discovery-ui.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-ui.ts).
3. **Consistent `"Average net price"` naming:** Applied consistently across Browse [`ResultCard.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResultCard.tsx), [`ResultsTable.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ResultsTable.tsx), [`ShortlistBriefing.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/discovery/ShortlistBriefing.tsx), [`ComparisonDossier.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/ComparisonDossier.tsx) / [`comparison-insights.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/comparison-insights.ts), and [`SchoolBrowser.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolBrowser.tsx), keeping federal income-bracket, aid-population, residency, and `College Scorecard` qualifications attached.
4. **Olin demographic qualification placement (`p4-polish-olin-mobile.png`):** Moved `twoOrMoreNote` (`31 students report two or more races; federal records count them separately.`) directly inside the Black-students `<dd>` block rather than below Mechanical engineering degrees.
5. **Simplified zero-result copy (`p4-polish-zero-results-desktop.png`):** Updated to `"No colleges match all of your requirements"` and `"80 colleges"` / `"57 colleges"` live single-requirement recovery buttons.
6. **Deep-list Back restoration (`p4-polish-back-scroll-desktop.png`):** Clicking row `#16` (`Alfred University`) and pressing Back restores `beforeScroll: 2025` → `afterScroll: 2025` along with active stage, criteria, view mode, and shortlist state via pure in-tab JS memory ([`discovery-tab-memory.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/discovery-tab-memory.ts)).
7. **Manual accessibility gates carried forward:** Root font scaling (`200%`) and automated Axe scans do not replace full release verification; manual screen-reader, OS-level browser zoom, full keyboard-only traversal, and `forced-colors` gates remain tracked in Section 6.

---

## 3. Phase 5 Audit, PRD Reconciliation & Live Bugs Fixed

### PRDs & Parity Ledger Reconciled
Reconciled PRDs `016` (Match builder & positioning), `017` (Compare dossier), `044` (0%-share testing suppression), `045` (public/private net-price population copy), `046` (Compare compact provenance & source attribution), `048` (`quadfile.shortlist.v1` + cross-route shortlist sync), `049` (Shortlist Briefing & AI Prompt Studio), `050` (federal population attribution), and `051` (Library Design System); plus parity ledger items `L1`–`L4` (AI Studio, CSV, Print, shared `?schools=`), `M1`–`M2` (`Match` positioning & privacy), `N2`, and `PR1` (`/privacy`).

### Bugs Identified & Resolved in Phase 5
1. **Match Bug 1 — Uncontrolled form inputs lost hydrated & shared values ([`MatchListBuilder.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/MatchListBuilder.tsx)):** Replaced `defaultValue` inputs/selects with controlled React state synced across `localStorage` hydration, `?code=` decoding, Save/Replace/Open-saved banner actions, form submission, and reset.
2. **Match Bug 2 — Destructive `?code=` share links overwrote user's saved profile ([`MatchListBuilder.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/MatchListBuilder.tsx)):** Opening `/match?code=...` now keeps `localStorage` (`cdfyi.matchProfile.v1`) untouched unless the visitor clicks **Save to this browser** or **Replace my saved scores** (with an inline **Undo** banner `data-testid="match-undo-banner"` and **Open my saved scores** / **Start fresh** escape hatches). Verified in Playwright: opening `?code=<1420>` over saved `1250` leaves `localStorage.sat === 1250`.
3. **Match Bug 3 — No `Clear scores` control on Match + stale `/privacy` copy ([`MatchListBuilder.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/MatchListBuilder.tsx), [`privacy/page.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/privacy/page.tsx)):** Added **Clear scores** beside **Rank schools** whenever a profile is active; removes `cdfyi.matchProfile.v1`, clears form inputs, strips `?code=`, and updates `/privacy` to document the button accurately (also removing unlisted `marker:text-gray-400`).
4. **Match Bug 4 — Privacy telemetry leak & redundant metric grid ([`SchoolListItem.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolListItem.tsx)):** Removed `academic_fit` and `admissions_outlook` from `trackEvent("match_school_opened", ...)` (retaining only `{ school_id, cds_year }`), removed duplicate `Academic`/`Outlook` tiles from `.match-school-row__metrics`, and replaced them with `Vs. enrolled` (preserving accessible `≈63rd` + `.sr-only`), `SAT 25–75` (+ median/submit note), `ACT 25–75`, `Avg HS GPA` (guarding zero/invalid `0.00` values to `"n/a"`), and `Admit rate`. Also omitted empty `state n/a` text and `"unknown"` control chip noise when directory control is unavailable offline.
5. **Compare CWE-1236 Formula Neutralization & Plain-Language Accessibility ([`SchoolBrowser.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolBrowser.tsx), [`ComparisonDossier.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/ComparisonDossier.tsx)):** Replaced local `csvEscape` in [`SchoolBrowser.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolBrowser.tsx) with shared [`csvEscape`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/spreadsheet.ts) (verified with formula-injection unit tests in [`essential-qualifications.test.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/essential-qualifications.test.tsx)), replaced decorative `§` chrome buttons/eyebrows with plain labels (`Details` / `Close ×`), and fixed two WCAG 2.5.3 `label-content-name-mismatch` violations (`aria-label="Details for ..."` and `aria-label="Close details drawer"`).

---

## 4. Shortlist Research Matrix — Existing vs. Deterministic-Now vs. Separate-PRD

| Capability Area | Already Shipped (Pre-Phase 5) | Delivered Deterministically in Phase 5 | Requires Separate Future PRD (Not Built) |
| --- | --- | --- | --- |
| **Selectivity concentration** | Per-school admit rate + source in `BriefingTable` & Compare; Match fit buckets | [`buildShortlistObservations`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/shortlist-observations.ts): factual counts across `<15%`, `15–50%`, `50%+ / open`, unreported; Library glasses + amber **Keep in mind** caution when all (`>=2`) or `>=75%` (`>=4` reported) are `<15%` | Personal admission probability or automated "safety/target/reach" balance recommendations (explicitly prohibited without predictive model & separate PRD) |
| **Cost differences & aid mix** | Per-school average net price, active income bracket, grants & debt columns | Factual net-price spread (`$min`–`$max` and `$gap`) across active income bracket, public vs. private mix count, and control-aware `College Scorecard` qualification (`"in-state only at public colleges"` when public/mixed) | Personal financial-aid estimation or net-price calculator links (depends on PRD 050 `NPCURL` ingestion) |
| **Data availability & mixed years** | `ComparisonDossier` `mixedYearsNote` on CDS Compare section; `notInData` footnote | Portfolio summary separating CDS-backed colleges (and distinct CDS years), federal-only records (e.g., `Goshen College`), and non-4-year entries, plus housing-denominator divergence count | Multi-year trajectory deltas across an entire shortlist |
| **Early Decision / Early Action** | `/early-index` (`66` tracked colleges) and `/schools/[id]/early-decision\|early-action` | Narrow `{ kind, label }` lookup passed from [`browse/page.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/browse/page.tsx) lists saved ED/EA Index colleges with direct links + explicit `66 colleges` scope qualification | Catalog-wide ED/EA plan flags & deadlines across all ~1,608 Browse colleges beyond the 66-school Early Index |
| **Shortlist readiness & workflow** | `ShortlistTray` (`2–25`), `?schools=` shared banner + Undo, `BriefingTable`, `AiPromptStudio`, CSV, PDF | Jump nav (`List overview`, `Outcomes & cost`, `What numbers miss`, `Side-by-side CDS`, `Compare scores in Match →`), 1-school readiness banner + inline `QuickAdd` (`0`-saved removes back to Browse + focuses `QuickAdd`), collapsible `+ Add another college`, `Download .txt` prompt export | Inline student test-score positioning bands inside Shortlist via `/api/shortlist/positioning-bands` (`P5-Q2`) |

---

## 5. Verification Summary (All Run Strictly Post-Final-Edit)

| Check | Exact Observed Result | Notes & Disclosed Skips |
| --- | --- | --- |
| `npm run typecheck` | **Passed (`0` errors)** | Run in `web/` after final edit (`SchoolListItem.tsx`). |
| `npm test` (Vitest) | **`214` files passed, `1` skipped (`215`); `3,424` passed, `2` expected fail, `5` skipped (`3,431`)** | `src/lib/acceptance-history.measure.test.ts` (5 tests) skipped because `ACCEPTANCE_MEASURE` is intentionally unset. |
| Python CI guards | **4 / 4 Passed (`exit 0`)** | [`tools/ops/check_runtime_api_host.py`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/tools/ops/check_runtime_api_host.py), [`tools/finder/identity_guard.py`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/tools/finder/identity_guard.py) (`2,978 matched, 0 excepted, 26 warnings, 0 errors`), [`tools/finder/school_redirect_guard.py`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/tools/finder/school_redirect_guard.py), [`tools/early_rounds/validate.py`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/tools/early_rounds/validate.py) (`66 schools ok`). |
| `npm run build` (`next build`) | **Passed (`76/76` routes)** | Built offline with CI public anon env vars (`SUPABASE_SERVICE_ROLE_KEY` and `ACCEPTANCE_MEASURE` unset; non-fatal `Failed to fetch institution_directory` during offline build explains `control`/`state` fallback behavior tested cleanly). |
| Full Playwright suite (`--workers=4`) | **`529` passed, `217` skipped, `0` failed (`746` total, `2.0m`)** | Against `next start -p 3100`. Includes `/match` WCAG 2.2 AA & `?code=`/Shortlist-filter/Clear flow in [`accessibility.spec.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/tests/accessibility.spec.ts) and 1440px `BriefingTable` (`scrollWidth <= clientWidth`, `<= 72px` rows on `unc,umich,duke,emory`). |
| `capture-p5.mjs` Axe & overflow | **`21 / 21` scans passed, `0` WCAG 2.2 AA violations, `0px` max overflow** | Includes experimental `label-content-name-mismatch` (WCAG 2.5.3). |
| `build-contact-sheet.mjs` | **`28 / 28` screenshots loaded (`broken: []`)** | Visually inspected `contact-sheet.png` and full-resolution PNGs across desktop, tablet (`768×1024`), and mobile (`375×812`). |

### Exact Playwright Skip Breakdown (`217` skipped)
- **`chromium` (`4` skips):** `data-quality-hydration.spec.ts` (`2` mobile-only checks), `discovery-interactions.spec.ts` (`1` phone card layout check), `smoke.spec.ts` (`1` mobile-only check).
- **`mobile-chrome` (`213` skips):** desktop-only viewport checks guarded intentionally in `acceptance-rate-layout.spec.ts` (`102`), `acceptance-rate-consistency.spec.ts` (`57`), `early-decision-layout.spec.ts` (`16`), `accessibility.spec.ts` (`13` desktop scans; mobile accessibility is covered separately by `mobile-browse-a11y.spec.ts`, `mobile-school-a11y.spec.ts`, and `shared-shortlist.spec.ts`), `shared-shortlist.spec.ts` (`12`), `gpa-layout.spec.ts` (`6`), `discovery-interactions.spec.ts` (`3`), `data-quality-hydration.spec.ts` (`2`), and `share-fallback.spec.ts` (`2`).

---

## 6. Open Manual Accessibility Gates (Carried Forward for Release QA)

Automated Axe scans (`0` violations across `21` Phase 5 states + full Playwright `accessibility.spec.ts` / `mobile-browse-a11y.spec.ts` / `shared-shortlist.spec.ts`) and script geometry checks do **not** verify everything required before release. The following manual gates remain **open / unverified**:
1. Screen-reader walkthrough (VoiceOver and NVDA) across Shortlist overview, `BriefingTable` column/cell reading order, non-modal `SchoolBrowser` Details drawer focus & Escape handling, and Match live-status announcements.
2. True OS / browser `200%` and `400%` page zoom reflow testing on Shortlist, Compare, and Match.
3. Full end-to-end keyboard-only traversal (`Tab` / `Shift+Tab` / `Escape` / disclosure expand & collapse) across all interactive controls in Shortlist, Compare, and Match.
4. Windows / OS high-contrast (`forced-colors: active`) visual inspection of Library fit pills, glasses/amber cautions, and sticky table cells.

---

## 7. Consequential Design Decisions for Phase 6 Review (Max 3)

1. **`P5-Q1` — Cold `/browse?view=shortlist` behavior when 0 schools are saved:**
   - *Current shipped contract ([`shared-shortlist.spec.ts:248`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/tests/shared-shortlist.spec.ts#L248)):* Cold `/browse?view=shortlist` with `0` saved schools redirects to `/browse` Welcome, and removing the last saved school inside Shortlist transitions cleanly to Browse Research with `QuickAdd` focused (`ShortlistBriefing`'s `dsc-empty-shortlist` fallback renders only in direct empty props).
   - *Options:* **A (Recommended):** Keep current auto-return to Browse / `QuickAdd` so families with 0 saved colleges aren’t stranded on a blank list. **B:** Keep visitors on `/browse?view=shortlist` showing the empty-state onboarding card even at `0` saved schools.
2. **`P5-Q2` — Live score positioning inside Shortlist vs. explicit handoff to Match:**
   - *Context:* `/api/shortlist/positioning-bands` exists in the backend, while Match holds local student scores (`cdfyi.matchProfile.v1`) and Shortlist intentionally keeps student scores out (`quadfile.shortlist.v1` stores school slugs only). Phase 5 added a direct `Compare scores in Match →` handoff in Shortlist's jump bar, and Match now includes **Only my saved shortlist (N)** filtering.
   - *Options:* **A (Recommended for PRD 051):** Keep Shortlist strictly score-free to preserve the mental separation between list curation/Compare and test-score positioning in Match, and revisit `/api/shortlist/positioning-bands` integration only under a dedicated post-sprint PRD. **B:** Queue a separate PRD to pull optional test-band comparison pills directly into Shortlist.
3. **`P5-Q3` — Match `Export CSV` schema vs. new SAT/ACT 25–75 display columns:**
   - *Context:* Phase 5 upgraded [`SchoolListItem.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/SchoolListItem.tsx) to display `SAT 25–75`, `ACT 25–75`, `Avg HS GPA`, and `Admit rate` on screen, while keeping `rankedSchoolsCsv` in [`list-builder.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/list-builder.ts#L344-L378) unchanged because its comment explicitly locks the CSV columns as a public counselor contract.
   - *Options:* **A (Recommended):** Preserve the existing CSV column contract untouched. **B:** Append `sat_25_75` / `act_25_75` / `avg_hs_gpa` columns cleanly in a future minor CSV schema revision.
