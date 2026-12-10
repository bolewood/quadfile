"use client";

import { useEffect, useRef, useState } from "react";

export interface RecipePill {
  id: string;
  label: string;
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
  const pending = useRef<number | null>(null);
  const [removed, setRemoved] = useState("");
  const ids = pills.map((p) => p.id).join("|");

  useEffect(() => {
    const i = pending.current;
    if (i === null) return;
    pending.current = null;
    const btns = listRef.current?.querySelectorAll<HTMLButtonElement>("button.dsc-recipe__pill") ?? [];
    (btns[Math.min(i, btns.length - 1)] ?? editRef.current)?.focus();
  }, [ids]);

  return (
    <section className="dsc-recipe" aria-labelledby="dsc-recipe-heading" data-pulse={pulse}>
      <div className="dsc-recipe__head">
        <h2 id="dsc-recipe-heading" className="dsc-recipe__title meta">
          Active recipe
        </h2>
        <p className="dsc-recipe__count nums" key={pulse} data-testid="dsc-recipe-count">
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
        <ul className="dsc-recipe__list" ref={listRef} aria-label="Active priorities and filters">
          {pills.map((p, i) => (
            <li key={p.id}>
              <button
                type="button"
                className="dsc-recipe__pill"
                onClick={() => {
                  pending.current = i;
                  setRemoved(`Removed ${p.label}.`);
                  onRemove(p.id, p.label);
                }}
              >
                {p.label}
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
      ) : (
        <p className="dsc-hint dsc-recipe__empty">
          Nothing is on yet, so colleges are listed A–Z. Pick a goal or answer the three questions above.
        </p>
      )}
      <p className="sr-only" role="status">
        {removed}
      </p>
    </section>
  );
}
