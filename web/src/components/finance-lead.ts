// The opening observation on a college finance page: the most telling thing the
// chosen year's own filing supports. Rules run from rarest to most ordinary. In
// fiscal 2024, 116 of 169 schools switch from a surplus to a gap once investment
// returns are set aside, so that switch belongs beside the diagram, not up here.
import {
  amount,
  amounts,
  movement,
  openingGap,
  percent,
  spokenDollars,
  whose,
  words,
  type Finance,
  type Movement,
  type Year,
} from "./finance-model";

export type Lead = {
  rule:
    | "break" | "negative-revenue" | "other-reverses" | "no-distribution" | "fell-despite-gain" | "other-changes"
    | "large-distribution" | "gifts" | "losses" | "gap" | "main-source" | "research" | "surplus" | "largest-source" | "instruction";
  text: string;
  /** The exhibit that holds the figures. */
  at: "finances-flow" | "finances-endowment";
};

// Shares of a total or an opening balance below which a pattern isn't worth leading with.
const BREAK = 0.01;
const OTHER_REVERSES = 0.005;
const OTHER_OF_OPENING = 0.02;
const OTHER_OF_CHANGE = 0.25;
const DISTRIBUTION = 0.1;
const GIFTS = 0.05;
const LOSSES = 0.1;
const OF_EXPENSES = 0.01;

const OTHER = "“other changes” the filing doesn’t explain";

/** What the fund would have done without the residual line, and whether that changes the story. */
export function otherChanges(moved: Movement) {
  const other = moved.changes[3];
  const net = moved.closing - moved.opening;
  const without = net - other;
  return {
    other,
    net,
    without,
    /** Big enough, next to the year's change, to alter what a reader concludes. */
    matters: other !== 0 && Math.abs(other) >= OTHER_OF_CHANGE * Math.abs(net),
    /** The fund would have moved the other way, by more than a rounding's worth. */
    reverses: net * without < 0 && Math.abs(without) >= OTHER_REVERSES * moved.opening,
  };
}

const flowed = (n: number) => `${n < 0 ? "took out" : "added"} ${words(Math.abs(n))}`;

function endowmentLead(finance: Finance, year: Year): Lead | null {
  const moved = movement(year);
  const step = finance.series.endowment.find((t) => t.to === year.fy);
  // Across a break or an unmatched period, "grew" would claim too much.
  if (!moved || moved.opening <= 0 || (step && (step.gap !== 0 || step.reason))) return null;
  const { opening, changes } = moved;
  const [gifts, returns, paid] = changes;
  const { other, net, without, matters, reverses } = otherChanges(moved);
  const spent = amount(year, "F2E131");
  // A tiny fund can swing widely without telling us much about the school.
  if (spent != null && Math.max(...changes.map(Math.abs)) < OF_EXPENSES * spent) return null;

  const { name } = finance;
  const when = `in fiscal ${year.fy}`;
  const did = net === 0 ? "didn’t change" : `${net < 0 ? "shrank" : "grew"} by ${words(Math.abs(net))}`;
  const lead = (rule: Lead["rule"], text: string): Lead => ({ rule, text, at: "finances-endowment" });

  if (reverses)
    return lead("other-reverses",
      `${whose(name)} endowment ${did} ${when}, yet gifts, investment returns and distributions alone would have left it ${words(Math.abs(without))} ${without < 0 ? "smaller" : "larger"}. The line called “other changes” ${flowed(other)}, and the filing doesn’t say what’s in it.`);
  const large = Math.abs(other) >= OTHER_OF_OPENING * opening;
  if (paid === 0 && other < 0 && large)
    return lead("no-distribution",
      `${name} reported no endowment distributions for current use ${when}. “Other changes” the filing doesn’t explain ${flowed(other)}.`);
  if (net < 0 && returns > 0 && paid < 0)
    return lead("fell-despite-gain",
      `${whose(name)} endowment ${did} ${when}, even though its investments gained ${words(returns)}. The ${words(-paid)} it distributed for current use (${percent(-paid / opening)} of the opening balance) can include one-time spending${
        other < 0 && matters ? `, and ${OTHER} ${flowed(other)}` : ""
      }.`);
  if (large && matters && net !== 0) {
    const [size, part] = [words(Math.abs(net)), words(Math.abs(other))];
    return lead("other-changes",
      net * other < 0
        ? `${whose(name)} endowment ${did} ${when}, even after ${OTHER} ${flowed(other)}.`
        : Math.abs(other) < Math.abs(net)
          ? `Of the ${size} net ${net < 0 ? "drop" : "increase"} in ${whose(name)} endowment ${when}, ${part} came from ${OTHER}.`
          : `${whose(name)} endowment ${did} ${when}. “Other changes” the filing doesn’t explain ${flowed(other)}, enough to account for the whole ${net < 0 ? "drop" : "increase"}.`);
  }
  if (paid < 0 && -paid >= DISTRIBUTION * opening)
    return lead("large-distribution",
      `${name} distributed ${words(-paid)} from its endowment ${when}, ${percent(-paid / opening)} of the fund’s opening value. The filing doesn’t say how much of that was planned or one-time.`);
  if (returns > 0 && gifts > returns && gifts >= GIFTS * opening)
    return lead("gifts",
      `Gifts and other additions did more for ${whose(name)} endowment than its investments did ${when}: ${words(gifts)}, against ${words(returns)} in investment returns.`);
  return null;
}

// Plain names for single lines in the filing, so no category hides what's in it.
const SOURCES: Record<string, string> = {
  F2D01: "Tuition and fees, after scholarships,",
  F2D02: "Federal appropriations",
  F2D03: "State appropriations",
  F2D04: "Local appropriations",
  F2D05: "Federal grants and contracts",
  F2D06: "State grants and contracts",
  F2D07: "Local grants and contracts",
  F2D08: "Private gifts, grants and contracts",
  F2D09: "Contributions from affiliated organizations",
  F2D10: "Investment returns",
  F2D11: "Sales and services tied to teaching and research",
  F2D12: "Housing, dining and other auxiliary services",
  F2D13: "Hospital services",
  F2D14: "Independent operations, a federal category for work outside a school’s main missions,",
  F2D15: "“Other revenue,” a line the filing doesn’t break down,",
};
const PLURAL = new Set(["F2E051", "F2E071", "F2E091", "F2E101", "F2E121"]);
const USES: Record<string, string> = {
  F2E011: "Instruction",
  F2E021: "Research",
  F2E031: "Public service",
  F2E041: "Academic support",
  F2E051: "Student services",
  F2E061: "Institutional support",
  F2E071: "Auxiliary services such as housing and dining",
  F2E081: "Net grant aid to students",
  F2E091: "Hospital services",
  F2E101: "Independent operations",
  F2E121: "“Other expenses”",
};

/** The largest line, or null when any line is held, reversed or tied for first. */
function largest(year: Year, names: Record<string, string>) {
  const codes = Object.keys(names).filter((code) => code in year.items);
  const values = amounts(year, codes);
  if (!values?.length || values.some((n) => n < 0)) return null;
  const value = Math.max(...values);
  return value > 0 && values.filter((n) => n === value).length === 1
    ? { code: codes[values.indexOf(value)], value }
    : null;
}

function flowLead(finance: Finance, year: Year): Lead | null {
  const { included, excluded } = year;
  const returns = amount(year, "F2D10");
  if (!included || !excluded || returns == null || included.expenses <= 0) return null;
  const { name } = finance;
  const when = `in fiscal ${year.fy}`;
  const { revenue, expenses, difference } = included;
  const lead = (rule: Lead["rule"], text: string): Lead => ({ rule, text, at: "finances-flow" });

  if (returns < 0 && -returns >= LOSSES * excluded.revenue)
    return lead("losses",
      `Investment losses took ${words(-returns)} off ${whose(name)} revenue ${when}. Before them, revenue was ${words(excluded.revenue)}, against ${words(expenses)} in expenses.`);
  if (excluded.difference < 0 && difference < 0 && -difference >= OF_EXPENSES * expenses)
    return lead("gap",
      returns < 0
        ? `Even before ${words(-returns)} in investment losses, ${whose(name)} expenses exceeded its revenue by ${words(-excluded.difference)} ${when}. That gap isn’t a measure of cash.`
        : `${returns === 0 ? "With no investment returns reported" : `Even counting ${words(returns)} in investment returns`}, ${whose(name)} expenses exceeded its revenue by ${words(-difference)} ${when}. That gap isn’t a measure of cash.`);

  // A loss shrinks the total and would inflate every other line's share of it.
  const total = returns < 0 ? excluded.revenue : revenue;
  const base = `${whose(name)} ${words(total)} in ${returns < 0 ? "revenue before investment losses" : "total revenue"} ${when}`;
  const { F2D10, ...others } = SOURCES;
  const source = largest(year, returns < 0 ? others : { ...others, F2D10 });
  const use = largest(year, USES);
  const share = source && total > 0 && source.value <= total ? source.value / total : null;
  // Hospitals and independent operations appear on both sides, so say so once.
  const both = source && use && ({ F2D13: "F2E091", F2D14: "F2E101" } as Record<string, string>)[source.code] === use.code;
  const then = !source
    ? ""
    : source.code === "F2D10"
      ? `Set those returns aside, and ${
          excluded.difference === 0
            ? "revenue matched expenses"
            : `${excluded.difference < 0 ? "expenses exceeded revenue" : "revenue still exceeded expenses"} by ${words(Math.abs(excluded.difference))}`
        }.`
      : source.code === "F2D08"
        ? "Donors may restrict how gifts are used."
        : use
          ? `${both ? "They" : USES[use.code]} ${PLURAL.has(use.code) ? "were" : "was"} ${both ? "also " : ""}the largest expense line, at ${words(use.value)}.`
          : "";
  // The diagram groups some lines, so a smaller share only claims to be the largest line.
  const observation = source && share != null &&
    `${SOURCES[source.code]} accounted for ${percent(share)} of ${base}${share > 0.5 ? "" : ", the largest share of any single revenue line"}. ${then}`.trim();

  if (observation && share! > 0.5) return lead("main-source", observation);
  const [research, teaching] = amounts(year, ["F2E021", "F2E011"]) ?? [0, 0];
  if (teaching > 0 && research > teaching)
    return lead("research",
      `${name} spent more on research than on instruction ${when}: ${words(research)}, against ${words(teaching)}.`);
  if (returns > 0 && excluded.difference >= OF_EXPENSES * expenses)
    return lead("surplus",
      `Even with ${words(returns)} in investment returns set aside, ${whose(name)} revenue exceeded its expenses by ${words(excluded.difference)} ${when}. That isn’t the same as cash left over.`);
  if (observation) return lead("largest-source", observation);
  const instruction = amount(year, "F2E011");
  return instruction != null && instruction > 0 && instruction <= expenses
    ? lead("instruction", `${name} spent ${words(instruction)} on instruction ${when}, ${percent(instruction / expenses)} of its ${words(expenses)} in expenses.`)
    : null;
}

/** One or two sentences for the chosen year, or null when the filing supports none. */
export function financeLead(finance: Finance, year: Year): Lead | null {
  const gap = openingGap(finance, year);
  if (gap?.gap && gap.close > 0 && Math.abs(gap.gap) >= BREAK * gap.close)
    return {
      rule: "break",
      text: `${whose(finance.name)} endowment opened fiscal ${year.fy} ${words(Math.abs(gap.gap))} ${gap.gap < 0 ? "below" : "above"} where it closed fiscal ${year.fy - 1}. The filing doesn’t say why, so we haven’t measured growth across that gap.`,
      at: "finances-endowment",
    };
  const total = year.included?.revenue;
  const returns = amount(year, "F2D10");
  if (total != null && total <= 0 && returns != null && returns < 0 && year.excluded && year.excluded.revenue > 0)
    return {
      rule: "negative-revenue",
      text: `Investment losses of ${words(-returns)} ${total === 0 ? "canceled out" : "outweighed"} everything else ${finance.name} took in during fiscal ${year.fy}, leaving total revenue at ${total === 0 ? "zero" : spokenDollars(total)}. Before those losses, revenue was ${words(year.excluded.revenue)}.`,
      at: "finances-flow",
    };
  return endowmentLead(finance, year) ?? flowLead(finance, year);
}
