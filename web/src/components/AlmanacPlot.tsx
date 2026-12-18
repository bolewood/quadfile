"use client";

import { useState, type CSSProperties, type PointerEvent } from "react";
import { type Point, type Metric, labels, number, percent, isRate } from "@/lib/almanac";

type Props = {
  points: Point[];
  keys: Metric[];
  bars?: boolean;
  mini?: boolean;
  baseline?: Point;
  selected?: number;
  onPick?: (year: number) => void;
};

// Labels and marks use CSS pixels. Only the paths stretch to the plot width.
export function Plot({ points, keys, bars, mini, baseline, selected, onPick }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const start = points[0].year,
    end = points[points.length - 1].year;
  const length = end - start + 1;
  const x = (year: number) => ((year - start + 0.5) * 100) / length;
  const visible = keys.filter((k) => !baseline || (baseline[k] ?? 0) > 0);
  const value = (p: Point, k: Metric) => (p[k] == null ? null : baseline ? p[k]! / baseline[k]! - 1 : p[k]);
  const values = points.flatMap((p) => visible.map((k) => value(p, k))).filter((v) => v != null);
  if (!values.length) return <p>There are no comparable counts for this measure.</p>;
  const fractional = !!baseline || isRate(visible[0]);
  const format = (v: number) => (fractional ? percent(v) : number(v));
  const low = Math.min(0, ...values),
    high = Math.max(fractional ? 0.01 : 1, ...values);
  const raw = (high - low) / 4,
    unit = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = Math.max(fractional ? 0.001 : 1, Math.ceil(raw / unit) * unit);
  const min = Math.floor(low / step) * step,
    max = Math.ceil(high / step) * step;
  const y = (v: number) => (100 * (max - v)) / (max - min);
  const ticks = Array.from({ length: Math.round((max - min) / step) + 1 }, (_, i) => max - step * i);
  const yearAt = (e: PointerEvent<HTMLDivElement> | React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.max(start, Math.min(end, start + Math.floor(((e.clientX - box.left) / box.width) * length)));
  };
  const current = points.find((p) => p.year === hover);
  const yearLabels = Array.from({ length }, (_, i) => start + i).filter(
    (n) => n === start || n === end || (!mini && n % 5 === 0 && n - start >= 3 && end - n >= 3),
  );
  return (
    <div className={mini ? "al-mini" : "al-figure"}>
      {baseline && (
        <div className="al-legend">
          {visible.map((k, i) => {
            const p = points.find((p) => p.year === selected);
            const change = p && value(p, k);
            return (
              <span key={k} className={"al-line-" + i}>
                {labels[k]} <b>{change == null ? "—" : (change > 0 ? "+" : "") + percent(change)}</b>
              </span>
            );
          })}
        </div>
      )}
      <div
        aria-hidden="true"
        className="al-plot"
        data-pick={!!onPick}
        onPointerMove={
          onPick
            ? (e) => {
                if (e.pointerType === "mouse") setHover(yearAt(e));
              }
            : undefined
        }
        onPointerLeave={() => setHover(null)}
        onClick={
          onPick
            ? (e) => {
                setHover(null);
                onPick(yearAt(e));
              }
            : undefined
        }
      >
        {(mini ? [min, max] : ticks).map((v) => (
          <div key={v} className="al-grid" style={{ top: y(v) + "%" }}>
            {!mini && <span>{format(Math.abs(v) < 0.00001 ? 0 : v)}</span>}
          </div>
        ))}
        <svg width="100%" height="100%">
          {visible.map((k, i) => {
            let prev: number | undefined;
            let path = "";
            const dots = points.map((p) => {
              const v = value(p, k);
              if (v == null) return null;
              const xx = x(p.year),
                yy = y(v);
              path += (prev === p.year - 1 ? "L" : "M") + xx + "," + yy;
              prev = p.year;
              const wide = 70 / Math.max(length, 5);
              return bars && v !== 0 ? (
                <rect
                  key={p.year}
                  x={xx - wide / 2 + "%"}
                  y={yy + "%"}
                  width={wide + "%"}
                  height={100 - yy + "%"}
                  fill={i ? "currentColor" : "var(--al-bar)"}
                  stroke="currentColor"
                  strokeWidth={1.6}
                />
              ) : (
                <circle
                  key={p.year}
                  cx={xx + "%"}
                  cy={yy + "%"}
                  r={mini ? 2.7 : p.year === selected ? 6 : 3.7}
                  fill={i === 1 ? "var(--paper)" : "currentColor"}
                  stroke="currentColor"
                  strokeWidth="2"
                />
              );
            });
            return (
              <g key={k} className={"al-line-" + i}>
                {!bars && (
                  <svg viewBox="0 0 100 100" preserveAspectRatio="none">
                    <path
                      d={path}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={mini ? 2.8 : 3.8}
                      strokeDasharray={["none", "11 6", "3 5"][i]}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                )}
                {dots}
              </g>
            );
          })}
          {selected != null &&
            [selected, baseline?.year, hover].map((v, i) =>
              v == null ? null : (
                <line
                  key={i}
                  x1={x(v) + "%"}
                  x2={x(v) + "%"}
                  y1="0"
                  y2="100%"
                  stroke="var(--ink)"
                  strokeWidth={2}
                  strokeDasharray={i === 1 ? "6 5" : "2 3"}
                />
              ),
            )}
        </svg>
        {yearLabels.map((yr) => (
          <span
            className="al-tick"
            data-compact={yr === start || yr === end || yr === yearLabels[Math.floor(yearLabels.length / 2)]}
            key={yr}
            style={{ left: x(yr) + "%" }}
          >
            {yr}
          </span>
        ))}
        {hover != null && (
          <div
            className="al-tip"
            style={
              {
                left: x(hover) + "%",
                transform: x(hover) > 50 ? "translateX(-100%)" : "none",
              } as CSSProperties
            }
          >
            <b>Fall {hover}</b>
            {current ? (
              visible.map((k) => (
                <div key={k}>
                  {labels[k]} {current[k] == null ? "—" : format(value(current, k)!)}
                </div>
              ))
            ) : (
              <div>No comparable figure</div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
