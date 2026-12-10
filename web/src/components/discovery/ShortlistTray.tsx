"use client";

import { useEffect, useRef } from "react";
import { MAX_PINS } from "@/lib/discovery-ui";

export interface PinnedItem {
  key: string;
  name: string;
}

/**
 * The sticky shortlist bar. The studio renders it only once a school is
 * pinned, so an empty bar never sits over the first results. Removing a pill
 * moves focus to the pill now in its place (or the one before); when the last
 * one goes the bar unmounts and the studio moves focus to the quick-add box.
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
    <section className="dsc-tray" aria-labelledby="dsc-tray-heading">
      <div className="dsc-tray__head">
        <h2 id="dsc-tray-heading" className="dsc-tray__title">
          My Shortlist <span className="nums">({n})</span>
        </h2>
        {n < 3 ? <p className="dsc-tray__nudge">Add {3 - n} more for the most useful side-by-side briefing.</p> : null}
        <button type="button" className="cd-btn dsc-btn-forest" onClick={onOpen}>
          Compare & build AI briefing <span className="nums">({n})</span> <span aria-hidden="true">→</span>
        </button>
      </div>
      <ul className="dsc-tray__list" ref={listRef} aria-label="Shortlisted schools">
        {items.map((it, i) => (
          <li key={it.key}>
            <button
              type="button"
              className="dsc-pill"
              aria-label={`Remove ${it.name} from your shortlist`}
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
      {n >= MAX_PINS ? <p className="dsc-hint">The shortlist holds {MAX_PINS} schools. Remove one to add another.</p> : null}
      {onClear ? (
        <p className="dsc-tray__clear">
          Saved in this browser only.{" "}
          <button type="button" className="dsc-linkbtn" onClick={onClear}>
            Clear shortlist on this device
          </button>
        </p>
      ) : null}
    </section>
  );
}
