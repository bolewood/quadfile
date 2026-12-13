# Return Packet · Phase 3 School Profile Family & Bounded Homepage Polish

**Branch / worktree / provenance / date**  
Branch `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`) · `origin/main` reconciled through [`d42118f`](https://github.com/Bolewood-Group/quadfile/commit/d42118f) (`142a479`, including `#750` C9 submit shares and `#754`/`#756` security headers, `.well-known/mcp*`, JSON-LD `@id` links, `<link rel="mcp">`, and `buildHomeJsonLd`) · bounded Homepage Polish + Phase 2 Addendum committed at `626a781` · rollback scope `git revert 142a479..HEAD` · `2026-12-13`

**Verdict · Ready for Phase 3 Design Review (STOP before Phase 4 / Browse).** All post-final-edit automated checks pass (`tsc --noEmit` `0` errors; Vitest `213 passed | 1 skipped (214)` files, `3,412 passed | 2 expected fail | 5 skipped (3,419)` tests; `next build` `74/74` routes; `4` Python guards `0` errors; Playwright `509 passed | 215 skipped | 0 failed`, including `14/14` new `375×812` mobile school accessibility tests in [mobile-school-a11y.spec.ts](../../../web/tests/mobile-school-a11y.spec.ts)). Zero unapproved capability removals; operator isolation verified (`rgb(241, 236, 225)` and `.school-record` count `0` across `/pipeline-observation`, `/data-quality`, `/usage`).

---

## 1. Reconciliation With `origin/main` Maintenance Work

Reconciled `origin/main` through `d42118f` (`142a479`):

- **`#750` (`2fde0c8`, C9 submit-share scaling):** Preserved verbatim across year pages (`[year]/page.tsx`), `FieldsView.tsx`, and `trend-gates.ts`.
- **`#754` / `#756` (`d42118f`, security headers, MCP discovery, JSON-LD `@id` links):** Preserved `.well-known/mcp*`, `layout.tsx` `<link rel="mcp">`, `json-ld.ts`, `buildHomeJsonLd`, and `school-hub-jsonld.ts` untouched. Verified exact JSON-LD `@type`, `@id`, and `license` parity across all `10` sampled SSR HTML routes (`proposed-metrics.json`).
- **Withheld values (`source-checks.json` / `sourceMismatch` / `c1-hub-gate`), downloads (`cds.csv` / `cds.xlsx` / original files), and staged publication (`dataQualityLaunched()`, `school_insights`, `published_only`):** Zero overrides or conflicts introduced. Year-page `Withheld` badges and `.qf-withheld-banner` styling were verified live on `/schools/georgia-tech/2022-23` and `/schools/fairleigh-dickinson-university-florham-campus/2024-25`.

---

## 2. Bounded Homepage Polish & Phase 2 Addendum (Implemented Ahead of Phase 3)

Committed cleanly in `626a781` plus two verification fixes finalized in Phase 3 ([page.tsx](../../../web/src/app/page.tsx) OpenGraph `siteName` + [Nav.tsx](../../../web/src/components/Nav.tsx) active underline guard):

- **Reference-desk hero & dynamic archive scale:** Changed eyebrow to `The reference desk`, kept `Let’s look it up.` as visible semantic `<h1>` while setting descriptive `<title>` to `Quadfile — College Admissions, Costs & Common Data Sets` (and adding `siteName: "Quadfile"` / `type: "website"` to `openGraph` so `brand-head.spec.ts` passes), shortened opening prose verbatim per brief, elevated live `heroScaleLine` (`Our shelves hold 6,600+ original college reports from 750+ schools, alongside federal data for 6,200+ institutions.` from `fetchSiteStats()`, distinguishing CDS vs federal counts without conflating dates), and paired it with `Free to use. No account required. No paid placement.`
- **Search, disambiguation, and clear control:** Added plain-language report availability labels in [search-availability.ts](../../../web/src/lib/search-availability.ts) (`YYYY–YY report` / `Federal data only`, leaving `/coverage` `CoverageBadge` unchanged), accessible `Clear search` button alongside suppressed Chromium `-webkit-search-cancel-button` in [SchoolSearch.tsx](../../../web/src/components/SchoolSearch.tsx) and [HeaderSchoolSearch.tsx](../../../web/src/components/HeaderSchoolSearch.tsx), and visually verified campus disambiguation captures for `Miami` (University of Miami, Miami University-Oxford, Miami Dade College, Hamilton, Middletown) and `Columbia`.
- **Responsive breakpoints & cards:** Tightened the `4` discovery card descriptions while keeping `Browse schools` (`about-source-pages.test.ts`), hid overflow starter chips (`Howard · Bowdoin`) at `<= 480 px` so `375 px` stays cleanly single-line with `All schools A–Z`, retained 2-column hero down to `700 px` (`768×1024` capture confirmed), and constrained stacked mobile quad height below `700 px`.
- **Band 3 Early Index feature:** Simplified pool-composition prose (`Early applicants apply through a different round and may include recruited athletes or other priorities...`), moved the separate admit-rate ratio row off the homepage into `/early-index` while spelling out `Estimated Early Decision share of entering class` alongside the `26 of 32 comparable colleges rose` headline (`47%` in `2019–20` to `53%` in `2025–26`) and preserving `2019–20` / `2025–26` median qualifications.
- **Navigation & Footer polish:** Reordered [nav-links.ts](../../../web/src/lib/nav-links.ts) `More` items family-first (`Scholarships`, `Early Index`, `All schools A–Z`, `Methodology`, `Research examples`, `Archive status`, `About`, `API`, `GitHub ↗`), prevented double active underline between `Browse` (`alsoActiveOn: ["/schools"]`) and `More` on `/schools/*` in [Nav.tsx](../../../web/src/components/Nav.tsx), and grouped [Footer.tsx](../../../web/src/components/Footer.tsx) into three `<nav aria-labelledby>` columns (`Explore`, `Research & trust`, `Sources & developers`) using `Research examples` for `/recipes` while separating MIT code license, CC BY 4.0 derived CDS extracts, and publisher ownership.

> [!IMPORTANT]
> **Owner Decision Flag — `"Formerly collegedata.fyi"` (`Footer.tsx` & ADR 0010 Decision 7):**  
> Per Phase 2 Addendum item 5, `"Quadfile is a project of Bolewood Group, LLC. Formerly collegedata.fyi."` in [Footer.tsx](../../../web/src/components/Footer.tsx) (`FORMER_NAME` isolated and enforced by [brand.test.tsx](../../../web/src/components/brand.test.tsx) per ADR 0010 Decision 7) is **preserved verbatim** and explicitly flagged for a separate owner decision against the trademark cleanup plan rather than silently altered in CSS/UI work.

---

## 3. Phase 3 School Profile Family Design (`P1 A`, `P1-H A`, `P1-M A`)

### 3.1 Paper-First Folio Masthead, Characteristics & Original Report Access (`P1-H A`)
- **Visual identity:** Replaced the full-bleed dark `--ink-a` block on `.school-record .cd-school-header` with a paper-first folio card (`background: var(--paper-card)`, `4px` `--ink-a` top institutional ink stripe, `--ink` primary heading with `--forest` italic second word/phrase) in [tokens.css](../../../web/src/app/tokens.css).
- **Family-facing characteristics & researcher IDs ([school-profile-meta.ts](../../../web/src/lib/school-profile-meta.ts)):**
  - Masthead now prints `schoolCharacteristics()` (`city/state`, `Public` / `Private nonprofit` / `Private for-profit` + level, rounded undergraduate enrollment omitted for administrative units, and plain-language IPEDS urbanicity locale e.g. `Town`, `Small city`). Also fixed a real `"not-for-profit".includes("for-profit")` substring bug caught by [school-profile-meta.test.ts](../../../web/src/lib/school-profile-meta.test.ts).
  - Demoted `IPEDS UNITID` and `Carnegie Basic` code out of the primary family-facing masthead into `<aside aria-label="Researcher institutional identifiers">` (`researcherIdentifiers()`) beside `<FederalBaselineTable>` at the bottom of the profile.
- **One-click `View original report` CTA ([SchoolOriginalReportLink.tsx](../../../web/src/components/SchoolOriginalReportLink.tsx)):**
  - Powered by `latestOriginalReportAction()` using `latestValidReport` (so quarantined/wrong files are excluded) with year and accurate file type adjacent (`2025–26 PDF ↗`, `2025–26 XLSX ↗`, `1999–00 PDF ↗`) and `trackSourceOpened()` analytics.
  - Omitted completely on `DirectoryOnlySchoolPage` ([schools/[school_id]/page.tsx](../../../web/src/app/schools/[school_id]/page.tsx)), whose eyebrow was updated from `COMMON DATA SET` to `INSTITUTION PROFILE` (`Goshen College`) so federal directory pages never imply federal records are an institutional CDS.
- **Mobile `375×812` opening viewport (with live `Nav`):**

| Route (`375×812`) | Metric | Production (`d42118f`) | Proposed (`library-redesign`) | Outcome |
|---|---|---:|---:|---|
| `/schools/bowdoin` | `<h1>` bottom | `260 px` | `221 px` | College name cleanly inside viewport |
| `/schools/bowdoin` | Acceptance rate bottom | Band `admitTop` `2,087 px` (off-screen) | Masthead `admitBottom` `327 px` | Acceptance rate + `View original report` visible immediately above fold |
| `/schools/purdue` | `<h1>` bottom | `260 px` | `221 px` | College name cleanly inside viewport |
| `/schools/purdue` | Acceptance rate bottom | Band `admitTop` `1,299 px` (off-screen) | Masthead `admitBottom` `327 px` | Acceptance rate + `View original report` visible immediately above fold |
| `/schools/bowdoin/2025-26` | Horizontal overflow | **`278 px` (broken)** | **`0 px`** | Fixed `.cd-fields__layout` `1fr` -> `minmax(0, 1fr)` |
| `/schools/georgia-tech/2022-23` | Horizontal overflow | **`278 px` (broken)** | **`0 px`** | Fixed `.cd-fields__layout` `1fr` -> `minmax(0, 1fr)` |

### 3.2 Two-Tier 8-Metric Architecture, Conditional ED Spotlight & Cautions (`P1-M A`)
- **Two-tier layout ([MetricBand.tsx](../../../web/src/components/MetricBand.tsx)):**
  - **Tier 1 (`qf-lib-lead-strip`):** 4 large Newsreader serif (`tabular-nums lining-nums`) headline cells (`Share of applicants admitted`, `Sticker price` / `Published sticker price`, `Average net price` with tooltip/details, `Graduate within six years`), retaining equal-weight `IN-STATE` & `OUT-OF-STATE` rows (`Purdue`: `$26,172` and `$44,974`) and strict anti-subtraction (`arrangeBandCells()` unchanged).
  - **Conditional Binding Early Decision Spotlight (`EarlyDecisionEditorialBlock` via `earlyDecisionSpotlightData()`):** Rendered ONLY when a school has a served `/early-decision` route and consistent same-fall passed C1 + C21 counts (within `5 * edAdm <= 3 * adm` EA mixup guard), presenting `Early Decision admit rate` (`14.9%`), `Share of all offers` (`31%`), and `Overall admit rate` (`6.8%`) with the reading-glasses motif, explicit non-causal applicant-pool note, zero unsupported RD derivation, and link to `Full Early Decision history →`. **Omitted completely on Purdue, Goshen, and Southern Utah — zero empty ED real estate.**
  - **Tier 2 (`qf-lib-support`):** Up to 4 supporting cells (`Share of admitted students who enrolled`, `Undergraduate enrollment`, `SAT 25th–75th`, `ACT 25th–75th`). Visual review caught legacy `.cd-ribbon__*` `nowrap`/`ellipsis` rules clipping test-share qualifications (`"Students with federal aid, after gr..."`, `"ONLY 35% OF BOWDOIN..."`); resolved in [tokens.css](../../../web/src/app/tokens.css) so all labels and qualifications wrap completely without shrinking typography. Replaced `"8 metrics"` / `"every cell carries its own source & year"` UI chrome prose with `"Admissions, cost, and outcomes"` and `"Class profile and test scores"`.
- **Visible amber & glasses cautions ([ArchiveLead.tsx](../../../web/src/components/ArchiveLead.tsx)):** Moved the reading-glasses SVG + single `<h2>Keep in mind</h2>` header inside the `#f6ead1` amber container (`3px` `--ochre` left border), keeping essential deterministic warnings directly visible above the fold and preserving exact `<p>` counts (`ArchiveLead.test.tsx`).

### 3.3 Representative Cases & Subpages Verified
1. **Bowdoin (`bowdoin`):** Selective private + ED spotlight + amber ED caution + `school_insights` + `AdmissionStrategyCard` + `PositioningCard` + `AdmissionsTrendPlot` (year selection + `Exact admissions data`) + `TrendPanelGroup` (`In 2025 dollars` CPI toggle + `Exact cost and aid data`) + expanded `SchoolDocumentsLedger` (`25` years) + `OutcomesSection` & `FederalBaselineTable` + bottom `Federal identifiers`.
2. **Purdue (`purdue`):** Public flagship + dual in-state/out-of-state sticker + quad photo + `12` CDS years + `View original report 2025–26 XLSX ↗` + zero empty ED box.
3. **Directory-only & sparse (`goshen-college`, `southern-utah-university`):** Goshen renders clean `INSTITUTION PROFILE` Paper Folio with `NO PUBLIC CDS FOUND`, `CoverageBadge`, federal tables, researcher IDs, and no fake CDS CTA; Southern Utah shows visible amber `1999–00` old-report notice, 1-click `1999–00 PDF ↗`, and Tier 1 IPEDS/Scorecard fallback cards without empty cells or empty ED space.
4. **Withheld data (`georgia-tech/2022-23`, `fairleigh-dickinson-university-florham-campus/2024-25`):** Both render intact Paper Folio headers, C1 `Withheld` table values, `.qf-withheld-banner` source-check notice (`Withheld after a check against the school's original file. The file is linked above.`), combined-campus italic notice (FDU Florham), and zero horizontal overflow on mobile.
5. **Directly landed subpages (`/schools/bowdoin/2025-26`, `/acceptance-rate`, `/early-decision`, `/schools/princeton/gpa`):** All preserve `data-accent`, high-contrast dark ink H1 titles (`tokens.css` `data-accent="paper"` light-on-light contrast bug caught and fixed), interactive charts, tables, `qf-school-page-wrap` padding, `0 px` overflow on desktop and mobile, and `0` axe WCAG 2.2 AA violations.

### 3.4 Capability Removal & Tradeoff Audit
- **Proposed capability removals: `0`.** Every shipped metric, guard, chart, interactive disclosure, exact table, analytical card, SEO tag, JSON-LD dataset, RSS feed, download format (`PDF`, `XLSX`, `CSV`), submission flow, and subpage link remains intact.
- **Explicit presentational tradeoffs:**
  1. `IPEDS UNITID` and `Carnegie Basic` codes moved from prominent header metadata to the `<Federal identifiers>` block beside `FederalBaselineTable` (`P1-H A` directive).
  2. `DirectoryOnlySchoolPage` eyebrow renamed from `COMMON DATA SET` to `INSTITUTION PROFILE` (`P1-H A` directive — avoids misrepresenting federal data as CDS).
  3. On mobile `375×812` & desktop, adding the quick-read acceptance rate + `View original report` row inside `.cd-school-header` necessitated tightening vertical padding inside `.cd-school-header` (`14px 22px 12px`) and `.cd-archive-lead` margin so `/schools/unc` continues clearing `<MetricBand>` above the `900 px` fold (`shared-shortlist.spec.ts:425`).

---

## 4. Consequential Design-Review Questions (Max 3)

1. **Owner decision — `"Formerly collegedata.fyi"` in `Footer.tsx`:** Keep ADR 0010 Decision 7 verbatim (`Quadfile is a project of Bolewood Group, LLC. Formerly collegedata.fyi.`), or retire the former-domain line alongside a coordinated `brand.test.tsx` / ADR 0010 amendment?
2. **ED Spotlight placement (`bowdoin`):** Does elevating the 3-figure Binding Early Decision spotlight between Tier 1 and Tier 2 metrics inside `MetricBand` hit the right visual hierarchy, or would you prefer Tier 1 + Tier 2 stacked first with ED immediately beneath Tier 2?
3. **Ready to authorize Phase 4 (`/browse` `DiscoveryStudio`):** With Homepage Polish + Phase 2 Addendum and the Phase 3 School Profile Family passing all automated and visual checks, are we clear to proceed to Phase 4 (`Browse`) using the same production-architecture discipline?
