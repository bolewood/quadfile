# How to read a college’s finances

Use these examples from the December 26, 2026 review of `Quadfile-Institutional-Finance-v3.html` with [PRD 056](../prd/056-institutional-finance-scorecard.md) and [Quadfile’s voice guide](../../web/VOICE.md). They cover the wording and behavior that should carry through from the school Almanac to the standalone finance page. You can run the checks without the prototype.

## Earlham College finances

**Where did the money come from and where did it go?**

> Nearly half of Earlham’s $56.8 million in revenue came from investment returns in the year ended June 2023. The college reported $60.8 million in expenses, including $26.2 million for instruction.

> Investment returns can include gains on investments the college still owns. The $4 million difference balances the diagram. You can see how much Earlham spent on instruction, but the figures don’t tell us which dollars paid for it.

Use a school’s own name, fiscal period and federal figures. Keep the opening observation specific to that filing. Recheck the amounts and explanation after each change of year or investment setting.

## Four examples that can mislead a reader

- **Earlham, 2023.** Show $27,863,941 and its federal source on the investment ribbon. That’s 49.1% of $56,764,851 in reported revenue. Dividing by the balanced diagram total gives 45.8%, which answers a different question. Label the separate $27,906,326 endowment investment return clearly. Never treat the balancing difference as income or spending.
- **Oberlin, 2023.** “Oberlin’s endowment ended fiscal 2023 at $1.20 billion. Its opening balance was $61.6 million below the previous year’s closing balance. We don’t know why, so we’ve left out the growth comparison.” Withhold growth across the break in prose, accessible descriptions and exports.
- **Limestone, 2023.** “Limestone distributed $9.5 million from its endowment for current use. That was 42.4% of the fund’s value at the start of the year. The filing doesn’t tell us how much the board normally plans to spend.”
- **Berea, 2021.** The earlier demo said “0.0 points above.” For a nonzero gap under 0.1 percentage point, say “within 0.1 percentage point of the peer median.” Treat an exact tie separately. Compute from unrounded values and suppress negative zero. Apply the PRD’s peer rules before making any comparison.

## Checks on the rendered school page

1. **Find the answer without the graph.** Preserve the hub’s canonical URL, school-name H1 and “{school} Common Data Set” in the title, description and opening sentence. For a reviewed filing, follow the dated IPEDS finance link from the overview. Keep amounts, conclusions and charts on the finance page. Check that the links at the top and bottom return to the same school. Omit the entry when the filing or school identity cannot be confirmed. Reserve “Preview” for local development. Check the public link’s accessible description for the source and dates without a preview announcement. In the finance page’s initial HTML, name the school’s finances, date the amounts and identify federal IPEDS as their source separately from the Common Data Set. Give the page its own canonical and a link back to the school. Use “Georgetown University Endowment & Finances, FY2024” when supported. Fall back to “{school} Finances, FY2024” when space is tight. Never promise an unavailable endowment. Label provisional figures in the page and description. Give the balance sheet and endowment equal heading rank. Check a school without reportable figures for stray claims.
2. **Read an amount in isolation.** Give each exact table an accessible caption with school and period, scoped row and column headers, and distinct labels for peer medians. Include the middle 50% in text when plotted. Identify the source file’s period, format and new-tab behavior. Keep field codes in the evidence.
3. **Change a year by keyboard, touch and pointer.** Name the metric, year, school value and available comparison on each year control. Expose the selected state. Keep focus on the chosen control after redraw. With a screen reader, check that the change is announced once and old values disappear. Check 320 px, zoom and print for clipped labels.
4. **Follow the evidence.** Compare the displayed figure, accessible name, exact table, CSV and federal row. Repeat after switching modes, changing year and selecting a period with a missing exhibit. Keep the [reader tests](../prd/056-institutional-finance-scorecard.md#release-gates) separate from this technical review. The five-reader waiver covers only the original 20 schools and the 149 added with the same design.
