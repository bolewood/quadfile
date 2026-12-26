# PRD 056: Institutional Finance Scorecard

**Status:** Draft for review, December 26, 2026. Supersedes the proposed build in [PRD 055](055-fac-financial-archive.md). No release or production change approved.

**Proposed owners:** Quadfile Product owns the questions and comprehension tests. Engineering owns the source mappings, validation and exports. Almanac owns presentation and accessibility.

**Related:** [IPEDS coverage](021-ipeds-coverage-layer.md), [endowment facts](027-endowment-financial-health.md), [school trends](041-school-page-trends-and-insights.md), [peer comparisons](054-almanac-percentiles-and-school-comparisons.md), [evidence and editions](../decisions/0011-portable-annual-editions.md).

## The decision

A parent looking at Berea's FY2023 figures sees $243.5 million in revenue and investment return against $132.7 million in expenses. Investment return alone was $116.6 million. The $110.8 million difference changes sign when investment return is excluded. Can the parent discover that in one action and explain why neither figure tells them how much cash Berea had left?

Build a financial chapter in the existing school Almanac. Let families, counselors and researchers inspect how an institution funds itself, what it spends money on and how its endowment changes. The scorecard has **no numerical grade, risk category or prediction**.

| Milestone | Reader outcome | Required source |
|---|---|---|
| M1 · Financial foundation | Trust the entity, period, amount and provenance behind each exhibit | NCES IPEDS Finance |
| M2 · Revenue, expenses and balance sheet | Explore a signed Sankey, change fiscal year, isolate investment effects and inspect exact amounts | IPEDS Finance, mapped separately by form |
| M3 · Endowment | Explain additions and withdrawals, see reported distribution and return ratios against peers, and put growth in economic context | IPEDS Finance Part H, with separately labeled CPI and market context |

**One source per financial exhibit.** IPEDS owns the institutional numbers throughout M1–M3. Validate them within the source. Do not reconcile every field to other filings, substitute a value from another dataset, or silently switch sources in a time series. A contextual index never supplies a missing school value. Existing CDS, College Scorecard, IPEDS API and endowment recipe contracts remain unchanged.

## Why this replaces the archive proposal

The [Form 990 exploration and audit pilot](055-fac-financial-archive.md#why-the-investigation-moved-from-form-990-to-fac) began with a budget of 100 numbers. The team examined 60 returns for 20 colleges and retrieved 192 Federal Audit Clearinghouse (FAC) reports. Audits exposed details about borrowing and liquidity. Extraction quality, ongoing review cost and campus coverage remained unproven.

Working backward from two prototypes for Earlham, Berea, Oberlin and Limestone showed that IPEDS alone could power the revenue Sankey, balance sheet and endowment history. The second review found that the appealing FY2023 example concealed failure on investment losses, misleading policy interpretations and a break in a time series. All four schools were private nonprofits. The examples establish test cases, not national readiness.

The December 2026 decision retains those exhibits and makes their interpretation testable. **Defer the broad FAC archive, automated audit extraction, cash-flow tab and headline operating cash figure.** Also defer 990 ingestion, closure and recovery research, a cross-source financial warehouse and any financial health score. No reader feature in this plan depends on a PDF parser.

## M1 · Establish the financial record

Extend the [IPEDS loader](../../tools/ipeds/README.md) and [current mappings](../../tools/ipeds/mappings.py). Reuse the Part H work from PRD 027. Start with the Almanac roster frozen at implementation kickoff, recording membership and exclusions. Compute peer statistics from eligible IPEDS reporters nationwide, independently of which colleges have an Almanac page.

### Coverage and evidence

- Target FY2019 through the latest verified release for annual totals and endowment closes. Start the four-component endowment bridge in FY2020 where supported. Use the latest supported period for each exhibit, print the fiscal year and actual period when known, and label any different period prominently. The FY2023 prototype is a historical fixture.
- Select form by the institution's actual filing. Support FASB F2 and public GASB F1A separately. Exclude proprietary forms and unfamiliar accounting bases until mapped. Verify the UNITID, reporting entity, campus relationship and consolidated scope by period. Where the only total covers a system, withhold the campus figure and explain the scope. Never divide a system total among campuses.
- Preserve source release, provisional/final status, file and exact member or Access table, digest, dictionary, collection year, fiscal period, UNITID, form, variable, original value, units and reporting flag. Retain revisions. Use the latest verified final for a period when available, otherwise label provisional data. Recompute affected charts and peers together when the release changes. A collection year is not a fiscal year.
- Keep a reported zero distinct from missing, suppressed, imputed, inapplicable and held values. Only reported, reviewed operands enter calculated exhibits and peer statistics. Document structural exclusions from the year's dictionary. Do not coerce blanks to zero. Record each calculation's inputs, sign convention, definition version and exclusion reason.
- Compare unrounded amounts within a consistent filing. Test exact dollar identities unless the source documents another precision. Hold only the affected calculation on failure. Keep independently valid facts and the source link visible. Require an explicit reviewed mapping before treating a changed field code as continuous.

### Form-specific checks

These are [FY2023 F2](https://nces.ed.gov/ipeds/datacenter/data/F2223_F2_Dict.zip) and [FY2023 F1A](https://nces.ed.gov/ipeds/datacenter/data/F2223_F1A_Dict.zip) reference mappings. Verify each year's dictionary before expanding coverage.

| Exhibit | F2 | F1A |
|---|---|---|
| Revenue | F2D01–15, total F2D16 including investment return F2D10 | F1B09 operating + F1B19 nonoperating + F1B24 other additions = F1B25. Check F1D01. Investment income is F1B17. |
| Expenses | Functional totals ending in 1, total F2E131 | Current-year functional totals F1C011, 021, 031, 051, 061, 071, 101, 111, 121, 131, 141 under the F1C prefix. Check F1C191 against F1D02. |
| Position | F2A02 − F2A03 = F2A06 = F2A04 + F2A05 | Assets F1A06 + deferred outflows F1A19 − liabilities F1A13 − deferred inflows F1A20 = net position F1A18. Check F1D06. |
| Endowment | F2H01, H02, H03A–D under F2 | F1H01, H02, H03A–D under F1. Validate foundation and component-unit scope before use. |

**Exit.** Produce a coverage and exceptions report by source year, form and exhibit. Count eligible, shown and held school-years with reasons. Rehearse a corrected release and an identical rerun. Verify that finance changes leave existing facts, provenance and the [draw-rate recipe](../../tools/ipeds/build_endowment_draw_rate_recipe.py) intact. A missing school-year, wrong scope, empty load or failed identity must never create a plausible-looking zero.

## M2 · Where did the money go?

Keep the prototype's school heading, historical date, compact figures and wide, two-sided Sankey. Use the [design system](../../web/DESIGN_SYSTEM.md) and [editorial voice](../../web/VOICE.md). Lead with reported revenue including investment return, expenses and closing endowment where available. Replace the operating cash headline with a clearly dated investment return amount. Give each figure a source and an anchor to the corresponding exhibit.

### Interaction and meaning

1. Select a fiscal year. Default to the latest complete year for this diagram. Show unavailable years and reasons. Keep amounts, explanations, links and download in sync. Label the balance sheet date and any different endowment year.
2. Default to **Including investment returns**. Offer **Excluding investment returns**. Remove only the signed investment line and recompute the difference, leaving expenses unchanged. Preserve the reported total nearby. Explain that this is an analytical comparison. Neither result measures cash flow or operating profit.
3. Show income categories on the left and expenses on the right, joined through one central total. Ribbon widths represent absolute dollars. Avoid connecting tuition to a specific expense. Show exact dollars and source fields on hover, focus or tap, with a persistent table below. Show a balancing difference in ochre and distinguish it in text and shape.
4. Keep investments identifiable even when negative. A loss belongs on the right as a reduction of revenue, separately labeled from expenses. State that investment return can include unrealized changes. An expense above revenue never implies the institution borrowed the difference.

**Category mapping.** For F2 group D01 as net tuition and fees, D02–07 as government support, D08–09 as private and affiliated support, D10 as investment return, D12 as auxiliary sales, and D11 plus D13–15 as other revenue. Use E011 instruction, E021 + E031 research and public service, E041 academic support, E051 student services, E061 institutional support and E071 + E081 + E091 + E101 + E121 auxiliary and other expenses. Retain each underlying line in the table. Do not add natural expenses such as interest a second time.

For F1A preserve operating, nonoperating and other additions in the table. Show F1B01 tuition, F1B10–12 appropriations, F1B02–04 and F1B13–15 grants/contracts, F1B05 auxiliary sales, F1B16 gifts and F1B17 investments separately. Group remaining operating items B06–08 and B26, B18 and B20–23 with their original classifications. Label capital support and permanent endowment additions. Show F1C functions using their own definitions. Never add subtotals to their components or force a public grant into a private classification.

### Signed flow contract

Let R be the signed revenue sum in the selected mode and E the signed expense sum. Verify the full source totals before applying the toggle.

- Left side equals positive revenues plus magnitudes of expense reversals plus max(E − R, 0).
- Right side equals positive expenses plus magnitudes of negative revenues plus max(R − E, 0).
- Label the final term on either side as the difference in the selected view. It is a balancing item, never a funding source or a use of funds. Both sides must agree before rendering. Display the reported totals separately from the diagram's balanced width.
- Split opposite signs before combining small categories. Expose the signed original rows. Do not draw negative widths, round before balancing, or compute shares against a zero or negative net total. For an empty or inconsistent diagram, keep the exact table and show a local explanation. Other exhibits must still work.

### What the institution owns and owes

Show assets, liabilities and the applicable net asset or net position breakdown. Explain that assets without donor restrictions can include buildings. F2A03A is property-related debt, a subset of liabilities. F2E136 is annual interest expense. Suppress optional debt and interest lines for forms without a verified equivalent. Never infer spendable cash or months of runway.

**Exit.** Test both modes, year switching, negative total revenue, losses, reversals, zero, omitted components, rounding, narrow screens and direct keyboard access. Validate displayed values and exports against the same signed rows. Include all four FY2022 loss cases below.

## M3 · What changed the endowment?

### Movements over time

Show the FY2019 baseline where available and annual closes with diverging stacked bars for subsequent years. Gifts, investment return, distributions and other changes retain distinct encodings. A diamond marks the net movement. Toggle dollars or percentage of opening value. Selecting a year synchronizes the exact bridge, comparisons and source links. Keep annual closes available even when components are missing.

- Require reported opening H01, closing H02, gifts H03A, net investment return H03B, distribution H03C and other changes H03D. Verify closing minus opening equals the four **signed** changes. Never interpret the residual as borrowing. Preserve raw signs. FY2020–21 include mixed distribution conventions. Follow the existing recipe's reported-input and identity checks. Verify direction against the release and bridge before drawing withdrawals. Hold ambiguous directions for review.
- With a positive opening value, calculate **reported distribution / opening endowment** as the magnitude of verified distributions divided by H01, and **investment return estimate** as signed H03B divided by H01. Explain that the first can include extraordinary uses and is distinct from a board's spending rule. The second does not adjust for cash-flow timing. No denominator means no rate.
- If a new opening differs from the prior close, mark the boundary visibly in every affected view, show both amounts and preserve each year's own bridge. Do not presume a restatement. Break connecting lines and suppress cumulative growth, purchasing-power and uninterrupted-trend claims across gaps or scope changes. Still show valid stand-alone years.
- A year explanation must account for every material component, including other changes. Never infer institutional intent, distress or investment skill from a high distribution or a single loss.

### What is typical?

Put investment return and distribution ratios side by side with a school line, peer median and shaded middle 50%. Label the selected year's values, percentage-point difference, peer count, fiscal period and membership rule.

**Proposed default.** Use each year's eligible US four-year, degree-granting institutions with undergraduate offerings in the 50 states and DC. Match control and accounting form, exclude the focal institution, count each independent reporting entity once and exclude unresolved shared totals. Use the directory for that year. Group by that year's opening endowment in nominal dollars, with cut points of $50M, $250M and $1B. An exact boundary enters the higher band. Label the selected band and any change. Offer all eligible institutions of the same control and form as an explicit alternative. Never silently widen a group.

Use unweighted inclusive quartiles on unrounded ratios. Suppress comparisons below 20 eligible peers, a proposed minimum to test. Show the denominator and exclusions, including missing and unverified observations. Qualify differences in fiscal dates. Annual membership can change. Test sensitivity against the prototype's fixed four-year panel before launch and document how many schools change bands or conclusions. Avoid claims about the same peers over time when membership changes.

### Market and purchasing power

Use [BLS CPI-U, US city average, all items, unadjusted](https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexhistorical_us_table.htm) for the corresponding period-end months. Real growth equals (ending close ÷ starting close) × (starting CPI ÷ ending CPI) − 1. Keep chart dollars nominal and label the interval. Require a continuous comparable series and positive starting balance.

Show a separately labeled broad US equity **total return** reference only for matching annual dates with documented distribution rights and source vintage. The [prototype reference](https://assetmanagementuk.seic.com/pdf/download?uri=%2Fsites%2Fseiuk.com%2Ffiles%2FNews%2F230171.12_IMU_Monthly+Newsletter_UK_FINAL.pdf#page=9) covers years ending June 30. Do not apply June figures to other endings, swap in a price index or present equities as an endowment's investment mandate. If context is unavailable, omit it and keep the verified institutional series. Use evenly spaced axis ticks and show zero for signed returns.

**Exit.** Reproduce each annual bridge independently. Test a break, missing components, mixed signs, a nonpositive opening, a peer boundary change, a small cohort, different year-ends and missing context. A peer or market failure must not take down the school chart.

## Acceptance before release

### Historical fixtures from the December 2026 review

Pin source members and quality flags before running regressions. The prototype used revised CSV members for FY2019–22 and the published FY2023 CSV. A newer final release may differ. Explain revisions instead of freezing stale outputs.

| Case | Expected behavior |
|---|---|
| [FY2022 F2](https://nces.ed.gov/ipeds/datacenter/data/F2122_F2.zip), D10 | Earlham −$25,272,402, Berea −$151,756,041, Oberlin −$71,161,629 and Limestone −$373,474 all draw on the reduction side. Berea's total is negative. All four remain usable in both modes. |
| [FY2023 F2](https://nces.ed.gov/ipeds/datacenter/data/F2223_F2.zip), Berea | $243,468,645 less $132,668,241 gives +$110,800,404. Removing $116,634,760 investment return gives −$5,834,356. Never call either result operating profit. |
| Earlham FY2023 | $426,217,096 + $1,637,480 + $27,906,326 − $36,263,894 + $0 = $419,497,008. Distribution ratio rounds to 8.5%. |
| Oberlin FY2022–23 | $1,245,304,070 closing versus $1,183,657,000 opening. Flag the $61,647,070 gap and withhold cross-break growth. |
| Limestone FY2023 | A $9,527,974 reported distribution is 42.4% of opening value. Show the separate −$3,173,192 other change and −$9,827,316 total movement. [Audit pp. 24–25](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000033907#page=24) identify extraordinary borrowing. This explains the labeling rule and creates no FAC dependency. |

### Release gates

- Test at least 20 institutions, including eight public institutions, different endowment sizes, a system campus, a non-June filer and negative investment results in at least two fiscal years. Include funded and missing endowment cases. Pin a reviewed F1A example with deferred inflows/outflows and state appropriations before enabling public exhibits. Do not infer public readiness from the private pilot.
- Each exhibit offers an accessible exact table, reproducible CSV and source path with release, row and variable. Exports identify computed versus reported amounts, denominators, exclusions, breaks and selected mode. Make every action available by keyboard and touch. Test phone widths down to 320 px, screen readers, zoom, print and color-independent reading. Refresh summaries when changing year or school. No stale values from a previous selection.
- With at least five nonexpert readers, ask what explains Berea's sign change, what Limestone's percentage means and whether Oberlin grew across the break. Ask them to locate a source. Record answers without hints. If any infer operating profit, cash on hand, a board policy or a reliable continuous trend from these examples, revise and repeat before release.
- Deliver a dated coverage ledger, mapping and fixture tests, comparison sensitivity report, accessibility and comprehension results and data-refresh runbook. Support withdrawing a bad exhibit or rolling back its data revision without removing the rest of a school page.

## Later decisions

- **Form 990.** Revisit [the IRS opportunity list](055-fac-financial-archive.md#later-opportunity--what-form-990-adds) for pay, governance, contractors, related entities and grants. Require filer identity, calendar compensation periods and the distinction between reportable pay and total compensation. Do not assume every institution files.
- **FAC.** Revisit true cash flows, audit language and numbered findings only with an explicit scope and measured review cost. In 20 pilot school-years the [FAC findings export](https://www.fac.gov/data/download/current/) had 11 award rows for six distinct findings. PDF schedules contained 12 findings across financial reporting and federal awards. Deduplicate by report and finding ID. An empty award table cannot establish a clean audit. Keep auditors' opinions, institutional notes and management responses distinct.
- **Historical record.** Preserve PRD 055's reasoning and research. Its acquisition milestones are inactive. Any future investigation needs a specific unanswered reader question and its own decision.
