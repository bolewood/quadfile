# PRD 041 Amendment A: the caution library (for editorial review)

**Status:** Approved by the owner 2026-12-12 (decisions 2A–8A, wording edits applied below); ready to build. Companion to
[PRD 041 Amendment A](041-school-page-trends-and-insights.md#amendment-a-draft-interpretation-and-cautions).

This is where the librarian's voice gets decided. Every entry has exact wording, a trigger computed
from reported figures, a priority, a source, and the schools it fires for today. Where my wording
departs from the owner's draft, both are shown with the reason.

**How the counts were made.** Over the 258 schools with a published summary on 2026-12-12, each
school's latest fall with figures that passed the trend gates (`gate_status = 'passed'`). School-page
counts (section 3) use all 726 schools with a Common Data Set on file. Figures are as each school
reported them; "{…}" is filled in by code, never by the writer.

## 1. Voice rules for every note

- Say what the number covers or can't show. Never why it changed, never what the reader should do
  about their own chances.
- Every figure in a note is reported or computed in code from reported counts, with its year.
- One idea per note, two sentences at most. (Info controls, which open on request, may run to
  four. `early_decision_gap` is the one approved three-sentence note.)
- Plain words for parents and students: "early decision applicants", not "ED"; "first-year
  students", not "C1 enrolled".
- "We" is allowed when the note is about what Quadfile has or doesn't know ("we can't tell", "we
  could find"). Never "we" for an opinion about the school. One exception, from the owner's draft:
  `old_report`'s "We'd check with the college" (decision 2).
- No em dashes, no exclamation marks, no "only" before a share unless it's under half.

## 2. Essential qualifications (always next to the metric, never use a caution slot)

These are true of every school that shows the metric, so they go with the number wherever it
appears: school page, Browse, compare, Match, briefings, API and MCP.

### 2.1 `net_price_in_state`: who the net price covers, at public colleges

| | |
|---|---|
| Applies | Every public college showing a Scorecard net price or income bracket. |
| Caption (live, #700) | "In-state students with federal aid, after grants" |
| Info control (live, #700) | "Average for first-time, full-time {State} residents who received federal aid, after grants and scholarships. Students from other states usually pay more; the college's net price calculator gives a personal estimate." |
| **Approved** addition to the info control | "Coming from another state? In {year}, {school}'s published cost for living on campus was {gap} higher for out-of-state students, before financial aid." Example: "Coming from another state? In 2024–25, Purdue's published cost for living on campus was $18,802 higher for out-of-state students, before financial aid." |
| Owner's draft | "Coming from another state? This average covers students paying in-state tuition. Your cost could be considerably higher." |
| Why the change | Keeps your opening question. The middle sentence is already in the caption. "Considerably higher" is a guess Scorecard can't back, because it has no out-of-state net price; the published-price gap is a fact IPEDS reports. |
| Source | Scorecard documentation p. 14; IPEDS total price on campus, in-state and out-of-state (`sticker_price_in_state`, `sticker_price_out_of_state`). |
| Rule | Shown only when both prices exist for the same year and out-of-state is higher. The year is the IPEDS price year, which is usually later than the net price year (net price is 2023–24 in the June 2026 release, per PRD 050), so the sentence names its own year and says "before any aid" so it isn't read as an addition to the net price. |
| Also proposed (live copy fix) | The live info control says "{State} residents". Scorecard's wording is students "who pay in-state tuition" (documentation p. 14). The two can differ, and the page should use Scorecard's definition. Proposed: "…first-time, full-time students paying in-state tuition who received federal aid…". Decision 7. |

Examples, 2024–25 published prices (IPEDS; the subtractions were recomputed, the prices were read
from production, and UCLA, UNC in-state and UF out-of-state also match their published summaries):

| School | In-state | Out-of-state | Gap |
|---|---|---|---|
| Purdue University | $26,172 | $44,974 | $18,802 |
| University of North Carolina at Chapel Hill | $27,020 | $59,229 | $32,209 |
| University of California-Los Angeles | $41,990 | $76,190 | $34,200 |
| University of Florida | $23,521 | $45,799 | $22,278 |

### 2.2 `sat_submitters`: who the SAT range describes

| | |
|---|---|
| Applies | Every SAT range shown, with the share from the same fall's CDS C9. |
| Live today | Metric band: "{pct} of enrolled first-years sent the SAT". |
| **Approved**, under 50% | "Only {pct} of {school}'s incoming students submitted SAT scores in fall {year}. The published range describes those students." Example: "Only 35% of Bowdoin's incoming students submitted SAT scores in fall 2025. The published range describes those students." |
| **Approved**, 50% or more | "{pct} of {school}'s incoming students submitted SAT scores in fall {year}. The published range describes those students." |
| ACT | The same two templates with "ACT", the same-fall rule and the zero rule (owner, 2026-12-12). |
| Owner's draft | "Only 18% of enrolled students submitted SAT scores. That makes this range a little harder to interpret." |
| Why the change | "Harder to interpret" leaves the reader guessing how. "Describes them, not the whole class" says what to keep in mind. |
| Source | CDS C9. |
| Rule | The share and the range must come from the same fall. Shares round to whole percent as the live caption does; under 1% reads "under 1%". At 0%, show no range and no note. Two of these are code changes: today `metric-band.ts` shows a range whenever both quartiles exist, and allows the share to come from a different year. Fires with "Only" for 200 of the 242 published schools with a reported SAT share (83%; 202 are under 50%, two of them at 0%). That's why it's a qualification, not a caution. |

Examples: Lindenwood University 0.6% ("under 1%") and Hiram College 1.2% ("1%"), both fall 2025;
Bowdoin 35% and Barnard 38% (both under 50%, so "Only"); Harvey Mudd 67% for fall 2026 (no "Only",
no second sentence). Pitzer College reports 0% for fall 2024, so no range and no note.

### 2.3 `earnings_cohort`: whose earnings these are

| | |
|---|---|
| Applies | Every Scorecard 10-year earnings figure. |
| **Approved** caption | "These earnings reflect students who started college more than a decade ago. A lot can change in that time, including the job market." |
| **Approved** info control (a small table) | Started college: {entry_years} · Earnings measured: {earn_years} · Dollar basis: {dollar_year} dollars · Who's included: students who received federal aid and were working and no longer enrolled when earnings were measured. |
| June 2026 data | "…who started here in 2009–10 or 2010–11 and were working, not in school, in 2020 and 2021, in 2022 dollars." |
| Owner's draft | "These students started college more than a decade ago. A lot can change in that time, including the job market." |
| Why the change | Your second sentence is kept as written. The first names the years and the group, because "more than a decade" goes stale (entry to today is 15 to 17 years) and Scorecard counts only federally aided students who were employed and not enrolled (documentation, earnings section). |
| Source | Scorecard cohort map, stored per field (PRD 050). |
| Ships with | PRD 050 step 1b, which stores the period. No year is shown until then. |

### 2.4 `old_report`: moved from the caution list to the school page

| | |
|---|---|
| Applies | Schools whose newest Common Data Set on file is 3 or more years older than `cds_freshness_floor()` (2025–26 today, so 2022–23 or older). The 12 schools with a 2026–27 file don't move the floor. |
| **Approved** as written | "The newest Common Data Set we could find for {school} is for {year}. We'd check with the college before relying on these figures." |
| Owner's draft | "The latest report we could find is three years old. We'd check with the college before relying on these figures." |
| Why the change | Names the document and the year instead of an age that goes stale. Your second sentence is kept. |
| Where | Under the school name, not under the summary. It fires for **124** schools, and **none** of them has a published summary, so in the "Keep in mind" block it would never appear. |
| Source | `institution_cds_coverage.latest_available_cds_year`. |

Examples: Covenant College (2012–13), Woodbury University (2013–14), Prairie View A&M University
(2020–21), Georgia Southern University (2021–22).

## 3. Editorial cautions ("Keep in mind", at most two)

Under the summary paragraph, heading "Keep in mind". Each caution is true of some schools only.

### 3.1 `early_decision_gap`

| | |
|---|---|
| Applies | Use the school's latest C1 fall (the fall the page's acceptance rate comes from), and only if that same fall has C21 counts. The early decision admit rate is at least 1.5 times the overall rate, and early decision admits are at least 20% of all admits. Not shown when the C21 counts look wrong: early decision admitted equals applicants, or early decision admits are over 60% of all admits (that is likely early action). |
| Severity | **High** when early decision admits are 30% or more of all admits; otherwise **medium**. |
| **Approved** (high and medium alike; severity sets order only) | "For fall {year}, {school} admitted {ed_rate} of early decision applicants and {overall_rate} of applicants overall. Early decision accounted for {share} of all offers of admission. Students who apply early can differ from other applicants, so these figures can't tell us whether applying early improved an individual student's chances." |
| Why three sentences | Owner, 2026-12-12: the old ending presupposed that applying early helped, and the overall pool includes early decision applicants. Three short sentences beat two overloaded ones; this note is the one exception to the two-sentence rule. |
| Owner's draft | "Early applicants were admitted at a higher rate. The two groups of applicants can be quite different, so we can't tell how much applying early helped." |
| Why the change | "Early decision", because C21 is early decision only (early action isn't counted). The rates are named, so "higher" isn't left vague. Your ending is kept. |
| Source | CDS C1 (applicants, admitted), C21 (early decision applicants, admitted). |
| Fires | 11 of 258 (4%); 4 high. Duke is the edge case: its latest C1 fall is 2025, which has no C21 counts; its fall 2024 figures (17.3% against 5.7%, 35% of admits) would be high. The rule above leaves it out rather than mix years with the page's acceptance rate. Grinnell misses at 19.99% of admits. |

| School | Fall | Early decision admitted | Overall | Early decision share of admits | Severity |
|---|---|---|---|---|---|
| Barnard College | 2025 | 476 of 1,437 (33.1%) | 10.1% | 45% | high |
| University of Pennsylvania | 2025 | 1,266 of 9,503 (13.3%) | 4.9% | 35% | high |
| Davidson College | 2025 | 358 of 1,232 (29.1%) | 12.6% | 32% | high |
| Bowdoin College | 2025 | 296 of 1,985 (14.9%) | 6.8% | 31% | high |
| Johns Hopkins University | 2025 | 835 of 7,639 (10.9%) | 6.1% | 27% | medium |
| Emory University | 2025 | 1,049 of 4,728 (22.2%) | 10.3% | 27% | medium |
| Boston College | 2024 | 1,434 of 4,288 (33.4%) | 16.2% | 25% | medium |
| Wellesley College | 2025 | 301 of 1,023 (29.4%) | 14.8% | 24% | medium |
| Swarthmore College | 2025 | 228 of 1,281 (17.8%) | 7.5% | 23% | medium |
| Bates College | 2025 | 318 of 949 (33.5%) | 14.8% | 22% | medium |
| Boston University | 2025 | 2,165 of 6,907 (31.3%) | 12.8% | 22% | medium |

Rendered for Bowdoin:

> **Keep in mind**
>
> For fall 2025, Bowdoin admitted 14.9% of early decision applicants and 6.8% of applicants
> overall. Early decision accounted for 31% of all offers of admission.
>
> Students who apply early can differ from other applicants, so these figures can't tell us whether
> applying early improved an individual student's chances.

### 3.2 `small_class`

| | |
|---|---|
| Applies | The summary cites the share of first-years sending SAT or ACT scores, and the C1 first-year class of the latest fall it cites for that share is under 300. Later: IPEDS retention, once its cohort count is loaded. Never the acceptance rate (its base is applicants) or CDS retention (B22 reports no count). |
| Severity | **Low**. |
| **Approved** (by class size) | n ≥ 150: "There were {n} students in the incoming class in fall {year}. With a class that small, just {k_words} students represent about one percentage point." ({k} = round(n ÷ 100) as a word: 187 → "two", 272 → "three".) 100 ≤ n < 150: "…just one student represents about one percentage point." n < 100: "…each student represents about {pp} percentage points." ({pp} = 100 ÷ n to one decimal place: 70 → 1.4.) |
| Source | CDS C1, C9. |
| Fires | 10 of 258 (4%). Evergreen State is the near miss: it cites fall 2022 (class 279) and fall 2025 (358), and the later fall decides. |

All 10 (first-year class, latest cited fall): Rocky Mountain College 187 (2025), Albertus Magnus
College 226 (2024), Beloit College 228 (2025), Harvey Mudd College 231 (2026), Lake Superior State
University 247 (2024), Hiram College 249 (2025), Goucher College 265 (2025), Immaculata University
271 (2023), Washington College 271 (2025), Chatham University 272 (2024). At 187 students, one
student is about 0.5 percentage points.

### 3.3 Priority when more than two apply

1. Sort by severity for that school: high, then medium, then low. Severity is set per school by the
   rule in each entry, so early decision outranks the others only where its share of admits is
   large.
2. If severities tie, show the caution whose figure the summary cites. If both are cited, or
   neither, use the library order (3.1, then 3.2).
3. Show at most two.

Today no school triggers both, so each of the 21 schools gets at most one note (11 early decision,
10 small class). That's 8% of published summaries. The cap and the order matter once the library
grows.

## 4. Considered and not adopted

| Draft | Why not | Instead |
|---|---|---|
| "Interested in a particular major? Some programs have their own admission requirements and can be considerably more competitive." | No source says which schools admit by program; CDS C1 is institution-wide. Shown for every school, it's general advice, not a fact about this one. | One fixed line on Match only, where it's general guidance rather than a claim about one school: "Acceptance rates here are for the whole college. At some colleges, programs such as nursing or engineering admit separately and can be more competitive." |
| Sticker price is not net price | Every page already shows net price next to the published price. | Nothing. |
| Low SAT submission as a caution | Fires for 83% of schools with an SAT figure. | Qualification 2.2. |

## 5. Owner decisions (2026-12-12)

All eight approved: 1 with the wording edits applied above; 2A ("we", including "We'd check with
the college"); 3A (out-of-state gap); 4A (old report under the school name); 5A (thresholds as
initial editorial values); 6A (major note on Match only); 7A (Scorecard's in-state tuition wording);
8A (same fall for share and range, no range at 0%), applied to ACT as well as SAT.

Lead's call, recorded: the early decision note uses the same three sentences at both severities;
severity only orders it against other cautions.

## 6. Next: "Worth a closer look" (direction, not built)

The owner separates two editorial features. "Keep in mind" prevents a likely misunderstanding and
stays selective (21 of 258 summaries today; no caution is manufactured). "Worth a closer look"
rewards curiosity and should eventually be much more common: real discontinuities (for example the
direct-admission jumps in #708), unusual positions against peers, things a reader would want to
explore. It needs its own PRD; nothing in this library builds it.
