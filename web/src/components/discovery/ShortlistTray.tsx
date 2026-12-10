"use client";

import { MAX_PINS } from "@/lib/discovery-ui";

export interface PinnedItem {
  key: string;
  name: string;
}

export function ShortlistTray({
  items,
  onUnpin,
  onOpen,
}: {
  items: readonly PinnedItem[];
  onUnpin: (key: string) => void;
  onOpen: () => void;
}) {
  const n = items.length;
  return (
    <aside className="dsc-tray" aria-labelledby="dsc-tray-heading">
      <div className="dsc-tray__head">
        <h2 id="dsc-tray-heading" className="dsc-tray__title">
          My Shortlist <span className="nums">({n})</span>
        </h2>
        <button type="button" className="cd-btn" disabled={n === 0} onClick={onOpen}>
          Open Shortlist Briefing →
        </button>
      </div>
      {n === 0 ? (
        <p className="dsc-hint">Pin schools from the list or the search to compare them side by side. Two to 25 works best.</p>
      ) : (
        <ul className="dsc-tray__list">
          {items.map((it) => (
            <li key={it.key}>
              <button type="button" className="dsc-pill" aria-label={`Unpin ${it.name}`} onClick={() => onUnpin(it.key)}>
                {it.name} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {n >= MAX_PINS ? <p className="dsc-hint">The shortlist holds {MAX_PINS} schools. Unpin one to add another.</p> : null}
    </aside>
  );
}
