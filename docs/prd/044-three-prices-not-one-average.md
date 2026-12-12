# PRD 044: Three Prices, Not One Average — Bucketed Price & Debt Breakdown and Sealed Local Income Check

**Status:** Draft rev 2.1 (2026-12-12): rev 2's net-price population definition reversed against the federal documentation (see below). Rev 2 (2026-12-08) was revised after Opus 5.5 red-team review against `origin/main` (`17e1d7ee`) and live API coverage counts. Ready for Phase 1a audit and implementation.
**Created:** 2026-12-08
**Author:** Anthony Showalter
**Related:** [PRD 010](010-queryable-data-browser.md) (`/browse` Compare), [PRD 017](017-match-list-builder.md) (`/match` local browser tool), [PRD 018](018-open-college-fit-data.md) (Section H merit profile), [PRD 025](025-school-spreadsheet-download.md) (exports), [PRD 036](036-named-scholarship-directory.md) (evidence-backed dataset model), [PRD 040](040-data-quality-page.md) (CSV + CC BY license `Link` header contract), [PRD 041](041-school-page-trends-and-insights.md) (school hub metrics and writer rules), [PRD 042](042-early-decision-pages-and-early-index.md) (press hub pattern), [PRD 043](043-school-page-action-row-and-peers.md) (peer compare routing), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (CC BY 4.0 derived data), [privacy policy](../../web/src/app/privacy/page.tsx), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## What changed in rev 2.1 (federal definition check)

Rev 2 said Scorecard's *average* net price covers students with grant aid "from any source" and
that only the income brackets are limited to federal-aid students. That is wrong for the field
Quadfile stores (`scorecard_summary.avg_net_price`, loaded from `NPT4_PUB` / `NPT4_PRIV` by
`tools/scorecard/refresh_summary.py`, whose field map reads only the `_PUB` and `_PRIV` columns).
The separate `_PROG` and `_OTHER` columns are empty in the June 2026 file (0 non-null values), so
program-calendar schools, where p. 14 says the figure describes the largest program, are reported
inside `_PUB` and `_PRIV` too; the file has no calendar column to tell which ones. `NPT4_PRIV` is
populated for 1,627 for-profit certificate schools and `NPT4_PUB` for 605 public ones.

College Scorecard, *Technical Documentation: College Scorecard Institution-Level Data*, version June 2024
(https://collegescorecard.ed.gov/assets/InstitutionDataDocumentation.pdf), "Average Net Price", p. 14:

> Average net price (NPT4_* for _PUB [public colleges; for public institutions, this metric is
> limited to those undergraduates who pay in-state tuition] and _PRIV [private colleges]) includes
> a weighted average of all full-time, first-time undergraduate Title IV-receiving students[15];
> whereas average net price by income quintile (NPT41_*, NPT42_*, NPT43_*, NPT44_*, and NPT45_*
> [...]) provides the net price separately for each income bracket for those students.
>
> [15] Scorecard derivation of net price based on this weighted average is different than the
> methodology used in other presentations of net price (e.g. College Navigator)

The same entry defines net price as the cost of attendance "minus federal, state, and
institutional grant/scholarship aid".

The rules for every Scorecard net-price field in this PRD:

- **Population:** first-time, full-time undergraduates who received Title IV federal aid. The
  average and the five brackets cover the same students. Labels may shorten this to "students who
  got federal aid" only where a longer note on the same surface names first-time, full-time.
  This rule governs the views this PRD adds. Elsewhere on the site, captions come from
  `web/src/lib/net-price-copy.ts` (#700): its short wording ("Students with federal aid, after
  grants") does not name first-time, full-time, and its long wording, used in section notes,
  briefings and the API documentation page, does.
- **Public colleges:** in-state tuition payers only, for the average and the brackets alike.
- **Not College Navigator's figure.** Footnote 15 says Scorecard's average is derived differently.
  Never relabel one as the other.
- **Period (interim rule, one rule everywhere):** show **no year** beside any Scorecard net-price
  figure (average or bracket) until [PRD 050](050-scorecard-field-provenance.md) ships per-field
  periods. The stored `scorecard_data_year` (`2022-23`) is wrong for net price: the cohort map
  (`Institution_Cohort_Map`, column "MERGED_2024-25 datafile") dates `NPT4_PUB`, `NPT4_PRIV` and
  `NPT41_*`–`NPT45_*` (`_PUB` and `_PRIV`) to "AcadYr 2023-24, reported in IPEDS DCY2024-25". The
  served values equal the June 2026 Most-Recent file on all 5,035 schools present in both; 78
  more production rows have no June row, so their release is unknown. Any surface that reuses
  `NetPriceByIncome.tsx` must suppress `scorecard_data_year` until then. After PRD 050, label each figure with the period PRD 050 stores
  for it; never type a year into copy by hand.

Cite this documentation in any code comment or copy module that defines a net-price population,
so a later edit has to argue with the source.

## What changed in rev 2 (red-team review)

Revised against `origin/main` (`17e1d7ee`) and live API measurements (574 rows in `school_merit_profile`):

- (Rev 2's net-price population bullet is superseded by rev 2.1 above.)
- **Fixed all three derived formulas and labels:**
  - Residual no-grant share now subtracts `H.205` (need-based *grant*), not `H.204` (which includes loan-only students), is labeled plainly (*"First-year full-time students with neither a need-based grant nor a no-need institutional grant"*, never "full-pay" or an "upper bound"), and moves H2 nesting validation into `tools/browser_backend/sanity_rules.py` so `/prices`, Compare, API, and CSV always agree.
  - Dropped the misleading `IPEDS COA − H.2A02` derived "merit-only price" (which violated PRD 041's no-subtraction rule and misrepresented rare grants like Rice's 5.9% recipient share); merit aid is shown as recipient share, recipient count, and average grant among recipients, completely separate from sticker price.
  - Replaced `"% graduating with $0 debt"` with CDS H4/H5's exact cohort definition (first-time bachelor's graduates who started at the institution, excluding transfers-in, non-graduates, and Parent PLUS loans, counting only private loans the school knows of), paired with class size `H.401` and a cross-check `H.506 ≈ H.501 / H.401`.
- **Grounded coverage and projection work in live data:** Explicitly scopes the Supabase migration and refresh extending `school_merit_profile_cache` with `H.205`, `H.208`, `H.209`, `H.2A03`, `H.401`, and `H.501`–`H.515` (none of which are in a serving view today), drops the unreachable `≥500` target (only 361 of 574 rows pass overflow checks today before H5/IPEDS joins), adds three-state merit display (`Not reported`, `None reported (0)`, `Failed check`), and adds an `H.2A01 = 0` PDF audit check.
- **Rebuilt Phase 2 privacy as a sealed route (`/prices/local`):** Dropped the unreliable live `PerformanceObserver` counter (Next.js `<Link>` viewport prefetching, Vercel Analytics, Sentry, and lazy chunks would break a naive "0 requests" counter, while CI disables Sentry and Analytics by default). Phase 2 now uses an isolated route with Analytics omitted, Sentry disabled by pathname, `prefetch={false}` on all links, statically imported data, `autocomplete="off"` + `pageshow` bfcache reset, and a production-build Playwright CI gate (`next build && next start`) with a sentinel-income taint test.
- **Split curated income-based aid thresholds into a future PRD:** Moved `data/aid-thresholds/` (poverty-line formulas, CSS Profile asset rules, 13-month expiration rules, PRD 036 evidence model) out of PRD 044 so Phase 1 and Phase 2 stay focused and maintainable.
- **Tightened Compare sequencing, public OOS handling, and citations:** Extended the existing Compare `cost` preset with `?view=cost` instead of adding a fifth preset; hid in-state Scorecard income brackets whenever an out-of-state user views a public university (rev 2.1 replaces this: the brackets stay, with the in-state label, and only the highlight is hidden); fixed the `schemas/cds_schema_2025_26.json` `H.401` cohort-year drift note; removed unverified citations and approximate cross-year multipliers.

---

## Summary

Almost nobody pays a college's "average net price," and almost nobody graduates with its "average student debt."

Federal tools lead with single averages that collapse very different family situations into one number:
- The College Scorecard **average net price** (`NPT4_PUB` and `NPT4_PRIV`) is a weighted average over first-time, full-time undergraduates who received Title IV federal aid, after federal, state and institutional grants and scholarships. Students who received no federal aid are not in it. (College Navigator presents net price with a different method; Quadfile serves Scorecard's.)
- The **income-bracket net prices** (`net_price_0_30k` through `net_price_110k_plus`) cover the same federal-aid students, split by family income.
- For **public** universities, both federal net-price figures cover **in-state students only**.
- Headline **average student debt** omits how many graduates borrowed nothing, leaves out Parent PLUS loans and non-graduates, and (in College Scorecard) omits private student loans entirely.

Because Quadfile archives the **Common Data Set (Section H)** alongside **IPEDS `DRVCOST`** and **College Scorecard**, Quadfile can show the full breakdown side by side with every figure linked to its source document:

1. **Phase 1 — Bucketed Price & Debt Breakdown (extended Section H cache, school-page integration, Compare `?view=cost`, and `/prices` hub):** Presents three distinct institutional price views — **Need-Based Aid**, **No-Need Merit Grants**, and **Sticker Cost of Attendance** — alongside a **Borrowing Breakdown** from CDS H4/H5, College Scorecard, and FSA nonpayment, with a CC BY 4.0 CSV download.
2. **Phase 2 — Sealed Local Income Check (`/prices/local`):** Lets a family enter household income and home state on a dedicated, isolated client-only route (no Analytics, Sentry disabled, no link prefetching, static bundle, tested against a production build) to highlight their matching Scorecard income bracket (for in-state publics and privates) and select in-state vs. out-of-state public sticker prices without anything typed ever leaving the browser.

*(Curated school-by-school income-threshold promises, such as free-tuition income guarantees with typical-asset and household-size rules, are intentionally scoped to a separate follow-on PRD reusing PRD 036's strict evidence and expiration model.)*

---

## Goals and non-goals

Goals:

- Extend Quadfile's single Section H cache (`school_merit_profile_cache`) with the missing CDS `H.2`, `H.2A`, `H.4`, and `H.5` fields plus upstream sanity rules in `tools/browser_backend/sanity_rules.py`.
- Reuse and extend existing UI surfaces in order rather than building parallel pricing silos: school-page price-and-debt block (reusing `MeritProfileCard` and `NetPriceByIncome`), Compare's existing `cost` preset with a shareable `?view=cost` URL parameter, and a thin `/prices` hub plus CC BY 4.0 CSV.
- Replace raw single-average debt displays with exact CDS H4/H5 cohort borrowing shares, borrower counts, and federal vs. private borrower averages (strictly preserving denominator differences).
- Ship Phase 2 as a technically verifiable sealed route (`/prices/local`) backed by a production-build Playwright network-isolation and taint test, and update `/privacy` in the same PR.

Non-goals:

- Curating school-specific "demonstrated need" / free-tuition income-guarantee policies (deferred to a separate PRD with PRD 036-style primary-source excerpts and 13-month staleness hiding).
- Replacing official Net Price Calculators (NPCs) or estimating a binding Student Aid Index (SAI) / EFC.
- Computing derived "merit-only net prices" by subtracting average grants from sticker price, or computing "causal ROI" / payback years from unadjusted Scorecard earnings.
- Assigning editorial badges ("bargain," "price trap," "best value") from raw outcomes.
- Transmitting, logging, persisting, or analytics-tracking any income or residency input entered in Phase 2.

---

## Why only Quadfile can build this

- **College Scorecard** sees only first-time, full-time federal-aid recipients, in both its average and its income brackets (rev 2.1), and only federal student loans. It cannot tell a family what share of non-need students received institutional merit grants (`H.2A01`), how large those grants were (`H.2A02`), what share of first-years received neither need-based nor non-need institutional grants, or what private-loan debt (`H.515`) graduating borrowers carried.
- **Georgetown CEW** and **Opportunity Insights** focus on earnings and mobility rankings rather than separating CDS Section H need-based, merit-only, and sticker cost structures.
- **Quadfile** pairs extracted **CDS Section H (`H.2`, `H.2A`, `H.4`, `H.5`)** with **IPEDS `DRVCOST`** (both in-state and out-of-state on-campus total price), **College Scorecard** 5-bracket net prices, and **FSA institutional nonpayment**, with every value linked back to the archived filing.

---

## Phase 1: Bucketed Price & Debt Breakdown

### Sequencing (avoid parallel UIs)

Build in this exact order so every surface shares one projection and one set of sanity rules:

1. **Extend `school_merit_profile_cache`** (and `tools/browser_backend/sanity_rules.py`) — do **not** create a second competing Section H cache (`school_price_debt_profile`). One Section H cache ensures school pages, Compare, `/prices`, the API, and the CSV never disagree.
2. **School-page integration:** Enhance the school page's cost/aid and outcomes area reusing `MeritProfileCard` and `NetPriceByIncome` rather than adding a third duplicate card.
3. **Compare (`/browse?schools=...&view=cost`):** Extend `SchoolBrowser.tsx`'s existing `cost` ("Cost & Aid") preset with the three-price and debt columns, and wire a `?view=cost` URL parameter so shared Compare links open directly to the Cost & Aid columns with per-column vintage tags.
4. **`/prices` hub + CC BY 4.0 CSV:** Ship `/prices` (with a card on `/recipes` pointing to `/prices`) as a thin, scannable page over the same projection, with state/control/search filters, a "Compare selected schools" launcher into `/browse?schools=...&view=cost`, and a 1-click CC BY 4.0 CSV download (header on row 1, `Link` license header per PRD 040, direct source URLs and vintage columns on every row).

### Exact data contracts, formulas, and sanity rules

#### 1. Projection additions (`school_merit_profile_cache`)
Live checks on `origin/main` confirm `H.205`, `H.208`, `H.209`, `H.2A03`, `H.401`, and `H.501`–`H.515` exist in `cds_fields` (698–778 reported values across 2024+ documents) but are **not yet projected** into any serving view. Phase 1a adds a migration and refresh extending `school_merit_profile_cache` with:

- Need-based grant detail: `H.202`, `H.203`, `H.205` (first-year FT need-based grant recipients), `H.208` (need fully met count), `H.209` (avg % of need met, stored on a `0–1` fractional scale).
- Non-need athletic detail: `H.2A03` (first-year FT athletic grant recipients).
- Graduating-class borrowing (`H.4` / `H.5`): `H.401` (graduating cohort size), `H.501` (any-loan borrower count), `H.502` (federal borrower count), `H.505` (private borrower count), `H.506` (% borrowing from any loan program, `0–1` scale), `H.510` (% borrowing private loans, `0–1` scale), `H.511` (avg cumulative debt, any loan), `H.512` (avg cumulative federal debt), `H.515` (avg cumulative private debt).
- **Schema fix prerequisite:** Fix the stale cohort-year text on `H.401` in `schemas/cds_schema_2025_26.json` (which still says `"2024 undergraduate class ... July 1, 2023 – June 30, 2024"` while the 2025–26 CDS template specifies the 2025 class, July 1, 2024 – June 30, 2025) before deriving vintage labels from it.

#### 2. Upstream sanity rules (`tools/browser_backend/sanity_rules.py`)
Live measurement across the 574 rows in `school_merit_profile` found 378 rows with `(H.201, H.204, H.2A01)` and 17 overflows (4.5%, e.g., UIC with `H.201 = 3,918` and `H.2A01 = 6,007`). Add corpus-wide sanity rules in `sanity_rules.py` before projecting:

- **H2 nesting check:** `H.205 <= H.204 <= H.203 <= H.202 <= H.201` and `H.2A01 <= H.201 - H.203` (since `H.203` is students with need and `H.2A01` is students *without* need, any violation is an extraction error, never legitimate overlap).
- **H5 consistency check:** Cross-check `H.506 ≈ H.501 / H.401` (catching the `normalize_fractional_percent` edge case where a bare `1` meaning 1% can sit at `1.0` = 100%) and suppress H5 borrowing rates on material disagreement.
- **Zero vs. blank audit (Phase 1a):** Sample every row where `H.2A01 = 0` against its source PDF (e.g., UT-Austin currently holds `H.2A01 = 0` whereas SMU holds all-null `merit_profile_quality = missing`; real zero-merit schools like Amherst and Haverford must be distinguished cleanly from misread blanks).

#### 3. The Three Price Views (per school, strictly separated)

- **View 1 — Need-Based Aid:**
  - CDS `H.205 / H.201` (share of first-year full-time students awarded need-based grants), `H.211` (average need-based grant among recipients), `H.209` (average % of need met), and `H.208 / H.204` (share of aided students with need fully met).
  - College Scorecard 5 income brackets (`net_price_0_30k` through `net_price_110k_plus`, reusing `NetPriceByIncome.tsx`), with no year until PRD 050 (see rev 2.1, Period; `NetPriceByIncome.tsx` must stop printing `scorecard_data_year`) and the short caption from `web/src/lib/net-price-copy.ts` (#700): "Students with federal aid, after grants", and for publics **"In-state students with federal aid, after grants"**, with the long wording on the same block naming first-time, full-time undergraduates.
  - Overall Scorecard `avg_net_price`, under the same rules as the brackets: same population label (`"in-state"` for publics), same no-year interim rule.
- **View 2 — Institutional Merit Grants (No Financial Need):**
  - Display strictly as **share, count, and average among recipients** — **never subtract `H.2A02` from sticker price** (preserving PRD 041's no-subtraction rule and avoiding misleading numbers when recipient share is small, such as Rice's 74 of 1,263 first-years = 5.9%):
    - `"X% of first-years without financial need (N of M) received an institutional merit grant, averaging $Y (CDS H2A, YYYY–YY)."`
  - **Three explicit display states:**
    - `Not reported` (field null/omitted in CDS)
    - `None reported (0)` (verified zero in source filing)
    - `Failed check` (failed sanity check)
  - Always include the H2A caveat: *"CDS H2A excludes mixed-need merit awards and can understate total merit aid."*
- **View 3 — Sticker Cost of Attendance & No-Grant Share:**
  - **IPEDS `DRVCOST` total on-campus sticker price:** `total_price_in_state_on_campus` and `total_price_out_of_state_on_campus`, labeled with academic year (e.g., `2024–25 IPEDS`, not `"2024 IPEDS"`). **PRD 044 explicitly decides** that public universities display **both in-state and out-of-state sticker prices equally** (resolving the open question in PRD 041), and Scorecard in-state net-price brackets appear **only** alongside in-state sticker price — never adjacent to out-of-state sticker price without an explicit separation.
  - **Residual no-grant share (published formula, exact label):**
    - Computed only when `H.201`, `H.205`, and `H.2A01` pass the `sanity_rules.py` nesting check:
      `no_inst_grant_share = (H.201 - H.205 - H.2A01) / H.201`
    - Labeled plainly: **`"First-year full-time students with neither a need-based grant nor a no-need institutional grant"`** (never `"full-pay"` and never an `"upper bound"`).
    - Inline footnote lists what remains in this share: athletic scholarships (`H.2A03`, displayed separately where reported), state and outside grants, tuition remission benefits, and students with financial need who received only loans/work-study or no grant aid.

#### 4. The Borrowing Breakdown (replacing single "average debt")

Always display **cohort scope, borrower count, and debt type separately** — never invite adding or directly comparing averages with different denominators (`H.512` is per federal borrower; `H.515` is per private borrower):

| Metric | Source & formula | Required caption / guardrail |
| --- | --- | --- |
| **Share with no known student loans** | `1 - H.506` (cross-checked vs. `H.501 / H.401`) | `"Of [School]'s class of 2025 bachelor's graduates who started here (n = H.401), Z% took out no student loans the school knows of. Transfers-in, non-graduates, and Parent PLUS loans are not counted."` |
| **Average debt, any known loan (borrowers only)** | CDS `H.511` + borrower count `H.501` | `"Among graduates who borrowed from federal, institutional, state, or private loans the school is aware of (class of 2025, 2025–26 CDS)."` |
| **Federal vs. private borrower averages** | CDS `H.512` (`n = H.502`) & `H.515` (`n = H.505`) | Shown in separate rows with explicit `n` counts; suppress `H.515` average when `H.505 < 10` (statistical noise suppression, not privacy). |
| **Median federal debt (completers)** | Scorecard `median_debt_completers` | Labeled `"federal loans, completers who received federal aid"`; no year until PRD 050 (the stored `scorecard_data_year` does not match this field's NSLDS cohort). |
| **Loan nonpayment rate** | FSA `nonpayment_rate` (`0–1` scale) | Labeled with `2026 FSA` vintage. |

#### 5. Illustrative examples on `/prices` (no cross-year multipliers)
When illustrating why single averages mislead on the `/prices` editorial intro, show each number with its own source and period (Scorecard net price: source only, no year until PRD 050, per rev 2.1) and **never** compute a cross-year ratio (e.g., show Rice's College Scorecard `$0–$30k` net price of `$5,827` and average net price of `$13,370` (both first-time, full-time federal-aid students; no year until PRD 050, per rev 2.1), and 2024–25 IPEDS on-campus sticker cost of `$87,824` as separate facts, each with its own source label; show Baylor's `38.7%` and TCU's `38.0%` CDS H2A no-need merit shares with their CDS year and recipient counts).

---

## Phase 2: Sealed Local Income Check (`/prices/local`)

Because families rightly distrust typing household income into commercial college sites, Phase 2 provides a dedicated, technically verifiable client-only route: **`/prices/local`** (UI label: **"Check against your income (stays on this device)"** — avoiding `"Private Mode"`, which collides with browser private windows).

### What it does (reusing `NetPriceByIncome`)

1. User optionally enters:
   - **Household income** (numeric input with `autocomplete="off"` and no `name` attribute so browser form history does not record it).
   - **Home state** (select — determines in-state vs. out-of-state residency for public colleges).
2. Pure client-side filtering and highlighting runs in memory:
   - Feeds the entered income into `NetPriceByIncome` (extending its existing `isModal` bracket highlight rather than duplicating bracket math) to highlight the matching Scorecard income bracket for **private colleges and in-state public colleges**.
   - **Public out-of-state rule (mandatory):** When a user selects a home state different from a public college's state, switch that school's sticker price to **out-of-state COA**, **hide the in-state Scorecard bracket highlight**, and state plainly: *"Federal net-price brackets cover in-state students only; no federal net-price figure exists for out-of-state students."*
   - Note on the page that inputs stay in React memory only (leaving the tab on mobile Safari may clear the two fields) and include a 1-click **"Clear inputs"** button plus a `pageshow` (`event.persisted`) reset so browser back/forward cache cannot restore old values.

### Sealed-route architecture (real network isolation, not self-attestation)

On `origin/main`, Sentry (`web/src/instrumentation-client.ts`, disabled whenever `CI` is set), Vercel Analytics (`<PrivateAnalytics />` in root `web/src/app/layout.tsx`, inactive in dev/test), Next.js `<Link>` viewport prefetching (`?_rsc=`), and lazy dynamic chunks all fire background requests in production. Putting a live `PerformanceObserver` counter on the main `/prices` route would either fire false positives on harmless prefetches or miss real production telemetry in CI.

Instead, `/prices/local` is built as a **sealed route**:

1. **Isolated layout (`web/src/app/(sealed)/prices/local/layout.tsx`):**
   - Does **not** mount `<PrivateAnalytics />` or Vercel Speed Insights.
   - Disables Sentry completely for `/prices/local` (`tracesSampler` returns `0` and `beforeSend` returns `null` for pathname `/prices/local`, extending the existing `isPrivateFeedback` precedent in `web/src/lib/sentry.ts`).
2. **Zero post-load requests:**
   - The compact price dataset (`~574` rows × `~35` fields, strict payload budget **≤ 250 KB gzipped**, loaded only on `/prices/local` and not bundled into other routes) and all UI code are imported statically with **zero lazy chunks**.
   - Every `<Link>` on `/prices/local` explicitly sets `prefetch={false}` so scrolling or filtering rows never fires `?_rsc=` prefetches.
3. **Honest verification UX (drop the self-attestation counter):**
   - Claim: **"Nothing you type here leaves your browser."**
   - Collapsible **"Check it yourself"** box:
     - **DevTools test:** Open browser DevTools → Network tab, type your income, and confirm zero new requests appear.
     - **Offline test:** Turn off Wi-Fi / enable Airplane Mode after the page loads; filtering and bracket highlighting continue working locally.
     - **Source audit:** Direct link to the client component on GitHub.
     - **Honest scope disclosure:** State plainly that (a) the initial static page load hits normal hosting/CDN logs before you type anything, and (b) third-party browser extensions can read any page you visit.
4. **Update `/privacy` in the same PR:**
   - Today `web/src/app/privacy/page.tsx` states *"We do not ask for ... financial details."* Update `/privacy` in the same PR to document `/prices/local` accurately and explain why `/prices/local` holds itself to stricter memory-only / zero-analytics isolation than `/match` (which persists test scores in `localStorage` and emits presence-only `match_profile_entered` events).
5. **Production-build Playwright CI gate (hard release blocker):**
   - Run against **`next build && next start`** with production-equivalent flags (a test override forcing Sentry initialization on and Analytics production mode on so CI cannot mask production leaks).
   - Attach Playwright `page.on("request")` after initial page load completes.
   - Type a sentinel income (`123457`), pick a state, sort, and scroll the table; assert:
     - **0 outgoing network requests** after the first keystroke,
     - **0 `localStorage`, `sessionStorage`, or cookie writes**,
     - **0 URL/history mutations**, and
     - **Sentinel taint check:** `123457` never appears in any request URL, header, body, storage entry, or cookie.

---

## Rollout plan

1. **Phase 1a — Data audit & cache extension:**
   - Fix `schemas/cds_schema_2025_26.json` `H.401` cohort-year text.
   - Add H2 nesting and H5 consistency checks to `tools/browser_backend/sanity_rules.py`; sample `H.2A01 = 0` rows against source PDFs.
   - Extend `school_merit_profile_cache` with `H.202`, `H.203`, `H.205`, `H.208`, `H.209`, `H.2A03`, `H.401`, and `H.501`–`H.515`; record exact post-sanity coverage counts across all 574 rows before quoting any count in copy.
2. **Phase 1b — School-page integration, Compare `?view=cost`, and `/prices` hub (target: mid-February 2027, ahead of Feb–Apr award-letter season):**
   - Integrate the expanded price-and-debt view into the school page (reusing `MeritProfileCard` and `NetPriceByIncome`).
   - Extend Compare's existing `cost` preset + `?view=cost` URL parameter with per-column source-year labels.
   - Ship `/prices` hub + CC BY 4.0 CSV download (PRD 040 `Link` header contract).
   - **Pre-launch number check:** Audit a fixed 20-school sample, verifying every price bucket and borrowing figure line-by-line against the original archived CDS PDFs and federal files (following PRD 040's audit model).
3. **Phase 2 — Sealed `/prices/local` route (independent follow-on after Phase 1):**
   - Ship the isolated `/prices/local` layout and component, `prefetch={false}` links, `NetPriceByIncome` highlight hook, `/privacy` update, and the `next build && next start` Playwright network-isolation + sentinel taint CI gate.
4. **Follow-on PRD (separate spec):**
   - Curated school income-based aid thresholds (`data/aid-thresholds/`) reusing PRD 036's evidence/excerpt schema with `income_definition`, `household_size_rule`, `asset_rule_text`, `applies_to_entry`, and 13-month `expires_after` auto-hide, starting with ≤20 schools.

---

## Success metrics

- **Data accuracy gate (Phase 1 pre-launch):** 20-school fixed PDF audit passes with 0 unresolved discrepancies across all three price views and H5 borrowing fields.
- **Coverage transparency (Phase 1a):** Exact share of the 574 `school_merit_profile` rows with clean H2/H2A/H5 + IPEDS + Scorecard coverage published openly on `/prices` (no aspirational count hardcoded in copy).
- **Engagement & citations (Phase 1, Feb–Apr 2027 award season):** Compare `?view=cost` arrivals, CC BY CSV downloads on `/prices`, and first referring domains from higher-ed or personal-finance coverage.
- **Privacy gate (Phase 2 CI):** 0 post-keystroke requests, 0 storage/cookie writes, 0 URL mutations, and 0 sentinel taint hits on a production `next build && next start` Playwright run.

---

## Risks and edge cases

- **CDS Section H extraction noise and zero-vs-blank ambiguity:** Mitigated by `sanity_rules.py` nesting/consistency checks, the Phase 1a `H.2A01 = 0` source-PDF audit, and three-state display (`Not reported`, `None reported (0)`, `Failed check`).
- **Vintage mismatch across IPEDS (2024–25), Scorecard (period differs by field; see PRD 050), CDS (2025–26), and FSA (2026):** Every column, card row, and CSV field carries its own source and period label (Scorecard net price and median debt: source only, no year until PRD 050, per rev 2.1); cross-source subtraction and cross-year multipliers are prohibited.
- **Public out-of-state confusion:** Scorecard net prices, the average and the brackets, cover in-state students only. On out-of-state views of a public college, every Scorecard net-price figure still shown (the average and the five brackets) carries the in-state label and the sentence that no federal net-price figure exists for out-of-state students, and no bracket is highlighted.
- **Production telemetry leaks on `/prices/local`:** Because Sentry and Vercel Analytics behave differently in dev/CI vs. production, running the Playwright isolation gate strictly against a production build with telemetry forced on prevents silent regressions.
- **Insights wording:** `tools/insights/fact_sheet.ts:261` notes "College Scorecard figures cover students who received federal aid", and `tools/insights/checks.test.ts:133` tests the paragraph phrase ", counting only students who received federal aid". Rev 2 called this too narrow for `avg_net_price`; per rev 2.1 the federal-aid population is right. Still missing: the in-state qualifier for public colleges, and the year those paragraphs print. Both are handled with PRD 050's summary migration, not here.
