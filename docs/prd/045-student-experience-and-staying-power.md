# PRD 045: Student Experience, Campus Life, and Honest Boundaries

**Status:** Draft rev 2 (2026-12-09) — revised and anonymized after Opus 5.5 review. Nothing built.  
**Created:** 2026-12-09  
**Author:** Anthony Showalter  
**Related:** [PRD 021](021-ipeds-coverage-layer.md) (IPEDS federal baseline), [PRD 026](026-guided-college-discovery.md) (guided discovery & `reflection_only` cards), [PRD 035](035-calibrated-information-density.md) (school hub layout), [PRD 041](041-school-page-trends-and-insights.md) (school trends & `school_trend_years`), [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) (shortlist dossier & MCP expansion), [PRD 047](047-custom-lenses-and-black-student-outcomes.md) (custom lenses & Black student outcomes), [PRD 048](048-major-aware-match-list-builder.md) (major-aware match list builder), [ADR 0008](../decisions/0008-takedown-process.md) (takedowns), [ADR 0009](../decisions/0009-derived-dataset-cc-by.md) (derived dataset license), [Design System](../../web/DESIGN_SYSTEM.md), [Voice](../../web/VOICE.md), [`tools/ipeds/mappings.py`](../../tools/ipeds/mappings.py), [`schemas/cds_schema_2025_26.json`](../../schemas/cds_schema_2025_26.json), [`schemas/cds_schema_2026_27.json`](../../schemas/cds_schema_2026_27.json)

---

## What changed in rev 2 (Opus 5.5 review)

Rev 2 narrows v1 to the highest-signal slice (~4–5 days, one PR series, no new ingestion), fixes six correctness/security/architecture defects found against production data, and anonymizes the origin narrative for public repo hygiene:

- **Narrowed v1 to one shared Campus Life projection:** `public.school_campus_life` is built from existing `public.cds_fields` (2024–25+ window, ~500–600 distinct schools; corrected down from rev 1's overstated "~800–1,000+") plus three IPEDS context fields (`LOCALE`, `INSTSIZE`, `STUFACR`). **Cut/deferred from v1:** retention peer residuals and buckets, `TRRTTOT`, IPEDS `OM`, the co-op/5-year list (removing the erroneous `E.102` reference), the 4-to-6-year gap prompt, Compare filter presets, and `/recipes/staying-power`.
- **Unified with companion PRDs:** One table (`public.school_campus_life`), one gate module (`web/src/lib/campus-life-gates.ts`), and one key vocabulary shared directly with [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md)'s `campus_life` / MCP `view` presets (eliminating a duplicate `school_dossier_extras`). Demographics stay strictly in [PRD 047](047-custom-lenses-and-black-student-outcomes.md); 6-digit CIP majors stay strictly in [PRD 048](048-major-aware-match-list-builder.md).
- **Fixed six must-fix bugs (M1–M6):**
  - **M1 (Greek copy):** Always report men and women separately as published (`F.110` / `F.111`); never compute or imply `max(men, women)` as "% of undergraduates"; omit when blank and show `0%` only when written as `0`.
  - **M2 (All-UG housing copy):** `F.112` includes first-years; state both numbers plainly ("96% of first-years; 49% of all undergraduates") with no "after freshman year" drop arithmetic.
  - **M3 (Primary filings & `1%` stored as `1.0`):** Pin primary filing (`sub_institutional is null`, catching Columbia vs. General Studies); display only on-campus figures (`F.104`, `F.112`) while using commuter figures as a cross-check that handles `1.0` complements when on-campus ≥ `0.95` (plus a corpus sweep and a >25-pt YoY housing guard).
  - **M4 (Year-blind free-text exclusion):** Positive allowlist refusing any `cds_fields` row with `value_kind = 'text'` and mapping checkboxes by `(schema_version, field_id)` (catching 2024–25 `F.413` free-text drift); scoped security claim accurately (protects hub, facts API, and MCP; `cds_fields` itself remains public PostgREST).
  - **M5 (ADR 0008 soft takedowns):** Takedowns set `participation_status = 'withdrawn'` and `removed_at`, never hard-deleting rows; builder filters via `web/src/lib/public-documents.ts` and triggers a targeted school rebuild on takedown (dropped the FK-delete mechanism claim).
  - **M6 (I-3 blank bins & retention single source):** Treat blank I-3 bins as `0` when `I.308` is present and remaining bins sum to it; removed retention restatement from the new hub card so `MetricBand` remains the hub's single retention source.
- **Tightened hub UX, a11y, and voice:** Compact **"Campus life"** block (~6 facts + 0–2 data-triggered prompts; collapsed universal questions and "Housing options this school lists" behind `<details>`), visible numeric labels beside every bar for 320px/low-vision parity, removed `--ochre-ink` verdict encoding in v1, verified `.cd-card` (`#faf6ec`) contrast rules, and stripped em-dash overuse and operator-jargon kickers per `VOICE.md`.
- **Anonymized origin & verification data:** Replaced personal details with a generic user-research framing and framed all public CDS/IPEDS numbers as Quadfile's own public-data verification sample.

---

## 1. Origin & Problem Statement

User research with a parent and student building a 15-school college shortlist alongside an AI assistant surfaced a gap that hits nearly every family once they move past selectivity and sticker price: they wanted a reliable **"happiness" rating** for each college (and, separately, clear information on the experience and outcomes for Black students) and came up short.

Both questions point to the same underlying need: families are making a four-year, $100,000–$380,000 commitment and want to know whether their student will actually **thrive** once they arrive, not merely whether they can get admitted.

> **Scope boundary across companion PRDs:**
> - **This PRD (045):** Structural campus-life reality (CDS §F1, §F4, §I-3 + IPEDS locale, size, student-faculty ratio), deterministic campus-visit questions, and explicit boundaries on what public data cannot measure.
> - **[PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md):** Shortlist dossier views and MCP `view` presets — consumes this PRD's `public.school_campus_life` projection directly rather than building a second F/I-3 table.
> - **[PRD 047](047-custom-lenses-and-black-student-outcomes.md):** Demographic representation (`B.220–B.229`, IPEDS fall enrollment) and disaggregated Black student outcomes. PRD 045 adds zero demographic columns so that work gets dedicated, first-class treatment.
> - **[PRD 048](048-major-aware-match-list-builder.md):** 6-digit CIP major outcomes and match list building.

When families or their AI assistants ask for a college's "happiness rating," they hit three walls:

1. **Quadfile already ingests structural campus-life data, but doesn't surface it where families look.** `public.cds_fields` already projects CDS Section F (residential share, Greek participation, housing types, out-of-state mix, age profile) and CDS Section I-3 (undergraduate class-size sections) for the 2024–25+ window, and `tools/ipeds/mappings.py` already maps IPEDS `LOCALE`, `INSTSIZE`, and `STUFACR`. Yet none of Section F or Section I-3 appears on school hub pages, Compare (`/browse`), `/api/schools/{school_id}/facts`, or MCP `get_school_facts`.
2. **Existing "happiness ratings" on the web are epistemologically broken.** Parents fall back on Princeton Review top-20 lists, Niche letter grades, or Reddit threads, while LLMs hallucinate or repeat stale forum stereotypes because no clean, structured, source-linked alternative exists.
3. **The honest answer is harder than a single score.** No public, auditable dataset directly measures student joy across U.S. colleges. Even behavioral proxies like freshman retention compress into a 95%–99% band across the selective schools many families compare, revealing almost nothing about day-to-day life.

This PRD evaluates three tracks: structural campus-life facts (Track A), archiving public NSSE survey results (Track B), and deterministic "what data can't measure" visit prompts (Track C). It recommends **shipping a tight v1 of Tracks A + C** while **explicitly saying No-Go to Track B (NSSE/SERU/COFHE)** and commercial review aggregation.

---

## 2. The Honest Epistemology Problem

### Why existing "happiness rankings" mislead families

| Source | How it works | Why it fails Quadfile's standard |
| --- | --- | --- |
| **Princeton Review ("Happiest Students")** | Voluntary opt-in student survey across a featured subset of colleges, scored from 5-point Likert items and published as short Top 20–25 lists. | Non-probability opt-in sample with no published response rates or confidence intervals; hides the vast majority of colleges outside the top list; sensitive to campus promotion drives. |
| **Niche ("Student Life: A+")** | Proprietary z-score composite blending federal data with self-selected student, alumni, and parent reviews, curved onto A+ to D− letter grades. | Black-box weighting where subjective reviews blend into academics and value; forced curve exaggerates minor differences; small-N campuses and coordinated reviews distort grades; non-auditable and ToS-gated. |
| **RateMyProfessors / Reddit / College Confidential** | Unverified self-selected posts and comments. | Severe negativity and extremity bias, unknown denominators, survivorship bias, outdated campus anecdotes, and zero verification that posters attended the school. |
| **Clery Act / Campus Safety & Security (CSS)** | Federal bulk CSV/ZIP files of reported campus crimes and VAWA incidents. | Classic reporting paradox: campuses with strong Title IX intake, active student support, and transparent reporting often show *higher* reported incident counts than campuses where incidents go unreported. Turning Clery counts into a "safety" or "happiness" score actively misleads families. |
| **Proprietary / consortium student surveys (NSSE, SERU, COFHE, HERI/CIRP, WSJ/College Pulse)** | Institutional or commercial campus climate and engagement surveys. | Confidential or selectively self-published by individual colleges; inconsistent denominators and cycles; zero reliable cross-institution coverage of selective and non-selective peers alike. |

### Quadfile's epistemological line

Quadfile's trust model is straightforward: **source-linked, auditable facts; no black-box ratings; honest boundaries where data ends.**

- **Permitted:**
  - **Structural campus-life facts** published by the college itself in CDS Section F and Section I-2/I-3 (who lives on campus first year vs. all four years, class sizes, Greek participation by sex, housing options listed by the school) alongside federal IPEDS campus setting (`LOCALE`), size (`INSTSIZE`), and student-faculty ratio (`STUFACR`), linked straight to the source CDS year.
  - **Existing federal/CDS retention and graduation metrics** already displayed on the hub (`MetricBand` / `OutcomesSection`) without duplicating them or dramatizing 1-point differences inside the 95%–99% ceiling.
  - **Explicitly labeled "what data can't measure" field guides:** deterministic, school-tailored questions for campus visits and student conversations that cite the exact school fact behind each prompt, extending PRD 026's `reflection_only` boundary.
- **Forbidden:**
  - Any composite **"Happiness Score," "Student Satisfaction Grade," "Vibe Index," or letter grade.**
  - Scraping, summarizing, or blending commercial review sites (Niche, Princeton Review, RateMyProfessors, Reddit) or paywalled/consortium surveys.
  - Treating Clery Act incident counts as a safety score or student-wellbeing proxy.
  - Treating a 1-percentage-point retention difference at selective schools (e.g., 98% vs. 97%) as evidence that one campus is "happier."

---

## 3. Clear-Eyed Option Analysis

### Comparison matrix

| Track | Core signal | Coverage (served window) | Differentiates broad 4-yr schools? | Differentiates selective peers? | Legal / licensing risk | Operational cost | Recommendation |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **Track A: Structural Campus Reality (v1)** | CDS §F1/§F4/§I-3 (from `cds_fields`, 2024–25+) + IPEDS `LOCALE`, `INSTSIZE`, `STUFACR` | ~500–600 distinct schools with 2024–25+ CDS §F/§I-3; ~1,400+ IPEDS setting/size/ratio | **Strong** (housing, class scale, locale, size) | **Strong** (all-UG housing spans 36%–97% and Greek spans 0%–42% where retention sits flat at 95%–99%) | Low (public domain IPEDS + CC BY 4.0 derived CDS per ADR 0009) | Low (~4–5 days; `cds_fields` already projected) | **GO (v1)** |
| **Track B: Public NSSE / SERU / COFHE Archive (or link-outs)** | Voluntary OIR PDFs/dashboards ("same institution again", "entire educational experience") | Patchy voluntary subset; **near-zero COFHE/Ivy+ comparability** | Weak / biased (voluntary disclosure creates invisible positive selection bias) | **Fails** (COFHE schools use confidential surveys; R1s use SERU) | **High** (Indiana University Trustees own NSSE copyright/trademarks; no third-party redistribution license) | **High** (heterogeneous PDFs, Tableau dashboards, irregular cycles) | **NO-GO** |
| **Track C: Deterministic Visit Field Guide (v1)** | 0–2 data-triggered visit questions + collapsed universal `reflection_only` checklist | 100% of schools (tailored whenever §F/§I-3 present) | **High** (turns structural facts into concrete campus-visit questions) | **High** (directly separates selective peers on housing, Greek life, and large lectures) | Zero (original CC BY-SA 4.0 editorial templates, like `data/discovery/`) | Very low (pure ruleset + versioned JSON) | **GO (v1)** |
| **Deferred post-v1: Staying-power residuals, `TRRTTOT`, IPEDS `OM`, recipe** | IPEDS retention peer residuals, transfer-out rates, Outcome Measures, scatter recipe | ~1,400+ IPEDS | Useful only with socioeconomic controls (Pell/first-gen) | **Weak** (95%–99% retention ceiling; `TRRTTOT` 0% indistinguishable from untracked) | Low | Medium–High (stigma risk without Pell control; new ingestion for `OM`) | **DEFER / CUT FROM v1** |
| **Rejected: Commercial reviews / Reddit / Clery score** | Niche, Princeton Review, RMP, Reddit, Clery CSS | Varies | Misleading | Misleading | High (ToS/copyright) or severe interpretation hazard (Clery) | High | **NO-GO** |

---

### Verified evidence: Why Track A differentiates where retention cannot

A production verification sample run by Quadfile against `public.cds_fields` (primary filings, 2025–26 with 2024–25 fallback) and `school_facts_unified` across 16 selective research universities demonstrates the core thesis cleanly ("—" means unreported in `cds_fields`):

| School (public-data verification sample) | FY on campus (`F.104`) | All UG on campus (`F.112`) | Frat / Soro (`F.110` / `F.111`) | <20 sections (`§I-3`) | 50+ sections (`§I-3`) | IPEDS FT retention |
| --- | ---: | ---: | :---: | ---: | ---: | ---: |
| Harvard | 100% | 97% | — / — | 74% | 12% | 98% |
| Princeton | 100% | 94% | — / — | 72% | 11% | — |
| Stanford | 100% | 93% | 22% / 28% | 70% | 13% | 98% |
| Duke | 100% | 85% | 30% / 42% | 71% | 8% | 98% |
| Dartmouth | 100% | 85% | 26% / 29% | 61% | 6% | — |
| Yale | 100% | 77% | — / — | 73% | 9% | — |
| Brown | 98% | 75% | 3% / 3% | 66% | 13% | — |
| Vanderbilt | 100% | 74% | 27% / 32% | 57% | 9% | 96% |
| Tufts | 100% | 60% | 12% / 15% | 60% | 8% | 95% |
| UChicago | 100% | 60% | — / — | 75% | 6% | 99% |
| Rice | 99% | 59% | 0% / 0% | 62% | 10% | 97% |
| Emory | 98% | 58% | 22% / 22% | 63% | 12% | 96% |
| Cornell | 99% | 55% | 23% / 19% | 53% | 20% | 98% |
| Northwestern | 99% | 55% | — / — | 77% | 7% | 98% |
| Penn (2024–25) | 100% | 52% | 19% / 17% | — | — | 99% |
| USC | 97% | 36% | 3% / 12% | 60% | 12% | 96% |

Across these 16 schools, IPEDS first-year retention spans just **4 percentage points (95%–99%)**. Meanwhile, **all-undergraduate on-campus housing spans 61 points (36% at USC to 97% at Harvard)**, **Greek participation spans 0% (Rice) to 42% of women (Duke)**, and **large 50+ class sections run from 6% (Dartmouth, UChicago) to 20% (Cornell)**. Those are concrete, school-published facts that answer "what does daily life actually look like?" without inventing a rating.

---

### Track A (v1 scope): Structural Campus Reality — **GO**

V1 projects a tight, high-signal set of structural facts from `public.cds_fields` (2024–25+ window) and IPEDS (`tools/ipeds/mappings.py`):

- **Campus setting & scale (IPEDS, zero gates needed):**
  - `LOCALE` (city, suburb, town, rural) and `INSTSIZE` (undergraduate size band) from `tools/ipeds/mappings.py:36–37` — two of the largest drivers of day-to-day fit, available across the entire federal universe.
  - `STUFACR` (student-to-faculty ratio) as the federal baseline/fallback when CDS `I.201` is absent.
- **Residential continuity (CDS §F1):**
  - `F.104` (`HOUS_1ST_UG_P`): % of first-time, first-year students living in college-owned, -operated, or -affiliated housing.
  - `F.112` (`HOUS_UG_P`): % of **all undergraduates** (including first-years) living in college housing.
  - `F.105` / `F.113` (`HOUS_1ST_COMMUTE_P` / `HOUS_COMMUTE_P`): read **strictly as internal cross-check inputs** for the housing-sum gate, never co-displayed as separate UI figures (see M3).
  - **Copy rule (M2):** Because `F.112` includes first-years, copy always states both figures plainly ("96% of first-years; 49% of all undergraduates"). Never label the difference as an "upperclassman rate" or a "47-point drop after freshman year," and never attempt to back out an estimated upperclassman percentage.
- **Greek participation (CDS §F1):**
  - `F.110` / `F.111` (`FRAT_UG_P` / `SORO_UG_P`): % of men/males in fraternities and % of women/females in sororities.
  - **Copy rule (M1):** Always report men and women separately as published ("30% of men join fraternities; 42% of women join sororities, §F1"). Never compute `max(men, women)` or a blended share as "% of undergraduates."
  - **Blank vs. zero rule:** Omit the Greek line when blank (`null` in API, never coerced to `0`). Display `0%` only when explicitly reported as `0` in the CDS (e.g., Rice reports `0% / 0%`). Never print "no Greek life" for blank schools — blank can mean unreported or an extraction gap, and selective schools without formal Greek chapters may still have exclusive social systems (such as eating clubs or final clubs) that §F1 does not measure.
- **Additional §F1 / §F4 context (stored in projection; collapsed or API-only on hub):**
  - `F.101` / `F.109` (% out-of-state), `F.106` / `F.114` (% age 25+), `F.107–F.108` / `F.115–F.116` (average age): stored in `school_campus_life` for `/api/schools/{id}/facts` and PRD 046 dossiers, kept off the default 6-fact hub view to preserve density.
  - `F.408–F.412` (mapped by `(schema_version, field_id)` to allowlisted enum keys: `greek`, `coop`, `theme`, `wellness`, `llc`, plus `apt_single` if cleanly mapped): **zero free-text fields** (see M4). Because Tier 4 currently extracts F4 only for narrow hard-coded cases (Tier 1/2 drives most F4 coverage, e.g., `F.412` LLC appears in ~205 of ~408 2025–26 documents), always label this collapsed section **"Housing options this school lists"** (never "not offered") and omit it when empty.
  - Excluded from projection: `F.201–F.221` (activity checkboxes checked by nearly all 4-year colleges), `F.301–F.310` (ROTC, renumbered across 2024–25 and 2025–26 and containing free-text partner names), and all free-text fields (`value_kind = 'text'`, including 2024–25 `F.413` and 2025–26 `F.414`).
- **Classroom scale (CDS §I-2 & §I-3):**
  - `I.301–I.308` (**Class Sections** only: bins `2–9`, `10–19`, `20–29`, `30–39`, `40–49`, `50–99`, `100+`, and `Total`). Never blend `I.309–I.316` (**Class Sub-Sections**, i.e., labs and discussions) into Class Sections.
  - Derived summary shares: **Under 20 students** = `(I.301 + I.302) / I.308`; **20–49 students** = `(I.303 + I.304 + I.305) / I.308`; **50+ students** = `(I.306 + I.307) / I.308` (plus `100+` stored for API/dossiers).
  - **Reporting status:** Despite U.S. News removing class size from its rankings in 2023, erosion has not materialized in our corpus (in 2025–26 `cds_fields`, `I.308` is reported in 408 documents vs. 409 with `F.112`). Treat I-3 erosion as a **Low** risk, keep graceful degradation when absent, and track I-3 fill rate in coverage metrics.
  - `I.201` (CDS student-to-faculty ratio) with IPEDS `STUFACR` fallback.

**Served coverage (2024–25+ `cds_fields` window):** Production `cds_fields` holds **516** documents for 2024–25 and **463** for 2025–26 (`MIN_YEAR_START = 2024`). `F.112` is reported in **379** (2024–25) and **408** (2025–26) documents; `I.308` in **399** and **408**; `F.110` in **285** and **294**. Expect roughly **500–600 distinct schools** with a usable 2024–25+ CDS campus-life block at launch. Schools whose latest CDS predates 2024–25 receive no CDS §F/§I-3 figures in v1 (stale campus-life facts are worse than none); they still receive IPEDS setting, size, student-faculty ratio, and collapsed universal visit questions.

---

### Why staying-power residuals, `TRRTTOT`, and `/recipes/staying-power` are cut from v1

Rev 1 proposed a peer-relative retention residual engine, `TRRTTOT` display, a co-op/5-year metadata list, a 4-to-6-year graduation gap prompt, and a `/recipes/staying-power` scatter recipe. Review against production data and codebase conventions identified four clear reasons to cut them from v1:

1. **Retention already has three sources in the codebase:** Compare uses Scorecard `retention_rate_ft` (`project_browser_data.py:2018`), the hub `MetricBand` uses `school_trend_years` (CDS B22 gated against IPEDS, `metric-band.ts:620`), and a new residual would introduce IPEDS `RET_PCF` alongside a second peer definition distinct from PRD 041's (`control + Carnegie Basic + selectivity`). Adding retention to the new card risks showing three different numbers on one session. **Decision:** The new "Campus life" card does **not** restate retention; `MetricBand` remains the hub's single retention source.
2. **Selectivity-only retention residuals carry stigma risk:** Outside the 95%–99% ceiling band, retention correlates heavily with Pell share and first-generation share, not just selectivity and control. Labeling a broad-access public university "7 points below peers" without controlling for student socioeconomic mix unfairly penalizes access-oriented institutions and sits awkwardly beside [PRD 047](047-custom-lenses-and-black-student-outcomes.md)'s equity framing. Inside the ceiling band (peer median ≥ 95%), residuals are already pure noise (never badge them).
3. **`TRRTTOT` is ambiguous and uninformative, and IPEDS `OM` is a separate project:** In our production sample of 12 selective schools in `school_facts_unified`, 9 report `TRRTTOT` (ranging 0%–7%), and a reported `0%` (e.g., Harvard, Penn) is indistinguishable from "not tracked via Clearinghouse." **Decision:** Omit `TRRTTOT` from hub and API headlines; defer IPEDS Outcome Measures (`OM`) to a dedicated ingestion project if broad-access transfer tracking becomes a priority.
4. **The co-op list and 4-to-6-year gap prompt serve a different user and carried a schema error:** The 4-to-6-year gap prompt rarely fires for selective lists. (Also, rev 1's Open Question 5 cited `E.102` as a co-op checkbox; in fact `E.102` is "Comprehensive transition and postsecondary program for students with intellectual disabilities," and Section E1 has no co-op checkbox.) Defer the gap prompt and any co-op list together.
5. **Defer `/recipes/staying-power`:** Selectivity vs. retention is a well-known curve. If a recipe ships after the hub block has been live for a month and corpus gate pass rates are proven, **FY vs. all-UG on-campus housing (distance from the diagonal)** is the novel chart and can lead on its own.

---

### Track B: Public NSSE / SERU / COFHE Archive — **NO-GO**

This PRD evaluated whether archiving publicly posted **National Survey of Student Engagement (NSSE)** results — such as the two well-known satisfaction items (*"If you could start over again, would you go to the same institution you are now attending?"* and *"How would you evaluate your entire educational experience at this institution?"*) — is practical. The facts clearly warrant a **NO-GO**:

1. **Invisible positive selection bias:** Public posting of NSSE results is voluntary by each college's Office of Institutional Research (OIR). Institutions with flattering numbers (or public-system KPI mandates) publish Snapshots, while institutions with weak or declining scores keep them internal. A partial archive built from voluntary disclosures turns transparency into a penalty: families comparing a school that published a 78% result against a peer that kept a 62% result private would misread the gap.
2. **Structural coverage cliff across selective institutions:** Most Ivy League and ultra-selective private institutions belong to **COFHE** (Consortium on Financing Higher Education) and administer confidential peer surveys rather than NSSE. Many major research universities participate in **SERU** (Student Experience in the Research University), which is likewise largely confidential or selectively summarized. Archiving NSSE would leave the exact selective-shortlist use case nearly empty.
3. **Heterogeneous, irregular artifacts:** Unlike the CDS (one standardized annual template), public NSSE disclosures appear as varied Snapshot PDFs, embedded Tableau/Power BI dashboards, board KPI decks, and accreditation prose excerpts on irregular 2-, 3-, or 4-year cycles with inconsistent peer denominators.
4. **Intellectual property & licensing friction:** NSSE instruments, Snapshot formats, Engagement Indicators, and trademarks are owned by The Trustees of Indiana University. Bulk third-party scraping and comparative redistribution conflicts with Quadfile's clean open-data posture (ADR 0009).
5. **Link-out middle path also rejected:** Adding *"This school publishes its own student-survey results: [link]"* on hubs where an OIR page exists avoids copyright risk, but still reproduces voluntary-disclosure selection bias (making non-publishers look secretive and rewarding cherry-picked IR dashboards) while adding ongoing link-rot maintenance.

**Decision:** **NO-GO on archiving or linking out to NSSE, SERU, COFHE, HERI/CIRP College Senior Survey, or WSJ/College Pulse.** Document this rationale concisely in `/methodology`, `MCP_INSTRUCTIONS`, and the API's `unmeasured_dimensions` payload so families, counselors, and AI assistants asking *"Why doesn't Quadfile have student happiness surveys?"* get a direct, authoritative answer.

---

### Track C (v1 scope): Deterministic "What Data Can't Measure" Visit Field Guide — **GO**

PRD 026 (`/discover`) established an honest pattern in [`data/discovery/cards/v1.json`](../../data/discovery/cards/v1.json): **17 of 54 experience cards are tagged `reflection_only`** (*"No verified data source supports this yet, so it shapes your reflection and preference ledger but never explains why a school appears."*).

Track C brings that boundary onto every school hub page and `/api/schools/{school_id}/facts` in two tight pieces:

1. **Data-triggered visit questions (0–2 prompts per school, 100% deterministic):**
   Evaluated from a versioned ruleset (`data/campus-guide/prompts-v1.json`, CC BY-SA 4.0) against the school's verified `school_campus_life` row. Interpolation is **numeric-only** (no free-text school names or unvalidated strings). Each prompt cites the exact school number and CDS section:

   | Trigger condition (verified `school_campus_life`) | Example prompt rendered on the hub |
   | --- | --- |
   | `on_campus_fy_pct - on_campus_ug_pct >= 0.30` (≥ 30-pt difference, avoiding an arbitrary absolute-ceiling cliff) | *"99% of first-years live on campus, compared with 55% of all undergraduates (§F1). Ask current juniors whether housing is guaranteed after freshman year and whether campus stays active on weekends."* |
   | `greek_men_ug_pct >= 0.25` OR `greek_women_ug_pct >= 0.25` (both sexes quoted separately as reported, M1) | *"30% of men join fraternities and 42% of women join sororities (§F1). Ask non-Greek students how much of weekend social life centers on Greek houses."* |
   | `large_class_50plus_pct >= 0.20` (`(I.306 + I.307) / I.308`) | *"20% of undergraduate class sections enroll 50 or more students (§I-3). Ask upperclassmen in your intended major when classes get smaller and whether faculty or TAs lead labs and discussions."* |

   *Calibration check on our 16-school selective verification sample:* Most selective schools trigger **0 to 2** prompts — housing difference fires for Penn, Cornell, Northwestern, Tufts, Emory, Rice, UChicago, and USC; Greek ≥ 25% fires for Duke, Dartmouth, Stanford, and Vanderbilt; 50+ sections ≥ 20% fires for Cornell. Schools like Harvard, Princeton, Yale, and Brown trigger **0** prompts, so the section layout and heading must read cleanly when zero prompts fire.

2. **Universal "Questions data can't answer" checklist (collapsed behind `<details>`):**
   Four concise questions grounded in PRD 026's `reflection_only` themes (academic collaboration vs. competition, real faculty office-hours access, advising/support when things go wrong, and social belonging including non-Greek social systems like eating clubs or final clubs). Kept collapsed by default so they never bloat ~2,000 school hubs while remaining one click (or one copy-button press) away. Self-contained for v1; cross-link to `/discover` later once `/discover` exits soft-launch.

3. **AI-assistant multiplier:**
   Exposing `campus_life`, `visit_questions`, and `unmeasured_dimensions` on `/api/schools/{school_id}/facts` and MCP `get_school_facts` directly solves the shortlist workflow: an AI assistant comparing 15 schools receives verified housing continuity, Greek participation by sex, class-section shares, campus locale/size, and an explicit list of what public data does not measure, instead of fabricating a "happiness score."

---

## 4. Student & Parent UX

All copy follows [`web/VOICE.md`](../../web/VOICE.md): plain English for parents and students, benefit first and caveats second, zero operator jargon, and no em-dash overuse (default to colons, commas, parentheses, or periods; max one em dash per page). All visuals follow [`web/DESIGN_SYSTEM.md`](../../web/DESIGN_SYSTEM.md): paper (`--paper` `#f1ece1`), ink (`--ink` `#1c1e1b`), card surface `.cd-card` (`#faf6ec`), and one quiet green (`--forest` `#3f5b3a`), with tabular numerals (`.nums`) and clickable source links on every CDS figure.

**Naming rule:** Never use "Happiness Score," "Satisfaction Rating," or "Vibe Grade" anywhere in UI, metadata, or API keys.
- School hub section heading: **`Campus life`** (plain heading; no operator-jargon kicker like `§ Campus life · CDS §F, §I & IPEDS`; keep `§F1` and `§I-3` on per-figure source links).
- Compare (`/browse`) optional column: **`All undergrads on campus %`**.

### 4.1 School Hub Page (`/schools/[school_id]`)

Placed below the admissions/aid cards and above `OutcomesSection`. **Does not restate retention** (`MetricBand` remains the hub's single retention tile, so no `omitBandKeys` coordination is needed). Capped at **~6 default facts** per PRD 035's calibrated-density rules, with secondary details collapsed behind `<details>`.

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Campus life                                                             │
│ Setting: Large city (IPEDS) · Size: 10,000–19,999 undergrads (IPEDS)    │
│                                                                         │
│ On-campus housing (2025–26 §F1)          Class sizes (2025–26 §I-3)     │
│ First-years       ██████████  99%        Under 20 students  █████░  53% │
│ All undergrads    █████░░░░░  55%        50+ students       ██░░░░  20% │
│                                          Student-faculty ratio: 9:1 §I-2│
│                                                                         │
│ Greek life (2025–26 §F1): 23% of men in fraternities;                   │
│                           19% of women in sororities                    │
│ ─────────────────────────────────────────────────────────────────────── │
│ What to ask on a campus visit                                           │
│ • 99% of first-years live on campus, compared with 55% of all           │
│   undergraduates (§F1). Ask current juniors whether housing is          │
│   guaranteed after freshman year and if campus stays active on weekends.│
│ • 20% of undergraduate class sections enroll 50 or more students (§I-3).│
│   Ask students in your major when classes get smaller and who leads     │
│   labs and discussions.                                                 │
│                                                                         │
│ ▸ Housing options this school lists (2025–26 §F4)                       │
│ ▸ 4 questions public data can't answer                [Copy checklist]  │
└─────────────────────────────────────────────────────────────────────────┘
```

**UX rules for `CampusLifeCard.tsx`:**
- **Zero-prompt graceful layout:** When 0 data-triggered prompts fire (e.g., Harvard, Princeton, Yale, Brown), omit the bullet list and show only the collapsed `▸ 4 questions public data can't answer` disclosure and `[Copy checklist]` button under the subtle hairline rule — no awkward empty prompt section.
- **Per-sub-block year labels & source links:** Housing/Greek (`f1_cds_year`) and Class sizes (`i3_cds_year`) display their own CDS year label because a school's latest filing may include §F1 while §I-3 comes from the prior year (or is absent). Every CDS value links to `/schools/[school_id]/[year]#section-f` or `#section-i`.
- **Graceful partial rendering:** Unreported or gate-suppressed fields omit cleanly rather than rendering empty dashes. Directory-only (IPEDS-only) or pre-2024–25 CDS schools still render IPEDS setting, size, student-faculty ratio (`STUFACR`), and the collapsed universal visit questions.
- **Greek omission discipline (M1):** Omit the Greek line completely when `greek_men_ug_pct` and `greek_women_ug_pct` are both `null`. Show `0%` only when explicitly reported as `0`.
- **Housing options disclosure:** Collapsed behind `<details>`, labeled **"Housing options this school lists"**, and omitted entirely when `housing_options` is empty (preventing Tier 4 gaps from reading as "not offered").
- **No verdict colors in v1:** Bars use `--ink` and `--forest` only. Remove `--ochre-ink` caution badges from v1 entirely (since residuals are deferred, there is no caution badge use case and zero color-as-verdict risk).

### 4.2 Compare Page (`/browse`)

Keep Compare focused and fast:
- Add **one optional table column**: **`All undergrads on campus %`** (from `school_campus_life.on_campus_ug_pct`, projected as a single nullable scalar column onto `public.school_browser_rows` so PostgREST sorting stays single-table).
- **Deferred from v1:** Residential-profile and small-class filter presets (revisit only if users ask for them).

### 4.3 Public API, MCP & Methodology

- **`/api/schools/{school_id}/facts` and MCP `get_school_facts`:**
  - Add a typed `campus_life` block carrying CC BY 4.0 attribution (`attribution` / `license` matching existing CDS facts per ADR 0009), source document IDs, per-section CDS years (`f1_cds_year`, `i3_cds_year`), and nullable fields (`null` when unreported or suppressed, never `0` unless reported as `0`).
  - Add `visit_questions` (`triggered` array + `universal` array, CC BY-SA 4.0) with numeric-only interpolation.
  - Add an explicit `unmeasured_dimensions` note listing what Quadfile intentionally omits and why: student satisfaction / climate surveys (NSSE, SERU, COFHE, HERI/CIRP, WSJ/College Pulse — voluntary-disclosure selection bias and confidential consortium coverage), commercial review sites (Niche, Princeton Review, RateMyProfessors, Reddit — non-auditable/ToS-gated), and Clery Act crime counts as a safety proxy (reporting paradox).
- **`/methodology` and `MCP_INSTRUCTIONS`:** Publish the same concise epistemological boundary and NSSE/SERU/COFHE No-Go note so agents and families get a consistent answer everywhere.

---

## 5. Data Pipeline & Code Architecture

### 5.1 Shared Architecture with PRD 046 (One Table, One Gate Module)

To prevent the hub and MCP from ever disagreeing (M6), **PRD 045 and [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md) share one single materialized projection (`public.school_campus_life`), one pure TypeScript gate module (`web/src/lib/campus-life-gates.ts`), and one canonical field vocabulary.** PRD 046 does **not** build a separate `school_dossier_extras` table; its `campus_life` / `student_life` / `campus_academics` views read directly from `public.school_campus_life`.

| Layer | Already in repo | New in PRD 045 (v1) |
| --- | --- | --- |
| **Indexed CDS fields** | `public.cds_fields` (`20260426120000_queryable_browser_backend.sql:112`) already projects 2024–25+ Section F and I-3 rows with `value_status`, `value_kind`, and `[0, 1]` percent normalization. | Read from `public.cds_fields` (not raw `cds_artifacts` JSONB). Fix one-line `_F1_ROWS` parser bug in `tools/extraction_worker/tier4_cleaner.py` (`men`/`women` → also match 2025–26 `males`/`females`) and sweep F1 `value_num = 1.0` percents in Phase 0. |
| **Federal context** | `ipeds_facts` / `school_facts_unified` (`tools/ipeds/mappings.py:36–37, 63`) already maps `locale`, `institution_size`, and `student_faculty_ratio` (`STUFACR`). | Join those three fields into `public.school_campus_life`. No new IPEDS ingestion. |
| **Shared campus-life projection** | None. | New materialized table **`public.school_campus_life`** (one row per canonical `school_id`), built in batch by `tools/campus_life/build_school_campus_life.ts` importing `web/src/lib/campus-life-gates.ts` and `web/src/lib/public-documents.ts`. |
| **Compare projection** | `public.school_browser_rows`. | Add 1 nullable scalar column: `on_campus_ug_pct numeric(5, 4)`. |
| **Visit prompt ruleset** | `data/discovery/cards/v1.json` (17 `reflection_only` cards). | `data/campus-guide/prompts-v1.json` (CC BY-SA 4.0) + pure evaluator `web/src/lib/campus-visit-guide.ts`. |
| **Public API & MCP** | `/api/schools/{school_id}/facts` and MCP `get_school_facts`. | Add typed, CC BY 4.0 attributed `campus_life`, `visit_questions`, and `unmeasured_dimensions` blocks. |

### 5.2 Schema design: `public.school_campus_life`

One row per canonical `school_id`, holding **only gated CDS §F1/§F4/§I-2/§I-3 fields plus IPEDS `LOCALE`, `INSTSIZE`, and `STUFACR`** (no retention, no residuals, no `TRRTTOT`, no demographics):

```sql
create table public.school_campus_life (
  school_id                    text primary key,
  ipeds_id                     text,

  -- IPEDS campus context (public domain; survives CDS takedowns)
  ipeds_data_year              integer,
  locale_code                  integer,       -- IPEDS LOCALE
  locale_label                 text,          -- e.g. 'Large city', 'Small suburb'
  institution_size_code        integer,       -- IPEDS INSTSIZE
  institution_size_label       text,          -- e.g. '10,000–19,999'

  -- CDS provenance (per-section year so F1 and I-3 never silently mix years)
  f1_cds_year                  text,
  f1_source_document_id        uuid references public.cds_documents(id) on delete set null,
  i3_cds_year                  text,
  i3_source_document_id        uuid references public.cds_documents(id) on delete set null,
  combined_filing              boolean not null default false,

  -- CDS Section F1 (fractions on [0, 1] except ages; null if unreported or gated)
  out_of_state_fy_pct          numeric(5, 4),
  out_of_state_ug_pct          numeric(5, 4),
  on_campus_fy_pct             numeric(5, 4), -- F.104 (displayed)
  on_campus_ug_pct             numeric(5, 4), -- F.112 (displayed)
  greek_men_ug_pct             numeric(5, 4), -- F.110 (men/males only; null if blank)
  greek_women_ug_pct           numeric(5, 4), -- F.111 (women/females only; null if blank)
  age_25plus_ug_pct            numeric(5, 4),
  avg_age_ft_ug                numeric(4, 1),
  f1_gate_status               text not null default 'missing',
  f1_gate_reason               text not null default 'no_cds_f1',

  -- CDS Section F4 (allowlisted checkbox enum keys ONLY; zero free text)
  housing_options              text[] not null default '{}', -- llc, theme, wellness, coop, greek, apt_single

  -- CDS Section I-2 & I-3 (Class Sections I.301–I.308 ONLY; never Sub-Sections I.309–I.316)
  class_sections_total         integer,
  small_class_under20_pct      numeric(5, 4),
  medium_class_20_49_pct       numeric(5, 4),
  large_class_50plus_pct       numeric(5, 4),
  very_large_class_100plus_pct numeric(5, 4),
  i3_gate_status               text not null default 'missing',
  i3_gate_reason               text not null default 'no_cds_i3',
  student_faculty_ratio        numeric(4, 1),
  student_faculty_source       text,          -- 'cds_i2' | 'ipeds_ef_d'

  refreshed_at                 timestamptz not null default now()
);
```

*Note on ADR 0008 takedowns (M5):* Under ADR 0008, a takedown sets `participation_status = 'withdrawn'` and `removed_at = now()` on `cds_documents`; it never hard-deletes the row, so `on delete set null` FKs are only a harmless backstop, not the takedown mechanism. Instead, `tools/campus_life/build_school_campus_life.ts` filters candidate documents using the exact shared predicates in `web/src/lib/public-documents.ts` (`isPublicParticipation`, `excludeHiddenQualityDocuments`, and `removed_at is null`), mirroring `tools/trends/trend-builder.ts`. Whenever a takedown runs, it triggers a targeted single-school rebuild (via the existing `ops-page-refresh` path) that clears all CDS-derived columns (`f1_*`, `i3_*`, `housing_options`, resets gate statuses to `'missing'`) while preserving the public-domain IPEDS `locale_*`, `institution_size_*`, and `STUFACR` fallback.

### 5.3 Data-quality gates (`web/src/lib/campus-life-gates.ts`)

Every CDS value passes deterministic gates with structured reason codes (mirroring `TREND_GATE_REASONS` in `web/src/lib/trend-gates.ts`):

1. **Primary-filing selection rule (M3):** Select only primary institutional filings (`sub_institutional is null`), reusing the exact canonical document selection rule from `school_browser_rows` / `school_trend_years`. Exclude sub-institutional filings (e.g., Columbia General Studies `sub_institutional = 'general-studies'`, FY 27% / all-UG 31%, vs. Columbia main filing FY 99% / all-UG 90%). Pin Columbia in unit tests.
2. **Positive allowlist & schema-versioned field map (M4):** Refuse any `cds_fields` row with `value_kind = 'text'`. Resolve all field IDs via a `(schema_version, field_id)` lookup table covering `2024-25`, `2025-26`, and `2026-27` (checkboxes map explicitly to enum keys; unmapped IDs are dropped, never passed through). Pin a unit test with a 2024–25 `F.413` free-text row asserting it never enters `school_campus_life`.
3. **Bounds & `1%`-as-`1.0` complement handling (M3):**
   - Reject percent fractions outside `[0, 1]` and average ages outside `[16.0, 45.0]` (`f1_bounds`).
   - Display only on-campus shares (`F.104`, `F.112`). Use commuter shares (`F.105`, `F.113`) strictly as a cross-check.
   - When both sides are present, check `0.95 <= on_campus + commuter <= 1.05`. **Exception for `1%` stored as `1.0`:** if `commuter === 1.0` and `on_campus >= 0.95` (as seen in Columbia's main filing, `F.104 = 0.99`, `F.105 = 1.0`), interpret `commuter` as `0.01`, pass the on-campus figure, and log `f1_complement_one_as_one_pct` rather than suppressing a valid 99%. Otherwise fail with `f1_housing_sum_mismatch`.
4. **Column-swap & YoY jump guards (M3):**
   - Suppress F1 housing (`f1_column_swap_suspect`) if `on_campus_ug_pct - on_campus_fy_pct > 0.15` (all-undergrad mysteriously >15 pts above first-year) or if `age_25plus_fy_pct - age_25plus_ug_pct > 0.10`.
   - **Year-over-year guard (`f1_yoy_housing_jump`):** When an adjacent primary filing exists in `cds_fields`, hold/suppress F1 if either `on_campus_fy_pct` or `on_campus_ug_pct` moves by more than `0.25` (25 percentage points) year over year, flagging it for review against row-shift bugs.
5. **Greek null-vs-zero discipline (M1):** Blank/null `F.110` / `F.111` stays `null` (omitted on hub, `null` in API). Only pass `0` when explicitly reported as `0` in `cds_fields`. If a school reports `0` for both *and* checks `F.408` (Greek housing), log `greek_housing_conflict` and suppress Greek display until reviewed.
6. **I-3 Class Sections sum check & blank-bin rule (M6):**
   - Read strictly from `I.301–I.308` (never `I.309–I.316`), requiring non-text numeric counts.
   - **Blank-bin rule:** Small colleges legitimately leave `50–99` (`I.306`) or `100+` (`I.307`) blank (verified in `test_tier4_cleaner_i1_i2.py`). Do **not** require 5 of 7 bins populated. Instead, when `I.308` (Total) is present, treat blank bins as `0` and require `sum(populated_bins) >= 10` and `abs(sum - I.308) <= max(2, 0.02 * I.308)` (catches corrupt totals like MIT 2024–25's `I.308 = 41` against bins in the thousands -> `i3_total_mismatch`). When `I.308` is absent, require at least 3 populated bins with `sum >= 10` and no non-integer percent-like rows (`i3_invalid_counts`).
   - Also reject obvious percent-entered-as-count filings (e.g., `I.308 == 100` where bin values are non-integers or `value_kind = 'percent'` -> `i3_percent_not_count`).

---

## 6. Accessibility, Security, Privacy & Legal Safety

### 6.1 Accessibility (WCAG 2.1 AA)

- **Calibrated hub density (PRD 035):** Default render stays compact (~6 facts + 0–2 triggered prompts). Universal visit questions and "Housing options this school lists" stay collapsed behind native `<details>`/`<summary>` disclosures.
- **Visible numeric labels beside every bar:** Housing and class-size bars render as semantic `<dl>` / `<table>` structures with purely decorative fills (`aria-hidden="true"`) and **visible tabular numeric percentages printed directly beside every bar**. Screen readers, low-vision users, and 320px / 400% zoom viewports never rely on bar length alone. Single-hue `--ink` / `--forest` bars require no separate color legend because every bar is labeled in text.
- **Zero color-as-verdict encoding in v1:** With residuals cut from v1, `--ochre-ink` caution badges are removed completely. Campus characteristics (housing share, Greek share, class scale, locale, size) are neutral student-fit facts, never red/green stoplights.
- **Verified contrast tokens:** `.cd-card` uses `background: #faf6ec` (`web/src/app/tokens.css:143–144`), lighter than `--paper` (`#f1ece1`), so `--ink-3` clears 4.5:1 on `.cd-card`, `--paper`, and `--paper-2`. Any caption placed on `--paper-3` (`#ded6c3`) must use `--ink-2` (`web/DESIGN_SYSTEM.md:50–52`). Never use `--ink-4` for text.
- **Accessible copy action:** The "Copy checklist" button copies plain text containing the exact figures and source sections (`§F1`, `§I-3`, `IPEDS`) for pasting into notes or an AI assistant, and announces confirmation via an `aria-live="polite"` region.
- **Voice check:** Follow `web/VOICE.md` strictly on the hub (plain "Campus life" heading, colon-separated subheadings, zero em dashes inside the card so the hub stays within the one-em-dash-per-page cap).
- **Future scatter recipe parity (deferred post-v1):** If a housing scatter recipe ships later, it must include non-pointer parity beyond `aria-describedby`: a sortable table equivalent with the same data, focusable points or a search-to-pin control reading coordinates in an `aria-live` region, and both marker-shape variation and text labels on pinned points.

### 6.2 Security, Privacy & Licensing

- **Positive allowlist against untrusted free text (M4):**
  - `tools/campus_life/build_school_campus_life.ts` refuses every `cds_fields` row with `value_kind = 'text'` and maps F4 checkboxes strictly via `(schema_version, field_id) -> enum_key`. `public.school_campus_life` stores only typed numerics, booleans, and allowlisted enum keys.
  - **Accurate scope of protection:** This prevents stored XSS and indirect prompt injection across the **new hub block, `/api/schools/{id}/facts`, and MCP `get_school_facts`**. Note that raw `public.cds_fields` itself remains publicly readable via PostgREST (including `F.413`/`F.414` text rows); auditing whether any existing `/api/facts` or MCP endpoint reads `cds_fields` text elsewhere is tracked separately under [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md).
  - **Numeric-only prompt interpolation:** `visit_questions` strings come exclusively from Quadfile's authored CC BY-SA ruleset (`data/campus-guide/prompts-v1.json`) with numeric percentage interpolation only (never interpolating free-text strings or school-authored notes).
- **Zero ToS-violating scraping or user-generated content:** No ingestion of Niche, Princeton Review, RateMyProfessors, Reddit, or gated NSSE/SERU/COFHE sources; no user-submitted campus reviews.
- **Zero student PII:** Copying the campus-visit checklist and sorting `/browse` happen 100% client-side with no account, cookies, or server-side shortlist storage.
- **Clean licensing separation (ADR 0009):**
  - Derived CDS §F / §I-3 facts: CC BY 4.0 attribution (explicitly emitted on the `/api/schools/{id}/facts` `campus_life` block, matching existing CDS facts).
  - IPEDS `LOCALE`, `INSTSIZE`, `STUFACR`: public domain (U.S. Dept. of Education).
  - Authored visit-prompt ruleset (`data/campus-guide/prompts-v1.json`): CC BY-SA 4.0.
  - Consistent with PRD 041, do not emit a mixed-license `Dataset` JSON-LD block.

---

## 7. Non-Goals, Risks & Phase 0 Exit Gate

### Explicit non-goals (v1)

- No composite "Happiness Score," "Student Life Grade," or campus ranking.
- No NSSE, SERU, COFHE, HERI/CIRP, or WSJ/College Pulse archive or OIR link-outs (Track B = No-Go).
- No scraping or summarizing of Niche, Princeton Review, RateMyProfessors, or Reddit.
- No Clery Act crime/safety score.
- No retention restatement, peer-bucket residuals, `TRRTTOT`, or IPEDS `OM` ingestion in v1.
- No co-op / 5-year school list or 4-to-6-year graduation gap prompt in v1.
- No Compare filter presets or `/recipes/staying-power` in v1.
- No demographic or Black-student-outcomes disaggregation in this PRD (owned by [PRD 047](047-custom-lenses-and-black-student-outcomes.md)).
- No live LLM generation of visit questions (Track C is 100% deterministic templates over verified numbers).

### Key risks & mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| **Noisy §F1 / §I-3 rows in `cds_fields`** (sub-institutional filings, `1%` stored as `1.0`, column swaps, corrupt I-3 totals, Tier 4 `males`/`females` label drift) | High | Half-day Phase 0 corpus sweep over all ~980 2024–25/2025–26 `cds_fields` documents; fix `_F1_ROWS` in `tier4_cleaner.py` + redrain flagged docs; strict gates + pinned regression tests (Columbia, MIT 2024–25, 2024–25 `F.413`). |
| **Silent hub/MCP drift with PRD 046** | High | Single table (`public.school_campus_life`), single gate module (`campus-life-gates.ts`), single key vocabulary consumed by both PRDs. |
| **Blank fields misread as "none" (Greek or F4 housing options)** | Medium | Omit Greek when `null` (show `0%` only when explicitly reported as `0`); label F4 "Housing options this school lists" and omit when empty. |
| **Mixed CDS years on one card** | Medium | Store and display separate `f1_cds_year` and `i3_cds_year` labels with per-cell source links to the exact year page. |
| **Future §I-3 reporting decline post-U.S. News change** | Low | Not occurring yet (408/409 in 2025–26); graceful degradation + coverage metric monitoring. |

### Phase 0 exit gate (half-day scratch audit)

Most of the original Phase 0 exploration is already complete from the rev 1 review. Finish the remaining corpus check in half a day (`scratch/` only) before shipping UI:

- Compute corpus-wide pass/suppression rates across all ~980 2024–25 and 2025–26 `cds_fields` documents for the housing-sum, YoY-housing (>25 pts), and I-3 sum gates.
- Sweep every F1 percent row stored as `value_num = 1.0` (the Columbia `F.105` shape) and verify the primary-filing rule across all `sub_institutional` schools.
- Measure Greek (`F.110`/`F.111`) fill rate by producer, fix `_F1_ROWS` in `tools/extraction_worker/tier4_cleaner.py` for `males`/`females`, and redrain affected documents (counting caught vs. skipped per `CLAUDE.md`).
- **Hold UI rollout** only if `< 50%` of 2024–25/2025–26 documents pass the F1 gates or `< 40%` pass the I-3 gate after the `_F1_ROWS` / `1.0`-percent fix pass.

---

## 8. Rollout & Effort (~4–5 days, one PR series, no new ingestion)

| Phase | Scope | Rough effort | Exit gate |
| --- | --- | --- | --- |
| **Phase 0: Finish Corpus Audit & Parser Fix** | Half-day `scratch/` sweep of ~980 2024–25/2025–26 `cds_fields` docs (gate pass rates, `value_num = 1.0` F1 percents, `sub_institutional` list, Greek fill by producer) + `_F1_ROWS` `males`/`females` fix in `tier4_cleaner.py` + targeted redrain. | **0.5 day** | Concrete pass-rate report in `scratch/`; `_F1_ROWS` test passes; F1 ≥ 50% and I-3 ≥ 40% pass rates confirmed. |
| **Phase 1: Shared Projection, Gates, API & MCP** | Migration for `public.school_campus_life` + `on_campus_ug_pct` on `school_browser_rows`; `web/src/lib/campus-life-gates.ts` + unit tests (Columbia General Studies, Columbia `F.105 = 1.0`, 2024–25 `F.413` text rejection, MIT 2024–25 corrupt `I.308`, small-college blank upper bins); `tools/campus_life/build_school_campus_life.ts` using `public-documents.ts` + ADR 0008 rebuild hook; `/api/schools/{id}/facts`, MCP `get_school_facts`, `/methodology`, and `MCP_INSTRUCTIONS` updates. | **1.5–2 days** | 100% unit test coverage on gates; zero bad housing sums, sub-institutional leaks, or free-text leaks across a 50-school live spot-check; PRD 046 schema alignment locked. |
| **Phase 2: Compact Hub Block & Visit Guide** | `data/campus-guide/prompts-v1.json`, `web/src/lib/campus-visit-guide.ts`, `CampusLifeCard.tsx` (no retention restatement, ~6 default facts, 0–2 triggered prompts, collapsed universal questions & listed housing options, visible bar numbers, `aria-live` plain-text copy), WCAG AA + 320px/400% zoom + `VOICE.md` check. | **1.5–2 days** | Clean render across 5 archetypes: 0-prompt selective residential (Harvard), multi-prompt selective (Cornell/Duke), low-housing urban (USC), blank-Greek / missing-I-3 partial, and IPEDS-only / pre-2024–25 stub. |
| **Phase 3: Compare (`/browse`) Column** | Add one optional column `"All undergrads on campus %"` in `SchoolBrowser.tsx` backed by `school_browser_rows.on_campus_ug_pct`. | **0.5 day** | Mobile + desktop Playwright checks pass; zero default table bloat. |

**Total rough effort:** **~4–5 days** end-to-end, no new external ingestion. Revisit a standalone housing-continuity recipe (FY vs. all-UG distance from diagonal) only after the hub block has been live for a month and corpus gate pass rates are observed in production.

---

## 9. Decisions Resolved from Review

All six open questions from rev 1 are resolved for v1:

1. **Retention peer buckets:** Cut from v1 (no retention residuals on hub pages; never badge inside the ≥ 95% ceiling). If a future recipe ships, reuse PRD 041's peer definition so Quadfile has one bucket taxonomy.
2. **Transfer-out rate (`TRRTTOT`):** Omit from hub and API headlines (reported `0%` is ambiguous and indistinguishable from untracked). Defer IPEDS `OM` to a separate ingestion project.
3. **Blank Greek participation (`F.110`/`F.111`):** Omit the Greek line on the hub and return `null` in the API when blank; display `0%` only when explicitly reported as `0` in the CDS.
4. **Cross-linking Track C with `/discover`:** Keep the collapsed universal visit checklist self-contained on school pages for v1; add `/discover` cross-links once `/discover` exits soft-launch.
5. **Co-op / 5-year school flag:** Deferred alongside the 4-to-6-year graduation gap prompt. (Note: CDS `E.102` is *not* a co-op indicator; Section E1 has no co-op checkbox.)
6. **Cross-PRD ownership:** PRD 045 owns `public.school_campus_life` and `web/src/lib/campus-life-gates.ts` (shared directly with [PRD 046](046-shortlist-dossier-and-agent-mcp-expansion.md), with zero duplicate `school_dossier_extras`). [PRD 047](047-custom-lenses-and-black-student-outcomes.md) owns all demographic and disaggregated Black student outcomes. [PRD 048](048-major-aware-match-list-builder.md) owns 6-digit CIP major outcomes.
