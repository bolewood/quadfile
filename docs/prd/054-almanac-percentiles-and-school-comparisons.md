# PRD 054: Almanac percentiles and school comparisons

**Status:** Draft rev 2 (2026-12-21). Ready for reader testing and conditional engineering planning. No implementation or release approved.
**Created:** 2026-12-21
**Author:** Quadfile Product Director with the Bolewood Office
**Related:** [PRD 041](041-school-page-trends-and-insights.md) (school trends), [PRD 045](045-student-experience-and-staying-power.md) (class sections), [PRD 049](049-personalized-discovery-and-browse-unification.md) (Discovery), [PRD 051](051-library-redesign.md) (Library), [ADR 0008](../decisions/0008-takedown-process.md) (withdrawals), [ADR 0011](../decisions/0011-portable-annual-editions.md) (annual editions), [design system](../../web/DESIGN_SYSTEM.md), [voice](../../web/VOICE.md)

---

## Summary

Give families an optional percentile view on the [Bates class-size chart](https://www.quadfile.org/schools/bates#class-size). In fall 2025, the same 65.2% share of small sections placed Bates at the 76th percentile among reporting colleges in the sample and the 29th among reporting arts and sciences colleges. Make the reason for that difference easy to see.

## Problem, with evidence

“About two in three undergraduate sections at Bates have fewer than 20 students. Is that unusual?” The answer depends on which colleges a family has in mind. Give readers the college’s own numbers first, then let them change the comparison and understand why the answer changes.

### Bates snapshot · 2026-12-21

[2025–26 CDS, I3, physical page 40](https://api.quadfile.org/storage/v1/object/public/sources/bates/2025-26/5f3e152d2ecfc6834738437c5a23375cdbffe6b86c2f85e15a874706b1813a8f.pdf#page=40) reports 88 and 157 sections in the two small bands. Quadfile calculates (88 + 157) ÷ 376 = 65.16%.

N includes Bates. L counts the other colleges with a smaller share and T counts those tied with Bates.

| Fall 2025 group | N | Median | L | T | Check | Display |
|---|---:|---:|---:|---:|---|---|
| Reporting colleges | 395 | 50.6% | 299 | 0 | 100 × 299 / 394 = 75.9 | 76th percentile |
| Arts & sciences colleges | 77 | 69.7% | 22 | 0 | 100 × 22 / 76 = 28.9 | 29th percentile |

## Goals and non-goals

Pilot one existing chart on Bates’s school page, **undergraduate class sections with fewer than 20 students** (CDS I3). Use the full eligible reporting sample even though only Bates gets the control. Keep the current chapter, fall selection, comparison years, gaps, table and source links. No additional chart, overall school score, custom peer builder, API change or new service. Admissions, wait lists, Early Decision and other schools need separate comparability review.

Keep the [Almanac headline and subhead review](../backlog.md#almanac-headlines-and-school-specific-subheads) independent. A clear question and a dated school-specific answer should work even if the comparison is unavailable.

## Design

Use the existing [Almanac chapter](../../web/src/components/Almanac.tsx) and [plot](../../web/src/components/AlmanacPlot.tsx). A seminar and a lecture each count once. The chart cannot tell a student how often they will sit in a small class.

- **Share under 20** is the default. Connect Bates’s shares across consecutive, supported falls. Mark each group median with a distinct labeled dash. **Percentile** replaces the scale with 0–100 and a labeled 50th-percentile reference. Use separate dots for each fall. Never connect percentile or median observations. Keep the raw counts and share visible.
- **Compare with** starts at *Reporting colleges*. The other choice is *Reporting arts and sciences colleges*. Keep both selected falls and keyboard focus when switching. Show coverage for each selected fall and the data date. In both views say, “Different colleges report each fall. The median and percentile can change even if Bates stays the same.”
- **Subhead** · “In fall 2025, 245 of 376 undergraduate sections at Bates had fewer than 20 students (65.2%). The median among 395 reporting colleges in this sample was 50.6%.” Changing groups replaces the second sentence with “Among 77 reporting arts and sciences colleges in this sample, the median was 69.7%.” Say “about the same” when the shares match to one decimal place. Preserve relevant source qualifications.
- **Percentile reading** · “Bates was at the 29th percentile. Of the 76 other reporting arts and sciences colleges, 22 had a smaller share.” Give ties separately. Higher means a larger share of small sections. Avoid quality judgments, nationwide claims, causal explanations and predictions about a student’s schedule.
- **Two falls** · Show both samples and how many colleges qualified in both, including Bates. State the change only in Bates’s share, in percentage points, calculated before rounding. Keep the existing counts and distribution. Never summarize a change in rank. Defer a fixed-panel mode.

## Data and calculation

### Which schools count each fall

Use the same approved observations as the Almanac. Match public, published, unremoved, unflagged whole-institution filings to school, document, edition year and original digest. Respect withdrawals, holds and corrections. Require one unambiguous comparable observation per school and **reported fall**. Never infer fall from the edition label, substitute another year or choose among unresolved duplicates.

For this pilot, reproduce the approved share from the 2–9 and 10–19 bins divided by all undergraduate class sections. Exclude supplementary subsections. Require nonnegative integer counts, a positive total, a sum no larger than the total and agreement within 0.000000001 of the approved share on a 0–1 scale. Reject conflicts in any required field. Missing unrelated sections or unusual upper bands do not disqualify an otherwise supported share.

Start with the release’s Discovery core, one vote per matched school. The narrower group uses [2021 Carnegie Basic](https://carnegieclassifications.acenet.edu/carnegie-classification/classification-methodology/2021-basic-classification/) code 21, baccalaureate colleges with an arts and sciences focus. Hold that classification fixed across falls and explain the proxy beside the control. A missing classification excludes a school only from the narrower group. For each fall show the qualifying count against the full reference list. In 2025 that means 395 of 1,608 colleges or 77 of 200 arts and sciences colleges. Neither group is a national census.

### Percentiles, gaps and corrections

Compare exact fractions by cross multiplication. Include Bates in N and the median of school shares, averaging the middle two for even N. Count other schools strictly below Bates as L and tied with it as T. Follow the ascending midrank in [Discovery](../../tools/discovery_v2/stats.py#L217-L243). Plot `100 × (L + T/2) / (N − 1)`. Round once, half up from this exact ratio, to a whole percentile for all reader text. Never round Discovery’s tenths again. Use “smallest share” or “largest share” for unique extremes. For other scores rounding to 0 or 100 use “below the 1st percentile” or “above the 99th percentile.” If all tie, say so and show 50th. Rounded percentages never determine ties.

**Proposed floor** · 30 qualifying schools including Bates per group per fall. With fewer, or if Bates is outside the group, keep any valid Bates share and explain the gap in comparative marks, claims and table cells. Keep the chosen group and year. Never substitute another group. Missing or withheld Bates data leaves a gap in both views. Never bridge a gap or treat it as zero.

**Freshness** · Build a static comparison with the existing release. Bind it to the reference list, classification version and approved source set for the fall, including school IDs, filing digests, eligibility and counts. Rebuild affected groups on changes, removals or corrections, including peer-only changes. Invalidate old comparisons and their cached membership lists before serving changed data. If the release or inputs cannot be matched to current approvals, show current approved raw data alone with a reason. A withdrawn Bates observation disappears everywhere. If freshness cannot be enforced, keep the feature off.

## Acceptance criteria

1. Reproduce both rows with dated inputs. Changing the group leaves the fall and 245/376 intact. For 2024, 221/363 and 11 of 63 other arts and sciences colleges below Bates, with no ties, give 17.4603… → **17th**. For 2024 and 2025 show 64 and 77 qualifying schools, 54 in both, or 357 and 395 with 283 in both. Bates rose from 60.9% to 65.2%, up 4.3 percentage points. No rank delta in either view. Test 2019 to 2020 separately. Going from 317/459 to 294/452 gives a drop of 4.0 percentage points. Subtracting the displayed values would give 4.1.
2. Verify the same outputs in Python and JavaScript. Treat 1/3 and 2/6 as tied. Distinct ratios that display alike stay distinct. Test all ties, extremes, a half step (42.5 → 43rd), 29 versus 30 schools, absent classification, missing fall, duplicate, partial filing and a 0.1 percentage point discrepancy. Withhold the conflicting comparison. Simulate a withdrawn peer while Bates is unchanged. No stale statistic or list can remain. Removing the pilot restores the original chart.
3. **View the numbers and sources** exposes each fall’s counts, percentage, group, coverage, median, L, T, whole percentile, calculation and source page. Stack labeled details at 375 px with no page overflow. On demand link the selected fall and group to a static, accessible list of exactly N qualifying schools and their public evidence. Keep other lists out of the initial page.
4. Verify keyboard, touch, zoom and screen-reader use. Use named controls with selected states and visible focus. Explain gaps without color or hover. Announce a committed selection once through one polite status, e.g. “Fall 2025. Arts and sciences. 77 reporting. Bates 65.2%, 29th percentile.” Give the reason instead when unavailable.
5. Before building, ask a student and a counselor to explain the 76th and 29th results without prompting. Ask what changed across two falls and what a missing comparison means. Misreading a rank as a percentage, a quality score or a change at Bates calls for revision and another trial. Before expanding, repeat with fresh readers from both groups, including a tie and a withheld fall. These checks can expose a misunderstanding. They cannot establish general comprehension.

## Rollout and risks

1. Test the two readings with families before building. A reader should be able to name the group, explain what the percentile measures and say why the school’s own share did not change.
2. If approved, enable only Bates I3. Check both groups against the current source list, accounting for any differences from the dated snapshot. Verify keyboard and screen-reader behavior, narrow screens and withdrawals before exposing comparisons.
3. Keep the existing share chart available on rollback. Revisit the group label and the proposed 30-school floor before expanding. The floor protects against very small groups. It cannot establish representativeness.

## What changed in rev 2

Independent reviews caught double rounding in the 2024 example and a misleading trend across changing samples. This revision separates annual points, shows coverage and overlap, and specifies how to withhold stale comparisons. A single-fall prototype informed the design. Reader trials and production acceptance remain open.
