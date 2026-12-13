# PRD 051 — Phase 4 Return Memo: Phase 3 Refinements & Browse (`/browse`) Redesign

**Branch:** `library-redesign` (isolated sprint worktree `/home/santhonys/orca/workspaces/quadfile/library-redesign`)  
**Phase 3 Refinements Commit:** `8542fef`  
**Phase 4 Baseline Reference (`origin/main`):** `d42118f`  
**Date:** `2026-12-13`  
**Scope Status:** Stopped after Phase 4 visual verification and QA. No push, merge to `main`, or deployment has been performed.

---

## 1. Executive Summary

Phase 4 completes the owner-directed **Phase 3 refinements + Decisions 1–2** (`8542fef`) and delivers the Library redesign of **`/browse` (`DiscoveryStudio`)**, preserving all client-side ranking math, filtering logic, URL privacy contracts (`?schools=` slugs only), shortlist synchronization, CSV exports, and AI prompt tooling while clarifying filter-vs-order mental models and fixing mobile browsing bottlenecks.

### Key Highlights
1. **Owner Decisions 1–2 & Phase 3 Refinements Closed (`8542fef`):**
   - **Footer Former Domain (`Decision 1`):** Retired `"Formerly collegedata.fyi."` from [`Footer.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/Footer.tsx), retained `"Quadfile is a project of Bolewood Group, LLC."`, documented the amendment alongside historical Decision 7 in [`0010-canonical-domain-quadfile-org.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/decisions/0010-canonical-domain-quadfile-org.md), and updated [`brand.test.tsx`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/components/brand.test.tsx).
   - **Early Decision Spotlight (`Decision 2`):** Clarified `"Share of admission offers made through ED"`, deduplicated repeated caution prose when `Keep in mind` already explains ED/overall pool differences (`hasEdCaution`), and reinforced the `edApps > apps || edAdm > adm` guard with regression test coverage in [`school-profile-meta.test.ts`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/lib/school-profile-meta.test.ts).
   - **Bounded Phase 3 Refinements 1–5:** Added conditional accessible `On this page:` jump links (`MetricBand.tsx` + `tokens.css` `28px+` WCAG 2.5.8 target sizing); tightened archive lead prose when an approved insight exists (`hasApprovedInsight`); updated public net price headings to `"Average in-state net price"` with visible `"Out-of-state published cost is $18,802 higher (2024–25 IPEDS, before aid)"` note; added verified IPEDS/Scorecard top-line metrics on directory-only pages (`buildDirectoryFederalBandCells` on Goshen College, `84.1%` IPEDS acceptance rate, zero CDS mislabeling); and removed `decoding="async"` on `SchoolQuadFigure` with live scroll verification (`960×640` Hubbard Hall loaded cleanly on mobile Bowdoin).
   - **Parked Data Owner Findings:** Recorded the 3 inherited maintenance findings (Bowdoin Scorecard `2022–23` summary alignment, Bowdoin Dec 11 vs Dec 12 expected-date-passed ED state, and admissions `"enrolled seats"` copy) under `Separate Parked Follow-Up Backlog` in [`04-tracking-issue.md`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/docs/plans/prd-051-library-redesign/04-tracking-issue.md) without mixing data remediation into this UI sprint.

2. **Phase 4 Browse (`/browse`) Design & Mobile Breakthrough:**
   - **Canonical Library Palette:** Replaced legacy `#faf6ec` and harsh `--ink` surface fills in [`discovery.css`](file:///home/santhonys/orca/workspaces/quadfile/library-redesign/web/src/app/browse/discovery.css) with Library tokens (`--paper-card`, `--paper-note`, `--forest`, `--forest-2`, `--ochre`, `--ochre-ink`, `--caution-bg`), giving amber honesty framing to caveats/empty states and the sage analytical ledger treatment to `Why it surfaced`.
   - **Filters vs. Priorities Clarity:** `RecipeBar`, `FilterPanel`, `PriorityPanel`, and `GuidedWizard` now make the distinction unmistakable — `[FILTER]` pills ("narrows which colleges qualify") vs. solid-forest `[ORDER]` pills ("sets how matching colleges are ordered"), panel badges (`Narrows eligibility` vs. `Sets result order`), and per-step Guided Setup role notes.
   - **Mobile Cards & Sticky Table Geometry (`375×812`):** Re-composed mobile `ResultCard` headers into a crisp 2-row layout removing dead left gutter space, and unstuck the mobile `#` rank column while narrowing sticky `School` to `110px` (down from `52px + 135px` on `origin/main`), increasing unobstructed horizontal scroll room at `scrollLeft = 0` from **`155px` to `204px`** (`231px` once `#` scrolls out of view) with `0px` page overflow.

---

## 2. Functional Parity vs. Net-New Enhancements

| Area | Parity or Net-New? | Evidence & Behavior |
|---|---|---|
| Client-side ranker, filters, `schools-core` + lazy extended catalog | **100% Parity** | Unchanged `discovery-ranker.ts`, `discovery-ui.ts` weights/presets (`outcomes: "nice"` default wake), and `DiscoveryStudio.tsx` zero-server-tracking behavior. |
| Privacy & URL contract (`?schools=` slugs only, tab-only weights) | **100% Parity** | `briefingPath()`, `discovery-components.test.tsx` telemetry assertions, and `discovery-privacy` statement untouched. |
| All 9 table columns, sorts, Pro Drawer, Guided Wizard, `AlsoAskPanel`, `QuickAdd` | **100% Parity** | Every existing selector, `aria-sort`, modal scroll lock, and focus restoration test in `discovery-interactions.spec.ts` passes unchanged. |
| `Filter` vs `Order` pill kind badges & legend in `RecipeBar` + panel role tags | **Net-New UI Clarification** | Reads existing `RecipeItem.kind` from `discovery-ui.ts` (previously discarded before render); adds scannable `Filter` / `Order` / `AI` chips and one-line legend. |
| Guided Setup per-step role subtitles (`WIZARD_STEP_ROLE_HINTS`) | **Net-New UI Clarification** | One concise line below Step 1–3 headings explaining which controls filter vs. reorder. |
| Merit scholarship cross-link inside `FilterPanel` (`Browse scholarships →`) | **Net-New Bridge Link** | Surfaces `/scholarships` beside `"Merit aid for students without need"` inside `From the school’s own report`. |
| Accessible `Clear school search` button inside `QuickAdd` | **Net-New A11y Control** | Replaces hidden Chromium search-cancel icon with an explicit button returning focus to `#quickadd` input. |
| Mobile `ResultsTable` sticky column compression & `ResultCard` 2-row header | **Responsive Redesign** | `<= 640px` CSS + `.dsc-card__aside` wrapper; desktop 4-column card grid and desktop/briefing table layouts remain intact. |

---

## 3. All 8 User Journeys Demonstrated (Full-Resolution PNGs in Packet)

| Journey | Scenario | Desktop Capture | Mobile / Companion Capture |
|---|---|---|---|
| **1. Starting without preferences** | Default A–Z discovery + Step 1 Guided Setup role cues | `journeys/journey-01-open-start-desktop.png` | `journeys/journey-01-open-start-mobile.png` |
| **2. Major, geography & size** | `Computer science` + `New England` + `Mid (3,000–15,000)` filter pills | `journeys/journey-02-major-geo-size-desktop.png` | — |
| **3. Family income & affordability** | `$75–110k` net price + `Lower net price: High` + `Grants: High` + sage ledger | `journeys/journey-03-income-affordability-desktop.png` | `journeys/journey-03-income-affordability-mobile.png` |
| **4. Academically appealing across selectivity** | `25–75%` admit rate + `Overall graduation: High` + `Smaller classes: High` | `journeys/journey-04-selectivity-academics-desktop.png` | — |
| **5. Merit scholarship exploration** | `Merit aid for students without need` filter + `/scholarships` bridge link | `journeys/journey-05-merit-scholarships-desktop.png` | `journeys/journey-05-merit-results-desktop.png` |
| **6. Saving, revisiting & comparing** | Shortlist Tray + shared Briefing (`/browse?schools=unc,umich,duke,emory`) | `journeys/journey-06-shortlist-briefing-desktop.png` | `journeys/journey-06-shortlist-briefing-mobile.png` |
| **7. Zero results & sparse/missing data** | Conflicting `HBCU` + `Rocky Mountains` amber reset card; reversed/extended missing fields | `journeys/journey-07-zero-results-desktop.png` | `journeys/journey-07-missing-caveat-desktop.png` |
| **8. Advanced Pro/Table vs simple entry** | Sorted 9-col Table + Starter Goal vs initial mobile Starter Presets + Guided bar | `journeys/journey-08-advanced-pro-table-desktop.png` | `journeys/journey-08-simple-entry-mobile.png` |

---

## 4. Consequential Design Questions for Review (3 Max)

1. **B4-Q1 — Segmented Toggle Accent (`Cards | Table` & Briefing Segmented Controls):**  
   In `DiscoveryStudio`, primary action CTAs (`Start guided setup`, `Done`, `Add to shortlist`) and active recipe `Order` pills use canonical `--forest` (`#254f39`), while `.cd-segmented__btn` (`Cards | Table`) retains shared `--ink` (`#1e2822`, `13.9:1` contrast) from `tokens.css`. **Question:** Should `.cd-segmented` remain high-contrast ink globally as a neutral view switcher, or shift its active state to `--forest` in Phase 5? *(Recommended: keep `--ink` for view switchers so `--forest` stays reserved for primary actions and active priority state.)*

2. **B4-Q2 — Compact Rank Column (`#`) Visibility on `375px` Table View:**  
   Unsticking `#` (`position: static; inline-size: 28px`) and pinning `School` at `110px` yields `204px` of scroll space on initial render (`231px` once scrolled) while keeping rank visible before horizontal swipe. **Question:** Is unsticking `#` on `<= 640px` preferred over hiding `#` completely in the table header on phones (since Card view already displays rank prominently)? *(Recommended: keep unsticking `#` so table rank matches Card rank without losing any column.)*

3. **B4-Q3 — Directory-Only Outcomes Alignment (`/schools/goshen-college`):**  
   Per Phase 3 Refinement 4, Goshen now shows the verified federal acceptance rate (`84.1%`) in the masthead and `federal-snapshot-band` (`admit_rate`, `grad_rate_6yr`, `sticker`, `net_price`) above the missing-CDS notice while keeping `<OutcomesSection>` unmodified below (to preserve every `school-hub-consolidation.test.tsx` assertion). **Question:** In a follow-up cleanup PR, should we tighten `OutcomesSection` on directory-only pages to omit the repeated net price/grad summary tiles already promoted into `federal-snapshot-band`? *(Recommended: yes, alongside updating that test fixture.)*
