// Titles, descriptions and the introduction for the college finance pages. Each
// names only what the filing supports, for the year the page opens on.
import { amount, inOrder, listed, openingYear, provisional, runs, type Finance } from "@/components/finance-model";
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

/**
 * Why earlier years are missing, for reviewed omissions only. `omitted` comes from
 * FINANCE_OUT_OF_SCOPE. Any other gap stays unexplained rather than guessed at.
 */
export function financeOmission(finance: Finance, omitted: readonly number[] = []): string | null {
  const years = omitted.filter((fy) => !finance.years.some((y) => y.fy === fy));
  if (!years.length) return null;
  const one = years.length === 1;
  return `Fiscal ${listed(runs(years))} ${one ? "isn’t" : "aren’t"} shown because federal records for ${
    one ? "that year" : "those years"
  } place the school in a multi-campus organization.`;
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
