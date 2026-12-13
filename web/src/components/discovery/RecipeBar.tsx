"use client";

import { useEffect, useRef, useState } from "react";

export interface RecipePill {
  id: string;
  label: string;
  kind?: "filter" | "priority" | "research";
}

/**
 * "Active recipe": every priority and filter that is on, as a removable pill,
 * with the count it produces. Removing a pill moves focus to the pill now in
 * its place (or the one before, or Edit when none are left), never to <body>.
 */
export function RecipeBar({
  pills,
  notes,
  matchLine,
  pulse,
  onRemove,
  onEdit,
  onBlank,
}: {
  pills: readonly RecipePill[];
  /** Plain context chips that are not removable (e.g. Balanced selectivity). */
  notes: readonly string[];
  /** "896 of 1,608 four-year colleges match", or a loading line. */
  matchLine: string;
  /** Changes on each starter goal or guided Done: replays the highlight. */
  pulse: number;
  onRemove: (id: string, label: string) => void;
  onEdit: () => void;
  onBlank: () => void;
}) {
  const listRef = useRef<HTMLUListElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  // The index of the pill just removed, and how many pills there were then.
  const pending = useRef<{ index: number; count: number } | null>(null);
  const [removed, setRemoved] = useState("");
  const ids = pills.map((p) => p.id).join("|");

  useEffect(() => {
    const p = pending.current;
    if (p === null) return;
    pending.current = null;
    // Restore focus only when the list really shrank; a removal the studio
    // ignored (or a list that changed for another reason) leaves focus alone.
    if (pills.length >= p.count) return;
    const btns = listRef.current?.querySelectorAll<HTMLButtonElement>("button.dsc-recipe__pill") ?? [];
    (btns[Math.min(p.index, btns.length - 1)] ?? editRef.current)?.focus();
  }, [ids, pills.length]);

  // Two identical animations, alternated, replay the highlight in place.
  const pulseClass = pulse > 0 ? (pulse % 2 ? " dsc-pulse-a" : " dsc-pulse-b") : "";

  return (
    <section className={`dsc-recipe${pulseClass}`} aria-labelledby="dsc-recipe-heading">
      <div className="dsc-recipe__head">
        <h2 id="dsc-recipe-heading" className="dsc-recipe__title meta">
          Active recipe
        </h2>
        <p className="dsc-recipe__count nums" data-testid="dsc-recipe-count">
          {matchLine}
        </p>
        <div className="dsc-recipe__btns">
          <button type="button" className="dsc-linkbtn" onClick={onEdit} ref={editRef}>
            Edit priorities & filters
          </button>
          <button type="button" className="dsc-linkbtn" onClick={onBlank}>
            Start blank
          </button>
        </div>
      </div>
      {pills.length || notes.length ? (
        <>
          <ul className="dsc-recipe__list" ref={listRef} aria-label="Active priorities and filters">
            {pills.map((p, i) => (
              <li key={p.id}>
                <button
                  type="button"
                  className={`dsc-recipe__pill${p.kind ? ` dsc-recipe__pill--${p.kind}` : ""}`}
                  onClick={() => {
                    pending.current = { index: i, count: pills.length };
                    setRemoved(`Removed ${p.label}.`);
                    onRemove(p.id, p.label);
                  }}
                >
                  {p.kind ? <span className="dsc-recipe__kind mono">{p.kind === "filter" ? "Filter" : p.kind === "priority" ? "Order" : "AI"}</span> : null}
                  <span>{p.label}</span>
                  <span className="sr-only">, remove</span> <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
            {notes.map((n) => (
              <li key={n} className="dsc-recipe__note">
                {n}
              </li>
            ))}
          </ul>
          {pills.some((p) => p.kind === "filter" || p.kind === "priority") ? (
            <p className="dsc-recipe__legend">
              <strong>Filter</strong> narrows which colleges qualify · <strong>Order</strong> sets how matching colleges are ordered.
            </p>
          ) : null}
        </>
      ) : (
        <p className="dsc-hint dsc-recipe__empty">
          Nothing is on yet, so colleges are listed A–Z. Pick a goal above or start the guided setup.
        </p>
      )}
      <p className="sr-only" role="status">
        {removed}
      </p>
    </section>
  );
}
