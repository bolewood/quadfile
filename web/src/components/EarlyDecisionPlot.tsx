"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { EdChartModel, EdChartSlot } from "@/lib/early-decision-chart";

function shortYear(yearStart: number): string {
  return `’${String(yearStart % 100).padStart(2, "0")}`;
}

function readoutAnnouncement(slot: EdChartSlot): string {
  if (slot.ed) {
    return `Fall ${slot.yearStart}, ${slot.report} CDS section C21, ${slot.ed.admittedText} ${slot.ed.admitLabel} of ${slot.ed.appliedText} applicants (${slot.ed.ratePct}).`;
  }
  return slot.ariaLabel;
}

export function EarlyDecisionPlot({ schoolId, model }: { schoolId: string; model: EdChartModel }) {
  const [hover, setHover] = useState<number | null>(null);
  const [selected, setSelected] = useState<number>(model.defaultSlot);
  const [announce, setAnnounce] = useState("");
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const n = model.slots.length;
  const shownIndex = hover ?? selected;
  const shown = model.slots[shownIndex] ?? model.slots[model.defaultSlot];
  const colWidthPct = `${Number((100 / n).toFixed(4))}%`;

  const commitSelection = (index: number, moveFocus = false) => {
    const clamped = Math.max(0, Math.min(n - 1, index));
    setSelected(clamped);
    setHover(null);
    setAnnounce(readoutAnnouncement(model.slots[clamped]));
    if (moveFocus) {
      buttonRefs.current[clamped]?.focus();
    }
  };

  const handleKeyDown = (index: number, event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      commitSelection((index + 1) % n, true);
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      commitSelection((index - 1 + n) % n, true);
    } else if (event.key === "Home") {
      event.preventDefault();
      commitSelection(0, true);
    } else if (event.key === "End") {
      event.preventDefault();
      commitSelection(n - 1, true);
    }
  };

  return (
    <div className="ed-chart__body">
      <div
        className={["ed-plot", model.narrowBarCap ? "ed-plot--capped" : ""].filter(Boolean).join(" ")}
        style={{ ["--ed-cols" as string]: n }}
        onMouseLeave={() => setHover(null)}
      >
        <div className="ed-plot__frame">
          <div className="ed-plot__visual" aria-hidden="true">
            <div className="ed-panel">
              <div className="ed-panel__label">ED acceptance rate</div>
              <div className="ed-panel__area ed-panel__area--rate">
                <div
                  className="ed-col-highlight"
                  style={{ left: `${Number(((shownIndex / n) * 100).toFixed(4))}%`, width: colWidthPct }}
                />
                <span className="ed-guide" style={{ left: `${shown.xPct}%` }} />
                <svg className="ed-svg" viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
                  {model.rateTicks.map((tick, i) => (
                    <line
                      key={tick.long}
                      x1={0}
                      x2={100}
                      y1={100 - tick.yPct}
                      y2={100 - tick.yPct}
                      className={i === 0 ? "ed-grid-base" : "ed-grid-line"}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                  {model.paths.map((d) => (
                    <path key={d} d={d} className="ed-rate-line" vectorEffect="non-scaling-stroke" />
                  ))}
                </svg>
                {model.rateTicks.map((tick) => (
                  <span key={tick.long} className="ed-ytick" style={{ top: `${100 - tick.yPct}%` }}>
                    {tick.long}
                  </span>
                ))}
                {model.slots.map((slot, i) => {
                  if (!slot.ed) return null;
                  const active = i === shownIndex;
                  const labelClasses = [
                    "ed-val",
                    `ed-val--${slot.ed.labelPlace}`,
                    slot.ed.labelEdge ? `ed-val--${slot.ed.labelEdge}` : "",
                    active ? "is-active" : "",
                    slot.ed.showDesktop ? "ed-val--desktop" : "",
                    slot.ed.showMobile ? "ed-val--mobile" : "",
                  ]
                    .filter(Boolean)
                    .join(" ");
                  return (
                    <span key={slot.yearStart}>
                      <span
                        className={`ed-dot${active ? " is-active" : ""}`}
                        style={{ left: `${slot.xPct}%`, top: `${slot.ed.rateY}%` }}
                      />
                      <span className={labelClasses} style={{ left: `${slot.xPct}%`, top: `${slot.ed.rateY}%` }}>
                        {slot.ed.ratePct}
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>

            <div className="ed-panel ed-panel--counts">
              <div className="ed-panel__label">ED applicants</div>
              <div className="ed-panel__area ed-panel__area--counts">
                <div
                  className="ed-col-highlight"
                  style={{ left: `${Number(((shownIndex / n) * 100).toFixed(4))}%`, width: colWidthPct }}
                />
                <span className="ed-guide" style={{ left: `${shown.xPct}%` }} />
                <svg className="ed-svg" viewBox="0 0 100 100" preserveAspectRatio="none" focusable="false">
                  {model.countTicks.map((tick, i) => (
                    <line
                      key={tick.long}
                      x1={0}
                      x2={100}
                      y1={100 - tick.yPct}
                      y2={100 - tick.yPct}
                      className={i === 0 ? "ed-grid-base" : "ed-grid-line"}
                      vectorEffect="non-scaling-stroke"
                    />
                  ))}
                </svg>
                {model.countTicks.map((tick) => (
                  <span key={tick.long} className="ed-ytick" style={{ top: `${100 - tick.yPct}%` }}>
                    <span className="ed-ytick__long">{tick.long}</span>
                    <span className="ed-ytick__short">{tick.short}</span>
                  </span>
                ))}
                {model.gapRuns.map((gap) => (
                  <span
                    key={`${gap.startIdx}-${gap.endIdx}`}
                    className={`ed-gap-note${gap.singleYear ? " ed-gap-note--single" : ""}`}
                    style={{ left: `${gap.leftPct}%`, width: `${gap.widthPct}%` }}
                  >
                    <span className="ed-gap-note__long">{gap.label}</span>
                    <span className="ed-gap-note__short">{gap.shortLabel}</span>
                  </span>
                ))}
                {model.slots.map((slot, i) => {
                  if (!slot.ed) return null;
                  const active = i === shownIndex;
                  return (
                    <span
                      key={slot.yearStart}
                      className={`ed-bar-slot${active ? " is-active" : ""}`}
                      style={{ left: `${slot.xPct}%` }}
                    >
                      <span className="ed-bar-applied" style={{ height: `${slot.ed.appliedPct}%` }} />
                      <span className="ed-bar-admitted" style={{ height: `${slot.ed.admittedPct}%` }} />
                    </span>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="ed-plot__controls" role="group" aria-label={`${model.schoolName} early decision years`}>
            {model.slots.map((slot, i) => (
              <button
                key={slot.yearStart}
                ref={(node) => {
                  buttonRefs.current[i] = node;
                }}
                type="button"
                className={`ed-col-btn${i === selected ? " is-selected" : ""}`}
                style={{ left: `${Number(((i / n) * 100).toFixed(4))}%`, width: colWidthPct }}
                aria-pressed={i === selected}
                aria-label={slot.ariaLabel}
                onMouseEnter={() => setHover(i)}
                onClick={() => commitSelection(i)}
                onKeyDown={(event) => handleKeyDown(i, event)}
              />
            ))}
          </div>
        </div>

        <div className="ed-plot__x" aria-hidden="true">
          {model.slots.map((slot, i) => (
            <span
              key={slot.yearStart}
              className={`ed-xtick${i === shownIndex ? " is-active" : ""}${slot.gap ? " ed-xtick--gap" : ""}`}
              style={{ left: `${slot.xPct}%` }}
            >
              <span className="ed-xtick__long">{slot.yearStart}</span>
              <span className="ed-xtick__short">{shortYear(slot.yearStart)}</span>
            </span>
          ))}
        </div>
      </div>

      <p className="ed-readout" data-testid="ed-readout">
        <strong className="ed-readout__year">Fall {shown.yearStart}</strong>
        {" · "}
        {shown.ed ? (
          <>
            <Link href={`/schools/${schoolId}/${shown.year}`}>{shown.report} CDS</Link>
            {" §C21 · "}
            <span className="ed-readout__stats">
              {shown.ed.admittedText} {shown.ed.admitLabel} of {shown.ed.appliedText} applicants ({shown.ed.ratePct})
            </span>
          </>
        ) : shown.gap?.hasReport ? (
          <>
            <Link href={`/schools/${schoolId}/${shown.year}`}>{shown.report} CDS</Link>
            {" · Report on file; counts not usable"}
          </>
        ) : (
          "Report not on file"
        )}
      </p>
      <p className="sr-only">{model.ariaSummary}</p>
      <p className="sr-only" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}
