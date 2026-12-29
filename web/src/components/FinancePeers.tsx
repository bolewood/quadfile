"use client";

import {
  PEER_GROUPS,
  againstMedian,
  continuous,
  comparablePower,
  earlier,
  exact,
  month,
  openingGap,
  percent,
  quartiles,
  seam,
  spokenPercent,
  ticks,
  whose,
  words,
  type Finance,
  type Peer,
  type PeerGroup,
  type PeerPair,
  type Power,
  type Year,
} from "./finance-model";
import { Cite, Ref } from "./finance-notes";
import { Held, Toggle, say, useChosenInView } from "./finance-parts";

type Metric = keyof PeerPair;
const METRICS: { key: Metric; title: string; spoken: string }[] = [
  { key: "investmentReturn", title: "Investment return estimate", spoken: "investment return estimate" },
  { key: "distribution", title: "Reported distribution / opening endowment", spoken: "reported distribution as a share of the opening endowment" },
];
const people = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "peer" : "peers"}`;
const months = (peer: Peer) => Object.keys(peer.ends).filter((end) => peer.ends[end] > 0).sort();
const why = (peer: Peer) =>
  (peer.reason ?? `Only ${people(peer.count)} qualified, and we need at least 20.`).replace(/\.?$/, ".");

const HEIGHT = 190;

// Each year's peers stand alone as a column, since membership can change. Only
// the school's own points are joined, and only across matching balances.
function PeerChart({
  finance,
  selected,
  metric,
  group,
  choose,
}: {
  finance: Finance;
  selected: Year;
  metric: (typeof METRICS)[number];
  group: PeerGroup;
  choose: (fy: number) => void;
}) {
  const scroller = useChosenInView(selected.fy);
  const points = finance.years.map((year) => {
    const peer = year.peers?.[group][metric.key];
    return { year, peer, value: year.ratios[metric.key].value, spread: quartiles(peer) };
  });
  const drawn = points.flatMap((p) => [p.value, p.spread?.q1, p.spread?.q3]).filter((n) => n != null);
  if (!drawn.length) return null;
  const axis = ticks(drawn);
  const [low, high] = [axis.at[0], axis.at.at(-1)!];
  const y = (n: number) => ((high - n) / (high - low)) * HEIGHT;
  return (
    <div className="fin-peer">
      <div className="fin-peer__axis" aria-hidden="true">
        {axis.at.map((n) => (
          <span key={n} style={{ top: y(n) }}>
            {percent(n, axis.digits)}
          </span>
        ))}
      </div>
      <div ref={scroller} className="fin-peer__scroll">
        <div className="fin-peer__years" role="group" aria-label={`${metric.title} by fiscal year`}>
          <div className="fin-peer__lines" style={{ height: HEIGHT }} aria-hidden="true">
            {axis.at.map((n) => (
              <i key={n} className={Math.abs(n) < 1e-12 ? "fin-peer__zero" : undefined} style={{ top: y(n) }} />
            ))}
            <svg viewBox={`0 0 ${points.length} ${HEIGHT}`} preserveAspectRatio="none">
              {points.map((p, i) => {
                const before = points[i - 1];
                if (before?.value == null || p.value == null || !continuous(finance, p.year)) return null;
                return <line key={p.year.fy} x1={i - 0.5} x2={i + 0.5} y1={y(before.value)} y2={y(p.value)} />;
              })}
            </svg>
          </div>
          {points.map(({ year, peer, value, spread }) => {
            const before = earlier(finance, year);
            const moved = group === "byBand" && year.peers?.bandChanged && before;
            const apart = seam(finance, year);
            return (
              <button
                key={year.fy}
                type="button"
                aria-pressed={year === selected}
                data-apart={apart ? "" : undefined}
                aria-label={say([
                  `Fiscal ${year.fy}, ${finance.name} ${metric.spoken} ${value == null ? "unavailable" : spokenPercent(value)}.`,
                  spread && peer
                    ? `Peer median ${spokenPercent(spread.median)}, middle 50% from ${spokenPercent(spread.q1)} to ${spokenPercent(spread.q3)}, ${people(peer.count)}.`
                    : "Peer comparison unavailable.",
                  moved && `Endowment size band changed from fiscal ${moved.fy}.`,
                  apart?.text,
                ])}
                onClick={() => choose(year.fy)}
              >
                <span aria-hidden="true" className="fin-peer__plot" style={{ height: HEIGHT }}>
                  {spread && (
                    <>
                      <i className="fin-peer__middle" style={{ top: y(spread.q3), height: Math.max(2, y(spread.q1) - y(spread.q3)) }} />
                      <i className="fin-peer__median" style={{ top: y(spread.median) }} />
                    </>
                  )}
                  {value != null && <i className="fin-peer__school" style={{ top: y(value) }} />}
                </span>
                <strong aria-hidden="true">{year.fy}</strong>
                {!spread && <small aria-hidden="true">No peers shown</small>}
                {spread && moved && <small aria-hidden="true">New band</small>}
                {apart && <small aria-hidden="true">{apart.mark}</small>}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function reading(name: string, year: Year, metric: Metric, peer: Peer) {
  const { value, reason } = year.ratios[metric];
  const spread = quartiles(peer);
  if (!spread) return null;
  return say([
    value == null
      ? `${whose(name)} figure is unavailable. ${reason ? reason.replace(/\.?$/, ".") : ""} The peer median was ${spokenPercent(spread.median)}.`
      : `${whose(name)} ${spokenPercent(value)} was ${againstMedian(value, spread.median)} of ${spokenPercent(spread.median)}.`,
    `The middle 50% of ${people(peer.count)} ran from ${spokenPercent(spread.q1)} to ${spokenPercent(spread.q3)}.`,
    metric === "distribution" && months(peer).length > 1 && `Fiscal years ended in ${months(peer).length} different months.`,
    metric === "distribution" && peer.zeros > 0 && `${peer.zeros} reported no distribution and still ${peer.zeros === 1 ? "counts" : "count"}.`,
  ]);
}

const points = (gap: number) => {
  const text = Math.abs(gap * 100).toFixed(2);
  if (gap === 0) return "0.00 points";
  return text === "0.00" ? "Under 0.01 points" : `${gap > 0 ? "+" : "−"}${text} points`;
};

type Cells = [label: string, investmentReturn: string, distribution: string];
function PairTable({ caption, first, rows }: { caption: string; first: string; rows: Cells[] }) {
  return (
    <div className="al-scroll fin-table fin-table--pair">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{first}</th>
            <th scope="col">Investment return</th>
            <th scope="col">Distribution</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, ...cells]) => (
            <tr key={label}>
              <th scope="row">{label}</th>
              {cells.map((cell, i) => (
                <td key={i}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PeerEvidence({ name, year, pair, group }: { name: string; year: Year; pair: PeerPair; group: PeerGroup }) {
  const both = (label: string, cell: (peer: Peer, value: number | null) => string): Cells => [
    label,
    ...(METRICS.map(({ key }) => cell(pair[key], year.ratios[key].value)) as [string, string]),
  ];
  const ratio = (n: number | null | undefined) => (n == null ? "Unavailable" : percent(n, 2));
  const count = (n: number | undefined) => (n ?? 0).toLocaleString("en-US");
  const union = (pick: (peer: Peer) => string[]) => [...new Set(METRICS.flatMap(({ key }) => pick(pair[key])))];
  const excluded = union((peer) => Object.keys(peer.excluded).filter((reason) => peer.excluded[reason] > 0)).sort();
  const period = `year ended ${month(year.end)}`;
  return (
    <details>
      <summary>See exact peer figures and who was left out</summary>
      <PairTable
        caption={`${name} and its peers (${PEER_GROUPS[group].toLowerCase()}), ${period}`}
        first="Measure"
        rows={[
          both(name, (_, value) => ratio(value)),
          both("Peer median", (peer) => ratio(quartiles(peer)?.median)),
          both("School minus peer median", (peer, value) => {
            const spread = quartiles(peer);
            return value == null || !spread ? "Unavailable" : points(value - spread.median);
          }),
          both("Peer 25th percentile", (peer) => ratio(quartiles(peer)?.q1)),
          both("Peer 75th percentile", (peer) => ratio(quartiles(peer)?.q3)),
          both("Eligible peers", (peer) => count(peer.count)),
          both("Peers reporting zero", (peer) => count(peer.zeros)),
          ...union(months).sort().map((end) => both(`Peers with years ending ${month(end)}`, (peer) => count(peer.ends[end]))),
        ]}
      />
      {excluded.length > 0 && (
        <PairTable
          caption={`Institutions left out of the ${name} comparison, ${period}`}
          first="Reason"
          rows={excluded.map((reason) => both(reason, (peer) => count(peer.excluded[reason])))}
        />
      )}
      <p className="al-note">
        Peers are four-year, degree-granting private nonprofits with undergraduate programs in the 50 states and DC. They
        file the same federal finance form, and each reporting institution counts once. {name} isn’t its own peer. We need
        at least 20 peers for each measure, weight them equally and compare unrounded ratios.
        Return estimates cover the same twelve months. Distributions can span different closing months in the same filing year.
        The opening balance sets each year’s size group, with cutoffs at $50 million, $250 million and $1 billion.
        A balance at a cutoff enters the larger group. We omit the stock market comparison because we lack a series cleared for these dates.
      </p>
    </details>
  );
}

export function PeerComparison({
  finance,
  year,
  choose,
  group,
  setGroup,
}: {
  finance: Finance;
  year: Year;
  choose: (fy: number) => void;
  group: PeerGroup;
  setGroup: (group: PeerGroup) => void;
}) {
  const { name, years } = finance;
  const { peers } = year;
  const pair = peers?.[group];
  const before = earlier(finance, year);
  const skipped = years.some((y, i) => i > 0 && years[i - 1].fy < y.fy - 1);
  // Explain every marked year, and any gap where two points could have met.
  const broken = years.some(
    (y, i) =>
      seam(finance, y) ||
      (i > 0 && !continuous(finance, y) && METRICS.some(({ key }) => y.ratios[key].value != null && years[i - 1].ratios[key].value != null)),
  );
  return (
    <div className="fin-exhibit" id="finances-peers">
      <div className="fin-bar">
        <h2>How does {name} compare with its peers?</h2>
        <Toggle label="Peer group" options={PEER_GROUPS} value={group} onChange={setGroup} />
      </div>
      <p className="fin-lede">
        {!peers
          ? `We can’t establish a peer comparison for ${name} in fiscal ${year.fy}.`
          : group === "byBand"
          ? say([
              `Peers are private nonprofit colleges that opened fiscal ${year.fy} in the same endowment band: ${peers.band}.`,
              peers.bandChanged && before && `${name} was in a different band in fiscal ${before.fy}, so its peer group changed.`,
            ])
          : `Peers are all eligible private nonprofit colleges in fiscal ${year.fy}, whatever the size of their endowment.`}
        <Ref note="peers" at="peers" />
      </p>
      <div className="fin-plate">
        <ul className="fin-key" role="list">
          <li>
            <i className="fin-peer__school" aria-hidden="true" /> {name}
          </li>
          <li>
            <i className="fin-peer__median" aria-hidden="true" /> Peer median
          </li>
          <li>
            <i className="fin-peer__middle" aria-hidden="true" /> Middle 50% of peers
          </li>
        </ul>
        <div className="fin-pair">
          {METRICS.map((metric) => {
            const text = pair && reading(name, year, metric.key, pair[metric.key]);
            const { value } = year.ratios[metric.key];
            return (
              <div key={metric.key} className="fin-peer-panel">
                <h3>{metric.title}</h3>
                {text ? (
                  <p>{text}</p>
                ) : (
                  <Held>
                    {say([
                      value != null && `${name}’s figure for fiscal ${year.fy} was ${spokenPercent(value)}.`,
                      "We’ve left out the peer comparison.",
                      pair ? why(pair[metric.key]) : "No peer figures are available for this year.",
                    ])}
                  </Held>
                )}
                <PeerChart finance={finance} selected={year} metric={metric} group={group} choose={choose} />
              </div>
            );
          })}
        </div>
        <Cite year={year} at="peers" />
      </div>
      {broken && (
        <p className="al-note">
          The school’s line breaks where {skipped && "a year is missing or "}one year’s opening balance doesn’t follow from the
          last closing balance.
        </p>
      )}
      {pair && <PeerEvidence name={name} year={year} pair={pair} group={group} />}
    </div>
  );
}

const CPI = "https://fred.stlouisfed.org/series/CPIAUCNS";

function grew(change: number) {
  if (change === 0) return "didn’t change";
  if (Math.abs(change) < 0.0005) return "changed by less than 0.1%";
  return `${change > 0 ? "grew" : "fell"} ${percent(Math.abs(change))}`;
}

/** "and 7.1%" when both moved the same way, "but fell 0.8%" when they didn't. */
function afterInflation({ nominal, real }: Power) {
  const same = nominal * real > 0 && Math.min(Math.abs(nominal), Math.abs(real)) >= 0.0005;
  return same ? `and ${percent(Math.abs(real))}` : `${nominal * real < 0 ? "but" : "and"} ${grew(real)}`;
}

function GrowthBars({ power }: { power: Power }) {
  const rows: [string, string, number, string][] = [
    ["Endowment", "reported dollars", power.nominal, power.nominal < 0 ? "down" : "up"],
    ["Consumer prices", "CPI-U", power.cpiEnd / power.cpiStart - 1, "net"],
    ["Endowment", "after inflation", power.real, power.real < 0 ? "down" : "up"],
  ];
  const values = rows.map((row) => row[2]);
  const low = Math.min(0, ...values);
  const span = Math.max(0, ...values) - low || 1;
  const at = (n: number) => ((n - low) / span) * 100;
  return (
    <ul className="fin-steps" role="list">
      {rows.map(([label, detail, value, kind]) => (
        <li className="fin-step" key={detail}>
          <span>
            {label} <small>{detail}</small>
          </span>{" "}
          <span className="fin-step__track" aria-hidden="true">
            <i className="fin-step__zero" style={{ left: `${at(0)}%` }} />
            <i
              className={"fin-step__bar fin-step__bar--" + kind}
              style={{ left: `${at(Math.min(0, value))}%`, width: `${Math.abs(at(value) - at(0))}%` }}
            />
          </span>{" "}
          <b>{value !== 0 && Math.abs(value) < 0.0005 ? "Under 0.1%" : (value > 0 ? "+" : "") + percent(value)}</b>
        </li>
      ))}
    </ul>
  );
}

/** Why a year has no comparison, or null when the filing never offered one. */
function powerHeld(finance: Finance, year: Year) {
  const transition = finance.series.endowment.find((t) => t.to === year.fy);
  if (transition?.reason) return transition.reason.replace(/\.?$/, ".");
  const gap = openingGap(finance, year)?.gap;
  if (gap)
    return `The opening balance was ${words(Math.abs(gap))} ${
      gap < 0 ? "below" : "above"
    } the previous year’s closing balance, and we don’t know why.`;
  if (!finance.years.some((y) => y.power || y.peers)) return null;
  if (year === finance.years[0]) return `Fiscal ${year.fy} is the first year here, so there’s no earlier closing balance to compare.`;
  return "We need an unbroken run of closing balances and matching price data.";
}

export function PurchasingPower({ finance, year }: { finance: Finance; year: Year }) {
  const { name } = finance;
  const power = comparablePower(finance, year);
  const held = power ? null : powerHeld(finance, year);
  if (!power && !held) return null;
  const interval = power && `${month(power.from)} to ${month(power.to)}`;
  const estimate = year.ratios.investmentReturn.value;
  return (
    <div className="fin-exhibit" id="finances-power">
      <h2>Did the endowment keep up with inflation?</h2>
      {power ? (
        <>
          <p className="fin-lede">
            From {interval}, {whose(name)} endowment {grew(power.nominal)} in reported dollars<Ref note="previous" at="power" />{" "}
            {afterInflation(power)} after inflation.<Ref note="prices" at="power" />{" "}
            {estimate == null
              ? "Gifts, distributions and other changes move the fund too, so this isn’t an investment return."
              : `The fund’s estimated investment return was ${spokenPercent(estimate)}. Gifts, distributions and other changes also affect growth.`}
          </p>
          <figure className="fin-plate" aria-label={`${name} endowment and consumer prices, change from ${interval}`}>
            <GrowthBars power={power} />
            <figcaption>
              <a className="fin-source" href={CPI} target="_blank" rel="noopener">
                Consumer Price Index (CPI-U), via FRED (opens in a new tab) ↗
              </a>
            </figcaption>
          </figure>
          <details>
            <summary>See the inflation calculation</summary>
            <div className="al-scroll fin-table">
              <table>
                <caption>
                  {name} endowment adjusted for inflation, {interval}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Item and source</th>
                    <th scope="col">Value</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      [`Endowment, ${month(power.from)}`, "IPEDS, reported dollars", exact(power.start)],
                      [`Endowment, ${month(power.to)}`, "IPEDS, reported dollars", exact(power.end)],
                      [`CPI-U, ${month(power.from)}`, "US city average, all items, not seasonally adjusted", String(power.cpiStart)],
                      [`CPI-U, ${month(power.to)}`, "US city average, all items, not seasonally adjusted", String(power.cpiEnd)],
                      ["Change in reported dollars", "Ending ÷ starting endowment − 1", percent(power.nominal, 2)],
                      ["Change after inflation", "(Ending ÷ starting endowment) × (starting ÷ ending CPI-U) − 1", percent(power.real, 2)],
                    ] as const
                  ).map(([label, source, value]) => (
                    <tr key={label}>
                      <th scope="row">
                        {label} <small>{source}</small>
                      </th>
                      <td>{value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <Held>
          We’ve left out the inflation comparison for fiscal {year.fy}. {held}
        </Held>
      )}
    </div>
  );
}
