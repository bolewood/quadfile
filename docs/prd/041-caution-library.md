# PRD 041 Amendment A: the caution library (for editorial review)

**Status:** Proposed wording, 2026-12-12. Nothing here is built. Companion to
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
- One idea per note, two sentences at most.
- Plain words for parents and students: "early decision applicants", not "ED"; "first-year
  students", not "C1 enrolled".
- "We" is allowed when the note is about what Quadfile has or doesn't know ("we can't tell", "we
  could find"). Never "we" for an opinion about the school.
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
| Proposed addition to the info control | "Coming from another state? For {year}, the published price for out-of-state students living on campus was {gap} higher." |
| Owner's draft | "Coming from another state? This average covers students paying in-state tuition. Your cost could be considerably higher." |
| Why the change | Keeps your opening question. The middle sentence is already in the caption. "Considerably higher" is a guess Scorecard can't back, because it has no out-of-state net price; the published-price gap is a fact IPEDS reports. |
| Source | Scorecard documentation p. 14; IPEDS total price on campus, in-state and out-of-state (`sticker_price_in_state`, `sticker_price_out_of_state`). |
| Rule | Shown only when both prices exist for the same year and out-of-state is higher. |

Examples, 2024–25 published prices (IPEDS):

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
| Proposed, under 50% | "Only {pct} of first-year students who enrolled for fall {year} sent SAT scores. The range describes them, not the whole class." |
| Proposed, 50% or more | "{pct} of first-year students who enrolled for fall {year} sent SAT scores." |
| Owner's draft | "Only 18% of enrolled students submitted SAT scores. That makes this range a little harder to interpret." |
| Why the change | "Harder to interpret" leaves the reader guessing how. "Describes them, not the whole class" says what to keep in mind. |
| Source | CDS C9. |
| Rule | At 0%, no range is shown, so no note. Fires with "Only" for 202 of the 242 published schools with an SAT figure (83%). That's why it's a qualification, not a caution. |

Examples: Lindenwood University 0.6% and Hiram College 1.2% (both fall 2025); Bowdoin 35% and
Barnard 38% (both under 50%, so "Only"); Harvey Mudd 67% for fall 2026 (no "Only", no second
sentence). Pitzer College reports 0% and no range, so it gets no note.

### 2.3 `earnings_cohort`: whose earnings these are

| | |
|---|---|
| Applies | Every Scorecard 10-year earnings figure. |
| Proposed | "These are earnings in {earn_years} of students who started college in {entry_years}, in {dollar_year} dollars. A lot can change in that time, including the job market." |
| June 2026 data | "…earnings in 2020 and 2021 of students who started college in 2009–10 or 2010–11, in 2022 dollars." |
| Owner's draft | "These students started college more than a decade ago. A lot can change in that time, including the job market." |
| Why the change | Your second sentence is kept as written. The first names the years, because "more than a decade" goes stale and the real gap is about 15 years. |
| Source | Scorecard cohort map, stored per field (PRD 050). |
| Ships with | PRD 050 step 1b, which stores the period. No year is shown until then. |

### 2.4 `old_report`: moved from the caution list to the school page

| | |
|---|---|
| Applies | Schools whose newest Common Data Set on file is 3 or more years older than the current CDS year (today: 2022–23 or older). |
| Proposed | "The newest Common Data Set we could find for {school} is for {year}. We'd check with the college before relying on these figures." |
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
| Applies | The school's latest C1 fall also has C21 counts, and the early decision admit rate is at least 1.5 times the overall rate, and early decision admits are at least 20% of all admits. |
| Severity | **High** when early decision admits are 30% or more of all admits; otherwise **medium**. |
| Proposed, medium | "Early decision applicants were admitted at {ed_rate} for fall {year}, against {overall_rate} overall. The two groups of applicants can be quite different, so we can't tell how much applying early helped." |
| Proposed, high | Same, with this added as the middle sentence: "{share} of admitted students came through early decision." |
| Owner's draft | "Early applicants were admitted at a higher rate. The two groups of applicants can be quite different, so we can't tell how much applying early helped." |
| Why the change | "Early decision", because C21 is early decision only (early action isn't counted). The rates are named, so "higher" isn't left vague. Your ending is kept. |
| Source | CDS C1 (applicants, admitted), C21 (early decision applicants, admitted). |
| Fires | 11 of 258 (4%); 4 high. |

| School | Fall | Early decision admitted | Overall | Early decision share of admits | Severity |
|---|---|---|---|---|---|
| Barnard College | 2025 | 476 of 1,437 (33.1%) | 10.1% | 45% | high |
| University of Pennsylvania | 2025 | 1,266 of 9,503 (13.3%) | 4.9% | 35% | high |
| Davidson College | 2025 | 358 of 1,232 (29.1%) | 12.6% | 32% | high |
| Bowdoin College | 2025 | 296 of 1,985 (14.9%) | 6.8% | 31% | high |
| Emory University | 2025 | 1,049 of 4,728 (22.2%) | 10.3% | 27% | medium |
| Johns Hopkins University | 2025 | 835 of 7,639 (10.9%) | 6.1% | 27% | medium |
| Boston College | 2024 | 1,434 of 4,288 (33.4%) | 16.2% | 25% | medium |
| Wellesley College | 2025 | 301 of 1,023 (29.4%) | 14.8% | 24% | medium |
| Swarthmore College | 2025 | 228 of 1,281 (17.8%) | 7.5% | 23% | medium |
| Bates College | 2025 | 318 of 949 (33.5%) | 14.8% | 22% | medium |
| Boston University | 2025 | 2,165 of 6,907 (31.3%) | 12.8% | 22% | medium |

Rendered for Bowdoin:

> **Keep in mind**
>
> Early decision applicants were admitted at 14.9% for fall 2025, against 6.8% overall. 31% of
> admitted students came through early decision. The two groups of applicants can be quite
> different, so we can't tell how much applying early helped.

### 3.2 `small_class`

| | |
|---|---|
| Applies | The summary cites the share of first-years sending SAT or ACT scores, and that fall's C1 first-year class is under 300. Later: IPEDS retention, once its cohort count is loaded. Never the acceptance rate (its base is applicants) or CDS retention (B22 reports no count). |
| Severity | **Low**. |
| Proposed | "The share sending test scores is based on {n} first-year students for fall {year}, so a few students can move it by a point or more." |
| Source | CDS C1, C9. |
| Fires | 9 of 258 (3%). Another 9 schools have a class under 300, but their summaries don't cite the test share. |

Examples (first-year class, fall): Rocky Mountain College 187 (2025), Albertus Magnus College 226
(2024), Beloit College 228 (2025), Harvey Mudd College 231 (2026), Lake Superior State University
234 (2025), Hiram College 249 (2025), Goucher College 265 (2025), Washington College 271 (2025),
Chatham University 272 (2024). At 187 students, one student is about half a point.

### 3.3 Priority when more than two apply

1. Sort by severity for that school: high, then medium, then low. Severity is set per school by the
   rule in each entry, so early decision outranks the others only where its share of admits is
   large.
2. If severities tie, show the caution whose figure the summary cites. If both are cited, or
   neither, use the library order (3.1, then 3.2).
3. Show at most two.

Today no school triggers both, so each of the 20 schools gets at most one note (11 early decision,
9 small class). That's 8% of published summaries. The cap and the order matter once the library
grows.

## 4. Considered and not adopted

| Draft | Why not | Instead |
|---|---|---|
| "Interested in a particular major? Some programs have their own admission requirements and can be considerably more competitive." | No source says which schools admit by program; CDS C1 is institution-wide. Shown for every school, it's general advice, not a fact about this one. | One fixed line in the admissions section help text and on Match: "Acceptance rates here are for the whole college. Some programs, such as nursing or engineering, admit separately and can be more competitive." |
| Sticker price is not net price | Every page already shows net price next to the published price. | Nothing. |
| Low SAT submission as a caution | Fires for 83% of schools with an SAT figure. | Qualification 2.2. |

## 5. Decisions for the owner

1. **Wording:** approve or edit each "Proposed" line above.
2. **"We":** (a) allowed for what Quadfile can or can't tell, as above [recommended] / (b) never.
3. **Out-of-state gap sentence (2.1):** (a) add it to the info control [recommended] / (b) keep the
   info control as it is.
4. **`old_report` placement (2.4):** (a) under the school name, on all 124 pages [recommended] /
   (b) in "Keep in mind" (never shows today).
5. **Thresholds:** early decision 1.5 times and 20% (high at 30%); small class under 300; old report
   3 years. (a) As proposed / (b) other values.
6. **Major-specific note:** (a) help-text line as above [recommended] / (b) leave it out.
