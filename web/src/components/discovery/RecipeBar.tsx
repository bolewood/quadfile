"use client";

import { useEffect, useRef, useState } from "react";

export interface RecipePill {
  id: string;
  label: string;
  kind?: "filter" | "priority" | "research";
}

/**
 * "Your search": active requirements (Must have), preferences (What matters most),
 * and optional AI notes grouped plainly without repetitive pill badges.
 * Removing a pill moves focus to the next pill (or All search options when none
 * remain), never to <body>.
 */
export function RecipeBar({
  pills,
  notes,
  pulse,
  mobileEditOpen,
  onToggleMobileEdit,
  onOpenAll,
  onRemove,
  onBlank,
}: {
  pills: readonly RecipePill[];
  notes: readonly string[];
  pulse: number;
  mobileEditOpen?: boolean;
  onToggleMobileEdit?: () => void;
  onOpenAll: () => void;
  onRemove: (id: string, label: string) => void;
  onBlank: () => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const allBtnRef = useRef<HTMLButtonElement>(null);
  const pending = useRef<{ index: number; count: number } | null>(null);
  const [removed, setRemoved] = useState("");
  const ids = pills.map((p) => p.id).join("|");

  useEffect(() => {
    const p = pending.current;
    if (p === null) return;
    pending.current = null;
    if (pills.length >= p.count) return;
    const btns = wrapRef.current?.querySelectorAll<HTMLButtonElement>("button.dsc-recipe__pill") ?? [];
    (btns[Math.min(p.index, btns.length - 1)] ?? allBtnRef.current)?.focus();
  }, [ids, pills.length]);

  const pulseClass = pulse > 0 ? (pulse % 2 ? " dsc-pulse-a" : " dsc-pulse-b") : "";
  const reqPills = pills.filter((p) => p.kind === "filter");
  const prefPills = pills.filter((p) => p.kind === "priority");
  const aiPills = pills.filter((p) => p.kind === "research");
  const orderedAll = [...reqPills, ...prefPills, ...aiPills];
  const indexOfId = (id: string) => orderedAll.findIndex((p) => p.id === id);

  const renderPill = (p: RecipePill, rolePrefix: string) => {
    const idx = indexOfId(p.id);
    return (
      <li key={p.id}>
        <button
          type="button"
          className={`dsc-recipe__pill${p.kind ? ` dsc-recipe__pill--${p.kind}` : ""}`}
          onClick={() => {
            pending.current = { index: idx, count: pills.length };
            setRemoved(`Removed ${p.label}.`);
            onRemove(p.id, p.label);
          }}
        >
          <span className="sr-only">{rolePrefix}: </span>
          <span>{p.label}</span>
          <span className="sr-only">, remove</span> <span aria-hidden="true">×</span>
        </button>
      </li>
    );
  };

  return (
    <section className={`dsc-recipe${pulseClass}`} aria-labelledby="dsc-recipe-heading">
      <div className="dsc-recipe__head">
        <h2 id="dsc-recipe-heading" className="dsc-recipe__title meta">
          Your search
        </h2>
        <div className="dsc-recipe__btns">
          {onToggleMobileEdit ? (
            <button
              type="button"
              className="cd-btn cd-btn--ghost dsc-recipe__edit-mobile"
              aria-expanded={Boolean(mobileEditOpen)}
              aria-controls="dsc-workbench"
              onClick={onToggleMobileEdit}
            >
              {mobileEditOpen ? "Hide editor" : "Edit search"}
            </button>
          ) : null}
          <button type="button" className="dsc-linkbtn" onClick={onOpenAll} ref={allBtnRef} aria-haspopup="dialog">
            All search options
          </button>
          <button type="button" className="dsc-linkbtn" onClick={onBlank}>
            Start over
          </button>
        </div>
      </div>

      {pills.length || notes.length ? (
        <div ref={wrapRef} className="dsc-recipe__groups">
          {reqPills.length ? (
            <div className="dsc-recipe__group">
              <span className="dsc-recipe__grouplabel">Must have:</span>
              <ul className="dsc-recipe__list" aria-label="Must-have requirements">
                {reqPills.map((p) => renderPill(p, "Must have"))}
              </ul>
            </div>
          ) : null}
          {prefPills.length || notes.length ? (
            <div className="dsc-recipe__group">
              <span className="dsc-recipe__grouplabel">What matters most:</span>
              <ul className="dsc-recipe__list" aria-label="What matters most">
                {prefPills.map((p) => renderPill(p, "What matters most"))}
                {notes.map((n) => (
                  <li key={n} className="dsc-recipe__note">
                    {n}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {aiPills.length ? (
            <div className="dsc-recipe__group">
              <span className="dsc-recipe__grouplabel">AI export topics:</span>
              <ul className="dsc-recipe__list" aria-label="Optional AI export topics">
                {aiPills.map((p) => renderPill(p, "AI export topic"))}
              </ul>
            </div>
          ) : null}
        </div>
      ) : (
        <p className="dsc-hint dsc-recipe__empty">
          No filters or preferences on yet — colleges are listed A–Z.
        </p>
      )}
      <p className="sr-only" role="status">
        {removed}
      </p>
    </section>
  );
}
