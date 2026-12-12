"use client";

import { useId, useState, useSyncExternalStore } from "react";
import type { AcMarker, AcModel } from "@/lib/admissions-change";
import type { LineStyle } from "@/lib/trend-charts";

// Admissions over time: the percentage-change chart and, beside it (below it
// on phones), the actual-counts ledger for one year. The server renders both
// in full for the latest year, so a page with no JavaScript still shows every
// line, end label and the latest counts. Once hydrated, hovering a year column
// previews that year in the ledger; clicking a column or choosing a year in
// the select keeps it there. The select is the keyboard and touch path: the
// plot has no tab stops, and the table below the card is the full record.

const noop = () => () => {};
const colLeft = (x: number, width: number) => `${Number((x - width / 2).toFixed(4))}%`;

const LINE_CLASS: Record<LineStyle, string> = {
  ink: "rt-line rt-line--ink",
  accent: "rt-line rt-line--accent rt-line--dashed",
  dashed: "rt-line ac-line--enrolled",
};

const SWATCH: Record<LineStyle, { stroke: string; dash?: string }> = {
  ink: { stroke: "var(--chart-ink)" },
  accent: { stroke: "var(--chart-accent)", dash: "5 4" },
  dashed: { stroke: "var(--ink-2)", dash: "2 3" },
};

/** Legend and ledger key: the line's stroke and dash with its marker shape. */
export function AcSwatch({ style, marker }: { style: LineStyle; marker: AcMarker }) {
  const { stroke, dash } = SWATCH[style];
  return (
    <svg className="rt-swatch" width="30" height="12" viewBox="0 0 30 12" aria-hidden="true" focusable="false">
      <line x1="1" x2="29" y1="6" y2="6" stroke={stroke} strokeWidth="2" strokeDasharray={dash} />
      {marker === "circle" ? (
        <circle cx="15" cy="6" r="4" fill={stroke} stroke="var(--paper)" strokeWidth="1.5" />
      ) : marker === "diamond" ? (
        <path d="M15 1 L20 6 L15 11 L10 6 Z" fill="var(--paper)" stroke={stroke} strokeWidth="2" strokeLinejoin="miter" />
      ) : (
        <rect x="11" y="2" width="8" height="8" fill="var(--paper)" stroke={stroke} strokeWidth="1.8" />
      )}
    </svg>
  );
}

function markerClass(marker: AcMarker, tight: boolean, active: boolean): string {
  const cls = ["rt-mark"];
  if (marker === "circle") cls.push("rt-mark--circle", "rt-mark--ink");
  else if (marker === "diamond") cls.push("rt-mark--diamond", "rt-mark--accent");
  else cls.push("ac-mark--square");
  if (tight) cls.push("rt-mark--tight");
  if (active) cls.push("is-active");
  return cls.join(" ");
}

/** Squares under diamonds under circles, so all three shapes show where the lines meet. */
const DRAW_ORDER: Record<AcMarker, number> = { square: 0, diamond: 1, circle: 2 };

export function AdmissionsTrendPlot({ model }: { model: AcModel }) {
  const selectId = useId();
  const headingId = useId();
  const hydrated = useSyncExternalStore(noop, () => true, () => false);
  const [hover, setHover] = useState<number | null>(null);
  const [selected, setSelected] = useState<number>(model.defaultSlot);
  const [chosen, setChosen] = useState(false);
  const [announce, setAnnounce] = useState("");
  const n = model.slots.length;
  const shownIndex = hover ?? selected;
  const shown = model.slots[shownIndex];
  const activeYear = hover != null || chosen ? shown.yearStart : null;
  const colWidth = 100 / n;
  const since = model.sharedBaseYear == null;

  const choose = (i: number) => {
    setSelected(i);
    setChosen(true);
    setAnnounce(model.slots[i].announce);
  };

  return (
    <div className="trend-admissions-grid" data-testid="trend-admissions-grid">
      <figure className="ac-chart" data-testid="trend-panel-admissions-counts">
        <div className="trend-panel__head">
          <h4 className="trend-panel__title">{model.title}</h4>
          <span className="trend-panel__source">{model.source}</span>
        </div>
        <ul className="rt-chart__legend ac-legend">
          {model.series.map((s) => (
            <li key={s.key} data-series={s.key}>
              <AcSwatch style={s.style} marker={s.marker} />
              <span>{s.name}</span>
            </li>
          ))}
        </ul>
        <div
          className={["rt-plot", "ac-plot", model.dense ? "rt-plot--dense" : "", since ? "ac-plot--since" : ""]
            .filter(Boolean)
            .join(" ")}
          role="img"
          aria-label={model.ariaLabel}
          data-testid="trend-admissions-plot"
          onMouseLeave={() => setHover(null)}
        >
          <div className="rt-plot__area">
            <svg className="rt-plot__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
              {model.ticks.map((tick) => (
                <line
                  key={tick.text}
                  x1={0}
                  x2={100}
                  y1={tick.y}
                  y2={tick.y}
                  className={tick.zero ? "ac-plot__zero" : "rt-plot__grid"}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {model.series.flatMap((s) =>
                s.paths.map((d) => (
                  <path key={`halo-${s.key}-${d}`} d={d} className="rt-line-halo" vectorEffect="non-scaling-stroke" />
                )),
              )}
              {model.series.map((s) =>
                s.paths.map((d) => (
                  <path key={`${s.key}-${d}`} d={d} data-series={s.key} className={LINE_CLASS[s.style]} vectorEffect="non-scaling-stroke" />
                )),
              )}
            </svg>
            {model.ticks.map((tick) => (
              <span key={tick.text} className={tick.zero ? "rt-ytick ac-ytick--zero" : "rt-ytick"} style={{ top: `${tick.y}%` }}>
                {tick.text}
              </span>
            ))}
            {model.callout.place !== "outside" ? (
              <span
                className={`ac-callout ac-callout--${model.callout.place}`}
                data-testid="trend-admissions-baseline"
                style={{ left: `calc(${model.callout.left}% + 6px)`, top: `${model.callout.y}%` }}
              >
                {model.callout.text}
              </span>
            ) : null}
            {activeYear != null ? <span className="rt-guide" style={{ left: `${shown.x}%` }} /> : null}
            {[...model.points]
              .sort((a, b) => DRAW_ORDER[model.series[a.series].marker] - DRAW_ORDER[model.series[b.series].marker])
              .map((p) => {
                const s = model.series[p.series];
                return (
                  <span
                    key={`${s.key}-${p.yearStart}`}
                    data-series={s.key}
                    data-year={p.yearStart}
                    className={markerClass(s.marker, p.tight, p.yearStart === activeYear)}
                    style={{ left: `${p.x}%`, top: `${p.y}%` }}
                  />
                );
              })}
            {model.endLabels.map((label) => {
              const s = model.series[label.series];
              return (
                <span
                  key={s.key}
                  data-series={s.key}
                  className={`ac-end ac-end--${s.style}`}
                  style={{ left: `calc(${label.x}% + 9px)`, top: `calc(${label.y}% + ${label.offset}px)` }}
                >
                  {label.text}
                  {label.since ? <span className="ac-end__since">{label.since}</span> : null}
                </span>
              );
            })}
            {model.slots.map((slot, i) => (
              <span
                key={`hit-${slot.yearStart}`}
                className="rt-hit"
                style={{ left: colLeft(slot.x, colWidth), width: `${Number(colWidth.toFixed(4))}%` }}
                onMouseEnter={() => setHover(i)}
                onClick={() => choose(i)}
              />
            ))}
          </div>
          <div className="rt-plot__x">
            {model.slots.map((slot) => (
              <span
                key={slot.yearStart}
                className={["rt-xtick", slot.tickThin ? "rt-xtick--thin" : "", slot.yearStart === activeYear ? "is-active" : ""]
                  .filter(Boolean)
                  .join(" ")}
                style={{ left: `${slot.x}%` }}
              >
                <span className="rt-xtick__long">{slot.yearStart}</span>
                <span className="rt-xtick__short">{`’${String(slot.yearStart % 100).padStart(2, "0")}`}</span>
              </span>
            ))}
          </div>
        </div>
        {model.callout.place === "outside" ? (
          <p className="ac-callout-outside" data-testid="trend-admissions-baseline">
            {model.callout.text}
          </p>
        ) : null}
        {model.omittedNote ? <p className="trend-panel__caption">{model.omittedNote}</p> : null}
      </figure>

      <div
        className={since ? "trend-admissions-ledger ac-ledger--since" : "trend-admissions-ledger"}
        data-testid="trend-admissions-ledger"
        role="group"
        aria-labelledby={headingId}
      >
        <p className="ac-ledger__eyebrow" id={headingId} data-testid="trend-admissions-ledger-heading">
          {shown.heading}
        </p>
        <dl className="ac-ledger__rows">
          {shown.rows.map((row) => (
            <div key={row.key} className="ac-ledger__row" data-series={row.key}>
              <dt className="ac-ledger__name">
                {row.marker ? <AcSwatch style={row.style} marker={row.marker} /> : <span className="ac-ledger__noswatch" aria-hidden="true" />}
                {row.name}
              </dt>
              <dd className={`ac-ledger__change ac-ledger__change--${row.change.kind} ac-end--${row.style}`}>
                {row.change.text}
                {row.note ? <span className="ac-ledger__note">{row.note}</span> : null}
              </dd>
              <dd className="ac-ledger__counts">{row.counts}</dd>
            </div>
          ))}
        </dl>
        <p className="ac-ledger__scale" data-testid="trend-admissions-scale">
          {shown.scale ?? " "}
        </p>
        <div className="rt-pick ac-pick">
          <label htmlFor={selectId}>Inspect year</label>
          <select id={selectId} value={selected} disabled={!hydrated} onChange={(e) => choose(Number(e.target.value))}>
            {model.slots
              .map((slot, i) => (
                <option key={slot.yearStart} value={i}>
                  {slot.option}
                </option>
              ))
              .reverse()}
          </select>
        </div>
        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
      </div>
    </div>
  );
}
