# PRD 048: Major-aware Match list builder

**Status:** Draft rev 2 (2026-12-09) — revised and anonymized after Opus 5.5 review. Nothing built.
**Created:** 2026-12-09
**Author:** Anthony Showalter
**Related:** [PRD 016](016-academic-positioning-card.md) (academic positioning card), [PRD 017](017-match-list-builder.md) (Match list builder), [PRD 021](../ARCHITECTURE.md) (IPEDS federal baseline), [PRD 024](024-share-button.md) (Share button & privacy), [PRD 026](026-guided-college-discovery.md) (guided discovery & IPEDS `C2024_A` spike), [PRD 041](041-school-page-trends-and-insights.md) (school trends), [PRD 045](045-student-experience-and-staying-power.md) (campus life & staying power), [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) (shortlist dossier & MCP expansion — waits on PRD 048's 6-digit CIP layer before shipping `get_school_programs`), [PRD 047](047-custom-lenses-and-black-student-outcomes.md) (custom lenses & Black student outcomes), [`web/VOICE.md`](../../web/VOICE.md), [`web/DESIGN_SYSTEM.md`](../../web/DESIGN_SYSTEM.md)

---

## What changed in rev 2 (Opus 5.5 review)

Rev 1 was audited against the live codebase, the production `/match` school set, and the real NCES `C2024_A` bachelor's completions dataset. That audit forced five structural simplifications and corrections:

1. **Static 2-digit CIP shards replace the v1 DB + API backend.** Measured against `C2024_A` (`AWLEVEL = 5`, all 2,440 U.S. bachelor's-granting UNITIDs, first + second majors + CIP `99` denominator), the entire national matrix is **827 KB raw / 258 KB gzipped**, and **31 KB gzipped at most** per 2-digit CIP shard (`52` Business). Rev 2 ships **zero Supabase migrations, zero RLS policies, zero `/api/match/programs` route handler, and zero CDN cache-key abuse surface** in v1.
2. **Default to highlight-first, not exact-CIP filter.** An empirical `C2024_A` check showed that an exact-match default for Sport Management (`31.0504`) drops UNC Chapel Hill (`0` under `31.0504`, `295` under `31.0501`) and Indiana Bloomington (`0` under `31.0504`, `399` under `31.0505`), while hiding adjacent-major target schools (Duke, Penn, Stanford, USC). Rev 2 defaults to **"Show all schools, mark matches"** + a **"Related fields"** checkbox that labels the actual matched program title; **"Only schools with this major"** becomes an opt-in secondary toggle.
3. **Curated concept list narrowed from 60–100 to ~20 hand-verified concepts.** Every concept in `data/majors/concepts-v1.json` ships with a recorded filing check against real `C2024_A` data. All 1,159 active bachelor's CIP-2020 titles remain directly searchable.
4. **Plain-English family UI (`VOICE.md`), fixed a11y/form traps, and trimmed v1 scope.** Raw CIP codes and federal jargon ("IPEDS", "Title IV") move out of family-facing dropdowns and rows into tooltips, CSV, and `/methodology`. Share-code v2 (BigInt), home-state sticker price, Scorecard Field of Study, "Program size" sort, and multi-major selection are cleanly deferred—bringing v1 execution down to **< 0.5 day (PR 1) + ~1 week (PR 2)**.
5. **Broader `/match` rankability and CDS staleness gaps separated out, and user context anonymized.** The audit surfaced 83 unrankable loaded schools (not only test-blind campuses) plus stale CDS records (Syracuse 2021–22, Morehouse 2023–24) as separate discovery/extraction follow-ups. All origin context has been anonymized for public-repo hygiene.

---

## 1. Origin & Problem Statement

### The user signal
User feedback from a parent testing `/match` for a student targeting Sport Management and Sport Analytics across a 15-school shortlist surfaced an immediate trust gap: after typing a target major into the form, the parent could not tell whether—or how—`Intended major` affected the ranked list.

They were right to be confused. Today `/match` ships **two placebo inputs** in `web/src/components/MatchListBuilder.tsx`:

1. **`Intended major`** (`MatchListBuilder.tsx:210–211`): a free-text input saved to `localStorage` (`cdfyi.matchProfile.v1`) and logged as `has_major: boolean` to Vercel Analytics (`MatchListBuilder.tsx:152,162`), **yet `rankMatchSchools()` (`web/src/lib/list-builder.ts:266`) never reads it**, `savecode.ts` never encodes it, `SchoolListItem.tsx` never renders it, and the UI never tells the user it is ignored. Worse, `/methodology/positioning/page.tsx:113` already states that intended major is *not* used because CDS does not publish major-level bands—meaning the live form directly contradicts Quadfile's own methodology page.
2. **`Student home state`** (`MatchListBuilder.tsx:204–208`): a 2-letter text input with helper copy *"Used for residency context, not school location."* It saves to `localStorage` and logs `has_state` (`:161`), **yet nothing in `list-builder.ts`, `positioning.ts`, or `SchoolListItem.tsx` reads or displays it.**

A placebo form field is worse than a missing feature: it erodes trust in a product whose core promise is radical transparency (*"Every figure sourced and dated"*).

### Why naive "exact major filtering" fails real families
In real college searches—for example, a 15-school shortlist built around Sport Management and Sport Analytics alongside quantitative and business fallbacks—families combine four distinct target patterns:

| Target pattern | Illustrative universities | What the family is actually doing |
|---|---|---|
| **Dedicated named program** | Michigan (Sport Management), Syracuse (Sport Analytics / Sport Management), UNC Chapel Hill (Sport Administration), Rice (Sport Analytics / Sport Management), Indiana Bloomington (Sport Marketing & Management) | Targeting schools with dedicated undergraduate sports degrees and meaningful graduating cohorts. |
| **Adjacent major + minor / campus lab** | USC (Business / Econ / Psych + Sports Analytics minor), Penn (Behavioral Econ + sports analytics lab), WashU (BSBA + Business of Sports minor), Indiana (Business Analytics / Data Science with sports specialization) | Pairing a broader quantitative or business major with a sports minor, track, or research initiative. |
| **Pure adjacent major** | Duke (Econ / Psych), UCLA (Psych / Pre-Business Econ), Northwestern (Econ / Psych), Stanford (Econ / Psych), Boston College (Business), Vanderbilt (Psych / HOD), Morehouse (Business Admin) | Keeping high-fit schools on the list even when no dedicated sports degree exists. |
| **Separate-college / direct-admit selectivity** | Michigan Ross, USC Marshall, Penn Wharton, UNC Kenan-Flagler, Indiana Kelley, BC Carroll, WashU Olin | Applying to undergraduate business, CS, engineering, or nursing schools whose admit rates and score bands differ sharply from campus-wide CDS numbers. |

### What Quadfile's empirical `C2024_A` & `/match` corpus audit revealed
Before committing to a filter design, we ran an empirical check against NCES `C2024_A` (`AWLEVEL = '5'`, bachelor's completions, modified 2025-09-21) and the live `/match` school population (`school_browser_rows`, `year_start >= 2024`, `sub_institutional is null`; 574 loaded schools, 491 rankable):

| Benchmark university | `31.0504` (Sport & Fitness Admin/Mgmt) | Nearest sport-related CIP checked (`31.05xx`, `30.70xx`, `30.71xx`, `27.05xx`) | Survives an exact `31.0504` filter on `/match`? |
|---|---|---|---|
| **University of Michigan** | 166 first majors | `31.0505` (121) | Yes |
| **Rice University** | 24 first majors (+ 8 second majors) | — | Yes |
| **UNC Chapel Hill** | **0** | `31.0501` (295) | **No** |
| **Indiana University Bloomington** | **0** | `31.0505` (399) | **No** |
| **Syracuse University** | 96 first majors | `31.0505` (51) | **No — absent from `/match` (latest CDS is 2021–22)** |

Two lessons came directly out of that audit:
1. **Institutions file comparable degrees under different 6-digit CIPs.** Across `/match`, `31.0504` matches 137 rankable schools (nationally: 500 schools under `31.0504`, 29 under `31.0508`, 35 under `31.0599`). Computer Science shows the same split: among `/match` schools, `11.0701` has 320 schools while `11.0101` has 235. An unverified exact-CIP filter silently drops flagship programs like UNC and Indiana.
2. **Where Quadfile's real differentiation lives.** Mainstream tools already offer a major dropdown. What Quadfile can uniquely deliver—without fabricating probabilities—is:
   - **Real graduate counts at each school, with a visible federal year** (`166 graduates in 2023–24`),
   - **Honest absence semantics** (*"No 2023–24 graduates reported in this major"*, never *"Not offered"*), and
   - **A hard, stated boundary** that major selection never alters campus-wide academic fit or admit rates.

---

## 2. PR 1 — Phase 0 Immediate Trust Fix (< 0.5 day)

Do not leave placebo fields live while the static-shard major feature is built. Ship PR 1 immediately with zero database migrations:

1. **Remove both placebo inputs from `MatchListBuilder.tsx`:**
   - Remove the `Intended major` input (`:210–211`) and `Student home state` input (`:204–208`).
   - Stop logging `has_major` and `has_state` in `trackEvent` (`:161–162`).
   - Keep passive backward-compatible parsing of `intendedMajor` and `state` in `localStorage` (`cdfyi.matchProfile.v1`) so returning browsers never throw.
2. **Add the campus-wide scope line** above the results list (aligning `/match` with `/methodology/positioning/page.tsx:113`):
   > *"Schools are grouped using campus-wide test scores and admit rates from each school's Common Data Set."*
3. **Add a spreadsheet formula-prefix guard to `csvValue()` (`web/src/lib/list-builder.ts:324`):**
   - Today `csvValue()` escapes quotes/commas/newlines only. Prefix string values starting with `=`, `+`, `-`, or `@` with a single quote (`'`), skipping numeric values, closing a pre-existing CSV formula-injection gap before any user-driven major labels enter exports.
4. **No dead chrome or feature flags:** Do not render a disabled "coming soon" box or gate PR 2 behind a feature flag. Re-introduce `Intended major` only in PR 2 when it visibly annotates the list.

---

## 3. Data & Epistemology (What Major-Aware Match Can Honestly Prove)

Every major signal on `/match` must trace to an official federal or school-published record with its vintage visible.

### 3.1 Program availability & scale — IPEDS Completions (`C2024_A`, 6-digit CIP)
- **Source:** NCES IPEDS Completions Survey (`C2024_A`, 2023–24 bachelor's awards; refreshed annually via the existing IPEDS release probe). Validated in this repo by PRD 026's discovery spike and our 2026-12-09 `C2024_A` audit (307,707 raw rows → 104,090 bachelor's rows → 83,286 rows with `CTOTALT > 0` across **1,159 active 6-digit CIPs** and **2,440 U.S. bachelor's-granting UNITIDs**).
- **Slice:** `AWLEVEL = '5'` (Bachelor's degree). Exclude `CIPCODE = '99'` (grand total) from program entries, and store `CIPCODE = '99'` (`MAJORNUM = '1'`) as each school's bachelor's denominator (`total`).
- **First vs. second majors (`MAJORNUM`):** Store `[first, second]` per `(ipeds_id, cip_code)`.
  - **Display primary count from first majors (`MAJORNUM = '1'`):** e.g., `166 graduates in 2023–24` (with class share `first / total` where `total > 0` available in detail/tooltip).
  - **Use second majors (`MAJORNUM = '2'`) for availability only—never sum them across a multi-CIP concept.** Across `/match` schools, 762 of 11,966 second-major `(school, CIP)` pairs have zero first-major awards; checking `first > 0 || second > 0` prevents false negatives at double-major-heavy schools without double-counting a student who double-majors across two CIPs inside the same concept (e.g., CS + Data Science). When `first === 0 && second > 0`, display e.g. `8 second-major graduates in 2023–24`.
- **Honest absence semantics:** Zero reported completions in `C2024_A` means *"no bachelor's degrees were reported under this CIP code in 2023–24."* It does **not** prove the school lacks the subject—programs can be newly launched (~4-year IPEDS lag until the first graduating cohort), filed under a neighboring CIP, or offered as a minor/concentration. UI copy must always say **"No 2023–24 graduates reported in this major"**, never **"Not offered."**

### 3.2 Why IPEDS `C*_A` beats CDS Section J
We audited `schemas/cds_schema_2025_26.json` Section J (`J.180`–`J.220`):
- CDS Section J reports only coarse **2-digit CIP percentages** (e.g., `31 Parks, recreation, leisure, fitness, and kinesiology`, `52 Business/marketing`), cannot distinguish Sport Management (`31.0504`) from Exercise Science (`31.0505`), provides no graduate headcount, and has uneven extraction completeness.
- **Decision:** Use **IPEDS `C*_A` (6-digit CIP)** as the sole source for `/match` major availability and scale. Keep CDS Section J on school CDS year pages and as an offline QA cross-check only.

### 3.3 Curated Concept Map (`data/majors/concepts-v1.json`) — ~20 Hand-Verified Concepts
Raw NCES CIP-2020 titles are bureaucratic (*"Sport and Fitness Administration/Management"*), and a single student phrase often spans multiple 6-digit CIPs (e.g., Computer Science splits heavily across `11.0701` [320 `/match` schools] and `11.0101` [235 `/match` schools]).

Rather than writing 60–100 unverified concepts on the first pass, v1 ships **~20 hand-verified high-volume undergraduate concepts** in `data/majors/concepts-v1.json`, layered over all **1,159 active bachelor's CIP-2020 titles**:

- **Initial ~20 concepts:** Computer Science, Business Administration, Finance, Accounting, Economics, Nursing, Biology, Psychology, Neuroscience, Mechanical Engineering, Electrical & Computer Engineering, Civil Engineering, Data Science, Sport Management, Kinesiology / Exercise Science, Communications, Political Science, Education, Architecture, Performing Arts / Film — plus **non-CIP guidance rows** (`Pre-med`, `Pre-law`, `Pre-dental`, `Pre-vet`, `Undecided`) that surface clickable chips for common underlying degree concepts instead of dead-ending.
- **Mandatory filing-check audit trail (same discipline as `data/discovery/ontology/v1.json`):** Every concept in `concepts-v1.json` must include a recorded `filing_check` block documenting:
  1. The top-N U.S. institutions in the concept's 4-digit CIP group that report `0` under the concept's direct 6-digit CIPs,
  2. Verification of where those institutions actually file (or why they belong in `related_cips` rather than `direct_cips`), and
  3. Reviewer date and rationale committed directly in `concepts-v1.json`.
- **Related-field resolution:** Each concept defines explicit `direct_cips` and `related_cips` (including 4-digit siblings where appropriate, e.g., Sport Management direct `{31.0504, 31.0508}` and related `31.05xx` + curated adjacent Business/Data Science/Economics). For any raw 6-digit CIP selected outside the ~20 concepts, "Related fields" automatically expands to its **4-digit CIP sibling group** (e.g., `31.0504` → all `31.05xx`).

### 3.4 Honest Admissions Selectivity Boundary (Non-Negotiable)
Common Data Set sections C.1 and C.9 publish **campus-wide** admit rates and score bands (`/match` explicitly excludes `sub_institutional` filings at `queries.ts:1530`). Neither CDS nor IPEDS publishes major-level admit rates or score bands.

Therefore, `/match` **MUST NEVER**:
- Compute or display a "major-adjusted admit rate," "CS penalty," or separate business/engineering school fit tier.
- Move a school between `Strong academic fit`, `In range`, and `Below range` when a major is selected.

Instead, `/match` **MUST**:
1. **Visually and textually separate campus-wide academic fit from federal degree counts.**
2. **State plainly at the top of the results panel how the major factored in:**
   > *"491 schools ranked by campus-wide test scores and admit rates (CDS). 137 have recent graduates in Sport Management (Federal degree counts, 2023–24)."*
3. **Show a persistent `direct_admit_caution` banner** in natural reading order right above the results list for ~6 curated high-impact concepts (`Computer Science`, `Nursing`, `Business / Finance / Accounting`, `Engineering`, `Architecture`, `Performing Arts / Film`):
   > *"Admissions note: Many universities admit Computer Science applicants to a separate college or capped major that is more selective than the campus-wide admit rate shown below."*
4. **Update `/methodology/positioning`** (`web/src/app/methodology/positioning/page.tsx:113`) with **two concise sentences** stating that selecting an intended major annotates recent federal bachelor's degree counts and never modifies campus-wide academic fit or admissions outlook.

---

## 4. Student & Parent UX (Plain-English, Highlight-First)

All UI follows [`web/DESIGN_SYSTEM.md`](../../web/DESIGN_SYSTEM.md) ("paper, ink, and one quiet green", tabular mono numerals, `.cd-chip`, `.rule`, no blue, no drop shadows) and [`web/VOICE.md`](../../web/VOICE.md) (plain everyday English on family-facing views; analytical codes and federal program labels belong in tooltips, CSV, and `/methodology`, never in parent-facing dropdowns or row copy).

### 4.1 Placement, Score Gate & Searchable Major Combobox
- **Placement & score gate:** Keep the major combobox inside the left `Student profile` panel and **keep the existing `hasScoreInput` score gate** (`MatchListBuilder.tsx:111`). Score-free browsing by major belongs to `/discover` (PRD 026), not `/match`.
- **React state (not `FormData`):** Manage major selection and related-fields state in React state cleanly decoupled from `onFilterChange`'s `FormData` parsing.
- **Input placeholder:** `Search a major (e.g., Sport Management, Nursing, Economics)` with a visible `×` clear button when selected.
- **Autocomplete ranking:** Matches curated concept labels, aliases (e.g., `"sports analytics"` → `Sport Management` + `Data Science`), and all 1,159 CIP-2020 titles; ranked by exact concept/alias → prefix → token match → national college count descending.
- **Dropdown option anatomy (plain English, no raw CIP codes):**
  - Line 1 (sans, `--ink`): Plain-English label (e.g., **Sport Management**)
  - Line 2 (mono, `--ink-3`, 11px): **`500 colleges`** (or **`312 colleges`** for single-CIP raw items — never `CIP 31.0504` in family-facing options; raw CIP code is available in tooltip/info and CSV).
- **Non-CIP guidance rows:** Typing `"pre-med"`, `"pre-law"`, `"pre-dental"`, `"pre-vet"`, or `"undecided"` shows a non-blocking helper row inside the listbox with 1-click chips for common degree concepts (e.g., *"Pre-med is an advising track, not a bachelor's major. Common majors: Biology, Biochemistry, Chemistry, Neuroscience."*).

### 4.2 Highlight-First Default + Related Fields + Opt-In Filter
When a major is selected:
1. **Default behavior — Highlight-First (`Show all schools, mark matches`):**
   - Every rankable school stays visible in its academic-fit tier so families never silently lose adjacent-major or minor-track schools (Duke, Penn, Stanford, USC, WashU) or programs filed under neighboring CIPs (UNC, Indiana).
2. **`Include closely related fields` checkbox (off by default, paired with a real `<label>`):**
   - Expands annotations to the concept's `related_cips` (or the 4-digit CIP sibling group for raw CIPs).
   - **Always names the actual matched program title** on the row so families can judge relevance immediately—e.g., **`Related: Exercise Science · 399 graduates in 2023–24`** (never an opaque `"Related"` badge).
3. **Opt-in filter (`Only schools with this major`):**
   - Kept strictly opt-in as a secondary toggle (or fast-follow immediately once annotations prove out). When rendered alongside highlight mode, use a native `<fieldset>` + `<legend>` with two radio buttons (`Show all schools, mark matches` [default] / `Only schools with this major`), never a custom div-based segmented control.
4. **Compact results header transparency note:**
   - *"Federal degree counts, 2023–24. Minors, concentrations, and newly launched programs aren't included."* (With a subtle info trigger showing the underlying IPEDS `C2024_A` table name and active CIP code(s) for power users and counselors.)

### 4.3 Results Row Display (`SchoolListItem.tsx`)
`SchoolListItem.tsx` already carries five metric slots plus badges (`:84–115`), which wraps tightly at 320px. Do **not** add another metric column. Instead, render major evidence on **its own dedicated full-width line directly under the school name**:

- **Direct match row:**
  - Outline `.cd-chip` (`Has this major`) + plain-English evidence: **`Sport Management · 166 graduates in 2023–24`** (class share e.g. `2.0%` in detail/tooltip; reserve solid `.cd-chip--forest` for single-point emphasis rather than repeating solid green across 137 rows).
- **Related-field match row (when `Include closely related fields` is checked and no direct match exists):**
  - Outline `.cd-chip` (`Related major`) + actual matched program title and count: **`Related: Exercise Science · 399 graduates in 2023–24`** (showing the largest matching related program, plus `+2 related` if multiple).
- **Non-matching row (in highlight mode):**
  - Quiet tertiary mono caption (`--ink-3`): **`No 2023–24 graduates reported in this major`** (never red, never *"Not offered"*, no raw CIP code).
- **Shard load error state (never silent):**
  - If the static shard fetch fails, render a clear inline error banner (*"Couldn't load federal degree counts right now. Try again in a moment."*) and omit row-level major annotations—**never** treat a failed fetch as an empty map that stamps *"No 2023–24 graduates reported"* onto every school.

### 4.4 Minimal CSV Export (`rankedSchoolsCsv` in `web/src/lib/list-builder.ts`)
Keep v1 CSV additions lean (2 columns when a major is active, not 10):
- `major_match`: `has_major` | `related_major` | `no_graduates_reported`
- `major_grads_2024`: integer first-major graduate count for the matched program (or blank when none reported)

*(Optional metadata columns like matched CIP code and second-major count can be added later if counselor feedback asks for them; formula-prefix escaping ships in PR 1.)*

### 4.5 Share Code & `localStorage` Behavior (Deferring Share-Code v2)
- **v1 storage:** Store the selected major inside `cdfyi.matchProfile.v1` in `localStorage` as `major?: { conceptId?: string; cip?: string; includeRelated?: boolean; mode?: "highlight" | "filter" }`. **Validate on read:** if a stored `conceptId` or `cip` is unknown or retired, ignore it cleanly rather than throwing.
- **Share link disclosure (required in v1):** Today `savecode.ts` packs GPA, SAT, ACT, scale, and version into 6 Base32 characters (26 of 30 bits used, 4 bits spare). In v1, **do not build a 54-bit BigInt `v2` share code.** Keep `v1` share codes unchanged, keep the accurate share notice (*"Anyone with this link can open this Match profile"*), and add an explicit line whenever a major is active:
  > *"Major isn't included in this link."*
- **Fix the `localStorage` overwrite bug when opening a shared link:** Today `decodeProfileCode` in `MatchListBuilder.tsx:93–97` overwrites the entire saved `localStorage` profile, which would wipe a viewer's saved major whenever they open someone else's link. When loading a shared `?code=`, preserve the viewer's existing local `major` state (or keep shared-code view state ephemeral until the user edits or saves).
- **Honest privacy framing:** Base32 share codes are **reversible public encoding, not privacy or encryption**—anyone with the code can decode GPA, SAT, and ACT, and `?code=` already appears in request logs. Encoding additional fields into a single code is a UX convenience (one short code to paste), never a privacy protection.
- **Simpler future path if demand proves out (deferred, zero BigInt):** Rather than a 54-bit BigInt layout (which overflows JS's 32-bit bitwise ops and 53-bit `Number.MAX_SAFE_INTEGER`), append an optional 2–3 character suffix (`K9F-3XQ-M4`) carrying a compact concept index (≤ 1,024 concepts = 10 bits) plus mode/related flags, decoded independently with standard 32-bit math while leaving `v1` codes untouched.

---

## 5. Architecture, Measured Bundle Budget & Silent-Failure Guards

### Why static 2-digit CIP shards win for v1
Measured directly against `C2024_A.csv` (`AWLEVEL = '5'`, compact JSON `separators=(',',':')`, gzip level 9):

| Scope | Row count | Raw JSON | Gzipped |
|---|---|---|---|
| Current `/match` schools (574 loaded; 491 rankable), first majors only | 26,872 (491 rankable) | 273 KB | **87 KB** |
| **All 2,440 U.S. bachelor's UNITIDs**, first + second majors + CIP `99` denominator | 83,286 non-zero rows | 827 KB | **258 KB** |
| **Sharded by 2-digit CIP (38 static JSON files)** — largest shard (`52` Business) | — | — | **31 KB max** |

*(Note: In rev 1, we cited Next.js's 2 MB Data Cache limit from `queries.ts:114`. That comment applies to crosswalk tuples, whereas `fetchMatchBuilderSchools` uses React `cache()` (`queries.ts:1,1492`), not `unstable_cache`. The real reason to keep completions out of the initial RSC payload is keeping first-paint HTML fast and light on mobile—and static 2-digit shards do that with zero backend infrastructure.)*

```mermaid
flowchart TD
  subgraph Build["Annual Offline Build (IPEDS Release Probe)"]
    C2024["IPEDS C2024_A.csv<br/>AWLEVEL=5, all 2,440 bachelor's UNITIDs"] --> GEN["tools/ipeds/build_major_shards.py"]
    CONCEPTS["data/majors/concepts-v1.json<br/>~20 verified concepts + filing checks"] --> GEN
    GEN --> CAT["web/public/data/majors/catalog-v1.json<br/>~20 concepts + 1,159 CIP-2020 titles"]
    GEN --> SHARDS["38 static shards<br/>web/public/data/majors/{cip2}.json<br/>(max 31 KB gzipped)"]
  end

  subgraph Runtime["Runtime (/match — Zero New DB / API)"]
    RSC["/match RSC (ISR 3600s)<br/>574 schools with ipedsId"] --> CLIENT["MatchListBuilder.tsx"]
    CAT -. "Lazy fetch on combobox focus (CDN)" .-> CLIENT
    SHARDS -. "Lazy fetch 1-N shards on major select (CDN)" .-> CLIENT
    CLIENT --> MERGE["Pure TS client join on ipedsId<br/>1-2 ms in memory"]
  end
```

### Build pipeline & static artifact contract
1. **Generator (`tools/ipeds/build_major_shards.py`):**
   - Reads NCES `C2024_A.csv` and `data/majors/concepts-v1.json`.
   - Keys every shard by **all 2,440 U.S. bachelor's UNITIDs** (canonical 6-digit zero-padded string matching `MatchBuilderSchool.ipedsId`, which all 574 currently loaded `/match` schools already carry at `list-builder.ts:26`). Keying by all UNITIDs ensures newly added `/match` schools never silently show "no graduates reported."
   - Outputs:
     - `web/public/data/majors/catalog-v1.json`: `meta` (`dataYear: 2024`, `sourceTable: "C2024_A"`, `cipTaxonomyVersion: "CIP-2020"`), ~20 curated concepts (id, label, aliases, `directCips`, `relatedCips`, `directAdmitCaution`, national college count), non-CIP guidance rows, and all 1,159 active 6-digit CIP-2020 titles + national college counts.
     - `web/public/data/majors/{cip2}.json` (38 files): `meta` + `totals` (`{ [ipedsId]: bachelorsTotal }`, or a single tiny `totals-v1.json` shared across shards so totals aren't duplicated 38 times) + `cips` (`{ [cip6]: { [ipedsId]: [first, second] } }`).
   - Asserts `cip_taxonomy_version == "CIP-2020"` and verifies expected row counts, CIP `99` denominator integrity, and a CS multi-CIP fixture (`11.0701` + `11.0101`) in unit tests.
   - Wired into the annual IPEDS release probe workflow (`ipeds-release-probe.yml` / runbook).
2. **Zero new backend attack surface or takedown exposure:**
   - No Supabase migrations (`ipeds_raw_rows` remains untouched; its `(release_id, table_name, unitid)` PK is single-row-per-school and never shoehorned).
   - No `/api/match/programs` route handler, eliminating CDN cache-key miss amplification against the ~2 GB production database.
   - **No new ADR 0008 takedown exposure:** client-side annotation only attaches public federal counts to schools `/match` already rendered from its takedown-filtered query.

### Silent-failure traps explicitly designed out
| Trap | Prevention in v1 |
|---|---|
| **Double-counting across multi-CIP concepts** | Sum `first` (`MAJORNUM = 1`) across a concept's direct CIPs for display; never sum `second` (`MAJORNUM = 2`) across CIPs. Use `second > 0` only as an availability fallback when `first === 0`. |
| **Swallowed fetch error looks like "no graduates"** | Explicit `shardError` UI state showing *"Couldn't load degree counts"*—never default a failed fetch to `{}`. |
| **Parent/child multi-campus reporting** | Spot-check major multi-campus systems (e.g., Penn State, University of South Carolina system) before launch. If a school lacks a CIP `99` denominator (`total` missing or `0`), treat share as unknown and omit `%` rather than rendering `0%` or `NaN`. |
| **CIP taxonomy drift** | Embed `cipTaxonomyVersion: "CIP-2020"` in generated JSON and assert expected CIP structure in `build_major_shards.py` tests. |
| **Stale concept ID in `localStorage`** | Validate `conceptId` / `cip` against `catalog-v1.json` on load; discard unknown values silently without throwing. |

### Performance budget
| Operation | Path | Payload | Target p95 |
|---|---|---|---|
| Initial `/match` load | Static/ISR RSC (`revalidate = 3600`, no `searchParams`) | **+0 bytes** | Unchanged |
| Autocomplete catalog | Static CDN `/data/majors/catalog-v1.json` (lazy fetch on combobox focus or restored `localStorage` major) | ~25–35 KB gzipped | < 50 ms |
| Major selection | Static CDN `/data/majors/{cip2}.json` (1 shard for single-2-digit concepts; 2–3 tiny shards only when "Related fields" crosses 2-digit prefixes, cached in memory) | **2–31 KB gzipped** | < 60 ms |
| Client join & render | Pure TS lookup over 491 rankable schools in memory | 0 bytes | < 2 ms |

---

## 6. Accessibility, Security & Privacy

### Accessibility (WCAG 2.1 AA)
1. **WAI-ARIA 1.2 Combobox:** `<input role="combobox" aria-expanded aria-controls aria-activedescendant aria-autocomplete="list">` paired with `<ul role="listbox">` and `<li role="option" aria-selected>`. Support `ArrowDown`, `ArrowUp`, `Home`, `End`, `Enter`, `Escape`, and clean `Tab` exit without trapping focus.
2. **Prevent `Enter` form submission trap:** Because the combobox sits inside the profile `<form onSubmit>` (`MatchListBuilder.tsx:183`), call `e.preventDefault()` on `Enter` while the listbox is open so pressing `Enter` commits the highlighted major instead of accidentally submitting "Rank schools."
3. **Native toggle & checkbox semantics:** Give the `Include closely related fields` checkbox a real `<label>`. If the optional filter/highlight mode toggle is present, implement it with a native `<fieldset>` + `<legend>` and two `<input type="radio">` controls so screen readers announce group context automatically.
4. **Single `role="status"` live region:** Place one polite status region at the results header and update it **only** when a major, related-fields checkbox, or mode toggle is committed—never on every combobox keystroke. Keep announcements short: *"491 schools. 137 have graduates in Sport Management."*
5. **Mobile density (320px & 400% zoom):** Render major evidence on its own full-width line under the school name in `SchoolListItem.tsx` rather than adding a 6th metric slot.
6. **Color restraint & non-color labels:** Use outline `.cd-chip` with explicit plain-English text (`Has this major`, `Related major`, `No 2023–24 graduates reported in this major`). Reserve solid `--forest` for one emphasis, not dozens of rows.
7. **Direct-admit caution banner:** Place in DOM reading order immediately before the results list (persistent, not a dismissible-only toast), styled with `--ochre-ink` border-left callout on `--paper` (verified WCAG AA contrast).
8. **Print stylesheet (`@media print`):** Hide combobox controls and print a clean header summary line (*"Intended major: Sport Management · Federal degree counts, 2023–24 · Academic fit and admit rates are campus-wide (CDS)."*).

### Security & Privacy
- **Local-only student profile:** GPA, SAT, ACT, and selected major stay in `localStorage` (`cdfyi.matchProfile.v1`). Zero server-side student profiles.
- **Zero student data on network requests:** Static shard URLs (`/data/majors/31.json`) carry only public 2-digit CIP prefixes—never student scores, GPA, or exact niche 6-digit codes.
- **Analytics hygiene (`web/src/lib/analytics.ts`):**
  - Remove `has_major` and `has_state` in PR 1.
  - Never log free-text typed input.
  - Never combine exact 6-digit CIP with student score fields in a single event.
  - Permitted aggregate telemetry: a standalone `match_major_selected` event with `{ cip_2digit, is_concept, include_related, match_mode }` — completely decoupled from `match_profile_entered`.
- **Generic share previews (PRD 024 M1):** `/match/page.tsx` continues not reading `searchParams`; `formatMatchSummary()` (`web/src/lib/match-share.ts`) remains bucket-counts-only with no major or score leaked.
- **CSV formula injection guard:** Added to `csvValue()` in PR 1 (`=`, `+`, `-`, `@` prefixed with `'`, skipping numbers).

---

## 7. Broader `/match` Coverage Gaps, Deferred Scope & Cross-PRD Alignment

### 7.1 Separate `/match` coverage & freshness follow-ups (outside PRD 048)
Our 2026-12-09 corpus audit found two pre-existing gaps that can cause a family to miss expected schools regardless of major matching:
1. **83 unrankable loaded schools (`isRankableSchool()`, `list-builder.ts:174`):** Of 574 loaded schools (`year_start >= 2024`, `sub_institutional is null`), **491 are rankable** and **83 have no SAT/ACT score bands**. Those 83 are **not solely test-blind institutions** (e.g., UCLA and other UC campuses)—they also include test-optional universities such as **University of Nebraska–Lincoln**, indicating a mix of test-blind admissions policy and CDS C.9 extraction gaps. **Follow-up:** Open a separate issue/audit splitting those 83 schools into test-blind policy vs. missing C.9 extraction vs. other, and decide whether test-blind campuses warrant an explicit "Test-blind admissions" section on `/match`.
2. **Stale CDS years excluding active target schools:** `loadMatchBuilderSchools()` requires `year_start >= 2024` (`queries.ts:1529`). Schools with older CDS filings in `cds_documents`—such as **Syracuse University** (latest 2021–22) and **Morehouse College** (latest 2023–24)—do not appear on `/match` at all. **Follow-up:** Route stale-year refreshes to the CDS discovery and extraction loop (which also supports **PRD 047**'s HBCU coverage).

### 7.2 Explicitly deferred (do not bundle into v1)
| Deferred item | Why it is deferred & what gates it |
|---|---|
| **Home-state sticker price** | Separate feature with real product traps: (1) interstate reciprocity programs (**WUE**, **Midwest Student Exchange / MSEP**, **Academic Common Market / ACM**) mean out-of-state public ≠ full out-of-state tuition for many families; (2) sticker price ≠ net price (and Quadfile already surfaces net-price context on school pages); (3) `ipeds_current_facts_cache` is a long-format table (many rows per school), so adding an IN-list query to `loadMatchBuilderSchools()` needs measurement or folding into an existing view first. Re-introduce later as a dedicated "Sticker price" control with a *"Reciprocity programs not shown"* note. |
| **Phase 2: College Scorecard Field of Study earnings & debt** | 4-digit CIP granularity blends Sport Management with Exercise Science (`31.05`), covers only graduates who received federal student aid (minority at wealthy privates), and suffers heavy privacy suppression (`PS`) at smaller/private schools. **Kill gate (unchanged):** Before writing any UI, run a 2-hour coverage spike; if **> 65% of `school × program` cells** across the top 50 majors among `/match` schools are `PrivacySuppressed` for 4-year/5-year earnings, do **not** add an earnings/debt column to `/match` rows—demote program outcomes to an optional school-page table. |
| **Share-code v2 (encoding major in URL code)** | LocalStorage + explicit *"Major isn't included in this link"* notice handles v1 cleanly. If users ask to share major-annotated lists, ship the stateless 2–3 char suffix (`K9F-3XQ-M4`, no BigInt). |
| **"Program size" sort & multi-major selection** | Low incremental value next to highlight-first + "Related fields" + row graduate counts; revisit only if real usage asks for them. |
| **Phase 3: DB-backed shared program layer (`cip_taxonomy` + `ipeds_program_completions`)** | Not needed for `/match` v1. Build when school pages (`/schools/[school_id]` "Largest bachelor's programs"), `/discover` expansion (PRD 026), or **PRD 046**'s `get_school_programs` MCP tool need server-side relational joins. |

### 7.3 Cross-PRD alignment
- **[PRD 045](045-student-experience-and-staying-power.md) (Campus life & staying power):** Complementary qualitative/retention context alongside academic fit and major scale; shares the same plain-English, zero-jargon UI standards.
- **[PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) (Shortlist dossier & MCP expansion):** PRD 046 waits on PRD 048's 6-digit CIP completions layer (`C2024_A` + `concepts-v1.json`) before shipping the `get_school_programs` MCP tool. The static shard schema (`catalog-v1.json` + `{cip2}.json`) or the future Phase 3 DB tables become its canonical source of truth.
- **[PRD 047](047-custom-lenses-and-black-student-outcomes.md) (Custom Lenses & Black Student Outcomes):** Shares `/match`'s non-negotiable separation between academic fit and secondary lenses, and benefits directly from the CDS freshness follow-up (e.g., refreshing Morehouse and peer HBCUs into the `year_start >= 2024` window).

### 7.4 Non-goals
- No major-specific or separate-college selectivity modeling (e.g., Ross vs. LSA, Wharton vs. CAS, CS vs. Humanities).
- No scraping of university course catalogs for minors, concentrations, tracks, or clubs.
- No third-party program rankings (U.S. News, Niche, College Factual).
- No replacement for `/discover` (PRD 026) or score-free browsing on `/match`.
- No user accounts or server-side saved student lists.

---

## 8. Rollout Plan & Verification Criteria

| Delivery slice | Scope | Rough effort |
|---|---|---|
| **PR 1 — Phase 0 Trust Fix** | Remove placebo `Intended major` and `Student home state` inputs + `has_major`/`has_state` analytics; add campus-wide scope line; add `csvValue()` formula-prefix guard. Zero migrations. | **< 0.5 day** |
| **PR 2 — Static-Shard Major Annotations (v1)** | `tools/ipeds/build_major_shards.py` + tests + `ipeds-release-probe.yml` runbook hookup; `data/majors/concepts-v1.json` (~20 hand-verified concepts with recorded filing checks + non-CIP guidance rows + ~6 `direct_admit_caution` tags); generated `catalog-v1.json` + 38 `{cip2}.json` shards (all 2,440 UNITIDs); accessible combobox in profile panel, highlight-first default, "Related fields" checkbox naming the matched program title, dedicated mobile-friendly row line, `role="status"` live region, direct-admit banner, explicit shard-error state, localStorage validation + shared-link overwrite fix + *"Major isn't included in this link"* notice, 2 CSV columns, 2-sentence `/methodology/positioning` update. | **~1 week** |
| **Fast-follow (only if usage warrants)** | Opt-in `Only schools with this major` radio toggle (native `<fieldset>`/`<legend>`), stateless share-code suffix (`K9F-3XQ-M4`), standalone home-state sticker price (with reciprocity caveat), Phase 2 Scorecard 2-hour kill-gate spike, Phase 3 DB tables when school pages / `/discover` / PRD 046 need joins. | On demand |

### Verification & Acceptance Gates
1. **Empirical Sport Management acceptance check:** With **Sport Management** selected and **Related fields** checked:
   - **Michigan** and **Rice** display direct Sport Management graduate counts (`166 graduates in 2023–24`, `24 graduates in 2023–24` with second-major note in detail).
   - **UNC Chapel Hill** and **Indiana Bloomington** display labeled related programs with real program titles and counts (`295` / `399`).
   - **Duke, Penn, Stanford, USC, and WashU** remain visible in their academic-fit tiers with quiet *"No 2023–24 graduates reported in this major"* captions—never dropped.
   - **UCLA, Syracuse, and Morehouse** absences are documented and routed to the two separate coverage/freshness follow-ups (§7.1).
2. **Automated tests:**
   - `build_major_shards.py`: verifies total row counts, CIP `99` denominator handling, `cip_taxonomy_version == "CIP-2020"`, and CS multi-CIP (`11.0701` + `11.0101`) coverage without double-counting second majors.
   - Frontend unit/component tests: WAI-ARIA combobox keyboard navigation (`ArrowUp`/`ArrowDown`/`Home`/`End`/`Enter` preventing form submit/`Escape`), `role="status"` live-region updates only on committed changes, shard-fetch error banner (never silent "no graduates"), unknown `conceptId` in `localStorage` handled gracefully, shared-link `?code=` preserving local major state, and `csvValue()` formula-prefix escaping.
3. **Trust outcome:** Zero user feedback reports asking whether or how `Intended major` affected `/match` results.
