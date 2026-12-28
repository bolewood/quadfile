// Shapes and arithmetic for the college finance pages. Amounts are whole,
// signed dollars as filed with IPEDS. Rounding happens only in the formatters.
import { csvLine } from "@/lib/data-quality";

// A `reason` holds the amount: it stays in the tables but feeds no calculation.
export type Item = {
  label: string;
  value: number | null;
  flag: string;
  raw: string;
  reason?: string;
  /** The form for that year never asked for this line. */
  unsupported?: boolean;
};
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
// One measure for one peer group. Ratios are fractions. The quartiles are null,
// with a reason, when too few institutions qualify.
export type Peer = {
  count: number;
  zeros: number;
  /** Closing month ("2023-06") to the number of peers. */
  ends: Record<string, number>;
  /** Reason in plain English to the number of institutions left out. */
  excluded: Record<string, number>;
  q1: number | null;
  median: number | null;
  q3: number | null;
  reason?: string;
};
export type PeerPair = { investmentReturn: Peer; distribution: Peer };
export type PeerGroup = "byBand" | "broader";
export type Peers = { band: string; bandChanged: boolean } & Record<PeerGroup, PeerPair>;
/** Growth between two closes, before and after CPI-U. Left out when held. */
export type Power = {
  from: string;
  to: string;
  start: number;
  end: number;
  cpiStart: number;
  cpiEnd: number;
  nominal: number;
  real: number;
};
type Companion = {
  file: string; member: string; record: number; sha256: string; url: string; dictionary?: string; dictionarySha256?: string;
};
export type Year = {
  fy: number;
  begin: string;
  end: string;
  reporter: { FORM_F: string; PRCH_F: string; IDX_F: string; PCF_F: string; status: string };
  source: {
    flags: Companion;
    directory?: Companion;
    dictionarySha256?: string;
    file: string;
    member: string;
    sha256: string;
    url: string;
    dictionary: string;
    record: number;
    status: string;
    /** Set when the dictionary contradicts itself about this file's release. */
    statusNote?: string;
  };
  items: Record<string, Item>;
  included: Mode | null;
  excluded: Mode | null;
  position: boolean;
  bridge: boolean;
  endowment: boolean;
  ratios: { investmentReturn: Ratio; distribution: Ratio };
  reasons: Record<string, string>;
  peers?: Peers;
  power?: Power;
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

export const noun = (name: string) => (/universit/i.test(name) ? "university" : /college/i.test(name) ? "college" : "school");
/** "Harvard University’s", "Hobart William Smith Colleges’". */
export const whose = (name: string) => name + (/s$/i.test(name) ? "’" : "’s");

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
/** One decimal place unless told otherwise, never "−0.0%". */
export function percent(ratio: number, digits = 1) {
  const text = Math.abs(ratio * 100).toFixed(digits);
  return (ratio < 0 && Number(text) !== 0 ? "−" : "") + text + "%";
}
/** For sentences and control names, where a minus sign may go unread. */
export const spokenPercent = (ratio: number) => percent(ratio).replace("−", "negative ");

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
// Total revenue, total expenses and the closing endowment. Net assets count only
// when the balance sheet stands, as in finance-copy.
const HEADLINES = ["F2D16", "F2E131", "F2H02"];
const reported = (year: Year) =>
  HEADLINES.some((code) => amount(year, code) != null) || (year.position && amount(year, "F2A06") != null);
/** The years with a headline figure. Without one, a school gets no link, indexing or sitemap entry. */
export const reportedYears = (finance: Finance) => inOrder(finance).filter(reported);
/** The year the page opens on, and so the one its title and links describe. */
export const openingYear = (years: Year[]) =>
  years.findLast((y) => y.included && balanced(y.included)) ?? years.at(-1);
/** The nearest earlier year on the page, which may not be the year before. */
export const earlier = (finance: Finance, year: Year) => inOrder(finance).findLast((y) => y.fy < year.fy);
/** Fiscal years as short runs: [2019, 2021, 2022, 2023] → ["2019", "2021 through 2023"]. */
export function runs(fys: number[], prefix = "") {
  const found: number[][] = [];
  for (const fy of fys) {
    if (found.at(-1)?.at(-1) === fy - 1) found.at(-1)!.push(fy);
    else found.push([fy]);
  }
  return found.flatMap((run) =>
    run.length > 2 ? [`${prefix}${run[0]} through ${prefix}${run.at(-1)}`] : run.map((fy) => prefix + fy),
  );
}
export const listed = (parts: string[]) => new Intl.ListFormat("en-GB").format(parts);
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

export function comparablePower(finance: Finance, year: Year) {
  const p = year.power;
  const before = finance.years.find((y) => y.fy === year.fy - 1);
  return p && before && continuous(finance, year) && openingGap(finance, year)?.gap === 0 &&
    p.from === before.end && p.to === year.end && p.start === amount(before, "F2H02") &&
    p.end === amount(year, "F2H02") && p.start > 0 && p.cpiStart > 0 && p.cpiEnd > 0 ? p : null;
}

/** Whether this year's opening follows on exactly from the previous close. */
export function continuous(finance: Finance, year: Year) {
  const transition = finance.series.endowment.find((t) => t.from === year.fy - 1 && t.to === year.fy);
  return transition != null && transition.gap === 0 && !transition.reason;
}

/** Why this year doesn’t follow on from the one drawn before it, or null when it does. */
export function seam(finance: Finance, year: Year): { mark: string; text: string } | null {
  const before = earlier(finance, year);
  if (!before) return null;
  if (before.fy < year.fy - 1) {
    const missing = Array.from({ length: year.fy - before.fy - 1 }, (_, i) => before.fy + 1 + i);
    const names = listed(runs(missing));
    return { mark: `No ${names}`, text: `Fiscal ${names} ${missing.length > 1 ? "aren’t" : "isn’t"} shown.` };
  }
  const gap = openingGap(finance, year)?.gap;
  if (gap)
    return { mark: "Break", text: `Opened ${words(Math.abs(gap))} ${gap < 0 ? "below" : "above"} the fiscal ${before.fy} close.` };
  // Both balances are on file, yet the periods or the reporter don't line up.
  const step = finance.series.endowment.find((t) => t.from === before.fy && t.to === year.fy);
  return step?.gap == null && step?.reason && amount(before, "F2H02") != null && amount(year, "F2H01") != null
    ? { mark: "Break", text: step.reason.replace(/\.?$/, ".") }
    : null;
}

export const PEER_GROUPS: Record<PeerGroup, string> = {
  byBand: "Similar endowment size",
  broader: "All eligible private nonprofits",
};

export type Quartiles = { q1: number; median: number; q3: number };
export function quartiles(peer: Peer | undefined): Quartiles | null {
  if (!peer || peer.count < 20 || peer.reason || peer.q1 == null || peer.median == null || peer.q3 == null) return null;
  return { q1: peer.q1, median: peer.median, q3: peer.q3 };
}

/** Where a ratio sits against the median, from unrounded values. */
export function againstMedian(value: number, median: number) {
  const gap = value - median;
  if (gap === 0) return "the same as the peer median";
  // Subtraction can leave a true 0.1-point gap a hair short.
  if (Math.abs(gap) < 0.001 - 1e-12) return "within 0.1 percentage point of the peer median";
  const points = Math.abs(gap * 100).toFixed(1);
  const unit = points === "0.1" || points === "1.0" ? "point" : "points";
  return `${points} percentage ${unit} ${gap > 0 ? "above" : "below"} the peer median`;
}

/** Evenly spaced axis ticks that cover every value and always include zero. */
export function ticks(values: number[]) {
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const rough = (high - low) / 4 || 0.01;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * [1, 2, 5, 10].find((n) => n * power >= rough * (1 - 1e-9))!;
  const first = Math.floor(low / step + 1e-9);
  const last = Math.max(Math.ceil(high / step - 1e-9), first + 1);
  return {
    // Whole percentages unless the steps are finer than that.
    digits: Math.max(0, -Math.floor(Math.log10(step * 100) + 1e-9)),
    at: Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step),
  };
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
  if (item.unsupported) return "Not collected";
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
  "unitid,school,selected_view,fiscal_year,period_begin,period_end,exhibit,basis,label,field,value,flag,raw_value,note,source_file,source_member,source_record,release_status,source_sha256,source_url,dictionary_url,FORM_F,PRCH_F,IDX_F,PCF_F,reporter,flags_file,flags_member,flags_record,flags_sha256,flags_url,directory_member,directory_record,directory_sha256,directory_url,dictionary_sha256,peer_group,opening_band,release_note,flags_dictionary_url,flags_dictionary_sha256,directory_file,directory_dictionary_url,directory_dictionary_sha256";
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
export function financeCsv(finance: Finance, year: Year, view: View, group: PeerGroup = "byBand") {
  const lines: string[] = [];
  const add = (from: Year, row: Row) => {
    const { source } = from;
    lines.push(
      csvLine([
        finance.unitid, finance.name, VIEWS[view], from.fy, from.begin, from.end,
        row.exhibit, row.basis, row.label, row.field, row.value, row.flag, row.raw, row.note,
        source.file, source.member, source.record, source.status, source.sha256, source.url, source.dictionary,
        from.reporter.FORM_F, from.reporter.PRCH_F, from.reporter.IDX_F, from.reporter.PCF_F, from.reporter.status,
        source.flags.file, source.flags.member, source.flags.record, source.flags.sha256, source.flags.url,
        source.directory?.member, source.directory?.record, source.directory?.sha256, source.directory?.url,
        source.dictionarySha256, year.peers && PEER_GROUPS[group], from.peers?.band,
        source.statusNote, source.flags.dictionary, source.flags.dictionarySha256,
        source.directory?.file, source.directory?.dictionary, source.directory?.dictionarySha256,
      ]),
    );
  };
  const filed = (from: Year, code: string, exhibit: string, label = from.items[code].label) => {
    const item = from.items[code];
    const how = basis(code, item);
    add(from, {
      exhibit, basis: how, label, field: code, flag: item.flag, raw: item.raw, note: item.reason,
      value: amount(from, code),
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
    ["Reported distribution / opening endowment (ratio)", "(0 - F2H03C) / F2H01", year.ratios.distribution],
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
  } else {
    const step = finance.series.endowment.find((t) => t.to === year.fy);
    if (step)
      add(year, {
        exhibit: "Endowment", basis: "Withheld", label: "Opening endowment minus previous close",
        note: step.reason ?? "Comparable consecutive balances required",
      });
  }
  const { peers } = year;
  const power = comparablePower(finance, year);
  if (peers) {
    const rule = "US private nonprofit four-year undergraduate degree-granting F2 filers, independent full years, excluding this college. Inclusive quartiles, minimum 20.";
    for (const metric of ["investmentReturn", "distribution"] as const) {
      const peer = peers[group][metric];
      const returns = metric === "investmentReturn";
      const exhibit = returns ? "Investment return peers" : "Distribution peers";
      const field = returns ? "F2H03B / F2H01" : "(0 - F2H03C) / F2H01";
      const row = (label: string, value: number | null, note?: string) =>
        add(year, { exhibit, label, field, value, note, basis: value == null ? "Withheld" : "Calculated" });
      row("Eligible peers", peer.count, rule + (returns ? " Matching end month and year." : " All closing months in this release."));
      row("Peers with zero ratio", peer.zeros);
      for (const [end, count] of Object.entries(peer.ends)) row("Peers ending " + end, count);
      for (const [reason, count] of Object.entries(peer.excluded).sort()) row("Excluded: " + reason, count);
      const q = quartiles(peer);
      row("Lower quartile", q?.q1 ?? null, peer.reason);
      row("Median", q?.median ?? null, peer.reason);
      row("Upper quartile", q?.q3 ?? null, peer.reason);
      const ratio = year.ratios[metric];
      row("School minus median (percentage points)", q && ratio.value != null ? 100 * (ratio.value - q.median) : null,
          peer.reason ?? ratio.reason);
    }
  } else if (finance.years.some((y) => y.peers)) {
    add(year, { exhibit: "Peers", basis: "Withheld", label: "No eligible comparison for this filing" });
  }
  const exhibit = "Purchasing power";
  if (power) {
    const note = "BLS CPI-U, US city average, all items, unadjusted. https://fred.stlouisfed.org/series/CPIAUCNS";
    for (const [label, value] of [[power.from, power.cpiStart], [power.to, power.cpiEnd]] as const)
      add(year, { exhibit, label: "CPI-U " + label, field: "CPIAUCNS", basis: "Index", value, note });
    const change = "Ending F2H02 / previous F2H02";
    add(year, { exhibit, basis: "Calculated", label: "Nominal growth (ratio)", field: change + " - 1", value: power.nominal });
    add(year, { exhibit, basis: "Calculated", label: "Real growth (ratio)", value: power.real,
      field: change + " * starting CPI / ending CPI - 1", note });
  } else if (before || finance.years.some((y) => y.power || y.peers)) {
    const step = finance.series.endowment.find((t) => t.to === year.fy);
    add(year, { exhibit, basis: "Withheld", label: "Real growth (ratio)",
      note: gap?.gap ? `Opening balance minus prior close: ${exact(gap.gap)}. Growth withheld.`
        : step?.reason ?? "Comparable consecutive closes and matching CPI months required" });
  }
  return [COLUMNS, ...lines].join("\r\n") + "\r\n";
}
