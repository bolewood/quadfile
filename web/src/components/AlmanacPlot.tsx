"use client";

import { formatPercent } from "@/lib/format";
import { useId, useState, type CSSProperties, type PointerEvent } from "react";
import { type Absence, type Point, type Metric, absences, labels, number, percent, isRate, spans } from "@/lib/almanac";

type Props = {
  points: Point[];
  keys: Metric[];
  bars?: boolean;
  mini?: boolean;
  baseline?: Point;
  selected?: number;
  onPick?: (year: number) => void;
  // Why a measure is absent for a fall. Without it every gap reads as having no reviewed figure.
  why?: (year: number, key: Metric) => Absence;
};

function Hatch({ id }: { id: string }) {
  return (
    <pattern id={id} patternUnits="userSpaceOnUse" width="7" height="7" patternTransform="rotate(45)">
      <rect width="7" height="7" />
      <line x1="0" y1="0" x2="0" y2="7" />
    </pattern>
  );
}

// Labels and marks use CSS pixels. Only the paths stretch to the plot width.
export function Plot({ points, keys, bars, mini, baseline, selected, onPick, why }: Props) {
  const [hover, setHover] = useState<number | null>(null);
  const hatch = "al-hatch-" + useId().replace(/[^a-zA-Z0-9]/g, "");
  const start = points[0].year,
    end = points[points.length - 1].year;
  const length = end - start + 1;
  const x = (year: number) => ((year - start + 0.5) * 100) / length;
  const visible = keys.filter((k) => !baseline || (baseline[k] ?? 0) > 0);
  const value = (p: Point, k: Metric) => (p[k] == null ? null : baseline ? p[k]! / baseline[k]! - 1 : p[k]);
  const values = points.flatMap((p) => visible.map((k) => value(p, k))).filter((v) => v != null);
  if (!values.length) return <p>There are no comparable counts for this measure.</p>;
  const reason = (year: number, k: Metric) => (why ? why(year, k) : "unreviewed");
  // A fall with no plotted measure is shaded. A fall missing only some measures
  // keeps its background and is listed by measure, so no present figure looks absent.
  const years = Array.from({ length }, (_, i) => start + i);
  const pointAt = (year: number) => points.find((p) => p.year === year);
  const missing = (year: number, k: Metric) => {
    const p = pointAt(year);
    return !p || value(p, k) == null;
  };
  const empty = years.filter((yr) => visible.every((k) => missing(yr, k)));
  const bands = empty.reduce<[number, number][]>((all, yr) => {
    const last = all.at(-1);
    if (last && last[1] === yr - 1) last[1] = yr;
    else all.push([yr, yr]);
    return all;
  }, []);
  // One fall can lack several measures for different reasons; name each.
  const explain = (yr: number, ks: Metric[]) => {
    const all = ks.map((k) => reason(yr, k));
    return all.every((r) => r === all[0])
      ? absences[all[0]]
      : ks.map((k, i) => labels[k] + ": " + absences[all[i]].toLowerCase()).join(", ");
  };
  const groups = (list: number[], ks: Metric[]) =>
    Object.entries(
      list.reduce<Record<string, number[]>>((all, yr) => {
        (all[explain(yr, ks)] ??= []).push(yr);
        return all;
      }, {}),
    ).map(([r, yrs]) => r + " for fall " + spans(yrs) + ".");
  const shaded = empty.length ? groups(empty, visible).join(" ") : "";
  const partial =
    visible.length > 1
      ? visible.flatMap((k) => {
          const list = years.filter((yr) => !empty.includes(yr) && missing(yr, k));
          return list.length ? [labels[k] + " · " + groups(list, [k]).join(" ")] : [];
        })
      : [];
  const fractional = !!baseline || isRate(visible[0]);
  const format = (v: number) => (baseline ? formatPercent(v, 1) : fractional ? percent(v) : number(v));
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
                {labels[k]} <b>{change == null ? "—" : (change > 0 ? "+" : "") + format(change)}</b>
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
          {bands.length > 0 && (
            <>
              <defs>
                <Hatch id={hatch} />
              </defs>
              {bands.map(([a, b]) => (
                <rect
                  key={a}
                  className="al-gap"
                  x={(x(a) - 50 / length).toFixed(3) + "%"}
                  width={((b - a + 1) * 100) / length + "%"}
                  y="0"
                  height="100%"
                  fill={`url(#${hatch})`}
                />
              ))}
            </>
          )}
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
            {current && !empty.includes(hover) ? (
              visible.map((k) => (
                <div key={k}>
                  {labels[k]}{" "}
                  {value(current, k) == null ? <i>{absences[reason(hover, k)]}</i> : format(value(current, k)!)}
                </div>
              ))
            ) : (
              <div>{explain(hover, visible)}</div>
            )}
          </div>
        )}
      </div>
      {(shaded || partial.length > 0) && (
        <div className={mini ? "sr-only" : "al-absent"}>
          {shaded && (
            <p>
              <svg width="18" height="12" aria-hidden="true">
                <defs>
                  <Hatch id={hatch + "-key"} />
                </defs>
                <rect width="18" height="12" fill={`url(#${hatch}-key)`} />
              </svg>
              <span className="sr-only">Shaded:</span> {shaded}
            </p>
          )}
          {partial.map((text) => (
            <p key={text}>{text}</p>
          ))}
        </div>
      )}
    </div>
  );
}
