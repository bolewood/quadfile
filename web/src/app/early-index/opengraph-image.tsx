import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { loadEarlyIndex, loadEarlyIndexTrend } from "@/lib/early-index-data";
import {
  formatMultiple,
  formatShare,
  trendFacts,
  trendHeadline,
  type EarlyIndexTrend,
  type TrendFit,
} from "@/lib/early-index-trend";
import { APEX_HOST } from "@/lib/site";

// The /early-index link preview: the trend chart itself, drawn from the same
// data as the page (2025-26 dots, the two fitted lines, the median arrow), on
// the default card's white ground under the forest band. Marks are plain SVG;
// every word is HTML, because the renderer does not draw SVG text.

export const revalidate = 3600;
export const alt =
  "Quadfile Early Index: early decision's share of the class and its admit-rate multiple, 2019–20 and 2025–26";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const INK = "#1e2822";
const INK_2 = "#414d43";
const INK_3 = "#4b594c";
const FOREST = "#254f39";
const RULE = "#c9c9b9";
const GRID = "#d6dccb";

// Plot size inside the card.
const CW = 1040 - 66;
const CH = 330;

function chartGeometry(trend: EarlyIndexTrend) {
  const xs = [1, ...trend.panel.flatMap((s) => [s.current.earlyIndex, s.baseline.earlyIndex])];
  const ys = [0.5, ...trend.panel.map((s) => s.current.classShare.share)];
  if (trend.summary) ys.push(trend.summary.baseline.y, trend.summary.current.y);
  const x0 = Math.min(...xs) * 0.9;
  const x1 = Math.max(...xs) * 1.08;
  const y0 = Math.max(0, Math.floor((Math.min(...ys) - 0.03) * 20) / 20);
  const y1 = Math.min(1, Math.ceil((Math.max(...ys) + 0.03) * 20) / 20);
  const x = (v: number) => ((Math.log(v) - Math.log(x0)) / (Math.log(x1) - Math.log(x0))) * CW;
  const y = (v: number) => CH - ((v - y0) / (y1 - y0)) * CH;
  return { x0, x1, y0, y1, x, y };
}

function fitD(f: TrendFit, from: number, to: number, g: ReturnType<typeof chartGeometry>): string {
  const parts: string[] = [];
  for (let i = 0; i <= 20; i++) {
    const xv = Math.exp(Math.log(from) + ((Math.log(to) - Math.log(from)) * i) / 20);
    const yv = Math.min(g.y1, Math.max(g.y0, f.intercept + f.slope * Math.log(xv)));
    parts.push(`${i ? "L" : "M"}${g.x(xv).toFixed(1)},${g.y(yv).toFixed(1)}`);
  }
  return parts.join(" ");
}

export default async function Image() {
  const root = process.cwd();
  const [caslon, mono, data] = await Promise.all([
    readFile(join(root, "src/app/fonts/LibreCaslonText-Regular.ttf")),
    readFile(join(root, "src/app/fonts/JetBrainsMono-Regular.ttf")),
    loadEarlyIndex(),
  ]);
  const trend = await loadEarlyIndexTrend(data);
  const facts = trend ? trendFacts(trend) : null;
  const fonts = [
    { name: "Libre Caslon Text", data: caslon, weight: 400 as const, style: "normal" as const },
    { name: "JetBrains Mono", data: mono, weight: 400 as const, style: "normal" as const },
  ];

  const frame = (children: React.ReactNode) => (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        position: "relative",
        background: "#ffffff",
        borderTop: `8px solid ${FOREST}`,
        padding: "44px 80px 0",
        fontFamily: "Libre Caslon Text",
        color: INK,
      }}
    >
      {children}
    </div>
  );

  if (!trend || !facts || !trend.summary || !trend.fit) {
    return new ImageResponse(
      frame(
        <>
          <div style={{ display: "flex", fontFamily: "JetBrains Mono", fontSize: 20, color: INK_3 }}>
            QUADFILE EARLY INDEX
          </div>
          <div style={{ display: "flex", fontSize: 56, lineHeight: 1.15, marginTop: 140 }}>
            Early Decision vs. non-ED admit rates
          </div>
        </>,
      ),
      { ...size, fonts },
    );
  }

  const g = chartGeometry(trend);
  const { summary, fit } = trend;
  const span = (pick: (v: number[]) => number, key: "current" | "baseline") =>
    pick(trend.panel.map((s) => s[key].earlyIndex));
  const xTicks = [1, 1.5, 2, 3, 4, 6, 8].filter((t) => t >= g.x0 && t <= g.x1);
  const yTicks: number[] = [];
  for (let t = Math.ceil(g.y0 * 10) / 10; t <= g.y1 + 1e-9; t += 0.1) yTicks.push(Math.round(t * 10) / 10);
  const [bx, by, cx, cy] = [
    g.x(summary.baseline.x),
    g.y(summary.baseline.y),
    g.x(summary.current.x),
    g.y(summary.current.y),
  ];
  const len = Math.hypot(cx - bx, cy - by) || 1;
  const [ux, uy] = [(cx - bx) / len, (cy - by) / len];
  const tip = [cx - ux * 12, cy - uy * 12];
  const head = `M${tip[0] + ux * 0},${tip[1]} L${tip[0] - ux * 12 - uy * 6},${tip[1] - uy * 12 + ux * 6} L${tip[0] - ux * 12 + uy * 6},${tip[1] - uy * 12 - ux * 6} Z`;
  const diamond = (x: number, y: number, r: number) => `M${x},${y - r} L${x + r},${y} L${x},${y + r} L${x - r},${y} Z`;

  // Chart box: y labels in the left YL px, the plot, then x labels under it.
  const YL = 66;
  const tick = { fontFamily: "JetBrains Mono", fontSize: 18, color: INK_3 } as const;
  return new ImageResponse(
    <div
      style={{
        width: 1200,
        height: 630,
        display: "flex",
        flexDirection: "column",
        background: "#ffffff",
        borderTop: `8px solid ${FOREST}`,
        padding: "36px 80px 0 80px",
        fontFamily: "Libre Caslon Text",
        color: INK,
      }}
    >
      <div style={{ display: "flex", ...tick, letterSpacing: 1 }}>QUADFILE EARLY INDEX · 2019–20 → 2025–26</div>
      <div style={{ display: "flex", fontSize: 38, lineHeight: 1.15, marginTop: 10, width: 1040 }}>
        {trendHeadline(facts)}
      </div>
      <div
        style={{ display: "flex", position: "relative", width: 1040, height: CH + 34, marginTop: 22, marginLeft: -YL }}
      >
        <svg width={CW} height={CH} viewBox={`0 0 ${CW} ${CH}`} style={{ position: "absolute", left: YL, top: 0 }}>
          {yTicks.map((t) => (
            <line key={`y${t}`} x1={0} x2={CW} y1={g.y(t)} y2={g.y(t)} stroke={GRID} strokeWidth={1.5} />
          ))}
          <line x1={g.x(1)} x2={g.x(1)} y1={0} y2={CH} stroke={INK_3} strokeWidth={1.5} strokeDasharray="3 5" />
          <line x1={0} x2={CW} y1={g.y(0.5)} y2={g.y(0.5)} stroke={INK_3} strokeWidth={1.5} strokeDasharray="3 5" />
          <path
            d={fitD(
              fit.baseline,
              span((v) => Math.min(...v), "baseline"),
              span((v) => Math.max(...v), "baseline"),
              g,
            )}
            fill="none"
            stroke={INK_2}
            strokeWidth={3}
            strokeDasharray="10 8"
          />
          <path
            d={fitD(
              fit.current,
              span((v) => Math.min(...v), "current"),
              span((v) => Math.max(...v), "current"),
              g,
            )}
            fill="none"
            stroke={FOREST}
            strokeWidth={3.5}
          />
          {trend.panel.map((s) => (
            <circle
              key={s.schoolId}
              cx={g.x(s.current.earlyIndex)}
              cy={g.y(s.current.classShare.share)}
              r={7}
              fill={FOREST}
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          ))}
          <line
            x1={bx + ux * 12}
            y1={by + uy * 12}
            x2={tip[0] - ux * 10}
            y2={tip[1] - uy * 10}
            stroke={INK}
            strokeWidth={3}
          />
          <path d={head} fill={INK} />
          <path d={diamond(bx, by, 11)} fill="#ffffff" stroke={INK_2} strokeWidth={3} />
          <path d={diamond(cx, cy, 11)} fill={INK} stroke="#ffffff" strokeWidth={2} />
          <line x1={0} x2={CW} y1={CH} y2={CH} stroke={INK_3} strokeWidth={1.5} />
        </svg>
        {xTicks.map((t) => (
          <div
            key={`xt${t}`}
            style={{
              position: "absolute",
              left: YL + g.x(t) - 30,
              top: CH + 6,
              width: 60,
              display: "flex",
              justifyContent: "center",
              ...tick,
            }}
          >
            {`${t}×`}
          </div>
        ))}
        {yTicks.map((t) => (
          <div
            key={`yt${t}`}
            style={{
              position: "absolute",
              left: 0,
              top: g.y(t) - 12,
              width: YL - 8,
              display: "flex",
              justifyContent: "flex-end",
              ...tick,
            }}
          >
            {`${Math.round(t * 100)}%`}
          </div>
        ))}
      </div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          marginTop: "auto",
          marginBottom: 24,
          paddingTop: 12,
          borderTop: `1px solid ${RULE}`,
          ...tick,
        }}
      >
        <span>
          {`Median college: est. ${formatShare(facts.medianShare[0])} → ${formatShare(facts.medianShare[1])} of the class from ED · ${formatMultiple(facts.medianMultiple[0])} → ${formatMultiple(facts.medianMultiple[1])} · n = ${facts.n}`}
        </span>
        <span>{APEX_HOST}</span>
      </div>
    </div>,
    { ...size, fonts },
  );
}
