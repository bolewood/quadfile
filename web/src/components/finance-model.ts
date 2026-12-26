// Shapes and arithmetic for the college finance pages. Amounts are whole,
// signed dollars as filed with IPEDS. Rounding happens only in the formatters.
import { csvLine } from "@/lib/data-quality";

// A `reason` holds the amount: it stays in the tables but feeds no calculation.
export type Item = { label: string; value: number | null; flag: string; raw: string; reason?: string };
// Computed once with the filing. A held ratio has no value and says why.
export type Ratio = { value: number | null; numerator: string; denominator: string; reason?: string };
export type Flow = {
  label: string;
  kind: "revenue" | "expense" | "difference";
  value: number;
  codes: string[];
};
export type Mode = {
  revenue: number;
  expenses: number;
  difference: number;
  width: number;
  left: Flow[];
  right: Flow[];
};
export type Year = {
  fy: number;
  begin: string;
  end: string;
  reporter: { FORM_F: string; PRCH_F: string; IDX_F: string; PCF_F: string; status: string };
  source: {
    flags: { file: string; member: string; record: number; sha256: string; url: string };
    file: string;
    member: string;
    sha256: string;
    url: string;
    dictionary: string;
    record: number;
    status: string;
  };
  items: Record<string, Item>;
  included: Mode | null;
  excluded: Mode | null;
  position: boolean;
  bridge: boolean;
  endowment: boolean;
  ratios: { investmentReturn: Ratio; distribution: Ratio };
  reasons: Record<string, string>;
};
export type Finance = {
  unitid: string;
  name: string;
  years: Year[];
  series: { endowment: { from: number; to: number; gap: number | null; reason?: string }[] };
};
export type View = "included" | "excluded";

const MONTHS = "January February March April May June July August September October November December".split(" ");
/** "2023-06" → "June 2023". The filing gives a month, so no day is implied. */
export function month(period: string) {
  if (!period) return "date unavailable";
  const [year, m] = period.split("-");
  return `${MONTHS[Number(m) - 1]} ${year}`;
}

const sign = (n: number) => (n < 0 ? "−" : "");
export const exact = (n: number) => sign(n) + "$" + Math.abs(n).toLocaleString("en-US");
export const signed = (n: number, format = exact) => (n > 0 ? "+" : "") + format(n);

function scaled(n: number): [string, "billion" | "million"] | null {
  const size = Math.abs(n);
  if (size >= 999_950_000) return [(size / 1e9).toFixed(2), "billion"];
  if (size >= 1e6) return [(size / 1e6).toFixed(1), "million"];
  return null;
}
/** For prose: "$1.74 billion", "$107 million", "$373,474". */
export function words(n: number) {
  const s = scaled(n);
  return s ? `${sign(n)}$${s[0].replace(/\.0+$/, "")} ${s[1]}` : exact(n);
}
/** For sentences, where a screen reader may skip a minus sign. */
export const spokenDollars = (n: number) => (n < 0 ? "negative " + words(-n) : words(n));
/** For chart labels: "$1.74B", "$601.2M". */
export function compact(n: number) {
  const s = scaled(n);
  return s ? `${sign(n)}$${s[0]}${s[1] === "billion" ? "B" : "M"}` : exact(n);
}
/** One decimal place, never "−0.0%". */
export function percent(ratio: number) {
  const text = Math.abs(ratio * 100).toFixed(1);
  return (ratio < 0 && text !== "0.0" ? "−" : "") + text + "%";
}

/** The amount when it can support a figure, otherwise null. */
export function amount(year: Year, code: string): number | null {
  const item = year.items[code];
  return item && !item.reason ? item.value : null;
}

/** Amounts for every code, or null when any one is unavailable. */
export function amounts(year: Year, codes: string[]): number[] | null {
  const all = codes.map((code) => amount(year, code));
  return all.every((n): n is number => n != null) ? all : null;
}

const width = (flows: Flow[]) => flows.reduce((sum, f) => sum + Math.abs(f.value), 0);
/** Both sides must match to the dollar before anything is drawn. */
export const balanced = (mode: Mode) =>
  mode.width > 0 && width(mode.left) === mode.width && width(mode.right) === mode.width;

export const inOrder = (finance: Finance) => [...finance.years].sort((a, b) => a.fy - b.fy);
/** The year the page opens on, and so the one its title and links describe. */
export const openingYear = (years: Year[]) =>
  years.findLast((y) => y.included && balanced(y.included)) ?? years.at(-1);
export const provisional = (year: Year) => /^provisional/i.test(year.source.status);

export function flowName(flow: Flow) {
  // The producer marks a reversed line in its label. flowRole says it separately.
  if (flow.kind !== "difference") return flow.label.replace(/ \((revenue reduction|expense credit)\)$/, "");
  return flow.value < 0 ? "Expenses above revenue" : "Revenue above expenses";
}
/** What an amount is doing when it sits on the opposite side from usual. */
export function flowRole(flow: Flow, side: "left" | "right") {
  if (flow.kind === "difference") return "Balancing difference";
  if (flow.kind === "revenue" && side === "right") return "Reduces revenue";
  if (flow.kind === "expense" && side === "left") return "Expense credit";
  return null;
}

export type Placed = { flow: Flow; outer: number; inner: number; size: number; label: number };
const RIBBONS = 290;
const GAP = 14;
// Room for a two-line name and an amount, plus a line when a role is named.
const room = (flow: Flow, side: "left" | "right") => (flowRole(flow, side) ? 84 : 64);

/** Ribbon and label positions in pixels from the top. Independent of page width. */
export function layout(mode: Mode) {
  const sides = [mode.left, mode.right].map((flows) => flows.filter((f) => f.value !== 0));
  const names = ["left", "right"] as const;
  const needs = sides.map((flows, s) => flows.reduce((sum, f) => sum + room(f, names[s]), 0));
  const rows = Math.max(...sides.map((side) => side.length));
  const height = Math.max(RIBBONS + GAP * (rows - 1), ...needs) + 24;
  const top = (height - RIBBONS) / 2;
  const [left, right] = sides.map((flows, s) => {
    const tall = flows.map((f) => room(f, names[s]));
    let inner = top;
    let outer = top - (GAP * (flows.length - 1)) / 2;
    const placed: Placed[] = flows.map((flow) => {
      const size = (Math.abs(flow.value) / mode.width) * RIBBONS;
      const at = { flow, outer, inner, size, label: outer + size / 2 };
      inner += size;
      outer += size + GAP;
      return at;
    });
    // Push labels down until none overlap, then back up from the bottom edge.
    placed.forEach((p, i) => {
      p.label = Math.max(p.label, i ? placed[i - 1].label + (tall[i - 1] + tall[i]) / 2 : tall[i] / 2);
    });
    for (let i = placed.length - 1; i >= 0; i--)
      placed[i].label = Math.min(
        placed[i].label,
        i === placed.length - 1 ? height - tall[i] / 2 : placed[i + 1].label - (tall[i] + tall[i + 1]) / 2,
      );
    return placed;
  });
  return { height, top, ribbons: RIBBONS, left, right };
}

export const MOVEMENTS = [
  { code: "F2H03A", label: "Gifts and additions" },
  { code: "F2H03B", label: "Endowment investment return" },
  { code: "F2H03C", label: "Distributions for current use" },
  { code: "F2H03D", label: "Other changes (calculated residual)" },
];

export type Movement = { opening: number; closing: number; changes: number[] };
export function movement(year: Year): Movement | null {
  const all = year.endowment ? amounts(year, ["F2H01", "F2H02", ...MOVEMENTS.map((m) => m.code)]) : null;
  if (!all) return null;
  const [opening, closing, ...changes] = all;
  return { opening, closing, changes };
}

/** Opening balance minus the previous year's close. Null when either is missing. */
export function openingGap(finance: Finance, year: Year) {
  // Adjacent fiscal labels alone do not establish matching periods or scope.
  const transition = finance.series.endowment.find((t) => t.from === year.fy - 1 && t.to === year.fy);
  if (transition?.gap == null) return null;
  const before = finance.years.find((y) => y.fy === year.fy - 1);
  const close = before ? amount(before, "F2H02") : null;
  const open = amount(year, "F2H01");
  return close == null || open == null || transition.gap !== open - close ? null : { close, open, gap: transition.gap };
}

const FLAGS: Record<string, string> = {
  R: "Reported",
  Z: "Implied zero",
  A: "Not applicable",
  C: "Corrected by NCES",
  G: "Calculated by NCES",
};
/** How an amount came to be. The Part H residual is calculated whatever its flag says. */
export function basis(code: string, item: Item) {
  if (item.reason || item.value == null) return "Withheld";
  if (code === "F2H03D") return "Calculated residual";
  const flag = item.flag.trim();
  return FLAGS[flag] ?? (flag ? `Flag ${flag}` : "No flag");
}

export const VIEWS: Record<View, string> = {
  included: "Including investment returns",
  excluded: "Excluding investment returns",
};
export const NOT_DRAWN = "The two sides don’t match to the dollar in this view.";

export const revenueFields = (view: View) => view === "included" ? "F2D16" : "F2D16 - F2D10";
export const differenceFields = (view: View) => revenueFields(view) + " - F2E131";
export const widthFormula = "Sum of absolute amounts on the left, including any balancing difference";

const COLUMNS =
  "unitid,school,selected_view,fiscal_year,period_begin,period_end,exhibit,basis,label,field,value,flag,raw_value,note,source_file,source_member,source_record,release_status,source_sha256,source_url,dictionary_url,FORM_F,PRCH_F,IDX_F,PCF_F,reporter,flags_file,flags_member,flags_record,flags_sha256";
type Row = {
  exhibit: string;
  basis: string;
  label: string;
  field?: string;
  value?: number | null;
  flag?: string;
  raw?: string;
  note?: string;
};

/**
 * One year in one view: every filed line, then every figure we calculated or
 * withheld. Each row cites the filing its own amount came from.
 */
export function financeCsv(finance: Finance, year: Year, view: View) {
  const lines: string[] = [];
  const add = (from: Year, row: Row) => {
    const { source } = from;
    lines.push(
      csvLine([
        finance.unitid, finance.name, VIEWS[view], from.fy, from.begin, from.end,
        row.exhibit, row.basis, row.label, row.field, row.value, row.flag, row.raw, row.note,
        source.file, source.member, source.record, source.status, source.sha256, source.url, source.dictionary,
        from.reporter.FORM_F, from.reporter.PRCH_F, from.reporter.IDX_F, from.reporter.PCF_F, from.reporter.status,
        source.flags.file, source.flags.member, source.flags.record, source.flags.sha256,
      ]),
    );
  };
  const filed = (from: Year, code: string, exhibit: string, label = from.items[code].label) => {
    const item = from.items[code];
    const how = basis(code, item);
    add(from, {
      exhibit, basis: how, label, field: code, flag: item.flag, raw: item.raw, note: item.reason,
      value: how === "Withheld" ? null : item.value,
    });
  };
  for (const code of Object.keys(year.items)) filed(year, code, "Filing");

  const mode = year[view];
  if (mode && balanced(mode)) {
    const exhibit = "Revenue and expenses diagram";
    for (const side of ["left", "right"] as const)
      for (const flow of mode[side])
        add(year, {
          exhibit, basis: "Calculated", label: flowName(flow), field: flow.kind === "difference" ? differenceFields(view) : flow.codes.join(" + "), value: flow.value,
          note: [side, flowRole(flow, side)].filter(Boolean).join("; "),
        });
    const totals: [string, string, number][] = [
      ["Revenue in the selected view", revenueFields(view), mode.revenue],
      ["Expenses", "F2E131", mode.expenses],
      ["Revenue minus expenses (neither cash flow nor operating profit)", differenceFields(view), mode.difference],
      ["Diagram width", widthFormula, mode.width],
    ];
    for (const [label, field, value] of totals) add(year, { exhibit, basis: "Calculated", label, field, value });
  } else {
    add(year, { exhibit: "diagram", basis: "Withheld", label: "Diagram withheld", note: year.reasons.diagram ?? NOT_DRAWN });
  }
  for (const [key, note] of Object.entries(year.reasons))
    if (key !== "diagram") add(year, { exhibit: key, basis: "Withheld", label: "Exhibit withheld", note });

  const bridge = year.bridge && amounts(year, ["F2B01", "F2B02", "F2B05", "F2B07"]);
  if (bridge) {
    const [revenue, expenses, opening, close] = bridge;
    const common = { exhibit: "Net assets (full filing)", basis: "Calculated" };
    add(year, { ...common, label: "Filed revenue minus expenses", field: "F2B01 - F2B02", value: revenue - expenses });
    add(year, { ...common, label: "Closing minus opening net assets", field: "F2B07 - F2B05", value: close - opening });
  }
  const movementRows = movement(year);
  if (movementRows)
    add(year, { exhibit: "Endowment", basis: "Calculated", label: "Net change", field: "F2H02 - F2H01", value: movementRows.closing - movementRows.opening });

  for (const [label, field, ratio] of [
    ["Investment return estimate (ratio)", "F2H03B / F2H01", year.ratios.investmentReturn],
    ["Reported distribution / opening endowment (ratio)", "-F2H03C / F2H01", year.ratios.distribution],
  ] as const)
    add(year, {
      exhibit: "Endowment", basis: ratio.value == null ? "Withheld" : "Calculated", label, field,
      value: ratio.value, note: ratio.reason,
    });

  const before = finance.years.find((y) => y.fy === year.fy - 1);
  const gap = openingGap(finance, year);
  if (before && gap) {
    filed(before, "F2H02", "Endowment", "Previous year’s closing endowment");
    add(year, {
      exhibit: "Endowment", basis: "Calculated", label: "Opening endowment minus previous close",
      field: `F2H01 (fiscal ${year.fy}) - F2H02 (fiscal ${before.fy})`, value: gap.gap,
      note: gap.gap ? "Break, so growth is withheld" : "Continuous",
    });
  }
  return [COLUMNS, ...lines].join("\r\n") + "\r\n";
}
