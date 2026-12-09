# PRD 043: School Page Action Row, Peer Comparison Routing, and Match Handoff

**Status:** Draft rev 2 (2026-12-08) — revised after Opus 5.5 red-team review against `origin/main` (`17e1d7ee`). Ready for calibration run and implementation.
**Created:** 2026-12-08
**Author:** Anthony Showalter
**Related:** [PRD 010](010-queryable-data-browser.md) (`/browse` Compare), [PRD 016](016-academic-positioning-card.md) (`PositioningCard` and local score bands), [PRD 017](017-match-list-builder.md) (`/match` list builder), [PRD 023](023-admission-visualization-upgrades.md) (prior broad-bucket peer decision), [PRD 024](024-share-button.md) (`/match?code=` share policy and stable section anchors), [PRD 031](031-school-stat-pages.md) (`/acceptance-rate` stat pages), [PRD 035](035-calibrated-information-density.md) (browser pool composition), [PRD 041](041-school-page-trends-and-insights.md) (gated C1, `MetricBand`, `school_trend_years`), [PRD 042](042-early-decision-pages-and-early-index.md) (early-round subpages), [PRD 044](044-three-prices-not-one-average.md) (Compare cost view and three-price breakdown), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## What changed in rev 2 (red-team review)

Revised against `origin/main` (`17e1d7ee`):

- **Real data sources and gated C1:** Replaced nonexistent `school_browser_view` and mismatched column names with a generator built over `fetchMatchBuilderSchools()` inputs (`school_browser_rows`, `institution_directory`, `scorecard_summary`) plus the gated C1 admission rate (`school_trend_years` / `c1-hub-gate.ts`) so peer matching never uses an admit rate a school's own hub suppresses (PRD 041).
- **Safer peer math and hard gates:** Bounded admission-rate transform (`logit(clamp(r, 0.01, 0.99))`), single consistent resource measure (`instructional_expenditure_fte`), missing-feature penalty (no weight re-normalization that inflates similarity), maximum-distance quality cutoff (omit Action 1 rather than show weak peers), hard gates on four-year status, for-profit exclusion, special-focus institutions, combined-filing exclusions, and strong bonuses for HBCUs and women's colleges. Explicitly documents why PRD 043 revisits PRD 023 §4's broad-bucket decision.
- **Checked-in generated JSON (`web/src/data/school-peers.json`)** instead of a new Supabase table + daily sweep, keeping static pages consistent, DB load at zero, and every peer update diff-reviewed in git. Removed public API schema changes from v1.
- **Reused existing mono link-row idiom** (`Label: link · link` via `TrackedLink`), anchored directly before `<SchoolDocumentsLedger />` on hubs and directly after `.acc-lead` on `/acceptance-rate` (resolving three conflicting placements). Deferred `/schools/[school_id]/[year]` and early-round pages to Phase 1b (after December 20, protecting PRD 042's launch window). Dropped `noindex` directory-only stubs from scope.
- **Shared profile storage module (`web/src/lib/student-profile-storage.ts`):** Fixes score resurrection after Clear, silent deletion of `/match` `state`/`intendedMajor`, divergence after edits, and `/match?code=` share links overwriting a visitor's own saved scores. Corrected the PRD 024 citation.
- **Accurate Action 2 anchor and copy:** Exported `positioningCardVisible(school)` so Action 2 links to `#academic-positioning` only when `PositioningCard` actually renders; removed raw CDS field IDs (`C9/C11`) and unbuilt GPA positioning claims from UI copy per `web/VOICE.md`.

---

## Summary

Most organic search visitors to Quadfile land directly on a single school hub (`/schools/[school_id]`), year filing (`/schools/[school_id]/[year]`), or `/schools/[school_id]/acceptance-rate`, inspect one number, and leave. Meanwhile, visitors who reach `/match` or `PositioningCard` engage deeply.

This PRD adds a compact, mono link row reusing Quadfile's existing navigation idiom (`Label: link · link`) on school hubs and `/acceptance-rate` pages, giving single-page search visitors two concrete next steps:

1. **Peer comparison:** Links straight to `/browse?schools=[school_id],[peer1],[peer2],[peer3]` using a deterministic, checked-in peer set (`web/src/data/school-peers.json`) generated from real admissions, selectivity, size, Carnegie, and expenditure data.
2. **Score positioning and `/match` handoff:** Jumps directly to `#academic-positioning` (when `PositioningCard` actually renders on the hub) or to `/match`, backed by a shared browser-only storage module (`web/src/lib/student-profile-storage.ts`) so scores entered on a school page carry over into `/match` (and vice versa) without erasing `/match`-only filters or letting shared links overwrite a visitor's own profile.

---

## Goals and non-goals

Goals:

- Give organic landing visitors on `/schools/[school_id]` and `/schools/[school_id]/acceptance-rate` (Phase 1) — and `/schools/[school_id]/[year]` and early-round pages after December 20 (Phase 1b) — direct, useful next steps into `/browse?schools=...`, `PositioningCard`, and `/match`.
- Ship a deterministic, auditable 3-peer generator checked into git (`web/src/data/school-peers.json`) with hard domain gates, a quality cutoff, and a calibration review before launch.
- Unify local score storage between `PositioningCardProfile` and `MatchListBuilder` cleanly while preserving `state` and `intendedMajor`, fixing clear/update behavior, and preventing `/match?code=` share links from overwriting a visitor's own saved scores.
- Add a clean `PositioningCard` to `/match` handoff link so visitors who check one school's test ranges can broaden to a full college list in one click.

Non-goals:

- Personalized or ML recommendations, accounts, or server-side user tracking.
- Adding any new place where student profile values reach a URL, Open Graph tag, or analytics payload. The existing user-initiated `/match?code=` share link (PRD 024) is unchanged (note: after the local storage bridge, scores entered on a school page can appear in a `/match?code=` link if the user explicitly clicks Copy link on `/match`).
- Changing public API contracts (`/api/schools/[id]/facts` or MCP tools). Peers are an editorial comparison artifact, not an institutional filing fact; `web/src/data/school-peers.json` is already public in the repository.
- Covering `DirectoryOnlySchoolPage` stubs (which set `robots: { index: false }` and are not organic landing pages).
- Adding banners, cards, popups, sticky bars, or duplicate metrics above the fold (preserving PRD 041 and `web/DESIGN_SYSTEM.md`).

---

## Users and evidence

- **Search-landing students and families:** Arrive from Google or AI search on a single school page or `/acceptance-rate` page; rarely scroll past the documents ledger or discover Compare (`/browse`) and Match (`/match`) in the top navigation.
- **Institutional research (IR) and counseling readers:** Frequently want to view a school immediately alongside three realistic peers in Compare (`/browse?schools=...`) without manually searching and adding four slugs.
- **Baseline evidence (Vercel Analytics dashboard, Dec 1–8, 2026):**
  - Clean Google organic referrals averaged ~250–300 visitors/day (~67/day mobile Google organic), concentrated on `/schools/[school_id]/[year]`, `/schools/[school_id]`, and `/schools/[school_id]/acceptance-rate`.
  - Over the same 7-day window, `/browse` recorded 43 visitors and `/match` recorded 52 visitors, with 64 users triggering `positioning_profile_entered` (95 events) and 21 users triggering `match_profile_entered` (98 events). Small denominators make week-over-week percentages noisy, so launch success is measured primarily on direct click-through and `?schools=` arrival events over a 28-day window.

---

## Placement, UI idiom, and copy

### Visual idiom (`web/DESIGN_SYSTEM.md` + `web/VOICE.md`)

Reuse Quadfile's existing mono `Label: link · link` navigation pattern, matching the hub's `"Early rounds:"` nav (`web/src/app/schools/[school_id]/page.tsx:491–497`) and the year page's `YearTrendLinks` (`"Multi-year trends:"`). Do **not** introduce a new bordered `--paper` banner or third visual idiom.

- Implemented as a server-rendered component using the existing `TrackedLink` client leaf so school pages remain static/ISR with zero CLS and no extra layout chrome.
- Adds no metrics above the fold (preserving PRD 041's single-metric-band contract).
- Desktop: single compact mono line (~24px height). Mobile: wraps cleanly with ≥44px touch spacing; note that on mobile the hub's `MetricBand` already sits below the fold, so the hub row primarily lifts desktop and post-band scroll traffic.

### Placement by route

#### Phase 1 (ships immediately)

1. **School hub (`/schools/[school_id]`, `web/src/app/schools/[school_id]/page.tsx`):**
   - Placed **directly before `<SchoolDocumentsLedger />`** (reliable whether or not `<MetricBand />` renders when `bandCells.length === 0`).
   - Omitted when `administrativeUnit === true` or on `DirectoryOnlySchoolPage`.
2. **Acceptance-rate subpage (`/schools/[school_id]/acceptance-rate`, `web/src/app/schools/[school_id]/acceptance-rate/page.tsx`):**
   - Placed as **one compact mono line directly after `.acc-lead` inside the header block** (keeping `<h1>`, `.acc-lead`, and the top of `<AcceptanceRateChart />` visible above the fold on desktop).
   - Also append the peer comparison link to the existing bottom `<nav className="acc-related">` block where related links already live.
   - Note: subpages that do not currently load `fetchBrowserRowBySchoolId` will make that cached read to evaluate `positioningCardVisible(school)` accurately.

#### Phase 1b (after December 20, protecting PRD 042's peak decision window)

3. **Year filing page (`/schools/[school_id]/[year]`):**
   - Placed directly under (or appended to) `YearTrendLinks` in the same mono style.
   - Copy explicitly clarifies latest data: **`Compare [School]'s latest numbers with [Peer 1], [Peer 2], [Peer 3] →`** (so a visitor landing on a `2012-13` filing never mistakes Compare's latest-year table for `2012-13` comparisons).
   - Hidden when `administrativeUnit === true` or `doc.sub_institutional != null`.
4. **Early-round subpages (`/schools/[school_id]/early-decision` and `/schools/[school_id]/early-action`):**
   - Same single mono line after the header lead, deferred until after December 20 so PRD 042's launch layout and metrics stay clean during decision week.

### Exact copy and anchor rules

#### Action 1 — Peer comparison
- **Display:** Only rendered when `web/src/data/school-peers.json` contains **exactly 3 qualifying peers** for `school_id` within the maximum distance cutoff. If a school has fewer than 3 peers inside the cutoff (or is excluded), **omit Action 1 cleanly** rather than showing weak matches or a generic `/browse` link.
- **Copy (hub / `/acceptance-rate`):**
  `Compare: [Peer 1] · [Peer 2] · [Peer 3] →` (using full canonical names or an explicit `display_name` stored in `school-peers.json`, never `"e.g., ..."` since these are the exact three peers).
- **Destination:** `/browse?schools=[school_id],[peer1],[peer2],[peer3]` (with `rel="nofollow"` considered/applied if needed so ~560 parameterized compare URLs do not waste crawl budget; `/browse` already sets canonical `/browse`).
- **UX polish check on `/browse?schools=`:** `SchoolBrowser.tsx` currently hydrates `?schools=` inside `useEffect`, causing a brief default-view render before the cohort loads. Verify on mobile and desktop during implementation and add a lightweight loading state when `?schools=` is present on initial mount.

#### Action 2 — Score positioning and `/match`
- **Shared visibility predicate:** Export `positioningCardVisible(school)` from `web/src/components/PositioningCard.tsx` matching the card's exact render gate (non-null SAT or ACT composite `p50` AND `dataQualityFlag` not in `{"wrong_file", "blank_template", "low_coverage"}` AND non-administrative 2024+ row). Both `PositioningCard` and the action row call this exact function, guaranteeing `#academic-positioning` is never a dead anchor.
- **Stable section anchor:** Add `id="academic-positioning"` to the `<section aria-labelledby="positioning-title">` in `PositioningCard.tsx` (aligned with PRD 024 M2's stable section anchors).
- **Scroll only, no autofocus:** Clicking `#academic-positioning` scrolls smoothly to the section and does **not** autofocus an input (when a profile is already saved, the card renders results rather than the form; autofocus also causes accessibility regressions and pops mobile keyboards unexpectedly).
- **Copy (`web/VOICE.md` compliant: no raw CDS field IDs like `"C9/C11"` and no unbuilt GPA positioning claim):**
  - When `positioningCardVisible(school)` is `true`:
    - On `/schools/[school_id]`: **`Your scores: see where your SAT or ACT falls among enrolled first-years →`** linking to `#academic-positioning`.
    - On `/acceptance-rate` (and Phase 1b routes): same copy linking to `/schools/[school_id]#academic-positioning`.
  - When `positioningCardVisible(school)` is `false`:
    - **`Your scores: build a college list from your scores →`** linking directly to `/match`.
- **Inside `PositioningCardProfile.tsx` (closing the loop into `/match`):**
  - Add one quiet footer link: **`See how your scores fit across schools in Match →`** linking to `/match` (no hardcoded school count in UI copy per `web/VOICE.md`, or read dynamically from build-time count).

---

## Shared browser-only profile storage (`web/src/lib/student-profile-storage.ts`)

Today `PositioningCardProfile.tsx` reads and writes `cdfyi.positioningProfile.v1` (`{sat, act, gpa, gpaScale, savedAt}` with a Clear button) while `MatchListBuilder.tsx` reads and writes `cdfyi.matchProfile.v1` (the same score fields **plus `state` and `intendedMajor`**, with no clear control, and `/match?code=` overwrites `cdfyi.matchProfile.v1` directly).

To prevent score resurrection after clearing, silent deletion of `state`/`intendedMajor`, edit divergence, and share-link clobbering, both components must route through one shared module `web/src/lib/student-profile-storage.ts`:

1. **Read (newest wins, ignore share imports):** Read both keys and return score fields (`sat`, `act`, `gpa`, `gpaScale`) from whichever key has the newer `savedAt` timestamp, **ignoring any record tagged `origin: "share"`** when reading for `PositioningCard`.
2. **Write (merged sync):** Saving scores from either `PositioningCardProfile` or `MatchListBuilder` writes the score fields and fresh `savedAt` to **both** keys, merging into `cdfyi.matchProfile.v1` so `state` and `intendedMajor` are always preserved.
3. **Clear on school page:** Clicking **"Clear saved scores on this device"** removes `cdfyi.positioningProfile.v1` and strips **only** the score fields from `cdfyi.matchProfile.v1` (preserving `state` and `intendedMajor`, and updating `savedAt` so newest-wins never resurrects cleared scores).
4. **Share-link safety (`/match?code=`):** Tag decoded share imports with `origin: "share"` in session/component state. Do **not** copy them into `cdfyi.positioningProfile.v1`, and do **not** silently overwrite an existing user-entered `cdfyi.matchProfile.v1` without an explicit confirmation prompt (fixing an existing bug on `main`).
5. **Required unit tests:** Cover all four sequences: (a) enter, clear on school page, reload another school page (stays cleared); (b) enter on school page, update SAT on `/match`, revisit school page (shows updated SAT); (c) open `/match?code=` with existing own profile (own profile protected, school page untouched); (d) clear on school page preserves `/match` `state` and `intendedMajor`.

---

## Deterministic 3-peer matching algorithm and checked-in artifact

### Revisiting PRD 023 §4

PRD 023 §4 originally chose broad selectivity buckets over custom peer lists when building school charts. PRD 043 intentionally introduces deterministic 3-peer groups **specifically for interactive `/browse?schools=` side-by-side comparisons**, because Compare shows individual named institutions rather than bucket averages, and a strict distance cutoff plus domain hard gates lets us omit peers cleanly wherever no genuine peer exists.

### Data inputs (real `origin/main` columns only)

The generator script (`tools/peers/build_peers.ts` or `.mjs`) builds candidates from the exact data sources already used by `fetchMatchBuilderSchools()` (`web/src/lib/queries.ts:1492`) plus the PRD 041 gated admit rate:

- **Gated acceptance rate (PRD 041 rule: one gated number everywhere):** Latest gated C1 acceptance rate from `school_trend_years` (or the identical `c1-hub-gate.ts` gate). Schools whose C1 admit rate is gated out or suppressed do **not** enter the candidate pool.
- **Admissions and testing (`school_browser_rows`, latest 2024+ row):** `sat_composite_p50`, `act_composite_p50`, `sat_submit_rate`, `act_submit_rate`, `undergrad_enrollment_scorecard`.
- **Institution classification (`institution_directory`):** `control` via `controlFromScorecard` (`public | private_nonprofit | private_for_profit`), `institution_level`, `predominant_degree`.
- **Federal context (`scorecard_summary`):** `carnegie_basic` (mapped through `carnegieBucket` rather than exact 2021 codes), `instructional_expenditure_fte`, `historically_black`, `female_share`, and `endowment_end` (private tie-break only, so well-funded privates match well-funded privates).

### Hard gates and exclusions

Candidates and targets must pass these hard rules before distance scoring:

1. **Four-year degree-granting only** (`institution_level` and `predominant_degree` four-year/bachelor's).
2. **Exclude administrative units, `sub_institutional != null`, and combined-filing schools** (`combinedFilingNote` schools excluded as candidates so shared filings never yield duplicate peers).
3. **For-profits never match nonprofits or publics** (hard gate).
4. **Special-focus Carnegie schools** (arts, music, design such as Juilliard and RISD) match **only** other special-focus schools (hard gate).
5. **Service academies** (USMA, USNA, USAFA, USCGA, USMMA): handled via a small checked-in override/exclusion list in the generator config with a one-line audit reason per entry (since ~10% nomination-based tuition-free academies otherwise match public flagships awkwardly).
6. **Baccalaureate-before-control rule:** For baccalaureate liberal arts colleges (including public LACs like New College of Florida or St. Mary's College of Maryland), gate on Carnegie baccalaureate bucket before institutional control; for research and master's universities, prefer same `control` (`public` vs. `private_nonprofit`).

### Distance function, missing-feature handling, and quality cutoff

1. **Bounded features (zero `NaN` or `Infinity` at 0% or 100%):**
   - **Gated acceptance rate (weight 0.40):** `logit(clamp(r, 0.01, 0.99))` (unit-tested at `r = 0, 0.01, 0.995, 1.0, null`).
   - **Test score midpoint (weight 0.25):** `sat_composite_p50` (with ACT concordance fallback). Down-weighted linearly when `sat_submit_rate < 0.50` and omitted when unreported or below 0.25, matching `PositioningCard`'s `low_sat_submit_rate` caution.
   - **Enrollment scale (weight 0.15):** `log10(undergrad_enrollment_scorecard)`.
   - **Resource level (weight 0.15):** `log10(instructional_expenditure_fte)` — a single consistent measure across both public and private institutions (never mixing endowment and net price in one feature).
   - **Carnegie bucket match (weight 0.05):** exact `carnegieBucket` match vs. adjacent bucket.
2. **Institutional identity bonuses (negative distance adjustments):**
   - Strong bonus when both schools have `historically_black = true` (keeps HBCUs like Spelman, Morehouse, Howard, and Hampton grouped naturally).
   - Strong bonus when both schools are women's colleges (`female_share >= 0.85`, keeping Barnard, Smith, Wellesley, and Bryn Mawr grouped naturally).
3. **Missing-feature penalty (prevents sparse schools from looking artificially close to everyone):**
   - Compute distance only over features present on **both** schools, and add a fixed per-missing-feature penalty rather than re-normalizing weights downward.
   - Add a **popularity/hubness check** in the generator report: flag any single school selected as a peer more than `k` times across the corpus so missing-data attractors are caught before commit.
4. **Maximum distance cutoff and asymmetry:**
   - Apply a calibrated `MAX_PEER_DISTANCE`. Only schools with **3 peers strictly inside the cutoff** receive a peer entry; otherwise omit Action 1.
   - Deterministic tie-break by `school_id` ascending. Peer lists are **directed (not necessarily symmetric)**; document this explicitly so asymmetry is never filed as a bug.

### Storage, canonical-slug guard, and calibration gate

- **Checked-in artifact:** `web/src/data/school-peers.json`, containing `{ algorithm_version, generated_at, max_distance, peers: { [school_id]: [{ school_id, display_name }] } }`.
- **Server-only import:** Imported **only** in server components and loaders, passing the target school's 3 peers as tiny props so the full JSON never ships in the client JS bundle.
- **Canonical slug CI test:** Every target key and peer `school_id` in `school-peers.json` must equal a live canonical `school_id` and must never appear in `retired_aliases`. Add `"regenerate web/src/data/school-peers.json"` to the school-identity change checklist alongside `identity_guard.py` and `school_redirect_guard.py`.
- **Pre-launch calibration cohort (must be confirmed in-pool and hand-inspected before shipping):**
  - Selective privates: Harvard, Rice, Duke, UChicago
  - Selective LACs: Williams, Bowdoin, Trinity University (TX) and/or Trinity College (CT)
  - Flagship publics: UT-Austin, UVA, Michigan, Georgia Tech, William & Mary (public)
  - Test-blind public: UC Berkeley (or UCLA)
  - Regional and mid-selectivity publics and privates: UW-Eau Claire, San Jose State, DePaul, Marquette, Baylor, SMU, Villanova
  - Edge cases: one service academy (USNA/USMA), one special-focus school (Juilliard or RISD), one HBCU (Spelman or Howard), one women's college (Wellesley or Barnard), one public LAC (New College of Florida or St. Mary's College of Maryland), one open-admission school (`r ≈ 1.0`), one college under 1,000 students, and one combined-filing school.

---

## Analytics and success metrics

Events added via `web/src/lib/analytics.ts` (strictly zero student profile values):

- `action_strip_clicked`: `{ surface: "school_hub" | "acceptance_rate" | "early_round" | "school_year", action: "peer_compare" | "score_bands" | "match_direct", school_id: string }`
- `positioning_match_link_clicked`: `{ school_id: string, has_local_profile: boolean }` (computed via `student-profile-storage.ts`; boolean only, matching existing `positioning_profile_*` naming)
- Existing event tracked alongside: `browser_schools_deep_link` (already counts `/browse?schools=` arrivals).

Evaluation window: **28 days post-launch vs. 28 days pre-launch**, explicitly excluding or annotating December 10–20 (when PRD 042 early-decision traffic confounds baseline volume):

- **Primary metric:** `action_strip_clicked` per 100 school-hub and `/acceptance-rate` pageviews, broken down by `surface` and `action`.
- **Downstream funnel metrics (tracked as goals, not launch gates):** `browser_schools_deep_link` arrivals, `positioning_profile_entered` unique users, `positioning_match_link_clicked` rate, and `match_profile_entered` unique users.
- **Guardrail:** Zero CLS or Core Web Vitals regression on `/schools/[school_id]` and `/schools/[school_id]/acceptance-rate`.

---

## Rollout plan

1. **Step 1 — Peer generator and calibration audit:** Build `tools/peers/build_peers.*` over `fetchMatchBuilderSchools()` inputs plus gated C1, unit-test bounds (`0`, `0.01`, `0.995`, `1.0`, `null`), run the full calibration cohort and hubness check, review the diff, and check in `web/src/data/school-peers.json` plus the canonical-slug CI guard.
2. **Step 2 — Shared local profile storage:** Implement `web/src/lib/student-profile-storage.ts`, wire `PositioningCardProfile.tsx` and `MatchListBuilder.tsx`, fix `/match?code=` share-overwrite safety, and ship unit tests for all four storage sequences.
3. **Step 3 — Phase 1 UI wiring (hub and `/acceptance-rate`):** Export `positioningCardVisible` and add `id="academic-positioning"` on `PositioningCard.tsx`; add the mono action row via `TrackedLink` before `<SchoolDocumentsLedger />` on hubs and after `.acc-lead` (plus `.acc-related`) on `/acceptance-rate`; add the `PositioningCard` to `/match` footer link; check `/browse?schools=` hydration flash.
4. **Step 4 — Phase 1b (after December 20):** Add the mono row to `/schools/[school_id]/[year]` (with `"latest numbers"` copy and `sub_institutional` guard) and `/early-decision` / `/early-action`.
