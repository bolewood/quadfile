"use client";

import { useId, useState } from "react";
import {
  formatValue,
  linePaths,
  panelGeometry,
  plotPanel,
  tickStep,
  valueAt,
  yearLabel,
  yearSlots,
  type ChartLine,
  type ChartMode,
  type ChartPanel,
  type LineStyle,
} from "@/lib/trend-charts";

// The interactive part of TrendCharts: a mode toggle shared by a group of
// panels (indexed or log counts; nominal or CPI-U dollars) and a per-panel
// readout that shows exact values for the year under the pointer or focus.
// Everything it receives is plain data, so the server renders the default
// mode and the data tables stay in server HTML.

export type GroupToggle = {
  label: string;
  options: { id: ChartMode; label: string }[];
  initial: ChartMode;
  /** Caption under the panels for each mode, e.g. the CPI-U base year. */
  notes?: Partial<Record<ChartMode, string>>;
};

const STROKE: Record<LineStyle, { color: string; dash?: string }> = {
  ink: { color: "var(--chart-ink)" },
  accent: { color: "var(--chart-accent)" },
  dashed: { color: "var(--ink-2)", dash: "4 3" },
};

function keyClass(style: LineStyle): string {
  if (style === "accent") return "trend-panel__key trend-panel__key--accent";
  if (style === "dashed") return "trend-panel__key trend-panel__key--dashed";
  return "trend-panel__key";
}

function readout(panel: ChartPanel, plottedLines: ChartLine[], mode: ChartMode | null, yearStart: number): string {
  const parts = panel.lines.map((line) => {
    const raw = valueAt(line, yearStart);
    if (raw == null) return `${line.label} not reported`;
    let text = `${line.label} ${formatValue(raw, panel.format)}`;
    const plotted = plottedLines.find((p) => p.key === line.key);
    const shown = plotted ? valueAt(plotted, yearStart) : null;
    if (mode === "indexed" && shown != null) text += ` (index ${formatValue(shown, "index")})`;
    if (mode === "cpi") text += shown != null ? ` (${formatValue(shown, "usd")} adjusted)` : " (not adjusted)";
    return text;
  });
  return `${yearLabel(yearStart, panel.axis)}: ${parts.join("; ")}.`;
}

/** "Not adjusted for 2026–27: CPI-U for that year is not published yet, so the point is left off." Plural for several years. */
export function unadjustedNote(years: string[]): string {
  const list = years.length <= 2 ? years.join(" and ") : `${years.slice(0, -1).join(", ")} and ${years[years.length - 1]}`;
  return years.length === 1
    ? `Not adjusted for ${list}: CPI-U for that year is not published yet, so the point is left off.`
    : `Not adjusted for ${list}: CPI-U for those years is not published yet, so those points are left off.`;
}

function Panel({ panel, mode }: { panel: ChartPanel; mode: ChartMode | null }) {
  const titleId = useId();
  const plotted = plotPanel(panel, panel.transform ? mode : null);
  const slots = yearSlots(panel);
  const g = panelGeometry(plotted, slots);
  const [active, setActive] = useState<number | null>(null);
  const shownYear = active ?? slots[slots.length - 1];
  const innerBottom = g.height - g.margin.bottom;
  const effectiveMode = panel.transform ? mode : null;

  return (
    <figure className="trend-panel" data-testid={`trend-panel-${panel.id}`}>
      <div className="trend-panel__head">
        <h4 id={titleId} className="trend-panel__title">
          {panel.title}
        </h4>
        <span className="trend-panel__source">{panel.sourceLabel}</span>
      </div>
      <ul className="trend-panel__legend">
        {panel.lines.map((line) => (
          <li key={line.key}>
            <span className={keyClass(line.style)} aria-hidden="true" />{line.label}
          </li>
        ))}
      </ul>
      <svg
        className="trend-panel__svg"
        viewBox={`0 0 ${g.width} ${g.height}`}
        role="group"
        aria-labelledby={titleId}
        onMouseLeave={() => setActive(null)}
      >
        {g.ticks.map((t) => (
          <g key={t}>
            <line x1={g.margin.left} x2={g.width - g.margin.right} y1={g.y(t)} y2={g.y(t)} stroke="var(--chart-grid)" />
            <text x={g.margin.left - 6} y={g.y(t) + 3.5} textAnchor="end">
              {formatValue(t, plotted.format, { axis: true, step: tickStep(g.ticks) })}
            </text>
          </g>
        ))}
        <line x1={g.margin.left} x2={g.width - g.margin.right} y1={innerBottom} y2={innerBottom} stroke="var(--chart-axis)" />
        {slots.map((year) => (
          <text key={year} x={g.x(year)} y={g.height - 8} textAnchor="middle">
            {panel.axis === "fall" ? String(year) : yearLabel(year, "academic")}
          </text>
        ))}
        {shownYear != null && active != null ? (
          <line x1={g.x(shownYear)} x2={g.x(shownYear)} y1={g.margin.top} y2={innerBottom} stroke="var(--chart-faint)" />
        ) : null}
        {plotted.lines.map((line) => {
          const stroke = STROKE[line.style];
          return (
            <g key={line.key} data-line={line.key}>
              {linePaths(line.segments, g).map((d) => (
                <path
                  key={d}
                  d={d}
                  fill="none"
                  stroke={stroke.color}
                  strokeWidth={1.75}
                  strokeDasharray={stroke.dash}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}
              {line.segments.flat().map((p) => (
                <circle
                  key={p.yearStart}
                  cx={g.x(p.yearStart)}
                  cy={g.y(p.value)}
                  r={p.yearStart === shownYear && active != null ? 3.5 : 2.25}
                  fill={stroke.color}
                />
              ))}
            </g>
          );
        })}
        {slots.map((year) => (
          <rect
            key={year}
            className="trend-panel__slot"
            x={g.x(year) - g.slotWidth / 2}
            y={g.margin.top}
            width={g.slotWidth}
            height={innerBottom - g.margin.top}
            tabIndex={0}
            role="img"
            aria-label={readout(panel, plotted.lines, effectiveMode, year)}
            onMouseEnter={() => setActive(year)}
            onFocus={() => setActive(year)}
            onBlur={() => setActive(null)}
          />
        ))}
      </svg>
      <p className="trend-panel__readout" aria-live="polite">
        {shownYear != null ? readout(panel, plotted.lines, effectiveMode, shownYear) : null}
      </p>
      {plotted.unadjusted.length > 0 ? (
        <p className="trend-panel__caption">
          {unadjustedNote(plotted.unadjusted.map((y) => yearLabel(y, panel.axis)))}
        </p>
      ) : null}
    </figure>
  );
}

export function TrendPanelGroup({ panels, toggle }: { panels: ChartPanel[]; toggle: GroupToggle | null }) {
  const [mode, setMode] = useState<ChartMode | null>(toggle?.initial ?? null);
  const note = toggle && mode ? toggle.notes?.[mode] : null;
  return (
    <div>
      {toggle ? (
        <div className="cd-segmented" role="group" aria-label={toggle.label} style={{ marginTop: 14 }}>
          {toggle.options.map((option) => (
            <button
              key={option.id}
              type="button"
              className="cd-segmented__btn"
              data-active={mode === option.id ? "true" : "false"}
              aria-pressed={mode === option.id}
              onClick={() => setMode(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
      <div
        className="trend-charts__panels"
        style={panels.length === 1 ? { gridTemplateColumns: "minmax(0, 1fr)", maxWidth: 560 } : undefined}
      >
        {panels.map((panel) => (
          <Panel key={panel.id} panel={panel} mode={mode} />
        ))}
      </div>
      {note ? <p className="trend-panel__caption" data-testid="trend-mode-note">{note}</p> : null}
    </div>
  );
}
