"use client";

import { useId, useState, useSyncExternalStore } from "react";
import type { RtLabel, RtMarker, RtModel } from "@/lib/rate-trend";

// The plot and readout of RateTrendChart. The server renders it in full for
// the latest year, so a page with no JavaScript still shows every line, mark
// and the latest year's exact figures. Once hydrated, hovering or clicking a
// year column, or choosing a year in the select, moves the guide and the
// readout. The select is the keyboard and touch path: the plot itself has no
// tab stops, and the table below the chart remains the full record.

const noop = () => () => {};
/** Left edge of a year's column, rounded so the style never carries float noise like -8.9e-16%. */
const colLeft = (x: number, width: number) => `${Number((x - width / 2).toFixed(4))}%`;

function labelClass(label: RtLabel, tone: string): string {
  const cls = ["rt-val", `rt-val--p${label.priority}`, `rt-val--${label.place}`, `rt-val--${tone}`];
  if (label.thinNarrow) cls.push("rt-val--thin-narrow");
  if (label.thinDense) cls.push("rt-val--thin-dense");
  if (label.centreNarrow) cls.push("rt-val--centre-narrow");
  if (label.edge && label.place !== "side") cls.push(`rt-val--${label.edge}`);
  return cls.join(" ");
}

function markerClass(marker: RtMarker, shape: string, tone: string, active: boolean): string {
  const cls = ["rt-mark", `rt-mark--${shape}`, `rt-mark--${tone}`];
  if (marker.tight) cls.push("rt-mark--tight");
  if (active) cls.push("is-active");
  return cls.join(" ");
}

export function RateTrendPlot({ model, ariaLabel, onSource, onYear, yearLabel = "Fall entering class" }: { model: RtModel; ariaLabel: string; onSource?: (year: number) => void; onYear?: (year: number) => void; yearLabel?: string }) {
  const selectId = useId();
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

  const choose = (i: number) => {
    setSelected(i);
    setChosen(true);
    const slot = model.slots[i];
    onYear?.(slot.yearStart);
    setAnnounce(`${slot.readout.year}. ${slot.readout.parts.join(". ")}.`);
  };

  return (
    <div className="rt-chart__body">
      <div
        className={["rt-plot", model.dense ? "rt-plot--dense" : "", model.hasGap ? "rt-plot--gaps" : ""]
          .filter(Boolean)
          .join(" ")}
        role="img"
        aria-label={ariaLabel}
        onMouseLeave={() => setHover(null)}
      >
        <div className="rt-plot__area">
          {model.slots.map((slot) =>
            slot.gap ? (
              <span
                key={`gap-${slot.yearStart}`}
                className="rt-gap"
                style={{ left: colLeft(slot.x, colWidth), width: `${Number(colWidth.toFixed(4))}%` }}
              />
            ) : null,
          )}
          <svg className="rt-plot__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            {model.ticks.map((tick, i) => (
              <line
                key={tick.text}
                x1={0}
                x2={100}
                y1={tick.y}
                y2={tick.y}
                className={i === 0 ? "rt-plot__base" : "rt-plot__grid"}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {model.series.length > 1
              ? model.series.flatMap((s) =>
                  s.paths.map((d) => (
                    <path key={`halo-${s.key}-${d}`} d={d} className="rt-line-halo" vectorEffect="non-scaling-stroke" />
                  )),
                )
              : null}
            {model.series.map((s) =>
              s.paths.map((d) => (
                <path
                  key={`${s.key}-${d}`}
                  d={d}
                  data-series={s.key}
                  className={`rt-line rt-line--${s.tone}${s.marker === "diamond" && s.tone === "accent" ? " rt-line--dashed" : ""}`}
                  vectorEffect="non-scaling-stroke"
                />
              )),
            )}
          </svg>
          {model.ticks.map((tick) => (
            <span key={tick.text} className="rt-ytick" style={{ top: `${tick.y}%` }}>
              {tick.text}
            </span>
          ))}
          {activeYear != null ? <span className="rt-guide" style={{ left: `${shown.x}%` }} /> : null}
          {/* Diamonds first, so a circle at nearly the same value sits on top and both shapes show. */}
          {[...model.markers]
            .sort((a, b) => Number(model.series[b.series].marker === "diamond") - Number(model.series[a.series].marker === "diamond"))
            .map((m) => {
              const s = model.series[m.series];
              return (
                <span
                  key={`${s.key}-${m.yearStart}`}
                  data-series={s.key}
                  data-year={m.yearStart}
                  className={markerClass(m, s.marker, s.tone, m.yearStart === activeYear)}
                  style={{ left: `${m.x}%`, top: `${m.y}%` }}
                />
              );
            })}
          {model.labels.map((label) => {
            const s = model.series[label.series];
            return (
              <span
                key={`${s.key}-${label.yearStart}`}
                data-series={s.key}
                data-year={label.yearStart}
                className={labelClass(label, s.tone)}
                style={{ left: `${label.x}%`, top: `${label.y}%` }}
              >
                {label.text}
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
              className={[
                "rt-xtick",
                slot.gap ? "rt-xtick--gap" : "",
                slot.tickThin ? "rt-xtick--thin" : "",
                slot.yearStart === activeYear ? "is-active" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              style={{ left: `${slot.x}%` }}
            >
              <span className="rt-xtick__long">{slot.yearStart}</span>
              <span className="rt-xtick__short">{`’${String(slot.yearStart % 100).padStart(2, "0")}`}</span>
              {slot.gap ? (
                <span className="rt-xtick__gap">{slot.gap === "not-usable" ? "no usable" : "not reported"}</span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <div className="rt-readout-row">
        <p className="rt-readout" data-testid="rt-readout" style={{ ["--rt-lines" as string]: model.series.length + 1 }}>
          <strong className="rt-readout__year">{shown.readout.year}</strong>{" "}
          {shown.readout.parts.map((part) => (
            <span key={part} className="rt-readout__part">
              <span className="rt-readout__sep" aria-hidden="true">
                {"· "}
              </span>
              {part}{" "}
            </span>
          ))}
          {onSource && shown.gap !== "not-reported" && (
            <button type="button" onClick={() => onSource(shown.yearStart)}>See the source</button>
          )}
        </p>
        <div className="rt-pick">
          <label htmlFor={selectId}>{yearLabel}</label>
          <select
            id={selectId}
            value={selected}
            disabled={!hydrated}
            onChange={(e) => choose(Number(e.target.value))}
          >
            {model.slots.map((slot, i) => (
              <option key={slot.yearStart} value={i}>
                {slot.option}
              </option>
            )).reverse()}
          </select>
        </div>
      </div>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}
