# PRD 055: Federal Audit Clearinghouse financial archive

**Status:** Superseded on 2026-12-26 by [PRD 056, Institutional Finance Scorecard](056-institutional-finance-scorecard.md). The original 2026-12-25 proposal below preserves the research and future Form 990 opportunities. Its FAC milestones are inactive.

**Proposed ownership:** Quadfile Engineering owns the archive, evidence and validation. Product owns concept definitions and acceptance with a financial reviewer.

**Related:** [PRD 021, IPEDS](021-ipeds-coverage-layer.md), [PRD 027, endowment facts](027-endowment-financial-health.md), [IPEDS runbook](../../tools/ipeds/README.md), [ADR 0011, evidence and editions](../decisions/0011-portable-annual-editions.md), [ADR 0008, withdrawals](../decisions/0008-takedown-process.md).

## Outcome

A Quadfile researcher can ask how a college funded its operations over time, trace each amount to the exact audited statement and see which years, entities or definitions prevent a comparison. An operator can reproduce that history after a correction without losing what Quadfile previously observed.

| Milestone | Deliverable | First population |
|---|---|---|
| M1 | Versioned archive of public audit packages and a coverage ledger | Freeze the 360-school Almanac cohort at kickoff and record any change from the December 2026 baseline. Backfill fiscal years ending in 2016 onward. |
| M2 | Reproducible document extraction and measured quality by concept | Start with the 20-school, 192-report research sample. Test additional public and system audits before expanding. |
| M3 | Internal financial histories with evidence, reconciliation and explicit gaps | Process the M1 cohort from FY2019 through the latest available fiscal period. Include earlier observations only after comparability review. |

**Deferred.** Reader experience, external downloads, public APIs, MCP, rankings, risk scores, closure or recovery studies, and a Form 990 pipeline each fall outside this PRD. Preserve existing CDS, Scorecard and IPEDS contracts. These milestones do not authorize a new service, recurring job, production write or paid processing.

## Why the investigation moved from Form 990 to FAC

The starting question was what a family or researcher could learn from just 100 numbers on a private college's [IRS Form 990](https://www.irs.gov/forms-pubs/about-form-990). Earlham, Duke and Berea exposed three different funding models. The pilot expanded to 60 returns across 20 schools for FY2021–23, with the full 100-field exercise on FY2022. Six schools subsequently announced closures.

Four of the six reported FY2022 surpluses. All six reported FY2023 deficits, but three FY2023 return timestamps followed the public announcement. Only nine of the 20 returns reported a second program expense in FY2022. The most useful follow-up question was how much money the institution could actually use, and on what terms.

Five of the six FY2023 audits had Federal Audit Clearinghouse (FAC) acceptance dates before the announcements. [Limestone, PDF pp. 16–17](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000033907#page=16) described endowment borrowing and uncertainty even though the structured going-concern response was No. [Oberlin, p. 32](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000015127#page=32) showed a negative available-assets subtotal followed by additional resources bringing the total to positive $52.687 million. Both cases require preserving the surrounding table and notes.

These were selected cases. Neither an XML timestamp nor FAC acceptance establishes first public availability. The study supports collecting richer evidence. It cannot establish predictive accuracy or a general timeliness advantage.

## Source and retention decisions

The [FAC reporting package](https://www.fac.gov/data/) combines structured SF-SAC records with an auditor's PDF. The supported acquisition paths are [bulk CSV](https://www.fac.gov/data/download/current/), [JSON API](https://www.fac.gov/api/getting-started/) and public report PDFs. No XML dependency. Federal expenditures come from the award schedule. They cannot stand in for total institutional spending, grant revenue or operating cash flow.

| Material | Acquisition and retention |
|---|---|
| 1998–2015 [Census archive](https://www.fac.gov/data/download/historic/) | Preserve the historical CSV ZIPs and dictionaries separately as cold reference material. No PDF coverage assumption or historical normalization commitment. |
| 2016 onward | Index all available years. Retain each distinct in-scope public PDF, relevant structured source records, schema versions and evidence indefinitely, subject to access, privacy and withdrawal rules. No rolling deletion when a school closes or leaves the cohort. |
| 2019 onward | Prioritize normalized histories. [FASB ASU 2016-14](https://storage.fasb.org/ASU%202016-14.pdf) generally reached June-year-end nonprofits in FY2019. Check actual adoption and accounting basis. Public GASB statements require their own mappings. |
| Derived artifacts | Keep page text, tables, coordinates and versioned interpretations needed to reproduce accepted facts. Regenerate disposable previews and intermediate files. Keep raw documents and research artifacts out of Git and public builds. |

**December 2026 retrieval test.** All 192 matched PDFs opened, totaling 285,537,060 bytes and 11,345 pages. Of these pages, 10,521 yielded at least 50 words with layout-preserving text extraction. This measures text availability only. A search for “general expenditure” or its plural matched 3 of 20 FY2018 reports and 19 of 20 FY2019 reports. Use search to locate candidate pages. Missing text is never evidence of a missing disclosure. At the sample mean, 360 schools × ten reports would take roughly 5.4 GB before derivatives. Measure actual costs, especially for state audits.

## M1 — Acquire and identify the evidence

### Build a replayable archive

1. Freeze a dated roster with stable Quadfile identifiers, IPEDS UNITIDs and effective dates. Include the pilot schools as a distinct test cohort even when absent from the roster. Preserve the membership of each cohort across reruns.
2. Start with the full general, additional EIN and additional UEI exports. Index names, periods, identifiers and report versions. Join relevant federal awards, pass-throughs, SEFA notes, findings, findings text, corrective action plans and secondary auditors by report ID using the [FAC dictionary](https://www.fac.gov/api/dictionary/). Preserve one-to-many rows and original field meanings. Record source URLs, retrieval times, checksums, row counts and schema changes. Exclude personal contact fields from analytical stores and logs.
3. Resolve the audited entity separately from the school. Compare primary and additional UEIs and EINs with dated aliases, legal names, addresses and periods. Store evidence, effective dates, reviewer and mapping status. Route collisions, mergers and uncertain matches to review. Keep rejected candidates with reasons. Name equality alone cannot promote a match.
4. Record scope as standalone, consolidated, system, government, affiliate or unresolved. Share one document across mapped institutions. Never attribute a system total to a campus. A campus figure requires an explicit campus disclosure and a reviewed link. [UC Berkeley's system audit](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000025811) is a regression case.
5. Fetch only eligible public packages under [FAC access rules](https://www.fac.gov/api/terms/). Validate PDF content, readable page count and SHA-256 before marking success. Record the report ID, reported version and status, byte digest, object location, retrieval time, first observation, acceptance date and exact fiscal start/end. Store source revisions immutably. Keep observation timestamps when identical bytes recur. On restriction or withdrawal, block access and downstream use, then apply the withdrawal process.
6. Use fiscal end date for the reporting year. In the pilot, 136 of 192 download filenames carried a different year. [Earlham FY2025](https://app.fac.gov/dissemination/report/pdf/2025-06-GSAFAC-0000402764) was accepted February 12, 2026. Preserve short periods, overlapping reports and separate annual versus biennial audits. Never infer a missing year from a filename.

### Operate and measure

Provide a resumable backfill, incremental check and full reconciliation with dry-run manifests. Proposed cadence after operational approval is weekly discovery with overlapping acceptance windows and resubmission checks, plus monthly full reconciliation. Follow [FAC result limits](https://www.fac.gov/api/results-management/), paginate deterministically, retry transient failures with bounded backoff and quarantine malformed or changed inputs. Advance a checkpoint only after durable writes or recorded exceptions. Recheck old periods for late filings and corrections.

**Exit tests**

- Every roster school and expected period has a disposition. Report standalone, shared, unresolved, no candidate, restricted, unavailable, pending and failed separately, with identifiers and reason codes where permitted. Distinguish periods outside the institution's lifetime. Report unique packages and campus coverage separately. Absence says nothing about compliance.
- Reconcile the pilot against 20 reports per year in FY2016–23, 17 in FY2024 and 15 in FY2025. Explain differences against the dated baseline. Recheck Beloit, Fontbonne and Birmingham-Southern, whose FY2023 IPEDS EIN matches failed and UEIs recovered the records.
- A second identical import creates no duplicate revisions or relationships. Interrupt and resume a download. Exercise a changed file, a withdrawn source and a correction to an older year. [Limestone FY2024](https://app.fac.gov/dissemination/report/pdf/2024-06-GSAFAC-0000368899) was already version 2 in the sample. Never invent a prior version.
- Restore a sample from storage and verify digests. Deliver the inventory, exception queue, cost and coverage report, and recovery runbook before broad extraction.

## M2 — Extract statements and measure accuracy

The first consumer is the reviewer deciding whether a particular reported value can enter a history. Preserve enough evidence to check it without rerunning extraction.

**Reference corpus.** The six closure cases were Wells, Fontbonne, University of the Arts (Philadelphia), Eastern Nazarene, Birmingham-Southern and Limestone. Comparisons were Earlham, Duke, Berea, Beloit, Knox, Goucher, Warren Wilson, Guilford, Davidson, Williams, Oberlin, MIT, Cornell College (Iowa) and Hiram. Rebuild from public FAC records. Add standalone public, shared system, state and scanned examples from M1. Track results separately by accounting basis and scope.

**Extraction contract**

- Identify statements of financial position, activities or revenues and expenses, cash flows, auditor opinions, relevant notes and federal award schedules. Keep section order, page text, tables, column headers, original labels, row hierarchy, footnote markers and physical page numbers. Preserve repeated rows and all reported comparative columns.
- Start with native text and layout. Evaluate targeted OCR or alternative parsing for scanned, rotated or broken tables. Record tool version, processing time, cost, confidence and failure cause. An unreadable table gets an explicit hold.
- Each candidate observation references a document revision, physical page and table cell or text span, original token, sign, scale, currency, period, entity, column basis and adjacent qualifications. Retain source text separately from interpretation. A dash, an omitted line and a printed zero require distinct treatment.
- Capture narrative candidates for subsequent events, covenant waivers, going concern, extraordinary endowment support and management responses. Keep structured flags and narrative evidence independent. Require human review before interpreting any adverse event.

**Proposed exit tests.** Freeze a manually transcribed reference set before tuning. Hold out entire institutions, stratify by year, layout and scope, and independently review disagreements. Record every eligible reference cell, including abstentions. Score exact value, sign, scale, period, entity and evidence location together. Report precision among accepted candidates and recall over reference cells, by concept and source type.

For the first automated concepts, target at least 99% precision and 90% recall on held-out examples with at least 30 reference cells per concept across at least five held-out institutions. Precision divides correct accepted cells by all accepted cells. Recall divides correct accepted cells by all eligible reference cells. Report counts and uncertainty. Any wrong entity, year or magnitude blocks that mapping until corrected and retested. Sparse or failing concepts stay manual or held. These are proposed engineering gates, not measured results. Deliver a reproducible benchmark, error examples, review minutes per report and projected backfill cost. If review dominates, narrow automatic extraction before expanding the corpus.

## M3 — Construct the financial history

Use a versioned concept dictionary and repeated observations. The original 100-number budget was an exploratory constraint. Preserve complete source tables and add standardized concepts only when a consumer, definition, evidence rule and test exist.

| Priority family | Initial concepts | Important distinction |
|---|---|---|
| Operating activity | Net tuition and fees, gifts, grants, auxiliaries, operating revenue, operating expenses, operating result, total change in net assets | Preserve the institution's operating definition and any included endowment support. |
| Expense composition | Instruction, student services, institutional support, compensation, interest, depreciation | Functional and natural classifications overlap. |
| Cash flows | Operating cash flow, capital purchases, borrowing, repayments, opening and closing cash | Track restricted cash and reporting basis. |
| Financial position | Assets, liabilities, net assets with and without donor restrictions, net property, debt | Property and board designations affect financial flexibility. GASB net position requires separate concepts. |
| Liquidity | Financial assets available within a year, exclusions, expected receipts, additional releases, undrawn facilities, combined available resources | Preserve subtotals and inclusion rules. Never double-count credit or appropriations. |
| Endowment | Opening and closing balances, gifts, returns, appropriations, transfers, exceptional uses, restrictions | Distinguish policy rates, actual distributions and borrowing. |
| Debt and audit context | Maturities, covenants, waivers, opinion, going-concern response, findings, subsequent events | Compliance findings and financial statement concerns answer different questions. |

**Observation and revision rules.** Key observations to the audited entity, concept and definition version, period or instant, dimensions, source revision and evidence location. Keep the reporting period separate from the period described by each column. Preserve original, comparative and restated values. Record whether a value is reported or calculated, with formula version and operand IDs for calculations. Store review history and distinguish zero, missing, inapplicable, unreadable, disputed and unreviewed.

Provide internal queries for the latest reviewed history and the history Quadfile had observed by a cutoff. A later comparative does not silently replace the original. Show the reason for a preferred revision, preserve alternatives and hold unresolved conflicts. An acquisition today cannot reconstruct a past public release date. A withdrawal or corrected mapping invalidates affected derived observations.

**Validation and acceptance**

1. Reconcile assets to liabilities plus net assets where applicable, beginning to ending net assets, cash movements and endowment roll-forwards. Use basis-specific identities and documented rounding tolerances from the displayed units. Save discrepancies and skipped checks with reasons. Never plug a difference with an invented amount.
2. Compare genuinely aligned entity-periods against existing [IPEDS Finance Part H](027-endowment-financial-health.md) observations. Persist both values, definitions, period, difference and review outcome. Preserve consolidation and timing differences. Leave the IPEDS loader, recipe and public finance fields unchanged.
3. Demonstrate an internal query for one institution across FY2019 onward with source links, gaps and revisions, plus a multi-institution export with explicit exclusions. Reproduce [Wells FY2023, p. 17](https://app.fac.gov/dissemination/report/pdf/2023-06-GSAFAC-0000024647#page=17) at $6,026,313 available within a year. Preserve Oberlin’s −$34.719 million subtotal and +$52.687 million total and Limestone's conflicting signals. Demonstrate a held campus match and a restated comparative in automated tests.
4. Every accepted fact must resolve to source evidence or inspectable operands. Every eligible cohort period must have facts or a reason for absence. Report coverage and holds by concept, year, accounting basis and scope. Replaying unchanged inputs with the same versions must reproduce the same values and evidence links. Hand off the dictionary, tests, reconciliation ledger and operator runbook.

## Later opportunity — what Form 990 adds

FAC packages vary. Some details appear in individual notes, but the [IRS return and schedules](https://www.irs.gov/forms-pubs/about-form-990) provide recurring disclosures that the FAC structured tables do not capture. Prioritize the following if a separate 990 project is commissioned.

| Question | IRS source | Incremental evidence and limits |
|---|---|---|
| Who gets paid, and by whom? | Part VII A and Schedule J | Named officers, key employees and other disclosed high earners, roles, filer versus related compensation, incentives and deferred pay. Preserve calendar pay periods and partial terms. Never add overlapping J amounts to VII. |
| Who governs the institution? | Parts VI and VII, Schedules L and O | Trustee roster, voting and independent counts, conflicts policies and reportable interested-person transactions. Board independence cannot be inferred from pay alone. |
| Which organizations and contractors matter? | Part VII B, Schedules R and O | Disclosed contractors, related entities, control relationships and specified transfers that may disappear in consolidated statements. Preserve the legal filer boundary. |
| What does the institution say its mission costs? | Part III, Parts VIII–IX, Schedules I and F | Program descriptions, named revenue lines, functional spending and grant categories. Domestic individual assistance is often aggregated. A single education program cannot support department-level comparisons. |
| What further investment detail is available? | Schedule D, Parts V and VII | Endowment classifications and uses, plus other securities at book value where disclosed. The securities table can cover the entire filer. It cannot establish the endowment's portfolio allocation. |

A later project should prefer [IRS e-file XML](https://www.irs.gov/charities-non-profits/form-990-series-downloads), verify filer and period independently and retain conflicting evidence. In the FY2022 pilot, 990 and IPEDS closing endowments agreed exactly in 10 of 20 cases. The proposed comparison of Schedule D grants plus other spending against IPEDS current-use distributions agreed exactly in seven. The spending comparison reverses the IPEDS F2H03C sign and sums Schedule D Part V lines 1d and 1e, treating a blank component as zero only when the other is reported. Preserve the difference in meaning. No 990 ingestion is required for M1–M3.
