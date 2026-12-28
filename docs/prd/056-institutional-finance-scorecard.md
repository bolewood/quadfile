# PRD 056: Institutional Finance Scorecard

**Status:** Direct-link reader pilot approved December 26, 2026. Supersedes the proposed build in [PRD 055](055-fac-financial-archive.md). Overview links approved December 28 for the original 20. Public search eligibility and removal of the Preview label approved December 28, 2026 for the same 169 schools.

**Proposed owners:** Quadfile Product owns the questions and comprehension tests. Engineering owns the source mappings, validation and exports. Almanac owns presentation and accessibility.

**Related:** [IPEDS coverage](021-ipeds-coverage-layer.md), [endowment facts](027-endowment-financial-health.md), [school trends](041-school-page-trends-and-insights.md), [peer comparisons](054-almanac-percentiles-and-school-comparisons.md), [evidence and editions](../decisions/0011-portable-annual-editions.md).

**Design reference.** The [finance prototype V3 reading guide](../copy/056-college-finances.md) records the reviewed wording, search conventions and accessible interactions for M2 and M3. Use it alongside this PRD. The four-school demo illustrates the design. Its historical cash-flow and audit examples, fixed peer sample and market overlay do not define production scope. The IPEDS sources, investment toggle, peer eligibility and optional market rules below govern the build.

## The decision

A parent looking at Berea's FY2023 figures sees $243.5 million in revenue including investment return against $132.7 million in expenses. Investment return alone was $116.6 million. The $110.8 million difference changes sign when investment return is excluded. Can the parent discover that in one action and explain why neither figure tells them how much cash Berea had left?

Give finances a standalone page at `/schools/{slug}/finances`. Link back to the school. Use a short, dated link from the same school’s overview for each approved school. Let families, counselors and researchers inspect how an institution funds itself, what it spends money on and how its endowment changes. The scorecard has **no numerical grade, risk category or prediction**.

| Milestone | Reader outcome | Required source |
|---|---|---|
| M1 · Financial foundation | Trust the entity, period, amount and provenance behind each exhibit | NCES IPEDS Finance, FLAGS and institutional directory |
| M2 · Revenue, expenses and balance sheet | Explore a signed Sankey, change fiscal year, isolate investment effects and inspect exact amounts | IPEDS Finance, mapped separately by form |
| M3 · Endowment | Explain additions and withdrawals, see reported distribution and return ratios against peers, and put growth in economic context | IPEDS Finance Part H, with separately labeled CPI and optional market context |

**One source per financial exhibit.** IPEDS owns the institutional numbers throughout M1–M3. Validate them within the source. Do not reconcile every field to other filings, substitute a value from another dataset, or silently switch sources in a time series. A contextual index never supplies a missing school value. Existing CDS, College Scorecard, IPEDS API and endowment recipe contracts remain unchanged.

**Release sequence.** Build and validate the private nonprofit F2 scorecard through M3 first. Run the public F1A coverage investigation in M1, then gate public exhibits independently. A validated public revenue diagram can ship without a campus balance sheet. Neither a public data gap nor an unavailable market series blocks the private release.

## Why this replaces the archive proposal

The [Form 990 exploration and audit pilot](055-fac-financial-archive.md#why-the-investigation-moved-from-form-990-to-fac) began with a budget of 100 numbers. The team examined 60 returns for 20 colleges and retrieved 192 Federal Audit Clearinghouse (FAC) reports. Audits exposed details about borrowing and liquidity. Extraction quality, ongoing review cost and campus coverage remained unproven.

Working backward from two prototypes for Earlham, Berea, Oberlin and Limestone showed that IPEDS alone could power the revenue Sankey, balance sheet and endowment history. The second review found that the appealing FY2023 example concealed failure on investment losses, misleading policy interpretations and a break in a time series. All four schools were private nonprofits. The examples establish test cases, not national readiness.

The December 2026 decision retains those exhibits and makes their interpretation testable. **Defer the broad FAC archive, automated audit extraction, cash-flow tab and headline operating cash figure.** Also defer 990 ingestion, closure and recovery research, a cross-source financial warehouse and any financial health score. No reader feature in this plan depends on a PDF parser.

### Publication boundary

The [local preview](../../tools/ipeds/README.md#local-finance-preview) covers FY2019–24 for 169 private nonprofits where campus scope permits. FY2019 supplies the endowment baseline. FY2024 is provisional. The FY2023 revised member retains the provisional label in its dictionary entry. The cohort is a test of the reading experience, never a peer group. Keep the school hub’s Common Data Set title, H1, description and canonical. Give the finance page its own canonical and a fiscal-year title. Lead the title with endowment only when the selected filing supports it and the title fits. The first screen should distinguish IPEDS from the Common Data Set and identify the provisional year.

**Public pages.** The [approved roster](../../web/src/lib/finance-pilot-digests.ts) covers the original 20 schools and 149 additional private nonprofits. Each production article links to the school overview and uses the [pinned snapshot](../../tools/ipeds/README.md#reader-pilot). Allow indexing and following and include each eligible canonical URL once in the sitemap. Omit the Preview badge on articles and overview links. Keep provisional filing labels. Prevent shared caching of finance responses. Exclude missing or unverified filings, aliases and disabled routes from the sitemap. Keep Vercel Preview off and local development previews opt-in and excluded from indexing. No other schools, years or accounting forms are approved.

**Navigation.** Only a matching school and reviewed filing can show the link. Name the school’s finances, federal IPEDS source and fiscal period. Keep amounts, conclusions and charts off the seven-day overview cache. Preserve the Common Data Set opening and metadata.

**December 28 release decision.** The original pilot’s exceptions for the five-reader exercise and the isolated hosted withdrawal and recovery rehearsal extend only to these 149 additional schools using the same design. Neither exercise was performed for this expansion. All other checks remain in force, including automated coverage for every school, independent review and local withdrawal checks. Future expansions require both exercises and separate approval.

## M1 · Establish the financial record

Extend the [IPEDS loader](../../tools/ipeds/README.md) and [current mappings](../../tools/ipeds/mappings.py). Reuse the Part H work from PRD 027. Start with the Almanac roster frozen at implementation kickoff, recording membership and exclusions. Compute peer statistics from eligible IPEDS reporters nationwide, independently of which colleges have an Almanac page.

### Identify the reporter before joining the figures

Join Finance to the corresponding annual [NCES FLAGS file](https://nces.ed.gov/ipeds/datacenter/data/FLAGS2023.zip) and institutional directory by UNITID. Verify the finance period against the release manifest. Preserve FORM_F, PRCH_F, IDX_F and PCF_F with their release-specific definitions, plus FYBEG and FYEND. Use the month **and year** of each endpoint. Record standalone, parent, child or unresolved status and the reporting entity for each part separately. A matched identifier alone cannot establish that two totals cover the same operations.

Extend [table resolution](../../tools/ipeds/mappings.py) and [release discovery](../../tools/ipeds/download_release.py) to F1A. The current finance-specific year rewrite and missing-table checks cover F2. Test that requesting FY2022 selects F2122_F1A instead of retaining F2223_F1A. A missing requested table fails that release check visibly. Verify that annual flags survive the CSV or Access extraction path before admitting a release.

### Coverage and evidence

- Target FY2019 through the latest verified release for annual totals and endowment closes. Start the four-component endowment bridge in FY2020 where supported. Use the latest supported period for each exhibit, print the fiscal year and actual period when known, and label any different period prominently. The FY2023 prototype is a historical fixture.
- Select form by the institution's actual filing. Support FASB F2 and public GASB F1A separately. Exclude proprietary forms and unfamiliar accounting bases until mapped. Verify the UNITID, reporting entity, campus relationship and consolidated scope by period. Where the only total covers a system, withhold the campus figure and explain the scope. Never divide a system total among campuses.
- Preserve source release, provisional/final status, file and exact member or Access table, digest, dictionary, collection year, fiscal period, UNITID, form, variable, original value, units and reporting flag. Retain revisions. Use the latest verified final for a period when available, otherwise label provisional data. Recompute affected charts and peers together when the release changes. A collection year is not a fiscal year.
- Retain the original item flags independently of the loader's normalized quality label. Record each calculation's inputs, sign convention, definition version and exclusion reason.
- Compare unrounded amounts within a consistent filing. Test exact dollar identities unless the source documents another precision. Hold only the affected calculation on failure. Keep independently valid facts and the source link visible. Require an explicit reviewed mapping before treating a changed field code as continuous.

### Input eligibility

Apply these rules to the new scorecard and peer calculations. Test raw codes against each release dictionary. A generic [projected quality label](../../tools/ipeds/project.py) cannot establish eligibility. Preserve the existing recipe's behavior and document differences in coverage.

| IPEDS item flag | Scorecard rule |
|---|---|
| R · reported | Accept a populated numeric value, including an explicit zero. |
| Z · implied zero | Accept only a documented implied zero with numeric value 0. Identify it in the exact table and export. Hold a conflicting or blank value. |
| A · inapplicable | Keep distinct from zero. Exclude a structurally inapplicable component only when the form instructions explicitly permit that calculation. |
| C · analyst corrected | Preserve the correction and label it. Hold from calculations pending an explicit reviewed rule for the field and release. |
| G · generated | Allow only a documented derived line with a verified formula and eligible inputs. Label it as calculated. It cannot independently confirm its operands. |
| K · ratio adjustment, J/L/N/P and other imputations | Exclude from derived exhibits and peer statistics. Retain the reason. |
| Blank, unknown, suppressed, unavailable or missing flag | Hold the dependent calculation until status is established. Never convert a missing value into zero. |

A source-defined residual stays labeled as calculated regardless of its item flag. Check each exhibit's own operands. Missing Part H does not invalidate a balanced revenue diagram.

### Form-specific checks

These are [FY2023 F2](https://nces.ed.gov/ipeds/datacenter/data/F2223_F2_Dict.zip) and [FY2023 F1A](https://nces.ed.gov/ipeds/datacenter/data/F2223_F1A_Dict.zip) reference mappings. Verify each year's dictionary before expanding coverage.

| Exhibit | F2 | F1A |
|---|---|---|
| Revenue | F2D01–15, total F2D16 including investment return F2D10 | F1B09 operating + F1B19 nonoperating + F1B24 other additions = F1B25. Compare with F1D01 only for matching scope. Investment income is F1B17. |
| Expenses | Functional totals ending in 1, total F2E131 | Current-year functional totals F1C011, 021, 031, 051, 061, 071, 101, 111, 121, 131, 141 under the F1C prefix. Compare F1C191 with F1D02 only for matching scope. |
| Position | F2A02 − F2A03 = F2A06 = F2A04 + F2A05 | Assets F1A06 + deferred outflows F1A19 − liabilities F1A13 − deferred inflows F1A20 = net position F1A18. Check F1D06 when scopes agree. |
| Change in position | F2B01 − F2B02 + F2B03 = F2B04. F2B05 + F2B06 + F2B04 = F2B07. | F1D01 − F1D02 = F1D03. F1D04 + F1D05 + F1D03 = F1D06. |
| Endowment | F2H01, H02, H03A–D under F2 | F1H01, H02, H03A–D under F1. Validate foundation and component-unit scope before use. |

For like periods and entities, check F2B01, B02 and B07 against F2D16, E131 and A06 respectively. Check the analogous F1A totals above. When Part D is absent or covers a parent group, preserve independently verified campus Parts B and C, omit the campus change bridge and explain the mismatch. For unexplained disagreement within the same scope, hold the affected comparison for review. Never plug the difference with a fabricated line.

**Exit.** Produce a coverage and exceptions report by source year, form and exhibit. Separate standalone, parent, child and unresolved records. Count eligible, shown and held school-years with reasons, including the impact of implied zeros. Rehearse a corrected release and an identical rerun. Verify that finance changes leave existing facts, provenance and the [draw-rate recipe](../../tools/ipeds/build_endowment_draw_rate_recipe.py) intact. A missing school-year, wrong scope, empty load or failed identity must never create a plausible-looking zero.

## M2 · Where did the money go?

Keep the prototype's school heading, historical date, compact figures and wide, two-sided Sankey. Use the [design system](../../web/DESIGN_SYSTEM.md) and [editorial voice](../../web/VOICE.md). Lead with reported revenue including investment return, expenses and closing endowment where available. Keep institution-wide investment return in the revenue exhibit. Do not place it beside the endowment close as though it were the fund’s own investment result. Give each figure a source and an anchor to the corresponding exhibit.

### Interaction and meaning

1. Select a fiscal year. Default to the latest complete year for this diagram. Show unavailable years and reasons. Keep amounts, explanations, links and download in sync. Label the balance sheet date and any different endowment year.
2. Default to **Including investment returns**. Offer **Excluding investment returns**. Remove only the signed investment line and recompute the difference, leaving expenses unchanged. Preserve the reported total nearby. Explain that this is an analytical comparison. Neither result measures cash flow or operating profit.
   - Removing investment return leaves spending supported by the endowment in expenses. Show that caveat beside the adjusted difference. Where the same period and scope support it, add the separately reported current-use distribution as context outside the diagram. Never add it back to revenue or say it covered the gap.
   - Example for Berea FY2023 — “Excluding investment return, expenses exceeded revenue by $5.8 million. Berea also reported $72.2 million in endowment distributions for current use. This comparison alone cannot tell you whether Berea overspent.” If the distribution is unavailable, keep the caveat and omit the amount.
3. Show income categories on the left and expenses on the right, joined through one central total. Ribbon widths represent absolute dollars. Avoid connecting tuition to a specific expense. Show exact dollars and source fields on hover, focus or tap, with a persistent table below. Show a balancing difference in ochre and distinguish it in text and shape.
4. Keep investments identifiable even when negative. A loss belongs on the right as a reduction of revenue, separately labeled from expenses. State that investment return can include unrealized changes. An expense above revenue never implies the institution borrowed the difference.

**Category mapping.** For F2 group D01 as net tuition and fees, D02–07 as government support, D08–09 as private and affiliated support, D10 as investment return, D12 as auxiliary sales, and D11 plus D13–15 as other revenue. Use E011 instruction, E021 + E031 research and public service, E041 academic support, E051 student services, E061 institutional support and E071 + E081 + E091 + E101 + E121 auxiliary and other expenses. Retain each underlying line in the table. Explain that gifts may be restricted by donors and unavailable for general spending. Do not add natural expenses such as interest a second time.

For F1A preserve operating, nonoperating and other additions in the table. Show F1B01 tuition, F1B10–12 appropriations, F1B02–04 and F1B13–15 grants/contracts, F1B05 auxiliary sales, F1B16 gifts and F1B17 investments separately. Group remaining operating items B06–08 and B26, B18 and B20–23 with their original classifications. Label capital support and permanent endowment additions. Show F1C functions using their own definitions. Never add subtotals to their components or force a public grant into a private classification.

### Signed flow contract

Let R be the signed revenue sum in the selected mode and E the signed expense sum. Verify the full source totals before applying the toggle.

- Left side equals positive revenues plus magnitudes of expense reversals plus max(E − R, 0).
- Right side equals positive expenses plus magnitudes of negative revenues plus max(R − E, 0).
- Label the final term on either side as the difference in the selected view. It is a balancing item, never a funding source or a use of funds. Both sides must agree before rendering. Display the reported totals separately from the diagram's balanced width.
- Split opposite signs before combining small categories. Label any negative expense drawn on the left as an **expense credit**, distinct from incoming revenue. Expose the signed original rows. Do not draw negative widths, round before balancing, or compute shares against a zero or negative net total. For an empty or inconsistent diagram, keep the exact table and show a local explanation. Other exhibits must still work.

### What the institution owns and owes

Show assets, liabilities and the applicable net asset or net position breakdown. Explain that assets without donor restrictions can include buildings. F2A03A is property-related debt, a subset of liabilities. F2E136 is annual interest expense. Suppress optional debt and interest lines for forms without a verified equivalent. Never infer spendable cash or months of runway.

### How did net assets or net position change?

Provide a compact waterfall and exact table from opening to closing position. For F2 show opening net assets, opening adjustments, **reported** revenue less expenses and other specific changes in net assets (F2B03). For F1A show opening net position, opening adjustments and the reported change in net position. Show each source subtotal once. Tie the result to the verified closing balance. A user changing the Sankey toggle must never change this bridge. Identify it as based on the full filing.

If the bridge is unavailable, show the reason alongside any independently supported balances. Never describe F2B03 as an operating expense, endowment distribution or evidence of distress. It is distinct from the Part H residual.

**Exit.** Test both modes, year switching, negative total revenue, losses, reversals, zero, omitted components, rounding, narrow screens and direct keyboard access. Validate displayed values and exports against the same signed rows. Include all four FY2022 loss cases below.

## M3 · What changed the endowment?

### Movements over time

Show the FY2019 baseline where available and annual closes with diverging stacked bars for subsequent years. Gifts, investment return, distributions and other changes retain distinct encodings. A diamond marks the net movement. Toggle dollars or percentage of opening value. Selecting a year synchronizes the exact bridge, comparisons and source links. Keep annual closes available even when components are missing.

- Require eligible opening H01, closing H02, gifts H03A, net investment return H03B, distribution H03C and other changes H03D. Check that closing minus opening equals the four signed changes. NCES calculates H03D as a residual. Label it “Other changes (calculated residual)”. The identity detects load errors but cannot validate a sign or establish borrowing.
- Verify the release convention before assigning direction. Under the negative-outflow convention, show H03C below zero and divide its negative by the positive opening value for the distribution ratio. Keep verified zeros. For positive H03C, hold the movement bridge and distribution comparisons pending documented evidence of direction and a reviewed normalization rule. Never repair signs using an absolute value or a residual pattern alone. This matters especially in FY2020–21. Preserve independently valid balances and returns. Test FY2022 and later for exceptions too.
- Label the ratio **reported distribution / opening endowment**. It can include extraordinary uses and differs from board spending policy. The **investment return estimate** is signed H03B divided by H01, without adjusting for cash-flow timing. Require a positive opening amount for both ratios. Separate each ratio’s eligibility and record any difference from the existing recipe.
- Mark every opening/previous-close discrepancy and retain both values and the dollar gap in the table and download. Do not presume a restatement. For growth calculations, tolerate only a difference within documented source rounding precision for the same entity, period sequence and basis. With no documented rounding allowance, require an exact match. Show the allowance and flag any trend spanning a tolerated rounding difference. Review the frequency of small breaks before considering a wider threshold.
- Break lines and suppress cumulative growth, purchasing-power and uninterrupted-trend claims across larger discrepancies, missing years, unknown precision with a mismatch or changes of scope. Still show valid stand-alone years and each year's own arithmetic.
- A year explanation must account for every material component, including other changes. Never infer institutional intent, distress or investment skill from a high distribution or a single loss.

### What is typical?

Put investment return and distribution ratios side by side with a school line, peer median and shaded middle 50%. Label the selected year's values, percentage-point difference, peer count, fiscal period and membership rule.

**Proposed default.** Use each year's eligible US four-year, degree-granting institutions with undergraduate offerings in the 50 states and DC. Match control and accounting form, exclude the focal institution, count each independent reporting entity once and exclude unresolved shared totals. Use the directory for that year. Group by that year's opening endowment in nominal dollars, with cut points of $50M, $250M and $1B. An exact boundary enters the higher band. Label the selected band and any change. Offer all eligible institutions of the same control and form as an explicit alternative. Never silently widen a group.

**Match investment periods before computing comparisons.** Use full twelve-month periods with the same fiscal end month and calendar year as the selected institution, verified from FLAGS. A common IPEDS year is insufficient. A June 2023 filer cannot be compared with May 2023 or December 2022 filers for investment performance. Apply the same restriction to the broader peer option. For distribution ratios, pool full-year filers within the reporting year and label the mix of closing months. No annualization of partial periods.

Use unweighted inclusive quartiles on unrounded ratios. Require 20 eligible peers after all filters for each metric separately. Withhold that band's comparison below 20 and explain why. Keep eligible zero distributions in the median and show their count. Publish the peer denominator, exclusions and dates in the table and export. Annual membership can change. Test sensitivity against the prototype's fixed four-year panel before launch and document how many schools change bands or conclusions. Avoid claims about the same peers over time when membership changes.

### Market and purchasing power

Use [BLS CPI-U, US city average, all items, unadjusted](https://www.bls.gov/regions/mid-atlantic/data/consumerpriceindexhistorical_us_table.htm) for the corresponding period-end months. Real growth equals (ending close ÷ starting close) × (starting CPI ÷ ending CPI) − 1. Keep chart dollars nominal and label the interval. Require a continuous comparable series and positive starting balance.

Retain an optional **Show market context** control alongside the peer chart. Default to peer context alone. When selected, show a separately labeled broad US equity **total return** reference only for matching annual dates with documented distribution rights and source vintage. The [prototype reference](https://assetmanagementuk.seic.com/pdf/download?uri=%2Fsites%2Fseiuk.com%2Ffiles%2FNews%2F230171.12_IMU_Monthly+Newsletter_UK_FINAL.pdf#page=9) covers years ending June 30. Do not apply June figures to other endings, swap in a price index or present equities as an endowment's investment mandate. Record index name, total-return convention, dates, provider, rights and vintage. Distinguish the line by label and pattern. Explain that a diversified endowment holds more than US shares. If rights, matching dates or observations are unavailable, explain the omission and keep the school and peer series. Test both control states and include the reference in downloads only where permitted. Use evenly spaced axis ticks and show zero for signed returns.

**Exit.** Reproduce each annual bridge independently. Test a break, missing components, mixed signs, a nonpositive opening, a peer boundary change, a small cohort, different year-ends and missing context. A peer or market failure must not take down the school chart.

## Acceptance before release

### Historical fixtures from the December 2026 review

Pin source members and quality flags before running regressions. The prototype used revised CSV members for FY2019–22 and the published FY2023 CSV. A newer final release may differ. Explain revisions instead of freezing stale outputs.

| Case | Expected behavior |
|---|---|
| [FY2022 F2](https://nces.ed.gov/ipeds/datacenter/data/F2122_F2.zip), D10 | Earlham −$25,272,402, Berea −$151,756,041, Oberlin −$71,161,629 and Limestone −$373,474 all draw on the reduction side. Berea's total is negative. All four remain usable in both modes. |
| [FY2023 F2](https://nces.ed.gov/ipeds/datacenter/data/F2223_F2.zip), Berea | $243,468,645 less $132,668,241 gives +$110,800,404. Removing $116,634,760 investment return gives −$5,834,356. Display $72,212,957 of reported endowment distributions as separate context. Never call either result operating profit. |
| Earlham FY2023 | $426,217,096 + $1,637,480 + $27,906,326 − $36,263,894 + $0 = $419,497,008. Distribution ratio rounds to 8.5%. |
| Oberlin FY2022–23 | $1,245,304,070 closing versus $1,183,657,000 opening. Flag the $61,647,070 gap and withhold cross-break growth. |
| Limestone FY2023 | A $9,527,974 reported distribution is 42.4% of opening value. Show the separate −$3,173,192 other change and −$9,827,316 total movement. [Audit pp. 24–25](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000033907#page=24) identify extraordinary borrowing. This explains the labeling rule and creates no FAC dependency. |
| Limestone FY2023, F2 Part B | $47,218,763 opening + $0 adjustments − $1,808,569 revenue/expense difference − $12,963,707 other changes = $32,446,487 closing. The $14,772,276 decrease stays fixed in both Sankey modes. |
| [Public FY2023 F1A](https://nces.ed.gov/ipeds/datacenter/data/F2223_F1A.zip) | Indiana University of Pennsylvania, UNITID 213020, F1C141 −$38,722,490 appears as an expense credit. UC Berkeley, 110635, lacks a campus A06. Georgia State, 139940, reports B25 of $1,065,136,604 and D01 of $1,220,151,637. Check scope before linking the two. |
| Flag and period tests | Keep the FY2023 Earlham, Berea and Oberlin Sankeys with documented Z zeros. Replace one with a blank and hold the affected calculation. Test 19 versus 20 same-month return peers, a valid zero distribution, an ambiguous positive H03C and an exact bridge closed by a generated residual. |

### Release gates

- Replay the [V3 copy and accessibility checks](../copy/056-college-finances.md#checks-on-the-rendered-school-page) on the school hub and standalone finance page. Record the tested revision, results and any unresolved reader issues with the acceptance evidence.

- **Private release.** Test at least 12 private nonprofits across endowment sizes, including a non-June filer, missing endowment data, zero distributions and negative investment results in at least two fiscal years. Validate M1–M3 without waiting for public release.
- **Public release.** Separately test at least eight public institutions including standalone, parent and child records, a system campus, a negative expense and a non-June filer. Pin a reviewed F1A example with deferred inflows/outflows and state appropriations. Explain that Part H can include affiliated foundations outside the balance sheet. Never describe endowment as a subset of campus net position. Enable only scope-verified exhibits. Apply the common reader, export and operational checks below to both releases.
- Each exhibit offers an accessible exact table, reproducible CSV and source path with release, row and variable. Exports identify computed versus reported amounts, denominators, exclusions, breaks and selected mode. Make every action available by keyboard and touch. Test phone widths down to 320 px, screen readers, zoom, print and color-independent reading. Refresh summaries when changing year or school. No stale values from a previous selection.
- **Comprehension exercise (waived for the current 169, required before further expansion).** With at least five nonexpert readers, ask what explains Berea's sign change, whether it proves overspending, what Limestone's percentage means and whether Oberlin grew across the break. Ask them to locate a source. Record answers without hints. Ask whether the equity reference measures investment skill. If any infer overspending, operating profit, cash on hand, investment skill, a board policy or a reliable continuous trend from these examples, revise and repeat before release.
- Deliver a dated coverage ledger, mapping and fixture tests, comparison sensitivity report, accessibility results, comprehension results when tested and data-refresh runbook. Support withdrawing a bad exhibit or rolling back its data revision without removing the rest of a school page.

## Later decisions

- **Form 990.** Revisit [the IRS opportunity list](055-fac-financial-archive.md#later-opportunity--what-form-990-adds) for pay, governance, contractors, related entities and grants. Require filer identity, calendar compensation periods and the distinction between reportable pay and total compensation. Do not assume every institution files.
- **FAC.** Revisit true cash flows, audit language and numbered findings only with an explicit scope and measured review cost. In 20 pilot school-years the [FAC findings export](https://www.fac.gov/data/download/current/) had 11 award rows for six distinct findings. PDF schedules contained 12 findings across financial reporting and federal awards. Deduplicate by report and finding ID. An empty award table cannot establish a clean audit. Keep auditors' opinions, institutional notes and management responses distinct.
- **Historical record.** Preserve PRD 055's reasoning and research. Its acquisition milestones are inactive. Any future investigation needs a specific unanswered reader question and its own decision.
