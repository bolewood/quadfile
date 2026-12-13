> **UNPUBLISHED DRAFT (Phase 0 Only)** — Proposed tracking issue title and body per `02-IMPLEMENTATION-PRD.md`. **Do NOT publish to GitHub** or open PRs until Anthony authorizes Phase 1+.

# Proposed Title

`Library redesign for students and families, with research and source parity`

---

# Proposed Body

### Pinned References
- **PRD:** [051-library-redesign.md](../../prd/051-library-redesign.md)
- **Integration Branch / Worktree:** `library-redesign` (`/home/santhonys/orca/workspaces/quadfile/library-redesign`)
- **Base `origin/main` SHA:** `2335325c19da8b1c0c4df814ef61fee7036fd622`
- **Designer Brief Baseline / Prototype SHA:** `d7fc7a3bd657051a260d73bf11f1a86aa881f7ed` / `3303e30e5d9d0b8e8c91fc22b2fa4ab3af632a8`
- **Decision Memo:** [00-decision-memo.md](00-decision-memo.md)
- **Parity Ledger (`62` rows):** [01-parity-ledger.csv](01-parity-ledger.csv)
- **Routes & Assets Inventory (`97` entries):** [02-routes-inventory.csv](02-routes-inventory.csv)
- **QA Baseline:** [03-qa-baseline.md](03-qa-baseline.md)
- **Independent Challenge Appendix:** [05-independent-challenge-appendix.md](05-independent-challenge-appendix.md)

### Decision Log (Blocking Phase 1 Entry)

| ID | Decision | Status | Owner | Answer / Date | Covered Ledger IDs |
|---|---|---|---|---|---|
| `P1` | School hub hierarchy, `.school-record` header, `MetricBand`, & 1-click source access | Decided | Anthony | `P1 A` · 2026-12-13 (evolve 8-metric grouping/presentation; zero empty ED space) | `P1`, `P3`, `F1`, `P9`, `P11` |
| `N1` | Top navigation labels, `More` / `HeaderSchoolSearch`, `Shortlist` 0/1/2+, & Home Bands 3–5 | Decided | Anthony | `N1 B` · 2026-12-13 (preserve capabilities; redesign Bands 3–5 density/sequence) | `N1`, `N2`, `N3`, `H1`, `H3`, `S1`, `H4`, `H5`, `N4` |
| `V1` | Scope of conversational voice, split italics, & Library token sheet validation | Decided | Anthony | `V1 B` · 2026-12-13 (hybrid voice; Option A Library visual evolution) | `V1`, `V2`, `D1` (+ `V3`) |

| `D1` | Global `:root` token graduation, governing docs & operator isolation | Decided | Anthony | `D1 A` · 2026-12-13 | `D1`, `D2`, `D3`, `R2` |
| `P1-H` | Paper-first folio masthead & Phase 3 amendments | Decided | Anthony | `P1-H A` · 2026-12-13 (demote IPEDS/Carnegie, `"View original report"`, 375px admit-rate fold) | `P1`, `P2`, `P8` |
| `P1-M` | 2-tier metrics, ED elevation & caution folding rules | Decided | Anthony | `P1-M A` · 2026-12-13 (visible concise caution, folded detail, family copy) | `P1`, `P9`, `F1` |

### Milestones & Exit Gates
*Milestone completion requires: reviewed preview commit SHA, desktop (`1280x800`), tablet (`768x1024`) + mobile (`375x812`) screenshots at matched states, portable ZIP visual packet, ledger row IDs verified, full applicable checks from `03-qa-baseline.md`, mobile skip audit, honest exceptions, and reversible commit range.*

- [x] **Phase 0 · Phase 0 Audit & Decision Packet** (Base `2335325`; 62 ledger rows, 97 routes, 495 Playwright smoke passed, 3,307 Vitest passed, 24+ raw curl checks, 28 matched screenshot pairs, `CLS=0` on base vs `0.114` prototype). **Accepted 2026-12-13 (`P1 A`, `N1 B`, `V1 B`).**
- [x] **Phase 1 · Shared Visual Tokens, Skip Link & Reference Sheet** (`a5784409`; `D1 A`, `P1-H A`, `P1-M A` decided 2026-12-13 with portable ZIP packet `Quadfile-Library-Phase1-Visual-Packet.zip`).
- [x] **Phase 2 · Global Token Graduation (`D1 A`) & Homepage (`H1`–`H8`, `V1 B`, `N1 B`)** (`63b2ab2`, bounded polish & Addendum `626a781` · `origin/main` reconciled at `142a479`)
  - Graduated canonical Library tokens in `tokens.css` (isolated `.po-page`/`.dq-page`/`.usage-page` on `#f1ece1`), synced `DESIGN_SYSTEM.md` & `VOICE.md`, restored `"The reference desk"` / `"Let’s look it up."`, descriptive homepage `<title>`, hero live scale line distinguishing CDS (`6,600+` reports / `750+` schools) vs federal (`6,200+`), plain-language search availability + `Clear search` control, `768px` 2-col hero retention, Early Index single-row class-share table, audience-grouped `Footer` (keeping `"Formerly collegedata.fyi"` flagged per ADR 0010 Decision 7), and single-active nav underlines (`Browse` vs `More`).
- [/] **Phase 3 · School Family (`/schools/[school_id]`, Year & Stat Pages)** (`P1`–`P11`, `T1`–`T3`, `F1`–`F3`, **`E1`**) — **Built, Automated QA Verified (`2026-12-13`), Packaged for Design Review**
  - Applied `P1 A`, `P1-H A`, `P1-M A`: Paper-first Library folio masthead with `4px` `--ink-a` top stripe, family-facing characteristics with IPEDS/Carnegie moved to researcher block, 1-click `View original report` CTA (`latestValidReport`, omitted on directory-only `Institution profile` pages), mobile `375×812` opening-viewport identity + admit rate (`327 px < 812`), `.cd-fields__layout` `minmax(0, 1fr)` eliminating `278 px` mobile year-page overflow, 2-tier unwrapped `MetricBand` with conditional Binding ED spotlight (`0` empty ED space when absent), amber/glasses visible `Keep in mind` cautions, interactive charts/disclosures, sparse (`southern-utah-university`, `goshen-college`) + withheld (`georgia-tech/2022-23`, `fairleigh-dickinson-university-florham-campus/2024-25`) + subpages verified (`509 passed | 215 skipped | 0 failed`, `14/14` `mobile-school-a11y.spec.ts`, `3,412` Vitest, `0` SSR SEO regressions). Packaged in `Quadfile-Library-Phase3-Visual-Packet.zip`; **stopped for design review before Phase 4.**
- [ ] **Phase 4 · Browse (`DiscoveryStudio`)** (`B1`–`B5`, `N1`, `V1`)
  - Keep PRD 049 `DiscoveryStudio`, `GuidedWizard`, `ProDrawer`, `FilterPanel`, `ResultCard`, 9-col `ResultsTable`, live ranker, and lazy `schools-core.d855b944fd7c.json`.
- [ ] **Phase 5 · Shortlist Briefing, Compare & Match** (`L1`–`L4`, `M1`–`M2`, `N2`, `PR1`)
  - Keep `ShortlistBriefing`, `ComparisonDossier`, `SchoolBrowser`, `AiPromptStudio` (+ optional `.txt` export), `SharedListBanner`, `quadfile.shortlist.v1`, federal vs CC BY 4.0 split (`L3`), full `MatchListBuilder`, and accurate `/privacy` wording (`PR1`).
- [ ] **Phase 6 · Scholarships, Early Index, Methodology & Recipes** (`S1`–`S2`, `E1`–`E2`, `R1`)
  - Keep 95-award `/scholarships`, `66`-school `EarlyRoundPage`, `/early-index` + 3 CSVs, `/methodology/*`, and `/recipes/*`.
- [ ] **Phase 7 · Long-Tail Routes, Chrome & Full Release Sign-off** (`N1`–`N6`, `R1`–`R2`, `A1`–`A2`, `X1`–`X3`)
  - Polish `/schools`, `/about`, `/privacy`, `/feedback`, `/coverage`, `/api`, print & error states; complete manual VoiceOver/NVDA, 200%/400% zoom, `forced-colors`, `320/768/1440` verification before release approval.

### Separate Parked Follow-Up Backlog (Do Not Mix Into UI Redesign PRs)
- **Data Integrity (Lead 1 · `E1`):** Backfill Bowdoin `verified_date` / `verified_cds_year` in `data/early-rounds/schools.json`; independently audit Howard `2024–25` vs `2025–26` C21.
- **Data Integrity (Lead 2 · `T3`, `X4`):** Populate `purdue` entries in `verified_values.jsonl` (`a076a17` year/download withholding) and fix static `pricing-power-recipe-data.ts:871` (`0.3638` / `0.3788` from suspect `30,272`).
- **Data Integrity (Lead 3 · `T2`, `X4`):** Consume extracted `H.101` aid-period metadata in `trend-gates.ts:778-779` and enforce `H.204`/`H.205` & `J >= K` checks on `school_merit_profile`.
- **PRD 050 Completion (`F2`, `P11`):** Build per-field `scorecard-provenance.ts` + `NPCURL` ingestion pipeline.
- **PRD 050 Attribution Sync (`F2`):** Reconcile Bowdoin's approved summary & attribution citing College Scorecard's 2022–23 release and period against PRD 050 before public release.
- **Early Rounds Status State (`E1`):** Add an expected-date-passed / awaiting-confirmation state on EarlyRoundPage (e.g., Bowdoin Dec 11 expected release date paired with a Dec 12 verification date).
- **Admissions Chart Copy (`T1`):** Replace `"enrolled seats"` wording (`AdmissionsTrendPlot.tsx` / `TrendCharts.test.tsx`) with factual language describing applicants, admitted students, and enrollment.
- **Repo Maintenance (`X4`):** Remove 404 `/changes` entry in `llms-txt.ts:78`; add CWE-1236 formula guard in `SchoolBrowser.tsx:160-164`; clean up unlisted Tailwind `gray` in `format.ts:83,88` and `privacy/page.tsx:65`; sync `DESIGN_SYSTEM.md:164` & `VOICE.md` after `V1`.

### Acceptance Rule
Zero silent feature retirements. Close only when all checks in `03-qa-baseline.md` and `04-QA.md` (including manual screen-reader/zoom gates owned by Anthony / Release QA) pass on the final candidate commit or carry signed-off exceptions.
