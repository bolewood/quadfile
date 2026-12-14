"use client";

// PRD 042: where the Early Index colleges sat in 2019-20 and where they sit in
// 2025-26. x = the Early Index (ED admit rate ÷ everyone else's, log scale);
// y = early decision's share of the first-year class. Dots are 2025-26; the
// 2019-20 panel appears only as a dashed fitted line, a median and a quartile
// outline, with an arrow between the two medians.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChartHoverTooltip } from "./ChartHoverTooltip";
import { matchesQuery, useEarlyIndexLink } from "./EarlyIndexLink";
import {
  formatMultiple,
  formatShare,
  type EarlyIndexTrend,
  type TrendFit,
  type TrendSchool,
  type TrendSummary,
} from "@/lib/early-index-trend";

/** Colleges named on the chart at desktop widths; every other dot is named on hover or focus. */
export const TREND_LABELLED_SCHOOLS = [
  "northeastern",
  "dartmouth",
  "barnard",
  "tulane-university",
  "emory",
  "middlebury-college",
  "washington-university-in-st-louis",
  "carnegie-mellon",
  "uva",
  "lafayette-college",
  "rice",
] as const;

const DEFAULT_WIDTH = 760;
/** Below this width the chart drops its printed labels; hover or tap names a dot. */
const NARROW = 560;

const round2 = (v: number) => Math.round(v * 100) / 100;

type Box = { x0: number; y0: number; x1: number; y1: number };

function overlaps(a: Box, b: Box): boolean {
  return a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
}

function niceDomainY(values: number[]): [number, number] {
  const lo = Math.min(...values, 0.5);
  const hi = Math.max(...values, 0.5);
  return [Math.max(0, Math.floor((lo - 0.03) * 20) / 20), Math.min(1, Math.ceil((hi + 0.03) * 20) / 20)];
}

function shareLabel(school: TrendSchool, which: "current" | "baseline"): string {
  const share = school[which].classShare;
  return share.basis === "exact"
    ? `${formatShare(share.share)} of the class (exact in C21)`
    : `about ${formatShare(share.share)} of the class (est. at 95% yield)`;
}

export function EarlyIndexTrendChart({ trend }: { trend: EarlyIndexTrend }) {
  const link = useEarlyIndexLink();
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [activeId, setActiveId] = useState<string | null>(null);
  // A dot can receive focus between touch pointerdown and click. Only a
  // completed first tap arms the second tap, never focus or hover alone.
  const [tappedId, setTappedId] = useState<string | null>(null);
  const touchTarget = useRef<string | null>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.contentRect.width);
      if (next > 0) setWidth(next);
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  const narrow = width < NARROW;
  const W = width;
  const H = Math.round(narrow ? Math.max(300, width * 0.95) : Math.min(500, Math.max(380, width * 0.6)));
  const M = narrow ? { l: 44, r: 12, t: 16, b: 44 } : { l: 56, r: 24, t: 20, b: 48 };

  const { panel, fit, summary } = trend;

  const scales = useMemo(() => {
    const xs: number[] = [1];
    const ys: number[] = [];
    for (const s of panel) {
      xs.push(s.current.earlyIndex, s.baseline.earlyIndex);
      ys.push(s.current.classShare.share);
    }
    if (summary) {
      for (const sum of [summary.baseline, summary.current]) {
        xs.push(sum.x25, sum.x75);
        ys.push(sum.y25, sum.y75, sum.y);
      }
    }
    const x0 = Math.min(...xs) * 0.9;
    const x1 = Math.max(...xs) * 1.08;
    const [y0, y1] = niceDomainY(ys);
    const lx0 = Math.log(x0);
    const lx1 = Math.log(x1);
    return {
      x0,
      x1,
      y0,
      y1,
      // Rounded: server and browser Math.log can differ in the last digit, which would break hydration.
      x: (v: number) => round2(M.l + ((Math.log(v) - lx0) / (lx1 - lx0)) * (W - M.l - M.r)),
      y: (v: number) => round2(H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b)),
    };
  }, [panel, summary, W, H, M.l, M.r, M.t, M.b]);

  const xTicks = [1, 1.5, 2, 3, 4, 6, 8, 10].filter((t) => t >= scales.x0 && t <= scales.x1);
  const yTicks: number[] = [];
  for (let t = Math.ceil(scales.y0 * 10) / 10; t <= scales.y1 + 1e-9; t += 0.1) yTicks.push(Math.round(t * 10) / 10);

  const fitPath = (f: TrendFit, from: number, to: number) => {
    const steps = 24;
    const parts: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const xv = Math.exp(Math.log(from) + ((Math.log(to) - Math.log(from)) * i) / steps);
      const yv = f.intercept + f.slope * Math.log(xv);
      parts.push(
        `${i === 0 ? "M" : "L"}${scales.x(xv).toFixed(1)},${scales.y(Math.min(scales.y1, Math.max(scales.y0, yv))).toFixed(1)}`,
      );
    }
    return parts.join(" ");
  };
  const range = (pick: (s: TrendSchool) => number) => {
    const values = panel.map(pick);
    return [Math.min(...values), Math.max(...values)] as const;
  };

  // Printed labels for the named colleges, placed to avoid dots and each other.
  const labels = useMemo(() => {
    if (narrow) return [];
    const taken: Box[] = panel.map((s) => {
      const cx = scales.x(s.current.earlyIndex);
      const cy = scales.y(s.current.classShare.share);
      const r = s.planChanged ? 9 : 6;
      return { x0: cx - r, y0: cy - r, x1: cx + r, y1: cy + r };
    });
    // The fitted lines and the median marks are obstacles too.
    if (fit) {
      for (const [f, key] of [
        [fit.current, "current"],
        [fit.baseline, "baseline"],
      ] as const) {
        const xs = panel.map((p) => p[key].earlyIndex);
        const lo = Math.log(Math.min(...xs));
        const hi = Math.log(Math.max(...xs));
        for (let i = 0; i <= 60; i++) {
          const lx = lo + ((hi - lo) * i) / 60;
          const px = scales.x(Math.exp(lx));
          const py = scales.y(f.intercept + f.slope * lx);
          taken.push({ x0: px - 2, y0: py - 2, x1: px + 2, y1: py + 2 });
        }
      }
    }
    if (summary) {
      for (const sum of [summary.baseline, summary.current]) {
        const px = scales.x(sum.x);
        const py = scales.y(sum.y);
        taken.push({ x0: px - 9, y0: py - 9, x1: px + 9, y1: py + 9 });
      }
    }
    const out: {
      id: string;
      text: string;
      x: number;
      y: number;
      anchor: "start" | "end" | "middle";
    }[] = [];
    for (const id of TREND_LABELLED_SCHOOLS) {
      const s = panel.find((p) => p.schoolId === id);
      if (!s) continue;
      const cx = scales.x(s.current.earlyIndex);
      const cy = scales.y(s.current.classShare.share);
      const w = s.name.length * 6.6;
      const options = [
        {
          x: cx + 8,
          y: cy + 4,
          anchor: "start" as const,
          box: { x0: cx + 7, y0: cy - 7, x1: cx + 9 + w, y1: cy + 6 },
        },
        {
          x: cx - 8,
          y: cy + 4,
          anchor: "end" as const,
          box: { x0: cx - 9 - w, y0: cy - 7, x1: cx - 7, y1: cy + 6 },
        },
        {
          x: cx,
          y: cy - 9,
          anchor: "middle" as const,
          box: { x0: cx - w / 2, y0: cy - 20, x1: cx + w / 2, y1: cy - 7 },
        },
        {
          x: cx,
          y: cy + 17,
          anchor: "middle" as const,
          box: { x0: cx - w / 2, y0: cy + 6, x1: cx + w / 2, y1: cy + 19 },
        },
      ].filter((o) => o.box.x0 >= M.l && o.box.x1 <= W - M.r && o.box.y0 >= M.t && o.box.y1 <= H - M.b);
      const padded = (b: Box): Box => ({ x0: b.x0 - 3, y0: b.y0 - 2, x1: b.x1 + 3, y1: b.y1 + 2 });
      const own = taken[panel.indexOf(s)];
      const free = options.find((o) => !taken.some((t) => t !== own && overlaps(t, padded(o.box))));
      if (!free) continue;
      taken.push(free.box);
      out.push({ id, text: s.name, x: free.x, y: free.y, anchor: free.anchor });
    }
    return out;
  }, [narrow, panel, fit, summary, scales, M.l, M.r, M.t, M.b, W, H]);

  const query = link?.query ?? "";
  const searching = query.trim().length > 0;
  const matched = new Set(panel.filter((s) => matchesQuery(query, s.name)).map((s) => s.schoolId));
  const active = panel.find((s) => s.schoolId === activeId) ?? null;

  function pick(schoolId: string) {
    const touch = touchTarget.current === schoolId;
    touchTarget.current = null;
    if (touch && tappedId !== schoolId) {
      setActiveId(schoolId);
      setTappedId(schoolId);
      return;
    }
    setTappedId(null);
    setActiveId(null);
    link?.selectSchool(schoolId);
  }

  function onKey(event: KeyboardEvent<SVGGElement>, schoolId: string) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      touchTarget.current = null;
      pick(schoolId);
    } else if (event.key === "Escape") {
      setTappedId(null);
      setActiveId(null);
    }
  }

  const medianMark = (sum: TrendSummary, filled: boolean) => {
    const cx = scales.x(sum.x);
    const cy = scales.y(sum.y);
    const r = 7;
    return (
      <path
        d={`M${cx},${cy - r} L${cx + r},${cy} L${cx},${cy + r} L${cx - r},${cy} Z`}
        fill={filled ? "var(--ink)" : "var(--paper)"}
        stroke={filled ? "var(--paper)" : "var(--ink-2)"}
        strokeWidth={filled ? 1.5 : 2}
      />
    );
  };

  const quartileBox = (sum: TrendSummary, dashed: boolean) => (
    <rect
      x={scales.x(sum.x25)}
      y={scales.y(sum.y75)}
      width={scales.x(sum.x75) - scales.x(sum.x25)}
      height={scales.y(sum.y25) - scales.y(sum.y75)}
      fill="none"
      stroke="var(--chart-faint)"
      strokeWidth={1.25}
      strokeDasharray={dashed ? "4 4" : undefined}
    />
  );

  return (
    <div ref={wrapRef} className="eit-chart" data-testid="early-index-trend-chart">
      <svg
        width={W}
        height={H}
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label={`Scatter plot of ${panel.length} colleges: early decision admit multiple against early decision share of the first-year class (estimated at 95% yield unless exact in C21), 2025–26, with the 2019–20 trend for the same colleges`}
        onPointerLeave={(e) => e.pointerType !== "touch" && setActiveId(null)}
      >
        <defs>
          <marker
            id="eit-arrow"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 Z" fill="var(--ink)" />
          </marker>
        </defs>

        {yTicks.map((t) => (
          <g key={`y${t}`}>
            <line x1={M.l} x2={W - M.r} y1={scales.y(t)} y2={scales.y(t)} stroke="var(--chart-grid)" />
            <text
              x={M.l - 8}
              y={scales.y(t) + 4}
              textAnchor="end"
              fontFamily="var(--mono)"
              fontSize="11"
              fill="var(--ink-3)"
            >
              {Math.round(t * 100)}%
            </text>
          </g>
        ))}
        {xTicks.map((t) => (
          <g key={`x${t}`}>
            <line x1={scales.x(t)} x2={scales.x(t)} y1={M.t} y2={H - M.b} stroke="var(--chart-grid)" />
            <text
              x={scales.x(t)}
              y={H - M.b + 18}
              textAnchor="middle"
              fontFamily="var(--mono)"
              fontSize="11"
              fill="var(--ink-3)"
            >
              {t}×
            </text>
          </g>
        ))}
        <line x1={M.l} x2={W - M.r} y1={H - M.b} y2={H - M.b} stroke="var(--chart-axis)" />
        <line x1={M.l} x2={M.l} y1={M.t} y2={H - M.b} stroke="var(--chart-axis)" />
        <text x={(M.l + W - M.r) / 2} y={H - 8} textAnchor="middle" fontSize="12" fill="var(--ink-2)">
          Early decision admit rate ÷ everyone else’s (log scale)
        </text>
        <text
          transform={`translate(12 ${(M.t + H - M.b) / 2}) rotate(-90)`}
          textAnchor="middle"
          fontSize="12"
          fill="var(--ink-2)"
        >
          ED share of class (est. unless exact)
        </text>

        {/* Reference lines: equal admit rates, half the class. */}
        <line x1={scales.x(1)} x2={scales.x(1)} y1={M.t} y2={H - M.b} stroke="var(--ink-3)" strokeDasharray="2 3" />
        <text
          x={scales.x(1) + 5}
          y={M.t + 11}
          fontFamily="var(--mono)"
          fontSize="10"
          fill="var(--ink-3)"
          letterSpacing="0.04em"
        >
          EQUAL ADMIT RATES
        </text>
        <line x1={M.l} x2={W - M.r} y1={scales.y(0.5)} y2={scales.y(0.5)} stroke="var(--ink-3)" strokeDasharray="2 3" />
        {narrow ? null : (
          <text
            x={W - M.r - 4}
            y={scales.y(0.5) - 5}
            textAnchor="end"
            fontFamily="var(--mono)"
            fontSize="10"
            fill="var(--ink-3)"
            letterSpacing="0.04em"
          >
            HALF THE CLASS
          </text>
        )}

        {summary ? (
          <>
            {quartileBox(summary.baseline, true)}
            {quartileBox(summary.current, false)}
          </>
        ) : null}

        {fit ? (
          <>
            <path
              d={fitPath(fit.baseline, ...range((s) => s.baseline.earlyIndex))}
              fill="none"
              stroke="var(--ink-2)"
              strokeWidth={1.75}
              strokeDasharray="6 5"
            />
            <path
              d={fitPath(fit.current, ...range((s) => s.current.earlyIndex))}
              fill="none"
              stroke="var(--forest)"
              strokeWidth={2}
            />
          </>
        ) : null}

        {panel.map((s) => {
          const cx = scales.x(s.current.earlyIndex);
          const cy = scales.y(s.current.classShare.share);
          const isMatch = matched.has(s.schoolId);
          const dim = searching && matched.size > 0 && !isMatch;
          const emphasized = isMatch || activeId === s.schoolId || link?.selectedId === s.schoolId;
          return (
            <g
              key={s.schoolId}
              className="eit-dot"
              tabIndex={0}
              role="button"
              aria-label={`${s.name}: 2025–26, ${formatMultiple(s.current.earlyIndex)}, early decision ${shareLabel(s, "current")}. 2019–20, ${formatMultiple(s.baseline.earlyIndex)}, ${shareLabel(s, "baseline")}.${s.planChanged ? ` Plan changed from ${s.planType2019} to ${s.planType2025}.` : ""} Press Enter to find it in the table.`}
              data-school={s.schoolId}
              opacity={dim ? 0.3 : 1}
              onPointerEnter={(e: PointerEvent<SVGGElement>) => {
                if (e.pointerType === "touch") return;
                setTappedId(null);
                setActiveId(s.schoolId);
              }}
              onPointerDown={(e: PointerEvent<SVGGElement>) => {
                touchTarget.current = e.pointerType === "touch" ? s.schoolId : null;
              }}
              onPointerCancel={() => { touchTarget.current = null; }}
              onFocus={() => setActiveId(s.schoolId)}
              onBlur={() => {
                setActiveId((id) => (id === s.schoolId ? null : id));
                setTappedId((id) => (id === s.schoolId ? null : id));
              }}
              onClick={() => pick(s.schoolId)}
              onKeyDown={(e) => onKey(e, s.schoolId)}
            >
              {/* A larger invisible target for fingers and pointers. */}
              <circle cx={cx} cy={cy} r={11} fill="transparent" />
              {s.planChanged ? (
                <circle cx={cx} cy={cy} r={8.5} fill="none" stroke="var(--forest)" strokeWidth={1.25} />
              ) : null}
              <circle
                cx={cx}
                cy={cy}
                r={emphasized ? 6 : 4.5}
                fill="var(--forest)"
                stroke={emphasized ? "var(--ink)" : "var(--paper)"}
                strokeWidth={emphasized ? 2 : 1}
              />
            </g>
          );
        })}

        {summary ? (
          <g aria-hidden="true">
            <MedianArrow
              from={[scales.x(summary.baseline.x), scales.y(summary.baseline.y)]}
              to={[scales.x(summary.current.x), scales.y(summary.current.y)]}
            />
            {medianMark(summary.baseline, false)}
            {medianMark(summary.current, true)}
          </g>
        ) : null}

        {labels.map((label) => (
          <text
            key={label.id}
            x={label.x}
            y={label.y}
            textAnchor={label.anchor}
            fontSize="11"
            fill="var(--ink-2)"
            aria-hidden="true"
            pointerEvents="none"
          >
            {label.text}
          </text>
        ))}
      </svg>

      {active ? (
        <ChartHoverTooltip
          wrapRef={wrapRef}
          viewW={W}
          viewH={H}
          cx={scales.x(active.current.earlyIndex)}
          cy={scales.y(active.current.classShare.share)}
          placementKey={`${active.schoolId}-${tappedId === active.schoolId}`}
          testId="early-index-trend-tooltip"
          gap={28}
          maxWidth={320}
        >
          <div className="eit-tip">
            <div className="serif eit-tip__name">{active.name}</div>
            <dl>
              <div>
                <dt>2025–26</dt>
                <dd className="ei-num">
                  {formatMultiple(active.current.earlyIndex)} · {shareLabel(active, "current")}
                </dd>
              </div>
              <div>
                <dt>2019–20</dt>
                <dd className="ei-num">
                  {formatMultiple(active.baseline.earlyIndex)} · {shareLabel(active, "baseline")}
                </dd>
              </div>
              {active.planChanged ? (
                <div>
                  <dt>Plan</dt>
                  <dd>
                    {active.planType2019} → {active.planType2025}
                  </dd>
                </div>
              ) : null}
            </dl>
            {tappedId === active.schoolId ? (
              <button
                type="button"
                className="eit-tip__go"
                style={{ pointerEvents: "auto" }}
                // Keep the dot focused until click so blur cannot unmount this button.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(active.schoolId)}
              >
                Show in table
              </button>
            ) : (
              <p className="eit-tip__hint">Click to find it in the table.</p>
            )}
          </div>
        </ChartHoverTooltip>
      ) : null}
    </div>
  );
}

/** From the 2019-20 median to the 2025-26 one, trimmed so neither diamond hides the line or its head. */
function MedianArrow({ from, to }: { from: [number, number]; to: [number, number] }) {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const length = Math.hypot(dx, dy);
  if (length < 22) return null;
  const ux = dx / length;
  const uy = dy / length;
  return (
    <line
      x1={from[0] + ux * 9}
      y1={from[1] + uy * 9}
      x2={to[0] - ux * 10}
      y2={to[1] - uy * 10}
      stroke="var(--ink)"
      strokeWidth={1.75}
      markerEnd="url(#eit-arrow)"
    />
  );
}

/** The chart's key, as text beside it rather than inside the SVG. */
export function EarlyIndexTrendKey() {
  return (
    <ul className="eit-key" aria-label="Chart key">
      <li>
        <svg width="14" height="14" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" fill="var(--forest)" />
        </svg>{" "}
        College, 2025–26
      </li>
      <li>
        <svg width="26" height="14" aria-hidden="true">
          <line x1="1" x2="25" y1="7" y2="7" stroke="var(--forest)" strokeWidth="2" />
        </svg>{" "}
        2025–26 trend
      </li>
      <li>
        <svg width="26" height="14" aria-hidden="true">
          <line x1="1" x2="25" y1="7" y2="7" stroke="var(--ink-2)" strokeWidth="1.75" strokeDasharray="6 5" />
        </svg>{" "}
        2019–20 trend, same colleges
      </li>
      <li>
        <svg width="44" height="16" aria-hidden="true">
          <path d="M8,2 L14,8 L8,14 L2,8 Z" fill="var(--paper)" stroke="var(--ink-2)" strokeWidth="1.5" />
          <line x1="16" x2="30" y1="8" y2="8" stroke="var(--ink)" strokeWidth="1.5" />
          <path d="M36,2 L42,8 L36,14 L30,8 Z" fill="var(--ink)" />
        </svg>{" "}
        Median college, 2019–20 to 2025–26
      </li>
      <li>
        <svg width="18" height="18" aria-hidden="true">
          <circle cx="9" cy="9" r="7.5" fill="none" stroke="var(--forest)" strokeWidth="1.25" />
          <circle cx="9" cy="9" r="4" fill="var(--forest)" />
        </svg>{" "}
        Early plan changed
      </li>
      <li>
        <svg width="26" height="14" aria-hidden="true">
          <rect x="1" y="2" width="24" height="10" fill="none" stroke="var(--chart-faint)" strokeWidth="1.25" />
        </svg>{" "}
        Middle half of colleges
      </li>
    </ul>
  );
}
