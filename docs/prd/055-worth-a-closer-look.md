# PRD 055: “Worth a closer look” on school profiles

**Status:** Draft (2026-12-25), for editorial review. Nothing built. No implementation or publication approved.
**Created:** 2026-12-25
**Author:** Quadfile Product Director with Claude
**Related:** [#757](https://github.com/bolewood/quadfile/issues/757), [PRD 041](041-school-page-trends-and-insights.md) (trends and summaries) and its draft amendment [#701](https://github.com/bolewood/quadfile/pull/701), [#708](https://github.com/bolewood/quadfile/issues/708) (source checks), [#715](https://github.com/bolewood/quadfile/issues/715) (staged publication), [PRD 051](051-library-redesign.md) (Library), [PRD 054](054-almanac-percentiles-and-school-comparisons.md) (percentiles), [Almanac headline review](../copy/almanac-headlines.md), [ADR 0008](../decisions/0008-takedown-process.md) (withdrawals), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## Summary

Point out one checkable pattern in a college's own admissions counts, put its qualification beside it, and offer a next question the page can answer. When nothing qualifies, the page stays as it is.

The live Almanac already covers 360 schools and already compares applications with enrollment. This proposal has to beat that sentence. We screened all 360. Nineteen match the pattern. Six pass the numerical screen, and three more, including Bowdoin, wait on a source review. None is approved.

**Recommendation:** approve a private 25-college reading pilot. Decide whether to build after comparing the drafts with what those pages say today.

> Be conservative about conclusions and generous with observations.

## The example

> WORTH A CLOSER LOOK
>
> **4,669 more applications. Seven more students.**
>
> First-year applications to Bowdoin rose from 9,376 in fall 2022 to 14,045 in fall 2025. The entering class went from 508 students to 515.
>
> **Keep in mind** · Applications also rose in both falls between. The entering class stayed between 504 and 515.
>
> **You might also wonder…** [Did Bowdoin also make more offers of admission?](https://www.quadfile.org/schools/bowdoin#admissions-trends/2022/2025)
>
> Sources: [2022–23](https://www.quadfile.org/schools/bowdoin/2022-23#q-2-0-50f302f460bb58f4871f1388baa23c6e2a1e9019049157c4f081d921cecd671c) · [2023–24](https://www.quadfile.org/schools/bowdoin/2023-24#q-2-0-fdea41b4932a9f084a45385143a3dc5c263eb4409a5000182e0bbfad43af730e) · [2024–25](https://www.quadfile.org/schools/bowdoin/2024-25) · [2025–26](https://www.quadfile.org/schools/bowdoin/2025-26#q-2-0-c7602c26cc2cf9d7c60ce7409ec25aee6c150f9deb20ff8f4a6cef8e0766cbad)

All counts are first-time, first-year students in CDS section C1.

| Fall | Applied | Offered admission | Enrolled | Original |
|---|---:|---:|---:|---|
| 2022 | 9,376 | 862 | 508 | [p. 11](https://www.bowdoin.edu/ir/pdf/bowdoin-cds_2022-2023.pdf#page=11) |
| 2023 | 10,966 | 879 | 504 | [pp. 14–15](https://www.bowdoin.edu/ir/pdf/bowdoin-cds_2023-2024.pdf#page=14) |
| 2024 | 13,265 | 946 | 507 | [2024–25 report](https://www.quadfile.org/schools/bowdoin/2024-25), pp. 11–12 |
| 2025 | 14,045 | 957 | 515 | [pp. 11–12](https://www.bowdoin.edu/ir/pdf/bowdoin-cds_2025-2026.pdf#page=11) |

All four rows were checked against the original PDFs on December 25. The linked chart answers the question with +11.0%. Its table gives the counts, 862 and 957, or 95 more offers. None of this says why applications rose or what a student's chances are.

**Not ready to publish.** The fall 2024 counts are already on Bowdoin's [acceptance-rate page](https://www.quadfile.org/schools/bowdoin/acceptance-rate), but not in the approved history behind the Almanac, so its chart shows a gap. That is a gap in our review, not a missing report. Add the 2024 record to the approved history first, then rerun the screen. Don't copy the numbers from another page. The “Keep in mind” note above depends on it.

## What this adds to the live page

| On the page today | What it does | What is missing |
|---|---|---|
| [Almanac opening](../../web/src/components/Almanac.tsx) | Compares the first and last reviewed falls. At Bowdoin: “Compared with fall 2001, fall 2025 had 9,509 more applicants and 63 more first-years.” | Uses the longest span whether or not it is interesting. Doesn't mention falls in between. |
| Admissions chapter | Shows every count, any two falls, calculations and sources | The reader has to know which years to pick |
| PRD 041 summary and “Keep in mind” | A checked paragraph on several measures | On Almanac pages, folded under “More key figures and report notes” |

The gain varies. Penn's opening already says “45,603 more applicants and 10 more first-years” since 2010. Montana State's already uses the same two falls we would choose. The new parts are a recent window chosen by rule, a qualification beside the figures and a next question. If readers don't find those useful, we should stop.

**Neighboring work.** PRD 041 keeps the multi-measure summary. PRD 054 owns comparisons with other colleges. The headline review owns chapter questions, which stay as they are. This PRD covers one school compared with itself.

## Goals and non-goals

- A reader can say what changed, between which falls and among whom, then open the evidence.
- A school with no qualifying pattern gets no block, placeholder or apology. There is no quota.
- No causes, motives, verdicts, superlatives, predictions or advice about a student's chances.
- No new chart, service, ranking or API field, and no change to Browse. No block outside the Almanac schools.

## Which patterns qualify

| Pattern | Decision |
|---|---|
| Applications moved, enrollment barely did | In the pilot. Used first when both patterns qualify. |
| Applications moved, offers barely did | In the screen, but no draft in this snapshot. Penn also qualifies, and enrollment comes first. This pilot can't tell us whether offer drafts work, so they need their own review before use. |
| Applications and offers moved in opposite directions | Not in this pilot. It needs its own rule, because offers can't be both flat and falling. The Citadel shows the risk: in the approved records, offers went from 2,828 in fall 2023 to 851 in fall 2025. Its public [2024–25 report](https://www.quadfile.org/schools/citadel-military-college-of-south-carolina/2024-25), not yet in the approved history, gives 3,046 (2,406 men + 634 women + 6 of unknown gender). The whole drop came in one year. |
| Share of enrolled first-years who sent SAT or ACT scores moved by 20 points or more | Next, not now. These shares come from trend rows, outside the reviewed history behind the Almanac. They need the same source review first. We have not counted how many would qualify. |
| Comparisons with other colleges; Early Decision against overall rates; wait lists; cost, aid or outcomes; student groups; anything mixing sources or starting before fall 2022 | Needs separate editorial approval |

### The screen

Code decides whether a pattern exists, using whole counts before rounding.

1. **Same evidence as the chart.** Use the Almanac's [`observations()`](../../web/src/lib/almanac.ts): approved records matched to the public file, with held, conflicting and duplicate falls removed. If PRD 041's trend rows disagree, hold the item.
2. **Reported falls.** Take the fall from the reviewed period, never from the report's edition year.
3. **Recent.** Start at the first usable fall from 2022 on, normally 2022 or 2023. That start is fixed for the pilot; choose how it moves forward before any launch. End at the latest usable fall, at least two years later and no earlier than 2024. That record's edition must be the newest report listed for the school. Compare edition with edition, not edition with fall.
4. **A real change.** Applications moved by at least 25%, and the flat count (enrollment or offers) by no more than 5%. Both falls need applications and offers. The enrollment pattern also needs enrollment.
5. **Not an accident of the endpoints.** Require three usable falls. In every usable fall, the flat count's change from that fall to the latest must be at most 5% of that fall's count. Compare each of the first two usable falls with the latest. Applications must move in the same direction in both comparisons. A later turn, like Lehigh's, doesn't fail the screen. It must be stated beside the figures, and the editor decides whether the headline is still fair.
6. **Large steps.** If any count moves 50% or more between neighboring usable falls, even across a gap, hold it until someone checks the originals (#708). Zero to zero is not a step.
7. **Missing falls.** Hold the item and look for the report. If it is public, link it, review it into the approved history or hold it, and rerun the screen. If no report can be found, record the search; an editor may then approve with the gap stated. Never describe an unreviewed report as missing.
8. **Zero and small counts.** A zero start has no percentage change, so it never qualifies. Neither does an entering class under 100, where one student is more than 1%. From 100 to 299, add the approved [small-class note](../../web/src/lib/cautions.ts). A reported zero is still a number; a blank is unknown.

### What the screen found

Snapshot of December 25, 2026: that morning's public manifest matched to approved records in commit `92251ba7`. Later filings and corrections will change it.

| Result | Schools |
|---|---:|
| Match and pass the numerical screen | 6 |
| Match, held for a missing fall (Bowdoin, Virginia Tech) | 2 |
| Match, held for a large step and a missing fall (Maryville) | 1 |
| Match, declined by rule 5 | 10 |
| Comparable, no pattern | 180 |
| Not comparable: no two-year comparison (91), newest report older than fall 2024 (30), newest report has no usable admissions fall (23), no admissions record (16), class under 100 (1) | 161 |
| **Almanac schools** | **360** |

Passing means ready for a person to review. Reconciliation with PRD 041 and editorial source checks remain part of that review. Before the missing-fall hold, 8 schools pass at 5%, 18 at 10% and 2 at 2%. Start at 5% and let readers judge whether the results are interesting.

## Words and placement

**One place.** An approved block replaces the opening's “Compared with fall…” sentence. The chapter question above it, the three latest counts and the link to all falls stay. Without an approved block, today's sentence stays.

**Overlap.** Leave the chapter's cards and published summaries alone. Instead, the editor reads each draft beside the current opening, the chapter and the published summary. If any of them already gives a reader the same finding, decline the draft. Different years or an added qualification count only if they change what a reader learns. The notes don't restate the headline's figures.

**Headline.** At most two short sentences with both changes. The dated sentence always follows. Code supplies every number.

**Keep in mind.** At most two notes, filled in by code from approved wording. Include any gap an editor accepted, and any change in the falls between that alters the picture. Link the report for every fall a note relies on. Lehigh's must say that applications peaked at 20,396 in fall 2024, before 19,342 in fall 2025. Notes about how a count was made come before notes about size. An essential qualification that doesn't fit means no block.

**You might also wonder…** One question from a fixed list, shown only if the linked chart answers it for the same two falls. After enrollment, ask about offers. After offers, ask how many admitted students enrolled. If there is no answer, leave the question out.

**Design.** Use existing type, color and caution styles. The block's text and its links to the source reports are in the page itself and work without JavaScript. The question links to the static chapter anchor (for example, `#admissions-trends`). With JavaScript, enhance it to select the two falls using the dated link in the example. Nothing depends on color or hover, and it works at 375 px and by keyboard. No new routing or infrastructure.

## Writer, checks and publication

Reuse the [insight pipeline](../../tools/insights/README.md): code builds facts, a writer phrases them, code checks the draft, a separate model judges it and a person approves it. Automatic summary generation is currently off by default. This PRD does not turn it on.

What has to change:

- **Facts.** The summary's fact sheet has applications but no offer or enrollment counts. Give the observation its own small fact record and hash. Adding facts to the shared sheet would change every school's hash and queue every summary for rewriting.
- **Checks.** The current checks expect 45 to 115 words and read only numerals, so “Seven more students” would go unchecked. Add a short-form profile and check spelled-out numbers. The headline is checked as strictly as the prose.
- **Judge.** Ask whether the headline is fair given every fall in between, as well as the existing questions about support, cause, prediction and voice.
- **Approval.** A person approves every item, with the source pages and values recorded. Today the large-change flag stops automatic publication, but [`review.py`](../../tools/insights/review.py) can still approve without a recorded source check. Close that gap for observations.
- **Storage.** Keep live and draft versions side by side, as #715 does for summaries. A pending draft never removes an approved block.
- **Freshness.** Store the document IDs, edition digests, falls and counts. Before showing a block, match them to the current approved records. A withdrawal, hold or correction to any fall used removes the block at once and restores today's sentence. A newer report queues a review; the dated block can stay meanwhile, labeled with its falls.

## Pilot: 25 colleges

Bowdoin is the worked example and isn't counted. The rest are drawn from the other Almanac schools by rule:

1. Take every match that passes or is held.
2. Split the remaining places evenly among declined, no pattern and not comparable. In each group take two colleges under 2,500 undergraduates, one larger public and one larger private, then others, in order of SHA-256 of `757:<school_id>`.

This keeps public, private, small and sparse colleges in the sample, along with ordinary pages that should stay unchanged. The lists below are a dated result. Never put them in code. A refresh reruns the rule, and groups may grow, shrink or be empty. No group owes us an approved draft.

In this snapshot the draw has 10 public and 15 private colleges, 7 of them under 2,500 undergraduates and 4 with two or fewer usable falls. It over-represents matches on purpose; use the table above for how often patterns occur. The rule was tightened during drafting, partly because of Maryville. The hash order never changed.

**Drafts to read** (applications, then entering class). All seven use the enrollment pattern.

The first and last falls for all seven were matched to the original files on December 25, as was Virginia Tech's fall 2024. Other falls in between still need that check.

| College | Falls | Applications | Entering class | Reviewer must resolve |
|---|---|---|---|---|
| [Virginia Tech](https://www.quadfile.org/schools/virginia-tech#admissions-trends/2022/2025) | 2022–2025 | 45,321 → 57,755 | 7,166 → 7,133 | Held: the public [2024–25 report](https://www.quadfile.org/schools/virginia-tech/2024-25) gives 52,296 applications and 7,289 entering students (sheet CDS-C, C49:C51). That fits the pattern, but it must enter the approved history first |
| [Lehigh](https://www.quadfile.org/schools/lehigh#admissions-trends/2022/2025) | 2022–2025 | 15,163 → 19,342 | 1,511 → 1,535 | State the 2024 peak |
| [Florida Atlantic](https://www.quadfile.org/schools/florida-atlantic-university#admissions-trends/2022/2025) | 2022–2025 | 24,268 → 41,299 | 4,371 → 4,260 | Is “111 fewer” fairly called little change? |
| [Stetson](https://www.quadfile.org/schools/stetson-university#admissions-trends/2023/2025) | 2023–2025 | 7,824 → 11,957 | 638 → 663 | Nearly all the rise came in fall 2024 |
| [Utah State](https://www.quadfile.org/schools/utah-state-university#admissions-trends/2022/2025) | 2022–2025 | 16,069 → 21,235 | 4,625 → 4,594 | Fall 2023 dipped to 4,393 |
| [Montana State](https://www.quadfile.org/schools/montana-state-university#admissions-trends/2022/2025) | 2022–2025 | 28,794 → 19,892 | 3,752 → 3,743 | Offers went from 73.3% to 99.4% of applicants. The originals print the same totals, but did the way applications are counted change? |
| [Penn](https://www.quadfile.org/schools/upenn#admissions-trends/2022/2025) | 2022–2025 | 54,588 → 72,544 | 2,409 → 2,420 | Is it better than today's sentence? |

**Examples we would decline**

| College | Tempting line | Why not |
|---|---|---|
| Maryville (held) | “2,517 more applications. 35 fewer students.” | The public [2024–25 report](https://www.quadfile.org/schools/maryville-university-of-saint-louis/2024-25) isn't in the approved history. An [earlier source check](../audits/source-verification/2026-12-12-large-change-25.jsonl) read 4,410 applications and 956 entering students that fall. Enrollment then fell to 835, so it wasn't flat. |
| Texas A&M | “19,545 more applications. Six fewer students.” | The class was 13,721 in 2023. Matching endpoints hide a rise and a fall. |
| Wabash | “582 more applications. Six more students.” | The class dipped to 229 in 2023, then recovered. |
| Albion | “2,610 more applications. 11 fewer students.” | Applications nearly doubled to 10,062, then fell by about 2,000. |
| West Texas A&M | “2,486 more applications. 200 more offers.” | Applications jumped to 8,618 in 2024, then fell to 7,270. |
| Southeast Missouri State | “3,080 more applications. 20 more students.” | The class was 1,381 in 2024, more than 5% above 2025. |
| Illinois Tech | “5,034 more applications. 17 fewer students.” | Only two usable falls, with two not in the approved records. |

**No pattern:** California Lutheran, Concord, Cal Poly Pomona, Aurora, Creighton, University of the Pacific. **Not comparable:** Union, Daemen, Rochester, Providence, NJIT. Reviewers confirm that today's page is enough. Daemen's held 2024 enrollment stays held, and Providence, which has no approved history, gets nothing invented.

### How we review

1. **Prepare.** Refresh the snapshot. Save each page's current opening, admissions chapter and published summary, if any. Summary text was not available for this draft. Resolve the holds and questions above and check every cited count against the original.
2. **Read side by side.** An editor compares each draft with the opening, chapter and summary, unlabeled where the format allows. Decline drafts that repeat them. Score accuracy (pass or fail), relevance, readability and what a family learns. Record approve, revise or decline, with a reason.
3. **Ask people.** A student and a counselor each read at least three drafts and one page with no block. Ask what changed, for whom, over which falls, and what it says about getting in.
4. **Decide.** Continue only if there are no factual errors, no reader takes a draft as a cause or a prediction, and the editor prefers the proposed text for more than half of the eligible drafts reviewed. Eligible means it passed the screen with any hold resolved. Drafts declined in review, including for overlap, stay in the total. Two readers can expose a misunderstanding. They can't prove there isn't one.

## Acceptance criteria

1. Reproduce the snapshot counts and the Bowdoin figures from dated inputs. The same snapshot gives the same draw. A changed snapshot may not.
2. Tests cover a zero start, a class of 99 and of 100, exact 5%, 25% and 50% boundaries, two falls, a missing fall, a held count, zero to zero, duplicate falls, an edition that differs from its reported fall, and a newer report without a usable fall. Adding fall 2024 clears Bowdoin's hold and makes Maryville fail.
3. A wrong number, spelled-out number, year, direction, school or population fails the checks, in the headline too. So do causes and predictions.
4. With JavaScript off, the block's text is readable and each source link opens its report. With it on, the question link also selects the named falls. Check both at desktop and phone widths and by keyboard.
5. Withdrawing, holding or changing the record for any fall used, including one in between such as Bowdoin's 2023, removes the block and restores today's sentence. A pending draft changes nothing public.
6. The block replaces the opening comparison and never appears beside it. Every approved draft has a recorded overlap check against the chapter and published summary. Existing cards and summaries are unchanged.

## Rollout

1. **Now:** editorial review of this PRD.
2. **If approved:** the private pilot. No page changes.
3. **If the pilot succeeds:** a separate decision on implementation, then publication of only the approved items. Record affected pages before and after. Turning the block off restores today's opening.
4. **Later:** test-score shares, after source review. Wider thresholds only if readers ask for more.

## Decisions for editorial review

1. **Run the pilot?** Recommended.
2. **Headline.** Keep the two-part form from the issue, or lead with the dated sentence? Recommended: keep it for the pilot and test both. The headline review moved a similar line out of the chapter heading because it doesn't stand alone, and the voice guide warns against the same two-beat headline on every page. At no more than 9 of 360 schools, repetition is a small risk.
3. **Thresholds.** 25% and 5%, with three usable falls? Recommended for the pilot.
4. **Placement.** Replace the opening comparison? Recommended, so the page gains a better sentence without another block of numbers.

## Risks

- **A true sentence can mislead.** Endpoints can hide a reversal. The every-fall rule, the missing-fall hold and visible notes reduce this.
- **A counting change can look like a trend.** Counts alone can't rule it out, so a person reads the originals.
- **Few schools qualify.** Nine at most may not justify the work. The pilot decides that before anything is built.
