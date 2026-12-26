"use client";

import { type CSSProperties, type ReactNode, useId, useState } from "react";
import { CSV_BOM } from "@/lib/data-quality";
import {
  MOVEMENTS,
  NOT_DRAWN,
  PEER_GROUPS,
  VIEWS,
  type Finance,
  type Flow,
  type Mode,
  type Movement,
  type PeerGroup,
  type Placed,
  type View,
  type Year,
  amount,
  amounts,
  balanced,
  differenceFields,
  revenueFields,
  seam,
  widthFormula,
  basis,
  compact,
  exact,
  financeCsv,
  flowName,
  flowRole,
  inOrder,
  layout,
  month,
  movement,
  openingGap,
  openingYear,
  percent,
  provisional,
  signed,
  spokenDollars,
  words,
} from "./finance-model";
import { Held, Source, Toggle, say, useChosenInView } from "./finance-parts";
import { PeerComparison, PurchasingPower } from "./FinancePeers";
import "./finance.css";

export type { Finance, Flow, Item, Mode, Year } from "./finance-model";

const noun = (name: string) => (/universit/i.test(name) ? "university" : /college/i.test(name) ? "college" : "school");

// Keep the whole signed dollar figure in view alongside its own evidence.
type EvidenceRow = [label: string, field: string, status: string, dollars: string];
function Table({ caption, rows }: { caption: string; rows: EvidenceRow[] }) {
  return (
    <div className="al-scroll fin-table">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">Item and source</th>
            <th scope="col">Dollars</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, field, status, dollars], i) => (
            <tr key={label + i}>
              <th scope="row">
                {label} <small>{status} · {field}</small>
              </th>
              <td>{dollars}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function filedRows(year: Year, pattern: RegExp): EvidenceRow[] {
  return Object.entries(year.items)
    .filter(([code]) => pattern.test(code))
    .map(([code, item]) => [
      item.label,
      code,
      item.unsupported && item.reason ? item.reason : item.reason ? `${basis(code, item)}. ${item.reason}` : basis(code, item),
      amount(year, code) == null ? "Unavailable" : exact(item.value!),
    ]);
}

// Labels are HTML and keep their size. Only the ribbons stretch to the width.
function FlowDiagram({ mode, view }: { mode: Mode; view: View }) {
  const [picked, pick] = useState<string | null>(null);
  const [hovered, hover] = useState<string | null>(null);
  const stripes = "fin-" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const plan = layout(mode);
  const sides = ["left", "right"] as const;
  const keyOf = (side: string, flow: Flow) => side + flow.kind + flow.label;

  function describe(flow: Flow, side: "left" | "right") {
    const total = flow.kind === "revenue" ? mode.revenue : mode.expenses;
    const usual = flow.kind !== "difference" && !flowRole(flow, side);
    const base = flow.kind === "expense" ? "expenses" : view === "included" ? "total revenue" : "revenue excluding investment returns";
    return [
      flowName(flow),
      exact(flow.kind === "difference" ? Math.abs(flow.value) : flow.value),
      flowRole(flow, side),
      usual && total > 0 && Math.abs(flow.value) <= total ? `${percent(flow.value / total)} of ${base}` : null,
      flow.kind === "difference" ? "Calculated, neither income nor spending" : flow.codes.join(" + "),
    ]
      .filter(Boolean)
      .join(" · ");
  }
  const all = sides.flatMap((side) => plan[side].map((p) => ({ side, ...p, key: keyOf(side, p.flow) })));
  const active = all.find((p) => p.key === hovered) ?? all.find((p) => p.key === picked);

  const labels = (side: "left" | "right", placed: Placed[]) => (
    <ul className={"fin-labels fin-labels--" + side} role="list">
      {placed.map(({ flow, label, outer, size }) => {
        const key = keyOf(side, flow);
        const role = flowRole(flow, side);
        const offset = outer + size / 2 - label;
        return (
          <li key={key} style={{ top: label }}>
            {Math.abs(offset) > 5 && (
              <svg aria-hidden="true" className="fin-connector">
                <line className="fin-leader" x1="0" x2="100%" y1="0" y2={offset} />
              </svg>
            )}
            <button
              type="button"
              data-kind={role ? flow.kind : undefined}
              aria-label={describe(flow, side)}
              aria-pressed={picked === key}
              onClick={() => pick(picked === key ? null : key)}
              onFocus={() => hover(key)}
              onBlur={() => hover(null)}
              onPointerEnter={() => hover(key)}
              onPointerLeave={() => hover(null)}
            >
              <span>{flowName(flow)}</span>
              <b>{compact(flow.kind === "difference" ? Math.abs(flow.value) : flow.value)}</b>
              {role && <small>{role}</small>}
            </button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      <div className="fin-flow" style={{ height: plan.height }}>
        {labels("left", plan.left)}
        <svg viewBox={`0 0 100 ${plan.height}`} preserveAspectRatio="none" aria-hidden="true">
          <defs>
            {/* Horizontal stripes survive the sideways stretch. */}
            <pattern id={stripes} patternUnits="userSpaceOnUse" width="100" height="6">
              <rect width="100" height="3" className="fin-stripe" />
            </pattern>
          </defs>
          {all.map(({ side, flow, outer, inner, size, key }, i) => {
            const at = side === "left" ? (n: number) => n : (n: number) => 100 - n;
            const reversed = flow.kind !== "difference" && flowRole(flow, side) != null;
            const order = i - (side === "right" ? plan.left.length : 0);
            return (
              <g
                key={key}
                className={`fin-ribbon fin-ribbon--${reversed ? "reversed" : flow.kind}`}
                data-active={active ? active.key === key : undefined}
                style={{ "--tone": `${74 - (order % 6) * 8}%` } as CSSProperties}
                onClick={() => pick(picked === key ? null : key)}
                onPointerEnter={() => hover(key)}
                onPointerLeave={() => hover(null)}
              >
                <path
                  style={reversed ? { fill: `url(#${stripes})` } : undefined}
                  d={`M${at(0)} ${outer}C${at(25)} ${outer} ${at(25)} ${inner} ${at(50)} ${inner}V${inner + size}C${at(25)} ${inner + size} ${at(25)} ${outer + size} ${at(0)} ${outer + size}Z`}
                />
                <line x1={at(0)} x2={at(0)} y1={outer} y2={outer + size} />
              </g>
            );
          })}
          <line className="fin-total" x1="50" x2="50" y1={plan.top} y2={plan.top + plan.ribbons} />
        </svg>
        {labels("right", plan.right)}
      </div>
      <p className="fin-readout">
        {active
          ? describe(active.flow, active.side)
          : "Choose a category for its exact amount and federal source field."}
      </p>
    </>
  );
}

// A waterfall measured from the opening balance, so small changes keep a true scale.
function Steps({
  opening,
  closing,
  steps,
}: {
  opening: [string, number];
  closing: [string, number];
  steps: { label: string; value: number; code: string }[];
}) {
  let running = 0;
  const bars = steps.map((s) => ({ ...s, from: running, to: (running += s.value) }));
  const ends = [0, ...bars.map((b) => b.to)];
  const low = Math.min(...ends);
  const span = Math.max(...ends) - low || 1;
  const at = (n: number) => ((n - low) / span) * 100;
  const bar = (from: number, to: number, kind: string) => (
    <span className="fin-step__track" aria-hidden="true">
      <i className="fin-step__zero" style={{ left: `${at(0)}%` }} />
      {from !== to && (
        <i
          className={"fin-step__bar fin-step__bar--" + kind}
          style={{ left: `${at(Math.min(from, to))}%`, width: `${Math.abs(at(to) - at(from))}%` }}
        />
      )}
    </span>
  );
  const row = (label: string, code: string, track: ReactNode, value: string, total = false) => (
    <li key={label} className={total ? "fin-step fin-step--total" : "fin-step"}>
      <span>
        {label} <small>{code}</small>
      </span>{" "}
      {track}{" "}
      <b>{value}</b>
    </li>
  );
  const net = closing[1] - opening[1];
  return (
    <ol className="fin-steps" role="list">
      {row("Opening", opening[0], <span />, exact(opening[1]), true)}
      {bars.map((b) => row(b.label, b.code, bar(b.from, b.to, b.value < 0 ? "down" : "up"), signed(b.value)))}
      {row("Net change", "calculated", bar(0, net, "net"), signed(net))}
      {row("Closing", closing[0], <span />, exact(closing[1]), true)}
    </ol>
  );
}

function explainOther(year: Year, mode: Mode) {
  const sources = mode.left.filter((flow) => flow.kind === "revenue");
  const other = sources.find((flow) => flow.label === "Other revenue");
  if (!other || other.value <= 0 || sources.some((flow) => flow.value > other.value)) return null;
  const values = amounts(year, other.codes);
  if (!values || !values.length) return null;
  const parts = other.codes.map((code, i) =>
    code === "F2D15"
      ? `${spokenDollars(values[i])} that IPEDS lists as “other” without further detail`
      : `${spokenDollars(values[i])} from ${year.items[code].label.toLowerCase()}`
  );
  return `The largest source in this view, “Other revenue,” includes ${new Intl.ListFormat("en").format(parts)}.`;
}

function lede(name: string, year: Year, mode: Mode, view: View) {
  const the = "the " + noun(name);
  const when = `in the year ended ${month(year.end)}`;
  if (view === "excluded") {
    const d = mode.difference;
    const paid = amount(year, "F2H03C");
    return [
      `Excluding investment returns, ${
        d === 0
          ? `${name}’s revenue and expenses were equal`
          : d < 0
            ? `${name}’s expenses exceeded revenue by ${words(-d)}`
            : `${name}’s revenue exceeded expenses by ${words(d)}`
      } ${when}.`,
      // Only the negative-outflow convention says which way the money moved.
      paid != null && paid < 0 && `The ${noun(name)} also reported ${words(-paid)} in endowment distributions for current use.`,
      `This comparison alone can’t tell you whether ${the} overspent or how much cash it had left.`,
    ];
  }
  const returns = amount(year, "F2D10");
  const teaching = amount(year, "F2E011");
  const total = mode.revenue;
  const share = returns != null && returns > 0 && total > 0 && returns <= total ? returns / total : null;
  return [
    share != null
      ? `Investment returns made up ${percent(share)} of ${name}’s ${spokenDollars(total)} in revenue ${when}.`
      : `${name} had ${spokenDollars(total)} in revenue ${when}${
          returns != null && returns < 0 ? `, after ${words(-returns)} in investment losses` : ""
        }.`,
    `Expenses totaled ${spokenDollars(mode.expenses)}${
      teaching != null && teaching > 0 ? `, including ${words(teaching)} for instruction` : ""
    }.`,
  ];
}

function Flows({ name, year, view, setView }: { name: string; year: Year; view: View; setView: (v: View) => void }) {
  const mode = year[view];
  const ok = mode != null && balanced(mode);
  const returns = amount(year, "F2D10");
  const total = amount(year, "F2D16");
  const spent = amount(year, "F2E131");
  const period = `${name}, year ended ${month(year.end)}`;
  const losses = ok && mode.right.some((f) => f.kind === "revenue" && f.value !== 0);
  return (
    <div className="fin-exhibit" id="finances-flow">
      <div className="fin-bar">
        <h2>Where did the money come from and where did it go?</h2>
        {(year.included || year.excluded) && (
          <Toggle label="Investment returns in the diagram" options={VIEWS} value={view} onChange={setView} />
        )}
      </div>
      {ok ? (
        <>
          <p className="fin-lede">{say([...lede(name, year, mode, view), explainOther(year, mode)])}</p>
          <figure className="fin-plate" aria-label={`${period}. Revenue and expenses, ${VIEWS[view].toLowerCase()}`}>
            <div className="fin-heads">
              <span>
                {view === "included" ? "Total revenue" : "Revenue excluding investment returns"}
                <b>{exact(mode.revenue)}</b>
              </span>
              <span>
                Total expenses{" "}
                <b>{exact(mode.expenses)}</b>
              </span>
            </div>
            <p className="al-note">
              Each side spans {exact(mode.width)} after balancing.{" "}
              {losses && "Losses on the right reduce revenue. They aren’t expenses."}
            </p>
            <FlowDiagram key={year.fy + view} mode={mode} view={view} />
            <figcaption>
              <Source year={year} />
            </figcaption>
          </figure>
          <p className="al-note">
            {say([
              view === "excluded" &&
                `This is our comparison, made by taking one line out of the filing.${
                  total == null ? "" : ` Total revenue including investment returns was ${spokenDollars(total)}.`
                } Spending supported by the endowment is still counted in expenses.`,
              view === "included" &&
                returns != null &&
                `Investment returns can include ${returns < 0 ? "losses" : "gains"} on investments the ${noun(name)} still owns.`,
              mode.difference !== 0 &&
                `The ${words(Math.abs(mode.difference))} difference balances the diagram. It isn’t money earned or spent, and it doesn’t mean the ${noun(name)} ${mode.difference < 0 ? "borrowed" : "saved"} that amount.`,
              "Revenue less expenses is neither cash flow nor operating profit, and the figures don’t tell us which dollars paid for which expense.",
              "Tuition is net of the scholarships applied to it. Donors may restrict how gifts are used.",
            ])}
          </p>
          <Table
            caption={`${period}. Diagram amounts, ${VIEWS[view].toLowerCase()}`}
            rows={[
              ...(["left", "right"] as const).flatMap((side) =>
                mode[side].map((f): EvidenceRow => [
                  flowName(f),
                  f.kind === "difference" ? differenceFields(view) : f.codes.join(" + "),
                  flowRole(f, side) ?? (side === "left" ? "Revenue" : "Expense"),
                  exact(f.value),
                ]),
              ),
              [view === "included" ? "Total revenue" : "Revenue excluding investment returns", revenueFields(view), "Total", exact(mode.revenue)],
              ["Total expenses", "F2E131", "Total", exact(mode.expenses)],
              ["Width of each side", widthFormula, "Diagram total", exact(mode.width)],
            ]}
          />
          <details>
            <summary>See every revenue and expense line</summary>
            <Table
              caption={`${period}. Every revenue and expense line in the filing`}
              rows={filedRows(year, /^F2[DE]/)}
            />
          </details>
        </>
      ) : (
        <>
          <Held>
            We haven’t drawn this diagram for {period}.{" "}
            {year.reasons.diagram ?? NOT_DRAWN}
          </Held>
          {(total != null || spent != null) && (
            <p className="fin-lede">
              {say([
                total != null && `Total revenue including investment returns was ${spokenDollars(total)}.`,
                spent != null && `Total expenses were ${spokenDollars(spent)}.`,
                "Neither figure measures cash flow.",
              ])}
            </p>
          )}
          <Table
            caption={`${period}. Revenue and expense lines in the filing`}
            rows={filedRows(year, /^F2[DE]/)}
          />
          <Source year={year} />
        </>
      )}
    </div>
  );
}

const BALANCES: [string, string][] = [
  ["Assets", "F2A02"],
  ["Liabilities", "F2A03"],
  ["Net assets", "F2A06"],
  ["Net assets without donor restrictions", "F2A04"],
  ["Net assets with donor restrictions", "F2A05"],
  ["Property-related debt, part of liabilities", "F2A03A"],
  ["Interest expense for the year", "F2E136"],
];

function Position({ name, year }: { name: string; year: Year }) {
  const balances = year.position ? amounts(year, ["F2A02", "F2A03", "F2A06", "F2A04"]) : null;
  const known = BALANCES.filter(([, code]) => amount(year, code) != null);
  const bridge = year.bridge ? amounts(year, ["F2B05", "F2B06", "F2B01", "F2B02", "F2B03", "F2B07"]) : null;
  if (!known.length && !bridge && !year.reasons.position && !year.reasons.bridge) return null;
  const end = month(year.end);
  return (
    <div className="fin-exhibit" id="finances-position">
      <h2>
        What did {name} own and owe at the end of {end}?
      </h2>
      {balances ? (
        <p className="fin-lede">
          {say([
            `Assets of ${spokenDollars(balances[0])}, less ${spokenDollars(balances[1])} in liabilities, left ${spokenDollars(balances[2])} in net assets.`,
            balances[3] < 0 &&
              `Net assets without donor restrictions were ${spokenDollars(balances[3])}. That figure counts long-term debts as well as buildings, so it isn’t a measure of cash.`,
          ])}
        </p>
      ) : (
        <Held>{year.reasons.position ?? "The balances in this filing aren’t complete enough to compare."}</Held>
      )}
      <div className="fin-pair">
        <div>
          {balances && balances[0] > 0 && balances[1] >= 0 && balances[2] >= 0 && (
            <div className="fin-sheet" aria-hidden="true">
              <div>
                <span style={{ flexGrow: 1 }}>Assets</span>
              </div>
              <div>
                <span style={{ flexGrow: balances[1] / balances[0] }}>Liabilities</span>
                <span style={{ flexGrow: balances[2] / balances[0] }}>Net assets</span>
              </div>
            </div>
          )}
          {known.length > 0 && (
            <Table
              caption={`${name} balances, end of ${end}`}
              rows={known.map(([label, code]) => [label, code, basis(code, year.items[code]), exact(amount(year, code)!)])}
            />
          )}
          <p className="al-note">
            Net assets can include buildings and equipment. They don’t tell us how much cash was available.
          </p>
        </div>
        <div>
          <h3>How did net assets change?</h3>
          {bridge ? (
            <>
              <Steps
                opening={["F2B05", bridge[0]]}
                closing={["F2B07", bridge[5]]}
                steps={[
                  { label: "Opening adjustments", value: bridge[1], code: "F2B06" },
                  { label: "Revenue less expenses", value: bridge[2] - bridge[3], code: "F2B01 − F2B02" },
                  { label: "Other specific changes", value: bridge[4], code: "F2B03" },
                ]}
              />
              <p className="al-note">
                Based on the full filing, including investment returns. The diagram’s investment setting doesn’t change it.
              </p>
            </>
          ) : (
            <Held>{year.reasons.bridge ?? "This filing doesn’t have every line needed to explain the change."}</Held>
          )}
        </div>
      </div>
      <Source year={year} />
    </div>
  );
}

type Unit = "dollars" | "share";
const UNITS: Record<Unit, string> = { dollars: "Dollars", share: "% of opening" };

function EndowmentBars({
  finance,
  selected,
  unit,
  choose,
}: {
  finance: Finance;
  selected: Year;
  unit: Unit;
  choose: (fy: number) => void;
}) {
  const { name, years } = finance;
  const scroller = useChosenInView(selected.fy);
  const rows = years.map((year) => {
    const moved = movement(year);
    // Shares of opening follow the same hold as the ratios filed with the year.
    const usable = moved && (unit === "dollars" || Object.values(year.ratios).every((r) => r.value != null));
    return { year, moved, changes: usable ? moved.changes.map((n) => (unit === "share" ? n / moved.opening : n)) : null };
  });
  const total = (list: number[], up: boolean) => list.reduce((s, n) => s + (n > 0 === up ? n : 0), 0);
  const high = Math.max(0, ...rows.map((r) => (r.changes ? total(r.changes, true) : 0)));
  const low = Math.min(0, ...rows.map((r) => (r.changes ? total(r.changes, false) : 0)));
  // Annual closes stay on show in years, or whole filings, without components.
  const empty = high === low;
  if (empty && (years.length < 2 || years.every((year) => amount(year, "F2H02") == null))) return null;
  const HEIGHT = empty ? 0 : 230;
  const y = (n: number) => (empty ? 0 : ((high - n) / (high - low)) * HEIGHT);
  const show = (n: number) => signed(n, unit === "share" ? percent : compact);
  return (
    <>
      {!empty && <ul className="fin-key" role="list">
        {MOVEMENTS.map((m, i) => (
          <li key={m.code}>
            <i className={"fin-move fin-move--" + i} aria-hidden="true" />{" "}
            {m.label}
          </li>
        ))}
        <li>
          <i className="fin-diamond" aria-hidden="true" />{" "}
          Net change
        </li>
      </ul>}
      {years.length > 4 && (
        <p className="fin-cue" aria-hidden="true">
          ← Scroll for {years[0].fy}–{years[years.length - 1].fy} →
        </p>
      )}
      <div ref={scroller} className="fin-years" role="group" aria-label="Endowment changes by fiscal year">
        {rows.map(({ year, moved, changes }) => {
          let up = 0;
          let down = 0;
          const net = changes && changes.reduce((s, n) => s + n, 0);
          const close = amount(year, "F2H02");
          const text = changes && net != null
            ? `Net change ${show(net)}. ${MOVEMENTS.map((m, i) => `${m.label} ${show(changes[i])}`).join(". ")}.`
            : "Changes unavailable.";
          const apart = seam(finance, year);
          return (
            <button
              key={year.fy}
              type="button"
              aria-pressed={year === selected}
              data-apart={apart ? "" : undefined}
              aria-label={`Fiscal ${year.fy}, ${name} endowment. ${text}${close == null ? "" : ` Closed at ${spokenDollars(close)}.`}${apart ? ` ${apart.text}` : ""}`}
              onClick={() => choose(year.fy)}
            >
              <b>{net != null ? show(net) : moved || close == null ? "Unavailable" : "Close only"}</b>
              <span className="fin-stack" style={{ height: HEIGHT }}>
                <i className="fin-stack__zero" style={{ top: y(0) }} />
                {changes?.map((n, i) => {
                  const from = n > 0 ? up : down;
                  if (n > 0) up += n;
                  else down += n;
                  return (
                    <i
                      key={MOVEMENTS[i].code}
                      className={"fin-move fin-move--" + i}
                      style={{ top: y(Math.max(from, from + n)), height: Math.abs(y(from) - y(from + n)) }}
                    />
                  );
                })}
                {net != null && <i className="fin-diamond" style={{ top: y(net) }} />}
              </span>
              <strong>{year.fy}</strong>
              <small>{close == null ? "No close" : `Closed at ${compact(close)}`}</small>
              {apart && <small>{apart.mark}</small>}
            </button>
          );
        })}
      </div>
    </>
  );
}

function endowmentStory(name: string, year: Year, moved: Movement) {
  const [, returns, paid, other] = moved.changes;
  const largest = Math.max(...moved.changes.map(Math.abs));
  const earned =
    returns < 0
      ? `Endowment investments lost ${words(-returns)} in fiscal ${year.fy}`
      : `The endowment’s investments returned ${words(returns)} in fiscal ${year.fy}`;
  const spent = paid === 0 ? "reported no distributions" : `distributed ${words(-paid)} for current use`;
  return say([
    `${earned}, and the ${noun(name)} ${spent}.`,
    other !== 0 &&
      `Other changes ${other > 0 ? "added" : "took away"} ${words(Math.abs(other))}${
        Math.abs(other) === largest ? ", the largest movement of the year" : ""
      }. That line is what remains after gifts, returns and distributions, so the filing doesn’t say what caused it.`,
    year.ratios.distribution.value != null &&
      paid < 0 &&
      `Distributions equaled ${percent(year.ratios.distribution.value)} of the opening value. The filing doesn’t tell us how much the board normally plans to spend.`,
  ]);
}

function Endowment({
  finance,
  year,
  choose,
}: {
  finance: Finance;
  year: Year;
  choose: (fy: number) => void;
}) {
  const [unit, setUnit] = useState<Unit>("dollars");
  const { name, years } = finance;
  const close = amount(year, "F2H02");
  const netAssets = year.position ? amount(year, "F2A06") : null;
  const moved = movement(year);
  const { investmentReturn, distribution } = year.ratios;
  const gap = openingGap(finance, year);
  const transition = finance.series.endowment.find((t) => t.to === year.fy);
  const whole = amount(year, "F2D10");
  return (
    <div className="fin-exhibit" id="finances-endowment">
      <div className="fin-bar">
        <h2>What changed the endowment?</h2>
        <Toggle label="Endowment chart units" options={UNITS} value={unit} onChange={setUnit} />
      </div>
      <p className="fin-lede">
        {say([
          close == null
            ? `A closing endowment for fiscal ${year.fy} isn’t available.`
            : `${name}’s endowment ended fiscal ${year.fy} at ${spokenDollars(close)}.`,
          close != null && netAssets != null && close > netAssets &&
            "The endowment is larger than the school’s net assets. These measure different things. Net assets subtract liabilities from all assets. The endowment figure measures the value of the fund.",
          !gap && transition?.reason && transition.reason.replace(/\.?$/, "."),
          gap &&
            (gap.gap === 0
              ? close != null &&
                `It ended fiscal ${year.fy - 1} at ${spokenDollars(gap.close)}. These dollars aren’t adjusted for inflation.`
              : `Its opening balance was ${words(Math.abs(gap.gap))} ${gap.gap < 0 ? "below" : "above"} the previous year’s closing balance. We don’t know why, so we’ve left out the growth comparison.`),
        ])}
      </p>
      <div className="fin-plate">
        <EndowmentBars finance={finance} selected={year} unit={unit} choose={choose} />
        <h3>Fiscal {year.fy}, step by step</h3>
        {moved ? (
          <>
            <p>{endowmentStory(name, year, moved)}</p>
            <Steps
              opening={["F2H01", moved.opening]}
              closing={["F2H02", moved.closing]}
              steps={MOVEMENTS.map((m, i) => ({ ...m, value: moved.changes[i] }))}
            />
          </>
        ) : (
          <Held>{(year.reasons.endowment ?? "This filing doesn’t have every line needed to explain the change").replace(/\.?$/, ".")}</Held>
        )}
        <dl className="fin-ratios">
          {(
            [
              ["Investment return estimate", investmentReturn, "F2H03B ÷ F2H01, without adjusting for when money moved"],
              ["Reported distribution / opening endowment", distribution, "−F2H03C ÷ F2H01, which can include one-time uses"],
            ] as const
          ).map(([label, ratio, note]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{ratio.value == null ? "Unavailable" : percent(ratio.value)}</dd>
              <dd>{ratio.value == null ? ratio.reason : note}</dd>
            </div>
          ))}
        </dl>
        <Source year={year} />
      </div>
      <p className="al-note">
        {say([
          moved &&
            whole != null &&
            `The endowment’s investment return of ${spokenDollars(moved.changes[1])} is a separate measure from the ${spokenDollars(whole)} for the whole ${noun(name)} in the revenue diagram.`,
          years.some((y) => seam(finance, y)) &&
            "A dashed line marks a missing year or an opening balance that doesn’t follow from the last close.",
          "Choosing a year here changes the whole page.",
        ])}
      </p>
      <details>
        <summary>See exact endowment figures</summary>
        <Table
          caption={`${name} endowment, year ended ${month(year.end)}`}
          rows={[
            ...filedRows(year, /^F2H/),
            ...(gap
              ? ([
                  [`Closing balance reported for fiscal ${year.fy - 1}`, "F2H02", "Previous filing", exact(gap.close)],
                  ["Opening balance minus previous close", "Calculated", gap.gap ? "Break" : "Continuous", exact(gap.gap)],
                ] as EvidenceRow[])
              : []),
          ]}
        />
      </details>
    </div>
  );
}

const hasEndowment = (year: Year) =>
  year.endowment || Object.keys(year.items).some((code) => code.startsWith("F2H") && amount(year, code) != null);

export function FinanceChapter({ finance }: { finance: Finance }) {
  const { name, unitid } = finance;
  const years = inOrder(finance);
  const [fy, choose] = useState(openingYear(years)?.fy);
  const [view, setView] = useState<View>("included");
  const [group, setGroup] = useState<PeerGroup>("byBand");
  const year = years.find((y) => y.fy === fy) ?? years.at(-1);
  if (!year) return null;

  const { source } = year;
  const mode = year[view];
  const close = amount(year, "F2H02");
  // Totals and the close stand on their own, whichever exhibits are withheld.
  const endowed = years.some(hasEndowment);
  const figures: [string, number | null, string][] = [
    ["Revenue including investment returns", amount(year, "F2D16"), "#finances-flow"],
    ["Total expenses", amount(year, "F2E131"), "#finances-flow"],
  ];
  if (endowed) figures.push(["Endowment at year-end", close, "#finances-endowment"]);

  function save() {
    const url = URL.createObjectURL(
      new Blob([CSV_BOM + financeCsv({ ...finance, years }, year!, view, group)], { type: "text/csv;charset=utf-8" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `quadfile-finances-${unitid}-fy${year!.fy}-${view}${year!.peers ? `-${group === "byBand" ? "similar" : "all"}-peers` : ""}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }

  return (
    <section className="al-chapter fin" id="finances" aria-label={`${name} finances`}>
      <div className="fin-bar">
        <div>
          <div className="al-cap">
            Full filing · Fiscal {year.fy}{provisional(year) && " (provisional)"} · {year.end ? `Year ended ${month(year.end)}` : "Period unverified"}
          </div>
          <p>
            {name} reported these figures to the U.S. Department of Education through IPEDS, separately from its Common
            Data Set.
          </p>
        </div>
        {years.length > 1 && (
          <div className="fin-toggle" role="group" aria-label={`Fiscal year for ${name} finances`}>
            {years.map((y) => {
              const total = amount(y, "F2D16");
              const drawn = y.included != null && balanced(y.included);
              return (
                <button
                  key={y.fy}
                  type="button"
                  aria-pressed={y === year}
                  aria-label={`Fiscal ${y.fy}, ${name} total revenue ${total == null ? "unavailable" : spokenDollars(total)}${drawn ? "" : ", no diagram"}`}
                  onClick={() => choose(y.fy)}
                >
                  {y.fy}
                  {!drawn && <small>No diagram</small>}
                </button>
              );
            })}
          </div>
        )}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true"><p>
        {mode && balanced(mode)
          ? `Showing fiscal ${year.fy}, ${VIEWS[view].toLowerCase()}. Revenue ${spokenDollars(mode.revenue)}, expenses ${spokenDollars(mode.expenses)}.`
          : `Showing fiscal ${year.fy}. Revenue diagram unavailable.`}
        {endowed && year.peers && ` Peer group: ${PEER_GROUPS[group].toLowerCase()}.`}
      </p></div>
      <div className="fin-figures">
        {figures.map(([label, value, href]) => (
          <a href={href} key={label}>
            <span>{label}</span>
            <strong>{value == null ? "Unavailable" : compact(value)}</strong>
            <small>IPEDS · Year ended {month(year.end)} ↓</small>
          </a>
        ))}
      </div>

      <Flows name={name} year={year} view={view} setView={setView} />
      <Position name={name} year={year} />
      {endowed && <Endowment finance={{ ...finance, years }} year={year} choose={choose} />}
      {endowed && years.some((y) => y.peers) && (
        <PeerComparison finance={{ ...finance, years }} year={year} choose={choose} group={group} setGroup={setGroup} />
      )}
      {endowed && <PurchasingPower finance={{ ...finance, years }} year={year} />}

      <div className="fin-exhibit fin-evidence">
        <button type="button" className="cd-btn cd-btn--ghost" onClick={save}>
          Download fiscal {year.fy} figures (CSV)
        </button>
        <details>
          <summary>Sources and methods for fiscal {year.fy}</summary>
          <dl>
            <dt>Release</dt>
            <dd>
              {source.status}
              {source.statusNote && `. ${source.statusNote}`}
            </dd>
            <dt>File</dt>
            <dd>
              <a href={source.url} target="_blank" rel="noopener">
                {source.file} (ZIP, opens in a new tab)
              </a>
              , member {source.member}, record {source.record}
            </dd>
            <dt>Definitions</dt>
            <dd>
              <a href={source.dictionary} target="_blank" rel="noopener">
                IPEDS data dictionary (ZIP, opens in a new tab)
              </a>
            </dd>
            {[source.flags, source.directory].map(
              (part) =>
                part?.dictionary && (
                  <dd key={part.file}>
                    <a href={part.dictionary} target="_blank" rel="noopener">
                      {part.file.replace(/\.zip$/i, "")} dictionary (ZIP, opens in a new tab)
                    </a>
                  </dd>
                ),
            )}
            <dt>School</dt>
            <dd>
              UNITID {unitid}, period {month(year.begin)} to {month(year.end)}
            </dd>
            <dt>Reporting scope</dt>
            <dd>
              {year.reporter.status} · FORM_F {year.reporter.FORM_F}, PRCH_F {year.reporter.PRCH_F},
              {" "}IDX_F {year.reporter.IDX_F}, PCF_F {year.reporter.PCF_F} ·{" "}
              <a href={source.flags.url} target="_blank" rel="noopener">
                {source.flags.file} (ZIP, opens in a new tab)
              </a>
              , member {source.flags.member}, record {source.flags.record}
            </dd>
            {source.directory && (
              <>
                <dt>Institutional directory</dt>
                <dd>
                  <a href={source.directory.url} target="_blank" rel="noopener">
                    {source.directory.file} (ZIP, opens in a new tab)
                  </a>
                  , member {source.directory.member}, record {source.directory.record}
                </dd>
              </>
            )}
            <dt>ZIP SHA-256</dt>
            <dd>
              <code>{source.sha256}</code>
            </dd>
          </dl>
          <p>
            Categories group the lines named beside them. Totals use unrounded dollars. The CSV covers the{" "}
            {year.peers ? "year, investment setting and peer group" : "year and investment setting"} you’ve chosen and
            cites the previous filing when we compare endowment balances.
          </p>
        </details>
      </div>
    </section>
  );
}
