# PRD 047: Custom Lenses and Black Student Outcomes

**Status:** Superseded by [PRD 049](049-personalized-discovery-and-browse-unification.md) (2026-12-09) — standalone microsite scope folded into `/browse` Personalized College Discovery; Step 0 IPEDS findings carried forward. Kept for historical reference. Nothing built directly from this draft.
**Created:** 2026-12-09
**Author:** Anthony Showalter
**Related:** [PRD 021](021-ipeds-coverage-layer.md) (IPEDS federal baseline), [PRD 024](024-share-button.md) (privacy-safe sharing), [PRD 031](031-school-stat-pages.md) (school stat pages), [PRD 040](040-data-quality-page.md) (CSV & CC BY 4.0 license header contract), [PRD 042](042-early-decision-pages-and-early-index.md) (Quadfile Early Index), [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) (Compare shortlist dossier & views), [PRD 048](048-major-aware-match-list-builder.md) (major-aware match), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (derived dataset license), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## What changed in rev 2 (Opus 5.5 review)

1. **Complete anonymization (public-repo hygiene):** Removed all personal identifiers, family names, private file references, and personal college lists. Reframed the origin generically and replaced canary/sample fixtures with a neutral, Quadfile-chosen mixed list. Separated locally verified 2024 IPEDS figures from `GR` / `EF*A` / `S*_IS` / `EAP` figures that await the Step 0 spike.
2. **Sharply narrowed v1 (~4–6 days total across Step 0 + Step 1):** Cut the default 0–100 composite score, free auto-renormalizing weight sliders, "score relative to my shortlist" min-max mode, national ranked Explore list, `LensDefinition` platform abstraction, `/lenses` index page, API/MCP endpoints, and all three new production Postgres tables. V1 ships one citable page (`/lenses/black-student-outcomes`) backed by one checked-in generated dataset (`tools/ipeds/build_black_student_outcomes.py` → `web/src/lib/black-student-outcomes-data.ts`) showing a raw, sortable 4-column shortlist table.
3. **Resolved shortlist & terminology collisions:** Dropped the nonexistent *"Import from my Match list"* button (`MatchProfile` stores GPA/scores/state/major, not a saved school list). Connected shortlist input to the existing Compare shortlist (`/browse?schools=`, up to 25 schools) plus a lens-local typeahead that emits zero `school_id` analytics. Split terminology cleanly with [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md): PRD 047 owns **lens** (citable topic page); PRD 046 uses **view** (column presets inside `ComparisonDossier`).
4. **Fixed privacy & ISR accuracy:** Corrected the `/match` ISR precedent (`MatchListBuilder` reads `?code=` client-side, not `#`). Replaced the broken `SENSITIVE_QUERY_RE` assumption with mandatory fragment stripping (`url.hash` + `schools`/`target`/`w`) on all `/lenses*` routes in both `communityAnalyticsUrl` and `scrubSensitiveUrl`, verified by unit tests, plus explicit Sentry Replay disablement, 25-school / 2 KB fragment caps, and `<meta name="referrer" content="strict-origin-when-cross-origin">`.
5. **Permanently cut Phase 3 `C*_A` within-major drawer:** Single-digit 6-digit CIP degree counts are not graduation rates and cannot support defensible family comparisons. Campus-visit questions answer this better; major-level data belongs in [PRD 048](048-major-aware-match-list-builder.md).
6. **Upgraded WCAG 2.1 AA & voice rigor:** Plain-English product-layer headers (`GRTYPE`/`SISCAT` only on `/methodology`), per-column vintage stamps, plain-English Wilson intervals (*"81% (likely between 70% and 92%)"* instead of `±`), dedicated HBCU/PBI `<section>` with `<h2>` and table `<caption>`, accessible target-row markers, concise sort-only `aria-live` announcements, badges kept off `--paper-3`, and a realistic print stylesheet (dropping the "2-page PDF" promise).

---

## Summary

Families rarely want another opaque national college ranking. They want to apply a specific, auditable question — *"Among the colleges on our shortlist, how well do they graduate and support Black students?"* — with every number tied to a dated federal record and every statistical limitation stated upfront.

This PRD defines **Black Student Outcomes** (`/lenses/black-student-outcomes`), the first **Quadfile Lens**. V1 is intentionally narrow and honest:

1. **Shortlist-first raw comparison table:** Enter 2–25 schools (via the Compare shortlist or a privacy-safe lens-local typeahead, or load a neutral Quadfile sample list), optionally pin a target school, and inspect four source-dated federal measures side by side — **no default composite score, no sliders, and no national ranking**.
2. **Statistical guardrails built in:** 3-year headcount-weighted cohort pooling (`GR`) to damp single-year swings, cohort-size (`N`) confidence tiers, plain-English Wilson 95% ranges, quantified medical-school faculty disclosures (`EAP`), and strict separation of HBCUs and PBIs into their own table band.
3. **Honest scope in print and CSV:** A permanent *"What the numbers don't show"* panel paired with printable campus-visit questions, clean multi-page printing (`@media print`), stateless hash-fragment sharing with verified telemetry scrubbing, and a caveat-preserving shortlist CSV download.
4. **Zero-migration v1 architecture:** A single checked-in generated dataset built from NCES IPEDS files (following Quadfile's recipe precedent) so v1 ships in ~4–6 days without touching production Postgres or premature multi-lens abstractions.

---

## Origin & User Signal

This PRD grew out of user research with a parent and student evaluating a 15-school college list who built a custom 4-metric IPEDS comparison by hand to see how their candidate schools serve Black students.

Even for a data-literate family, assembling that comparison from College Navigator took hours and surfaced four structural lessons that shape this product:

1. **Shortlist comparison beats national rankings:** Seeing a candidate school's Black 6-year graduation rate next to its overall rate — for example, in official `DRVGR2024` data, the University of Michigan's 83% Black vs. 93% overall 6-year graduation rate (a −10 percentage-point gap) — immediately reframes campus-visit questions in a way no composite rank can.
2. **Counts and community size matter alongside percentages:** In `DRVEF2024`, 5% Black undergraduates at a large flagship like Michigan (`EFUG = 34,454`) represents roughly 1,720 Black undergraduates, whereas 8% at a smaller university like Rice (`EFUG = 4,789`) represents roughly 380 students. Percentages alone hide real community scale, and single-year graduation rates without cohort headcounts (`N`) hide small-cohort volatility.
3. **HBCUs and PBIs belong in their own band:** Placing an HBCU (92 four-year degree-granting HBCUs in `HD2024`, such as Morehouse at 60% Black / 59% overall in `DRVGR2024`) inside a predominantly white institution (PWI) comparison pool breaks Black-vs.-overall gap math and compresses distinct missions onto an inappropriate scale.
4. **Raw IPEDS traps are invisible in College Navigator:**
   - **Mixed vintages & single-year swings:** Hand-copied figures easily mix cohort years across schools, and single-year rates swing sharply even at mid-sized schools (Step 0 will quantify multi-year swings across `GR`, including verifying prior-cohort changes at institutions like Morehouse and Indiana, where `DRVGR2024` reports 66% Black vs. 80% overall).
   - **Unquantified medical-school faculty overlap:** Exactly **210** four-year degree-granting universities in `HD2024` grant medical degrees (`MEDICAL = 1`). Official NCES `IPEDS202425Tablesdoc.xlsx` confirms that `S{year}_IS` bundles medical-school faculty into full-time instructional staff with no medical/non-medical split by race — which can shift reported faculty share up or down relative to undergraduate-facing departments.
   - **Binary cultural-center checks don't differentiate:** Checking whether selective campuses have a Black or multicultural cultural center yields "yes" almost everywhere and rots quickly if maintained by hand.
   - **Within-shortlist min-max scaling breaks down:** Rescaling schools to 0–100 within a shortlist gives a school with a mid-60s graduation rate near-zero points whenever stronger peers sit on the same list, and reshuffles every score when one school is added or removed.

Quadfile already has the official NCES/IPEDS pipeline ([PRD 021](021-ipeds-coverage-layer.md)), College Scorecard institutional flags (`HBCU`, `PBI`, `HSI`), the 25-school Compare shortlist (`/browse?schools=`), and an editorial design system ([DESIGN_SYSTEM.md](../../web/DESIGN_SYSTEM.md)). Presenting these four federal records cleanly, honestly, and in seconds for any family's shortlist is squarely within Quadfile's craft.

---

## Product Boundaries & Naming

### Resolving "lens" vs. PRD 046 "view"

Two concurrent PRDs initially used the word "lens" for different surfaces. We lock one clear division before building either:

- **Quadfile Lens (PRD 047 — `/lenses/black-student-outcomes`):** A dedicated, citable topic page focused on one institutional question, with its own statistical pooling, confidence tiers, HBCU/PBI segmentation, permanent *"What the numbers don't show"* panel, and campus-visit prompts. **No `/lenses` index page in v1.**
- **Compare View (PRD 046 — `/browse?schools=`):** Column presets inside `ComparisonDossier` (such as *"Equity & Demographics"*). PRD 046 uses the term **view**, not lens.
- **One shortlist model:** Both surfaces share the existing Compare shortlist concept (`MAX_COMPARE_SCHOOLS = 25` in `web/src/lib/browse-schools.ts`). V1 connects `/lenses/black-student-outcomes` to Compare's shortlist without building a competing Match import or a second platform.

### Why raw columns beat a v1 composite score

Rev 1 proposed a weighted 0–100 composite bar chart with sliders and a "relative to my shortlist" toggle. Rev 2 **cuts all three from v1**:

1. **Families read composites as verdicts:** No amount of disclaimer copy stops a `"80 vs. 31"` composite bar from reading like a judgment on whether a school is good for Black students.
2. **The four metrics shouldn't be summed:**
   - **Graduation rate** and **gap vs. all students** overlap mathematically (in single-year `DRVGR2024` data across 1,609 non-HBCU four-year schools, they correlate at $r \approx 0.58$) and both co-move with selectivity, reproducing prestige.
   - **Black undergraduate share** is an enrollment input shaped heavily by regional demographics, not an institutional outcome — and creates an arbitrary cliff at the PBI boundary.
   - **Black full-time faculty share** includes medical-school faculty at 210 major universities with no race-disaggregated non-medical split; a metric requiring a disclaimer badge should not be summed into a headline score.
3. **Raw numbers are already scannable:** Four cleanly formatted columns sorted by Black 6-year graduation rate descending — with cohort `N`, plain-English confidence ranges, headcounts, and med-school badges right in the table — give families everything they need to ask better questions without pretending four ratios equal a single grade.

*(If a composite is ever reconsidered after Step 1 usage, it would be strictly opt-in, outcomes-only — graduation rate + gap — using fixed radio-group presets rather than sliders, and grounded in verified pooled distributions from the Step 0 spike.)*

---

## Methodology & Statistical Rigor (Black Student Outcomes)

Variable names and code sets below were verified against NCES `IPEDS202425Tablesdoc.xlsx`, `HD2024.zip`, `DRVGR2024.zip`, and `DRVEF2024.zip` in the workspace. Raw multi-row tables (`GR`, `EF*A`, `S*_IS`, `EAP`) and prior-year releases (`2022`–`2023`) are **not yet downloaded** and will be verified in the **Step 0 data spike** before any UI code is written.

### 1. The four federal measures

| # | Product-layer column header | Primary IPEDS table & slice | Exact variables (Methodology layer only) | Display format & rationale |
| --- | --- | --- | --- | --- |
| 1 | **Black students who graduate within 6 years** *(per-column vintage stamp, e.g. `2016–18 cohorts`)* | `GR{year}` (3 latest consecutive releases, e.g., `GR2022`–`GR2024`); cross-checked against `DRVGR{year}.GBA6RTBK` | Numerator: `GRBKAAT` (`GRTYPE = 12`, bachelor's completers within 150%). Denominator: `GRBKAAT` (`GRTYPE = 8`, adjusted bachelor's cohort). Imputation: `XGRBKAAT`. | Pooled percentage, 3-year `N`, and plain-English Wilson 95% range on small cohorts (e.g., *"81% (likely between 70% and 92%)"*). Latest single-year rate (`DRVGR.GBA6RTBK`) shown in expanded row for College Navigator cross-checks. |
| 2 | **Gap vs. all students** *(same 3-yr vintage stamp)* | `GR{year}` (exact same 3-year window as Column 1) | `pooled_black_6yr_rate − pooled_overall_6yr_rate` using `GRBKAAT` and `GRTOTLT` on `GRTYPE = 12` / `GRTYPE = 8`. | Signed percentage points (e.g., `−10 pts`, `+1 pt`). Separates institutional selectivity from equity of outcomes at non-HBCU/PBI schools. |
| 3 | **Black undergraduates** *(e.g. `Fall 2024`)* | `EF{year}A` (`EFALEVEL = 2`, All undergraduates, latest release); cross-checked against `DRVEF{year}.PCUENRBK` | `EFBKAAT / EFTOTLT` and raw count `EFBKAAT`. Imputation: `XEFBKAAT`, `XEFTOTLT`. | Shows **both percentage and headcount** inline (e.g., *"5% · 1,720 students"*). Expanded row includes *"Two or more races"* (`PCUENR2M` / `EF2MORT`) and transfer-in share (`DRVEF`) for context. |
| 4 | **Black full-time faculty** *(e.g. `Fall 2024`)* | `S{year}_IS` (`SISCAT = 1`, All full-time instructional staff, latest release), paired with `EAP{year}` (`EAPCAT = 21000`) and `HD{year}.MEDICAL` | `HRBKAAT / HRTOTLT` (imputation: `XHRBKAAT`, `XHRTOTLT`). Context in expanded row: tenured + tenure-track (`SISCAT = 200` + `300`). Med-school context: `EAPFTMED / EAPFT` at `EAPCAT = 21000`. | Defaults to all full-time instructional staff (`SISCAT = 1`) to match College Navigator 1:1. Tenured/tenure-track appears in the expanded row (**no toggle**). Never displays `HD.HOSPITAL`. |

#### Critical metric nuances (disclosed inline and on `/methodology`)

- **Medical-school faculty overlap (disclosure, not a correction):** `S{year}_IS` reports race/ethnicity for all full-time instructional staff including medical schools, with no medical/non-medical split. `EAP{year}` (`EAPCAT = 21000`, instructional staff total) reports `EAPFTMED` (medical school full-time instructional staff) and `EAPFTTYP` (non-medical) without race/ethnicity. For all 210 four-year universities with `HD.MEDICAL = 1`, we compute `med_school_faculty_share = EAPFTMED / EAPFT` and render a plain-English caution note/badge (*"Includes medical school faculty (X% of full-time staff)"* — neutral wording noting it can shift reported share up or down). We explicitly do **not** display `HD.HOSPITAL`, because IPEDS `HOSPITAL` reflects institutional hospital ownership and marks major academic medical centers like UNC and Vanderbilt as `HOSPITAL = 2`.
- **Undergraduate share denominator & multiracial students:** IPEDS `EFTOTLT` includes U.S. Nonresidents (`EFNRALT`) and Race/ethnicity unknown (`EFUNKNT`), and OMB categories count multiracial Black students under *"Two or more races"* (`PCUENR2M` / `EF2MORT`). We preserve exact IPEDS definitions so families can verify every figure on College Navigator, never fold `2+ races` into Black share, and display `PCUENR2M` alongside raw `EFBKAAT` headcount in the expanded row.
- **Imputed values never enter pooled sums or ranks:** Per `tools/ipeds/README.md`, any institution-year flagged imputed (`X*` flags) is excluded from 3-year pooling. If all available years are imputed, the row still renders with `—` and an explicit *"Federal figure imputed"* label (never silently omitted).
- **OMB SPD-15 transition guard:** When NCES adopts OMB's 2024 Statistical Policy Directive 15 (combining race/ethnicity and adding MENA), year-over-year pooling across the definition break would mix incompatible categories. The build script **must refuse to pool across a race/ethnicity schema break** and fail loudly rather than silently averaging mismatched definitions.

### 2. Multi-year cohort pooling & small-N guardrails

Single-cohort graduation rates swing sharply when entering cohorts are small (and can move several points even at mid-sized schools). Pooling the 3 latest consecutive non-imputed `GR` releases damps single-year noise while staying current:

$$\text{Pooled Black 6-yr Rate} = \frac{\sum_{t=y-2}^{y} \text{GRBKAAT}_{\text{GRTYPE}=12,\,t}}{\sum_{t=y-2}^{y} \text{GRBKAAT}_{\text{GRTYPE}=8,\,t}}$$

Only years with non-imputed, non-null `GRTYPE = 8` and `GRTYPE = 12` enter the sum.

**Cohort-size confidence tiers** (based on 3-year pooled adjusted Black cohort $N_{3\text{yr}} = \sum \text{GRBKAAT}_{\text{GRTYPE}=8}$):

| Tier | Threshold | Display behavior (never silently omit a shortlist school) |
| --- | --- | --- |
| **Standard** | $N_{3\text{yr}} \ge 90$ (avg $\ge 30$/yr) | Rate and `n=... over 3 yrs` shown normally; plain-English Wilson 95% range available in expanded row detail. |
| **Small cohort** | $30 \le N_{3\text{yr}} < 90$ (avg $10\text{–}29$/yr) | Displayed with a visible `--ochre-ink` text badge (`Small cohort · n=48 over 3 yrs`) and inline plain-English Wilson 95% range — e.g., *"81% (likely between 70% and 92%)"* (never `±`). |
| **Too few to report** | $N_{3\text{yr}} < 30$ (avg $< 10$/yr) or all years imputed | Row **always renders** in the shortlist with `—` in the rate/gap cells and plain-English reason (*"Too few students to report reliably (n=14 over 3 yrs)"* or *"Federal figure imputed"*), sorted below reportable rows so a 4-of-4 (`100%`) cohort never leads the table. |

Similarly, if a school has no non-imputed `S*_IS` record (coverage to be confirmed in Step 0), the faculty cell renders `—` with *"Not reported in federal faculty survey"* rather than dropping the school.

### 3. HBCU & PBI segmentation (mandatory)

Historically Black Colleges and Universities (`HD.HBCU = 1`, 92 four-year degree-granting schools in `HD2024`) and Predominantly Black Institutions (`scorecard_summary.predominantly_black = true`) are **never mixed into the main non-HBCU/PBI table**.

- Whenever a user's shortlist includes one or more HBCUs or PBIs, those schools render automatically in a separate **`<section>`** immediately below the main table with its own **`<h2>`** (*"HBCUs and Predominantly Black Institutions on your list"*), its own semantic **`<table>`**, and an explanatory **`<caption>`** stating why they are shown separately (Black-vs.-overall gaps mathematically collapse toward `0` when 70–98% of students are Black, and their mission is distinct from PWIs).
- The HBCU/PBI table displays the four raw federal metrics plus 3-year `N`, Pell share, and average net price (from existing Scorecard fields).
- Because `HBCU` comes from IPEDS `HD` while `PBI` comes from College Scorecard, the build script logs any segment flips between refreshes so lagging Scorecard updates cannot silently move a school between sections.

### 4. Permanent "What the numbers don't show" & campus-visit prompts

Rendered permanently on `/lenses/black-student-outcomes` and **preserved in `@media print`**:

- **Campus climate and belonging:** Federal counts cannot show how welcoming dorms, classrooms, student organizations, or advising feel day to day. Speaking with current Black students and recent alumni (last 3–5 years) is the best check.
- **Outcomes inside your intended major:** Federal graduation rates cover the entire undergraduate institution, not individual majors or colleges. Ask the specific department directly.
- **Medical-school faculty overlap:** At the 210 four-year universities that grant M.D./D.O. degrees, federal faculty tables bundle medical-school faculty with undergraduate faculty, which can shift reported Black faculty share up or down relative to undergraduate departments.
- **First-time, full-time freshmen only:** IPEDS graduation rates track full-time freshmen entering in the fall; transfer and part-time students are excluded (expanded rows show transfer-in share from `DRVEF` so families can see where this limit is largest).
- **Financial aid and debt by race:** Neither IPEDS nor College Scorecard publishes net price or student debt broken down by race or ethnicity.

**Campus-visit questions (copyable & printable card):**
1. *"What is the 4- and 6-year graduation rate inside my intended major, and what advising or cohort programs support first-year students in that department?"*
2. *(Shown when any `MEDICAL = 1` university is on the shortlist)* *"Outside of the medical school, how many full-time Black faculty teach undergraduate courses in my division?"*
3. *"How does the Black cultural center or student union connect incoming freshmen with upperclassmen mentors and alumni in my field?"*
4. *"How reliably do financial-aid packages and merit grants renew after freshman year across all four years?"*

---

## UX & Information Architecture (v1)

Follows [DESIGN_SYSTEM.md](../../web/DESIGN_SYSTEM.md) (*paper, ink, and one quiet green — zero blue*) and [VOICE.md](../../web/VOICE.md) (**Product voice layer** on `/lenses/black-student-outcomes`; **Professional voice layer** on `/methodology`).

### Page structure (`/lenses/black-student-outcomes`)

1. **Header & plain-English hero:** Direct Newsreader `<h1>` (*"Black Student Outcomes"* — no split-italic gimmick per `VOICE.md`), mono kicker (`§ Lens · Federal IPEDS data`), concise 2-sentence lede explaining what the four federal measures show and linking to methodology/sources.
2. **Shortlist input bar (no Match import, no national Explore list):**
   - **Compare shortlist integration:** If arriving from Compare (`/browse?schools=...`) or with an existing Compare shortlist in local state, offers a 1-click handoff (and normalizes shareable state into the `#` URL fragment on the lens page).
   - **Lens-local school search typeahead:** Searches the loaded static 4-year institution list client-side to add up to **25 schools** (`MAX_COMPARE_SCHOOLS`). Emits **zero `school_id` analytics** (do **not** reuse `HeaderSchoolSearch` or `SchoolSearch` as-is).
   - **Neutral sample starter (empty state):** When no shortlist is present, displays a 1-click button (*"Load example 10-school list"*) using a **neutral, Quadfile-chosen mixed sample** (public flagships, selective privates, liberal arts colleges, and an HBCU — never any real student's list) so first-time visitors immediately see the full table, confidence tiers, med-school note, and HBCU/PBI band.
   - **Clear list** button (`window.localStorage` persistence, fail-soft in private browsing).
3. **Primary sortable 4-column table (non-HBCU/PBI schools on shortlist):**
   - Default sort: **Black students who graduate within 6 years** (descending), with `Too few to report` / `Imputed` rows sorted below reportable rows.
   - Per-column vintage stamp directly in every `<th>` (e.g., `2016–18 cohorts`, `Fall 2024`) so mixed vintages across columns are transparent at a glance.
   - Per-school **Pin as target** toggle (marks the row with `--forest` left accent, a visible `Target` chip, and `aria-current="true"` / visually hidden `(your target)` text in the row header).
   - Expandable row provenance drawer: latest single-year `DRVGR` graduation rate (for College Navigator cross-checks), full plain-English Wilson 95% range, `Two or more races` share (`PCUENR2M`), tenured/tenure-track faculty share (`SISCAT = 200 + 300`), `DRVEF` transfer-in share, and exact IPEDS release citations.
4. **HBCUs & PBIs on your list (`<section>`):** Rendered automatically below the main table whenever applicable, with its own `<h2>`, `<table>`, and explanatory `<caption>`.
5. **Action strip:** **Print / Save PDF** (`window.print()`), **Copy share link** (writes `#schools=...&target=...`), **Download shortlist CSV**, and **Copy citation**.
6. **Permanent "What the numbers don't show" + Campus-visit questions** card.
7. **Provenance & vintage footer:** Exact NCES IPEDS release years and release types (`provisional` / `final`), link to `/methodology`, and `/feedback` correction link.

### Navigation & documentation updates

- **Primary nav stays unchanged** (`Match / Schools / API`) per `VOICE.md`.
- Add **Black Student Outcomes** (or **Lenses → Black Student Outcomes**) to the **More** menu in `web/src/lib/nav-links.ts`.
- Update `web/VOICE.md` in the same PR so both the **More** menu listing and the **Voice Layer table** explicitly list `/lenses/*` under the **Product** voice layer and `/methodology/*` under the **Professional** voice layer.

---

## Data Pipeline & Technical Architecture

### Verified repository constraints

- `ipeds_raw_rows` has primary key `(release_id, table_name, unitid)` (`supabase/migrations/20260509090000_ipeds_coverage_layer.sql:119`). Multi-row IPEDS tables (`GR`, `EF*A`, `S*_IS`, `EAP`) cannot be loaded into `ipeds_raw_rows`.
- `ipeds_current_facts_cache` refresh takes 65–71 seconds in production via `IPEDS_ADMIN_DATABASE_URL` (bypassing PostgREST's 8-second timeout), and the production Postgres host is ~2 GB.
- `HD2024`, `DRVGR2024`, and `DRVEF2024` are 1-row-per-UNITID tables; `scorecard_summary` already carries `historically_black`, `predominantly_black`, `hispanic_serving`, `grad_rate_pell`, `first_generation_share`, `avg_net_price`, and `earnings_10yr_median`.

### V1 architecture: checked-in generated dataset (zero new prod DB tables)

Following Quadfile's recipe precedent (`tools/ipeds/build_*_recipe.py` → `web/src/lib/*-recipe-data.ts`), v1 adds **zero Supabase migrations and zero new Postgres tables**:

```mermaid
flowchart LR
  A["NCES IPEDS releases (3 consecutive yrs)<br/>GR, EF*A, S*_IS, EAP, HD, DRVGR, DRVEF"] --> B["tools/ipeds/build_black_student_outcomes.py<br/>Pool 3 yrs, compute Wilson CIs, run audit gates"]
  C["scorecard_summary export / institution_directory<br/>(canonical school_id, PBI flag, Pell, net price)"] --> B
  B --> D["scratch/ipeds/bso-audit-report.json<br/>(reconciliation, N-tiers, segment flips)"]
  B --> E["web/src/lib/black-student-outcomes-data.ts<br/>(checked-in compact dataset, diffable in git)"]
  E --> F["/lenses/black-student-outcomes (ISR 3600s)<br/>Client shortlist table, CSV export, print view"]
```

- **Build script (`tools/ipeds/build_black_student_outcomes.py`):**
  - Reuses `tools/ipeds/download_release.py` (CSV ZIPs + `--access-fallback` via `mdbtools` with `release.json` provenance validation).
  - Keys public records by canonical `school_id` and `ipeds_id` (consistent with `tools/ipeds/README.md`).
  - **Automatic build gates** written to `scratch/ipeds/bso-audit-report.json`:
    1. ≥99% agreement (±1 percentage point rounding) between computed `GRTYPE=12 / GRTYPE=8` and `DRVGR{year}.GBA6RTBK` / `GBA6RTT` on non-imputed rows.
    2. ≥99% agreement (±1 percentage point) between `EF{year}A` (`EFALEVEL=2`) `EFBKAAT / EFTOTLT` and `DRVEF{year}.PCUENRBK`.
    3. Coverage check for `S{year}_IS` (`SISCAT=1`) and `EAP{year}` (`EAPCAT=21000`) across all in-scope 4-year degree-granting schools (`ICLEVEL=1`, `DEGGRANT=1`).
    4. Hard fail if OMB SPD-15 or schema changes introduce incompatible race/ethnicity categories across pooled years.
    5. Segment-change diff log flagging any school whose `HBCU` or `PBI` classification changed since the prior build.
    6. Canary assertions against a **neutral, Quadfile-chosen mixed fixture list** (public flagships, selective privates, liberal arts colleges, and an HBCU).
  - Annual refresh hooks into the existing monthly `ipeds-release-probe.yml` runbook (pulling a clean, reviewable git diff).
- **ISR & URL state convention (fixing rev 1's `/match` claim):**
  - For accuracy: `/match/page.tsx` avoids server-side `searchParams` so the route stays statically cached, and `MatchListBuilder.tsx` reads `?code=` client-side from `window.location.search` (scrubbed via `SENSITIVE_PARAMS`), while `/browse` uses `?schools=`.
  - For `/lenses/black-student-outcomes`, the page exports `revalidate = 3600`, **never reads server `searchParams`**, and uses **URL `#` hash fragments** (`#schools=slug1,slug2&target=slug1`) for shareable shortlist state so personal college lists are never transmitted in HTTP requests, server logs, or `Referer` headers. If a user arrives via a Compare handoff link (`/lenses/black-student-outcomes?schools=...`), client code imports the slugs on mount and immediately replaces the URL with the `#schools=...` fragment via `history.replaceState`.
- **CSV export (client shortlist CSV + optional static `/lenses/black-student-outcomes/data.csv`):**
  - Reuses `csvEscape` from `web/src/lib/spreadsheet.ts` (CWE-1236 formula-injection safe), `UTF-8` BOM, RFC 4180 CRLF.
  - Preserves the PRD 040/042 & [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) license contract: federal IPEDS/Scorecard values are U.S. public-domain records; Quadfile's compiled dataset schema, metadata, and methodology are licensed **CC BY 4.0** (`Link: <https://creativecommons.org/licenses/by/4.0/>; rel="license"`).
  - **Every row** includes `n_3yr`, `confidence_tier`, `med_school_flag`, `med_school_faculty_share`, `segment`, and per-metric vintage columns (`gr_cohorts`, `ef_year`, `hr_year`) so caveats survive when copied into spreadsheets.

---

## Accessibility & Security / Privacy

### Accessibility (WCAG 2.1 AA)

- **Native semantic table first:** `<table aria-describedby=...>`, `<th scope="col">` with `aria-sort="ascending|descending|none"`, and `<th scope="row">` for school names. No chart-only values; if visual bars are ever added in a later iteration, the chart must be `aria-hidden="true"` with DOM text labels (never SVG `<text>`-only) so content reflows cleanly at 200% zoom without duplicating screen-reader announcements.
- **Concise `aria-live` announcements:** Announce **one short line** on sort change (e.g., *"Sorted by Black students who graduate within 6 years, descending"*). Never announce full re-ranked row lists.
- **No auto-renormalizing sliders:** Cut in v1. If a composite is ever explored later, use radio-group presets with static weight labels.
- **Plain-English Product-layer copy:** Column headers use plain English (*"Black students who graduate within 6 years"*, *"Gap vs. all students"*, *"Black undergraduates"*, *"Black full-time faculty"*). Technical IPEDS codes (`GRTYPE`, `SISCAT`, `EAPCAT`) live only on `/methodology`.
- **Plain-English uncertainty:** Render Wilson intervals as *"81% (likely between 70% and 92%)"*, never `"81% ± 11 pts"`.
- **Colorblind-safe & palette-strict:**
  - Pinned target row pairs `--forest` (`#3f5b3a`) with a visible `Target` chip **and** `aria-current="true"` or visually hidden `(your target)` text in the row header.
  - Caution badges use `--ochre-ink` (`#765a24`) on `--paper` or `--paper-2` **only** — **never** on `--paper-3` (per `DESIGN_SYSTEM.md`), and never `--ink-4` for text. Avoid opaque abbreviations; spell out labels or wrap abbreviations in `<abbr>` / tooltip-free inline notes.
- **Separate HBCU/PBI semantics:** Dedicated `<section>` with its own `<h2>`, `<table>`, and explanatory `<caption>` (never a visual-only divider).
- **Keyboard & touch targets:** Full keyboard ARIA combobox for the lens-local typeahead, ≥44×44 px touch targets on add/remove/pin controls, tested with VoiceOver.
- **Realistic `@media print` stylesheet:** High-contrast ink-on-white layout hiding nav/search/buttons, setting `break-inside: avoid` on rows and cards, repeating `<thead>` across pages, and stamping print date + federal data vintages. **No "2-page PDF" promise** (a 20-school list + HBCU band + caveats + visit questions naturally flows across multiple readable pages).

### Privacy & Security (Non-Negotiable for Demographic Tools)

Families exploring Black student outcomes must never create a server or telemetry record linking them to race, ethnicity, or a personal college application list.

1. **Zero demographic collection:** Never ask for a user's race, ethnicity, or identity. No accounts, no cloud-saved lists.
2. **Verified hash-fragment telemetry scrubbing (fixes rev 1's Sentry/Analytics gap):**
   - URL fragments (`#schools=...&target=...`) prevent leakage to server logs, Vercel edge logs, Supabase logs, and HTTP `Referer` headers — **not** automatically to client-side telemetry, because Sentry's browser SDK reads full `window.location.href` for breadcrumbs and `request.url`, and `communityAnalyticsUrl` currently strips `url.hash` only on `/feedback`.
   - Furthermore, adding keys to `SENSITIVE_PARAMS` alone **fails** for `#schools=...` because `SENSITIVE_QUERY_RE` (`web/src/lib/sentry.ts`) anchors on `(^|[?&;])` and misses the first parameter after `#`.
   - **Mandatory implementation (ships in the same PR as Step 1):**
     - Strip `url.hash` completely — and scrub `schools`, `target`, and `w` query params — on **all `/lenses*` routes** inside **both** `communityAnalyticsUrl` (`web/src/lib/community-privacy.ts`) and `scrubSensitiveUrl` (`web/src/lib/sentry.ts`).
     - Add a unit test passing `https://www.quadfile.org/lenses/black-student-outcomes#schools=a,b&target=a` through both scrubbers and asserting that **zero** school slugs survive.
     - Confirm **Sentry Replay is disabled** on `/lenses*` routes (now and if Replay is ever enabled globally).
     - Test the live Vercel Analytics network payload on `/lenses/black-student-outcomes#schools=...` in staging/preview before launch to verify no fragment leaks.
3. **Zero-`school_id` typeahead & coarse events only:**
   - The lens-local typeahead must **not** call `trackSchoolSearchSelected` or emit any `school_id` (emit nothing, or at most `{ surface: "lens", result_count }`).
   - Page analytics record only coarse, non-joinable UI events (`lens_view`, `lens_csv_download`, `lens_print`). Never log school slugs, pinned targets, or `school_count` paired with a target flag.
4. **Strict client-side fragment parsing & headers:**
   - Cap total hash-fragment length at **2 KB** and decoded shortlist length at **25 schools**.
   - Whitelist decoded slugs strictly against the loaded static dataset (rejecting arbitrary strings, preventing injection or prototype pollution).
   - Keep OpenGraph / Twitter metadata strictly generic (never echoing a shortlist or target).
   - Set `<meta name="referrer" content="strict-origin-when-cross-origin">` explicitly on lens pages.
5. **Local persistence:** `window.localStorage` (fail-soft in private browsing) with a 1-click `"Clear my list"` button.

---

## Feasibility, Risks, Non-Goals & Kill Criteria

### Top risks & mitigations

| Risk | Severity | Why it's real | Mitigation |
| --- | --- | --- | --- |
| **Small-N cohort coverage outside selective schools** | High | Many liberal arts and regional 4-year colleges have small annual Black entering cohorts; Step 0 must measure how many schools land in `N < 30` vs. `30–89` vs. `≥ 90`. | 3-year pooling, plain-English Wilson intervals, never silently drop shortlist rows, evaluate coverage explicitly in Step 0 before writing UI. |
| **Medical-school faculty overlap** | High | Verified in `HD2024`: 210 four-year schools grant medical degrees and `S*_IS` has no non-medical split by race. | Quantify `EAPFTMED / EAPFT` in Step 0, display neutral inline disclosure badge, and exclude faculty from any composite (no composite in v1). |
| **Political / editorial framing sensitivity** | High | National rankings of "best colleges for Black students" invite bad-faith attacks and overstate 4 federal ratios. | Cut the national Explore ranking and default composite from v1; frame strictly as four source-dated federal records on a family's own shortlist; keep HBCUs/PBIs separate and *"What the numbers don't show"* permanent. |
| **Silent-failure modes across mixed vintages & flags** | Medium | Pooled `GR` cohorts sit beside single-year `EF`/`HR`; `PBI` (Scorecard) can lag `HBCU` (IPEDS); OMB SPD-15 will break race definitions before 2029. | Per-column vintage stamps in `<th>`; build-script segment-flip log; hard build failure on race-definition break across pooled years; per-row caveat columns in CSV. |
| **FTFT graduation scope excludes transfers & part-time** | Medium | At transfer-heavy regional publics, first-time full-time cohorts understate degree completion. | Disclose prominently in *"What the numbers don't show"* and show `DRVEF` transfer-in share in each school's expanded row. |
| **Client telemetry leaking shortlist fragments** | High | Sentry reads `window.location.href` and existing typeaheads emit `school_id`. | Dedicated lens-local typeahead, route-level hash stripping in both scrubbers with unit tests, Sentry Replay off, verified before launch. |

### Explicit non-goals (permanently cut or excluded from v1)

- **No default composite score, free weight sliders, or "score relative to my shortlist" min-max toggle.**
- **No national ranked Explore list in v1.**
- **No within-major (`C*_A`) CIP drawer (permanently cut, not deferred):** Single-digit 6-digit CIP counts are degree counts, not graduation rates; campus-visit questions answer this better, and major-level data belongs in [PRD 048](048-major-aware-match-list-builder.md).
- **No new production Postgres tables, `LensDefinition` abstraction, `/lenses` index page, or `/api/lenses` / MCP endpoints in v1.**
- **No "Import from my Match list"** (Match has no saved shortlist).
- **No campus-climate scores, crowdsourced reviews, cultural-center directories, accounts, or user-authored formula builders.**
- **No blending HBCUs/PBIs into non-HBCU/PBI tables.**

### Kill criteria

1. **Data-reconciliation & coverage kill gate (Step 0 Spike):** If `build_black_student_outcomes.py` fails ≥99% reconciliation (±1 pt) against `DRVGR{year}.GBA6RTBK` and `DRVEF{year}.PCUENRBK`, or if `S{year}_IS` + `EAP{year}` coverage falls below 90% of in-scope 4-year degree-granting schools, or if `N < 30` excludes too many mainstream 4-year schools to be useful, **stop and resolve before writing UI code**.
2. **90-day utility kill gate (Post-Step 1):** If `/lenses/black-student-outcomes` sees fewer than 50 shortlist interactions (or <5% shortlist engagement) and zero external counselor/press citations in its first 90 days, keep it maintained with annual IPEDS refreshes and **do not invest in Step 2 integrations, Postgres tables, MCP tools, or additional lenses**.

---

## Phased Rollout & Effort

Solo founder + AI estimates (focused calendar days):

| Step | Scope | Rough effort |
| --- | --- | --- |
| **Step 0: IPEDS Data Spike (scratch only)** | Download `GR`, `EF*A`, `S*_IS`, and `EAP` for 3 consecutive releases into `scratch/ipeds/`; write dry-run audit script; verify ≥99% reconciliation vs. `DRVGR`/`DRVEF`, exact school counts per N-tier, real pooled distributions, `S*_IS`/`EAP` coverage & HR reporting rules, Indiana (`66%` vs `68%`) & Morehouse (`2017` vs `2018`) cohort checks, and `EAPFTMED / EAPFT` shares across all 210 `MEDICAL = 1` schools. Evaluate Kill Gate #1. | **1–2 days** |
| **Step 1: Flagship Page & Checked-In Dataset (v1)** | Build `tools/ipeds/build_black_student_outcomes.py` → checked-in `web/src/lib/black-student-outcomes-data.ts` (neutral canary fixtures, SPD-15 & segment-flip checks); ship `/lenses/black-student-outcomes` (Compare shortlist handoff, zero-analytics lens-local typeahead, neutral 10-school sample starter, raw sortable 4-column table with per-column vintage stamps, plain-English Wilson ranges, med-school disclosures, expandable provenance row, separate HBCU/PBI `<section>` + `<table>`, permanent *"What the numbers don't show"* & campus-visit card, `@media print` stylesheet, caveat-preserving shortlist CSV); ship telemetry/Sentry fragment-stripping fixes + unit tests, `VOICE.md` & More-nav updates, and WCAG AA verification. | **3–4 days** |
| **Step 2: Post-90-Day Expansion (gated on Kill Gate #2)** | Add Black Student Outcomes as a column group (`view`) inside `ComparisonDossier` / Compare (aligned with [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md)'s Equity & Demographics view) and a compact non-ranked link block on `/schools/[school_id]`. Only if Lens #2 (**Pell & First-Gen Mobility**) is built or API/MCP demand warrants it: migrate to Postgres (`ipeds_demographic_yearly` + `school_lens_metrics` keyed by `ipeds_id`), extract `LensDefinition`, disclose `?schools=` request logging on `/privacy`, and ship MCP `evaluate_lens` with mandatory structured fields (`caveats[]`, `confidence_tier`, `n_3yr`, `vintage`, `do_not_rank_nationally: true`). | **TBD (gated)** |

### Complete group-lens landscape (verified against IPEDS, Scorecard & CDS)

Everything below stays **strictly backlog** until Step 1 clears Kill Gate #2 (90-day utility gate) and must not bloat v1's architecture. Auditing `IPEDS202425Tablesdoc.xlsx`, `HD2024.zip`, `IC2024.zip`, College Scorecard, and `schemas/cds_schema_2025_26.json` sorts every candidate student group into three distinct data tiers:

#### Tier A — Full outcome + representation lenses (federal + CDS parity with v1)

These groups have disaggregated 6-year graduation rates, gap vs. overall, and undergraduate enrollment share/headcount across all ~2,846 four-year degree-granting institutions (plus full-time faculty share for race/ethnicity and sex):

| Candidate lens | Verified data sources | Key differentiator & segmentation | Data caveats |
| --- | --- | --- | --- |
| **1. Black Student Outcomes *(v1 flagship)*** | IPEDS `GR` (`GRBKAAT`), `EF*A` (`EFBKAAT`), `S*_IS` (`HRBKAAT`), `EAP`, `HD.HBCU` (92 4-yr), Scorecard `PBI` | Shortlist-first raw 4-column table; HBCUs & PBIs in separate band. | Medical-school faculty (`HD.MEDICAL = 1`, 210 schools); FTFT only; small-N cohorts. |
| **2. Hispanic / Latino Student Outcomes** | IPEDS `GR` (`GRHISPT` / `DRVGR.GBA6RTHS`), `EF*A` (`EFHISPT` / `PCUENRHS`), `S*_IS` (`HRHISPT`), `EAP`, Scorecard `HSI` | **Zero new IPEDS tables** beyond v1's Step 0 downloads; HSIs segmented into their own band. | Same med-school faculty & FTFT caveats; OMB SPD-15 transition guard. |
| **3. International Students *(uniquely Quadfile)*** | IPEDS `GR` (`GRNRALT` / `GBA6RTNR`), `EF*A` (`EFNRALT` / `PCUENRNR`), `S*_IS` (`HRNRALT`) **+ CDS Section H6** (`H.601–H.606`: `INTL_NB`, `INTL_NN`, `INTL_RECD_N`, `INTL_AVG_D`) | Combines federal nonresident graduation & enrollment with the #1 question international families ask: **whether the school awards need-based or merit aid to international students and the average award**. | IPEDS `Nonresident` covers visa-holders only (excludes dual citizens/PR/DACA); CDS H6 covers CDS-filing schools only (~500–600 in `cds_fields`, needs deterministic gate). |
| **4. Pell & First-Gen Mobility** | IPEDS `GR*_PELL_SSL` (`PGCMBAC / PGADJCT` vs. `NRCMBAC / NRADJCT`), `SFA.PGRNT_P`; Scorecard `first_generation_share`, `$0–30k`/`$30–48k` net price, `median_debt_pell`, `earnings_10yr_median`; CDS `B4–B21` cross-check | Shows low-income completion gap alongside actual low-income net price and Pell borrower debt. | **No federal first-gen graduation rate or first-gen faculty share exists** — must be labeled plainly as *Pell recipients & first-generation share*, never conflating Pell with first-gen. |
| **5. Asian & Native Hawaiian / Pacific Islander (NHPI) Outcomes** | Raw `GR` (`GRASIAT`, `GRNHPIT`), `EF*A` (`EFASIAT`, `EFNHPIT`), `S*_IS` (`HRASIAT`, `HRNHPIT`), Scorecard `AANAPISI` / `ANNHI` | Unlike `DRVGR`/`DRVEF` (which lump Asian + NHPI into `AP`), raw tables **disaggregate Asian from NHPI** so NHPI disparities are not hidden. | NHPI cohorts hit `N < 30` at most mainland schools; must handle small-N suppression honestly. |
| **6. American Indian / Alaska Native Outcomes** | IPEDS `GR` (`GRAIANT` / `GBA6RTAN`), `EF*A` (`EFAIANT`), `S*_IS` (`HRAIANT`), `HD.TRIBAL = 1` (22 4-yr Tribal Colleges), Scorecard `NANTI` | Segments Tribal Colleges cleanly from non-tribal institutions. | Very high `N < 30` rate outside Western/Tribal institutions; verify shortlist coverage before building. |
| **7. Women & Men (Overall + STEM)** | IPEDS `GR` (`GBA6RTW` / `GBA6RTM`), `DRVEF.PCTENRW`, `S*_IS` faculty by sex, Scorecard `WOMENONLY`/`MENONLY`; pairs with PRD 048 `C*_A` (`CTOTALW`/`CTOTALM`) for STEM/CS/Engineering degree share | Supports both **Women in STEM** (female STEM share + female faculty) and **Men's Completion** (men trail women by 5–10 pts at many colleges). Separate single-sex colleges into their own band. | `C*_A` STEM share requires PRD 048's CIP shard pipeline; STEM definitions vary (use DHS/NSF CIP list explicitly). |

#### Tier B — Institutional-affiliation & support-infrastructure lenses (different data shape)

Federal and CDS data exist for these groups, **but measure institutional affiliation, benefit usage, or formal services — not student-identity demographics across secular campuses**:

| Candidate lens | What federal / CDS data actually has | What it does NOT have (hard boundary) | Best product shape |
| --- | --- | --- | --- |
| **8. Catholic & Religiously Affiliated Colleges** | `IC{year}.RELAFFIL` identifies **217** four-year Roman Catholic colleges (`RELAFFIL = 30`: Notre Dame, Georgetown, Boston College, Villanova, Fordham, Santa Clara, Gonzaga, Loyola, etc.), plus United Methodist (81), Baptist (57), Presbyterian (51), Lutheran (26), Friends/Quaker (7), LDS (4), etc. | **Zero student religious-identity data.** Cannot tell a family what % of students at Michigan or Penn are Catholic, or measure campus ministry / Newman Center vitality. | Institutional directory/filter lens ("Compare Catholic colleges") — **not** a secular-campus demographic lens. |
| **9. Veterans & Military-Connected Students** | IPEDS `SFAV{year}` (**exact undergrad Post-9/11 GI Bill recipients `UGPO9_N` & avg award `UGPO9_A`**, DoD Tuition Assistance `UGDOD_N`/`A`); `IC{year}` dedicated veteran POC (`VET3`, 1,916 4-yr schools), student veteran org (`VET4`, 1,039), DoD MOU (`VET5`), ROTC (`SLO5*` + CDS `F3`). | No veteran-specific graduation rate in IPEDS `GR` (VA GI Bill Comparison Tool tracks Yellow Ribbon caps and VA-specific outcomes separately). | Strong, differentiated federal lens pairing GI Bill scale with campus veteran infrastructure. |
| **10. Transfer Students** | `DRVEF` transfer-in count (`EFUGTRN`, `EFUGTRFT`); IPEDS Outcome Measures (`OM`: **explicit 6- and 8-yr completion rates for non-first-time/transfer cohorts**); CDS Section D (88 fields: transfer admit rate, credit limits, housing). | CDS Section D extraction quality is unaudited; `OM` requires new IPEDS table ingestion. | High-value lens for an audience ignored by mainstream rankings (requires `OM` ingestion + §D gates). |
| **11. Adult Learners (25+) & Part-Time Students** | `DRVEF` age 25–64 undergrads (`DVEF02`, `DVEF06`, `DVEF10`), part-time share (`EFUGPT`); `EF*D.RET_PCP` (part-time retention, already mapped); `IC.SLO7` (weekend/evening); IPEDS `OM` (explicit part-time completion rates). | Most selective residential schools have negligible adult/part-time populations. | Distinct regional/commuter audience; pairs naturally with `OM` if built for Transfer Students. |
| **12. Students with Disabilities *(thin federal data — caution)*** | `IC{year}.DISAB` / `DISABPCT` (exact % reported **only when >3%** of undergrads formally register with disability services — 1,303 of 2,846 4-yr schools; otherwise just `"3% or less"`), `IC.SLOB` / CDS `E.102` (119 4-yr CTP programs for intellectual disabilities). | No accommodation quality, LD/neurodivergence program depth, turnaround times, or disabled-student graduation rates. | **Too coarse for a standalone outcomes lens.** Better as a small context row + campus-visit questions. |

#### Tier C — Groups not measured by federal or CDS data (deferred; curated-infrastructure + partner path)

Consistent with Quadfile's source-authority rule (and [PRD 045](045-student-experience-and-staying-power.md)'s NSSE No-Go), Quadfile **will not scrape proprietary directories, fabricate religious/identity counts, or publish editorial climate letter grades**. At the same time, user signal confirms real family demand here — especially from Jewish families evaluating campus life alongside academics and cost.

**Why federal/CDS data cannot power these lenses:**
- **Jewish students:** Verified in `IC2024.zip`, `RELAFFIL = 80 (Jewish)` flags **39** four-year institutions, almost all rabbinical seminaries and yeshivas (e.g., *Jewish Theological Seminary, Ner Israel, Mirrer Yeshiva, Gratz College*). It misses the nonsectarian universities (Brandeis, Penn, Michigan, Tulane, WashU, Cornell, Maryland, etc.) where most Jewish undergraduates enroll. Neither IPEDS, College Scorecard, nor CDS collects student religious affiliation, Jewish faculty share, kosher dining, or campus climate. The widely cited population figures repeated by LLMs come from **Hillel International's College Guide** (~1,000 campuses), which consists of self-reported estimates submitted by local campus Hillel directors (not registrar counts, and noted by Brandeis's Cohen Center for Modern Jewish Studies as unstandardized across campuses).
- **Muslim, Hindu, Buddhist, and other religious communities:** Zero student-level religious data in IPEDS, Scorecard, or CDS, and virtually no mainstream undergraduate institutional coverage in `RELAFFIL`.
- **LGBTQ+ students:** Neither IPEDS nor Scorecard collects sexual orientation or gender identity (CDS Section B1's optional *"another gender"* row is sparsely reported and not an LGBTQ+ population count). The main benchmarking source (**Campus Pride Index**) is a third-party, opt-in nonprofit self-assessment.

**Best likely path if/when Tier C is pursued later (deferred — too expensive to maintain today):**
- **Curated primary-source infrastructure YAML (the `data/scholarships/` & `data/early-rounds/` playbook):** If a Tier C group is ever prioritized, the cleanest Quadfile-native design is a curated, source-linked git dataset scoped to verifiable institutional infrastructure rather than scraped population guesses or political letter grades — for example, for a focused set of ~75–100 campuses:
  - *Jewish campus life:* official university kosher dining status (linked directly to the school's dining page), official Hillel chapter / Chabad on Campus / OU-JLIC (20 named campuses) directory links, IPEDS `C*_A` Jewish/Judaic Studies & Hebrew degree counts, and direct links to each school's Hillel College Guide profile (plus Brandeis CMJS survey reports) with a plain-English explanation of how Hillel estimates differ from federal counts.
  - *LGBTQ+ / other faith communities:* parallel verifiable campus-policy / resource-center links (e.g., official gender-inclusive housing & resource-center pages, official campus Muslim/interfaith center & halal dining pages).
- **Optional nonprofit attribution partnership:** If pursued, pair curated infrastructure with direct outreach to authoritative nonprofits (**Hillel International**, **Brandeis CMJS / Berman Jewish DataBank**, **Campus Pride**) for explicit permission to display dated, clearly source-labeled third-party estimates linking straight back to their guides — never scraping, and keeping editorial/advocacy grades (e.g., ADL Report Card) and uncontextualized federal OCR Title VI counts out of Quadfile's own database.
- **Why deferred today:** Hand-verifying and keeping campus dining, center, and policy links fresh across religions and LGBTQ+ communities is high ongoing maintenance for a solo founder + AI compared to automated federal/CDS pipelines (Tier A–B). Until Tier A proves clear demand, Quadfile stays honest about the gap in `/methodology` and MCP `unmeasured_dimensions` and links families to primary guides (Hillel College Guide, Campus Pride Index).

#### Recommended post-v1 lens order (only if Step 1 clears Kill Gate #2)
1. **Hispanic / Latino Student Outcomes** — lowest lift (100% same IPEDS tables as v1; adds HSI band).
2. **International Students (Outcomes + CDS H6 Aid)** — highest unique moat; almost nobody pairs verified CDS H6 international aid with federal nonresident graduation rates cleanly.
3. **Pell & First-Gen Mobility** — broadest total family demand across income levels.
4. **Veterans & Military-Connected** or **Transfer Students** — high utility for underserved audiences once `SFAV` or `OM` is ingested.
5. **Tier C (Jewish / Religious / LGBTQ+ campus infrastructure)** — deferred until Tier A proves demand and maintenance bandwidth justifies curated `data/` records (ideally paired with nonprofit attribution partnerships).

#### Multi-lens & intersectional use (design principle for Step 2+, zero v1 bloat)

Real students rarely belong to a single category — a student may be **Black, Jewish, and LGBTQ+**, or **first-generation, Latina, and interested in STEM**, or **a veteran transferring from community college**. Even though v1 ships only `/lenses/black-student-outcomes`, the architecture must anticipate multi-lens use rather than locking families into siloed pages:

1. **One persistent shortlist across lenses:** Store the user's shortlist in one shared client-side Compare/Lens shortlist store so that when additional lenses land in Step 2+, switching or stacking lenses preserves the family's 2–25 schools automatically without re-entry.
2. **Stackable views, never a combined score:** In Step 2+, a student should be able to view multiple lenses on the **same shortlist** (e.g., Black Student Outcomes + Pell & First-Gen Mobility, plus clearly labeled external pointers like Hillel College Guide and Campus Pride Index for Tier C identities) as **separate, source-dated bands or column groups** — never blended into a single score.
3. **Explicit statistical boundary on intersectionality:** Federal records report most categories separately, not cross-tabulated:
   - IPEDS `GR`, `EF*A`, and `S*_IS` **do** cross-tabulate **Race × Sex** (e.g., `GRBKAAM` / `GRBKAAW` for Black men vs. Black women — Step 0 can check whether expanded-row gender splits survive the `N >= 30` guardrail, since splitting halves `N`).
   - IPEDS does **not** cross-tabulate **Race × Pell**, **Race × Transfer**, or any federal outcome × religion/LGBTQ+ identity. Whenever multiple lenses are stacked, display a plain-English note: *"Federal records report these groups separately, not combined, and do not track religious or LGBTQ+ identity."*
4. **Compounded privacy rule (non-negotiable):** A combination of stacked lenses (e.g., Black + Jewish + LGBTQ+ + 15 schools) is a uniquely identifying behavioral fingerprint of a minor's intersecting identities. Active lens combinations must live strictly client-side (browser `localStorage` and scrubbed `#` URL fragments), and **analytics must never log multi-lens combinations together** (never emit an array or tuple of active lenses in one event).

---

## Decisions Resolved in Rev 2

| Question from rev 1 | Rev 2 decision |
| --- | --- |
| Composite score on by default vs. opt-in? | **No composite in v1.** Raw 4-column sortable table sorted by Black 6-year graduation rate descending. |
| Normalization anchor pool (`P5`–`P95`)? | **Moot without a composite.** If an opt-in outcomes-only composite is ever revived, publish real pooled anchors from the Step 0 spike. |
| Faculty metric scope (`SISCAT = 1` vs. tenure-line)? | **All full-time instructional staff (`SISCAT = 1`)** to match College Navigator 1:1; tenured/tenure-track (`SISCAT = 200 + 300`) in expanded row, no toggle. |
| Serving store for v1? | **Checked-in generated dataset** (`web/src/lib/black-student-outcomes-data.ts`), zero new prod Postgres tables. Revisit Postgres only for Lens #2 / API. |
| Route & naming vs. PRD 046? | **`/lenses/black-student-outcomes`** (no `/lenses` index page yet). PRD 047 owns **lens**; PRD 046 uses **view** for Compare column presets. |
| Empty-state sample shortlist? | **Yes — a neutral, Quadfile-chosen mixed sample** (public flagships, selective privates, LACs, and an HBCU), never any real student's list. |
