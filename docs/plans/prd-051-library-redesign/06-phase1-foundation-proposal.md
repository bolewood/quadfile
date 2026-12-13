# Phase 1 Foundation Proposal · Option A Library System (`PRD 051`)

**Status:** Delivered for review on `/ink-lab/library` (`noindex, nofollow`).  
**Scope guardrail:** Zero production theme mutation on `/`, `/browse`, `/schools/*`, `/match`, `/scholarships`, or `/pipeline-observation`. All Library tokens live strictly inside `.qf-library` (`web/src/app/library-tokens.css`). Only the approved Skip-to-content accessibility fix (`A3` in `web/src/app/layout.tsx` & `web/src/app/tokens.css`) touches shared layout markup.

---

## 1. Visual Palette & Contrast Table (Verified Ratios)

| Token Role | Existing (`tokens.css`) | Proposed Library (`library-tokens.css`) | Contrast Verification | Decision Impact |
|---|---|---|---|---|
| Ground (`--paper`) | `#f1ece1` | **`#f7f5eb`** | `13.91:1` w/ `#1e2822` | Lighter archival paper reading ground |
| Card surface | `#faf6ec` | **`#fffef8`** | `9.21:1` w/ `#254f39` | Clear figure/table lift without stark `#ffffff` |
| Note tint (`--paper-2` / `--paper-note`) | `#e9e3d4` | **`#e9eddf`** | `7.82:1` w/ `#254f39` | Soft sage emphasis for ledgers, Early Index, pills |
| Primary ink (`--ink`) | `#1c1e1b` | **`#1e2822`** | `13.91:1` on `#f7f5eb` | Subtle forest undertone on dark copy |
| Muted meta (`--ink-3`) | `#65645d` (`4.64:1` on `paper-2`) | **`#4b594c`** | **`6.78:1` on paper · `6.23:1` on note** | Upgrades muted labels safely past `4.5:1` AA |
| Accent (`--forest`) | `#3f5b3a` (`6.44:1`) | **`#254f39`** | **`8.52:1` on paper · `7.82:1` on note · `9.21:1` on card** | Richer forest primary CTAs & single-accent discipline |
| Archival caution (`#f6ead1` / `#96501c`) | Hairline rule + `--ink-2` | **`#f6ead1` bg · `#96501c` border · `#7a3e12` head** | **`6.97:1` heading · `12.74:1` body** | Warm librarian callout distinct from red alarms (`#8c2a1f`) |
| Focus outline (`D2`) | `2px solid #3f5b3a` (`outline: none` on Home search) | **`3px solid #254f39` + `2px #f7f5eb` halo** | `>= 8.52:1`; `Highlight` in `forced-colors` | Rejects prototype `#104aa6` blue & `#bd6a24` orange leaks |

---

## 2. Typography, Numeric Integrity & Hybrid Voice Rules (`V1 B`)

1. **Numeric precision (`D3`):** `font-variant-numeric: tabular-nums lining-nums; font-feature-settings: "tnum", "lnum";` applied uniformly across metrics, tables, chart ticks/readouts, and ledger counts — resolving the prototype's missing `tabular-nums` on `.stat b`, `.rates strong`, and `#hits dd`.
2. **Expressive vs Utility Hierarchy (`V1` / `V2`):**
   - **Homepage:** Newsreader `clamp(40px, 5vw, 66px)` with at most one restrained forest italic clause (`<em>straight from the source.</em>`), concrete factual lead preserving admissions/scores/aid/outcomes/free/original-file cues, elevated search frame (`SchoolSearch variant="library"`), and rebalanced Bands 3–5 rail (`Early Index` feature + calm Trust/Privacy/Coverage rail).
   - **Utility Routes (`/browse`, `/match`, `/scholarships`):** Plain upright Newsreader headings naming the user's task (`Find colleges that fit what matters to you`), avoiding repetitive rhetorical italic questions.
   - **School Hubs:** Newsreader display title + contiguous `"Common Data Set"` SEO subtitle & opening copy (`P2`).

---

## 3. Reconsidered Eight-Metric Presentation (`P1 A`, `LibraryMetricBand.tsx`)

Preserving all `8` metrics from `web/src/lib/metric-band.ts` without forcing one uniform 8-cell grid:
- **Tier 1 · Editorial Lead Strip:** Up to `4` high-impact decision metrics in Newsreader serif (`Acceptance rate`, `Sticker price` [with equal-weight `In-state` / `Out-of-state` lines], `Average net price` [with interactive `NetPriceDetails` ⓘ + `outOfStateGap`], `6-yr graduation rate`), adapting automatically down to sparse profiles (`Goshen College`: 4 cells -> 4 lead cards, 0 empty placeholders).
- **Tier 1.5 · Conditional Early Decision Pill:** Renders **only** when the college publishes binding ED data (`Bowdoin`: `14.9% · Fall 2025 -> /schools/bowdoin/early-decision`), leaving **zero empty ED real estate** on Purdue or Goshen.
- **Tier 2 · Supporting Archival Ledger:** Preserves remaining `4` metrics (`Enrolled yield`, `Undergraduates`, `SAT middle 50%`, `ACT middle 50%`, plus fallbacks `Need-based grant`, `Retention`, `Earnings`) with every sparkline, percentile `RangeTickBar`, submit-share caption, delta, and clickable source anchor.
- **Safety guard:** `partitionLibraryMetrics()` retains the `cellsTouch` anti-subtraction rule so `need_grant` is never placed adjacent to `sticker`.

---

## 4. Operator & Downstream Isolation Verification (`R2`)

- `/pipeline-observation` (`.po-page` & `pipeline-observation.css`) imports only `:root` variables for font/text/ground and enforces its strict `ALLOWED_HEX` unit test (`pipeline-observation.test.ts:374-455`). Because Phase 1 isolates Library variables under `.qf-library`, `/pipeline-observation` experiences zero style changes — and even after `:root` token graduation in Phase 2+ (`D1`), `/pipeline-observation.test.ts` remains protected because `--paper`/`--ink`/`--forest` contain no teal (`#2a9d8f`) or blue hexes.

---

## 5. Staged Governing Doc Proposals (Not Applied Until Phase 1 Decision `D1`)

- **`web/DESIGN_SYSTEM.md` (proposed updates after `D1` approval):**
  - Replace hex references (`#f1ece1` -> `#f7f5eb`, `#faf6ec` -> `#fffef8`, `#e9e3d4` -> `#e9eddf`, `#3f5b3a` -> `#254f39`, `#65645d` -> `#4b594c`, caution `#f6ead1` / `#96501c` / `#7a3e12`).
  - Document `.qf-lib-band` 2-tier metric hierarchy & paper-first/accent-bar vs full-bleed `.school-record` outcome (`P1-H`).
  - Update stale non-italic homepage H1 documentation (`DESIGN_SYSTEM.md:164`) to match the approved hybrid direction (`V1 B`).
- **`web/VOICE.md` (proposed updates after `D1` approval):**
  - Align `VOICE.md:70,151-153` with hybrid voice: editorial front-door invitation on `/` while explicitly preserving plain task headings on utility routes and strict `/privacy` & license accuracy.
