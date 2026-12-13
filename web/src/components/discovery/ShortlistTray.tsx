"use client";

import { useEffect, useId, useRef, useState } from "react";
import { MAX_PINS } from "@/lib/discovery-ui";

export interface PinnedItem {
  key: string;
  name: string;
}

/**
 * Sticky saved-colleges bar, collapsed by default on both desktop and phones
 * so continuing research stays unobstructed even with 10+ saved colleges.
 * Removing a pill moves focus to the next pill (or Show list toggle when none
 * remain), and emptying the tray returns focus to QuickAdd via the studio.
 */
export function ShortlistTray({
  items,
  onUnpin,
  onOpen,
  onClear,
}: {
  items: readonly PinnedItem[];
  onUnpin: (key: string) => void;
  onOpen: () => void;
  /** Forget the saved shortlist in this browser. */
  onClear?: () => void;
}) {
  const n = items.length;
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<number | null>(null);

  useEffect(() => {
    const i = pendingFocus.current;
    if (i === null) return;
    pendingFocus.current = null;
    const pills = listRef.current?.querySelectorAll<HTMLButtonElement>("button.dsc-pill") ?? [];
    pills[Math.min(i, pills.length - 1)]?.focus();
  }, [items]);

  return (
    <section className="dsc-tray" aria-labelledby="dsc-tray-heading" data-expanded={expanded ? "true" : "false"}>
      <div className="dsc-tray__head">
        <div className="dsc-tray__left">
          <h2 id="dsc-tray-heading" className="dsc-tray__title">
            Saved <span className="nums">({n})</span>
          </h2>
          <button
            type="button"
            className="dsc-tray__toggle"
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((v) => !v)}
          >
            {expanded ? "Hide list ▲" : "Show list ▾"}
          </button>
          <p className="dsc-tray__nudge">
            Compare Common Data Sets side by side, export CSV or PDF, or build an AI prompt.
          </p>
        </div>
        <button type="button" className="cd-btn dsc-btn-forest dsc-tray__cta" onClick={onOpen}>
          <span className="dsc-tray__cta-wide">
            Compare saved colleges <span className="nums">({n})</span> <span aria-hidden="true">→</span>
          </span>
          <span className="dsc-tray__cta-narrow">
            Compare <span className="nums">({n})</span> <span aria-hidden="true">→</span>
          </span>
        </button>
      </div>

      <div id={panelId} className="dsc-tray__panel" hidden={!expanded}>
        <ul className="dsc-tray__list" ref={listRef} aria-label="Saved colleges">
          {items.map((it, i) => (
            <li key={it.key}>
              <button
                type="button"
                className="dsc-pill"
                aria-label={`Remove ${it.name} from saved colleges`}
                onClick={() => {
                  pendingFocus.current = i;
                  onUnpin(it.key);
                }}
              >
                {it.name} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
        {n >= MAX_PINS ? <p className="dsc-hint">Saved list holds up to {MAX_PINS} colleges. Remove one to add another.</p> : null}
        {onClear ? (
          <p className="dsc-tray__clear">
            Saved in this browser only.{" "}
            <button type="button" className="dsc-linkbtn" onClick={onClear}>
              Clear shortlist on this device
            </button>
          </p>
        ) : null}
      </div>
    </section>
  );
}
