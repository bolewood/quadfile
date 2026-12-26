// Titles, descriptions and short sentences for the college finance pages. Each
// names only what the filing supports, for the year the page opens on.
import { amount, inOrder, listed, openingYear, percent, provisional, runs, spokenDollars, words, type Finance } from "@/components/finance-model";
import { DESCRIPTION_MAX } from "./acceptance-rate-copy";

/** The page title stands alone, so it leaves out the site name and stays short. */
export const FINANCE_TITLE_MAX = 60;

const within = (options: string[], max: number) => options.find((o) => o.length <= max) ?? options.at(-1)!;

export const financePath = (schoolId: string) => `/schools/${schoolId}/finances`;

/** The opening year and which headline figures it can support, or null without a filing. */
function headline(finance: Finance) {
  const years = inOrder(finance);
  const year = openingYear(years);
  if (!year) return null;
  return {
    years,
    year,
    endowment: amount(year, "F2H02"),
    revenue: amount(year, "F2D16"),
    expenses: amount(year, "F2E131"),
    returns: amount(year, "F2D10"),
    position: year.position && amount(year, "F2A06") != null,
  };
}

export function financeTitle(finance: Finance): string {
  const h = headline(finance);
  if (!h) return `${finance.name} Finances`;
  const topic =
    h.endowment != null
      ? "Endowment & Finances"
      : h.revenue != null && h.expenses != null
        ? "Finances: Revenue & Expenses"
        : "Finances";
  return within([`${finance.name} ${topic}, FY${h.year.fy}`, `${finance.name} Finances, FY${h.year.fy}`], FINANCE_TITLE_MAX);
}

export function financeDescription(finance: Finance): string {
  const { name } = finance;
  const h = headline(finance);
  if (!h) return `${name} finances from federal IPEDS data.`;
  const flows = [h.revenue != null && "revenue", h.expenses != null && "expenses"];
  const topics = (endowment: string, ...more: (string | false)[]) =>
    listed([h.endowment != null && endowment, ...flows, ...more].filter((t): t is string => t !== false)) || "federal finance filing";
  const others = h.years.filter((y) => y !== h.year);
  const compared = [
    ...runs(others.filter((y) => !provisional(y)).map((y) => y.fy), "FY"),
    ...others.filter(provisional).map((y) => `FY${y.fy} (provisional)`),
  ];
  const span = listed(runs(h.years.map((y) => y.fy)));
  const early = listed(runs(h.years.filter(provisional).map((y) => y.fy)));
  const release = `IPEDS data${early && ` (${early} provisional)`} and CSV.`;
  return within(
    [
      `${name}’s ${topics("year-end endowment", h.position && "balance sheet")} for FY${h.year.fy}${
        provisional(h.year) ? " (provisional)" : ""
      }, with ${compared.length ? `${listed(compared)} comparison and ` : ""}CSV download.`,
      `${name} ${topics("endowment")} for fiscal ${span}. Federal ${release}`,
      `${name} finances for fiscal ${span}. Federal ${release}`,
    ],
    DESCRIPTION_MAX,
  );
}

/** Under the page heading: the years on hand, and which are provisional. */
export function financeIntro(finance: Finance): string {
  const years = inOrder(finance);
  const early = listed(runs(years.filter(provisional).map((y) => y.fy)));
  const span = listed(runs(years.map((y) => y.fy)));
  return `${years.length > 1 ? `Compare fiscal ${span}.` : `Figures for fiscal ${span}.`}${
    early ? ` The ${early} figures are provisional.` : ""
  }`;
}

/** One dated finding for the school page, and its source line. */
export function financeTeaser(finance: Finance): { text: string; source: string } | null {
  const h = headline(finance);
  if (!h) return null;
  const { name } = finance;
  const { fy } = h.year;
  const { revenue, returns, endowment } = h;
  const share = revenue != null && returns != null && returns > 0 && returns < revenue ? percent(returns / revenue) : null;
  const text =
    revenue != null
      ? `In fiscal ${fy}, ${name} reported ${spokenDollars(revenue)} in revenue${
          share ? `, including ${share} from investment returns` : ""
        }.${returns != null && returns < 0 ? ` Investment losses reduced that figure by ${words(-returns)}.` : ""}`
      : endowment != null
        ? `${name}’s endowment ended fiscal ${fy} at ${spokenDollars(endowment)}.`
        : `See what ${name} filed for fiscal ${fy}, and which figures are unavailable.`;
  return { text, source: `Federal IPEDS data · Fiscal ${fy}${provisional(h.year) ? " provisional" : ""}` };
}
