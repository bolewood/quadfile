"use client";

/**
 * One line after a shared list is adopted: what changed, and Undo when the
 * family replaced (or added to) a list they already had.
 */
export function AdoptedStatus({ text, onUndo }: { text: string; onUndo?: () => void }) {
  return (
    // Announced through the studio's always-present live region; this is the visible copy.
    <p className="dsc-shared dsc-shared--done" data-testid="dsc-adopted-status">
      {text}
      {onUndo ? (
        <>
          {" "}
          <button type="button" className="dsc-linkbtn" onClick={onUndo}>
            Undo
          </button>
        </>
      ) : null}
    </p>
  );
}

/**
 * Shown above the briefing toolbar when a `?schools=` link is not the saved
 * shortlist. The saved list is never overwritten by opening a link: the family
 * chooses to add, replace or save, or goes back to their own list.
 */
export function SharedListBanner({
  savedCount,
  onMerge,
  onReplace,
  onSave,
  onOpenSaved,
}: {
  savedCount: number;
  onMerge: () => void;
  onReplace: () => void;
  onSave: () => void;
  onOpenSaved: () => void;
}) {
  return (
    <section className="dsc-shared" aria-label="Shared list" data-testid="dsc-shared-banner">
      <p className="dsc-shared__text">
        You’re viewing a shared list.{" "}
        {savedCount > 0 ? (
          <>
            Your saved shortlist still has <span className="nums">{savedCount}</span>{" "}
            {savedCount === 1 ? "school" : "schools"}.
          </>
        ) : null}
      </p>
      <div className="dsc-shared__actions">
        {savedCount > 0 ? (
          <>
            <button type="button" className="dsc-linkbtn" onClick={onMerge}>
              Add these to my shortlist
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="dsc-linkbtn" onClick={onReplace}>
              Replace my <span className="nums">{savedCount}</span> with these
            </button>
            <span aria-hidden="true">·</span>
            <button type="button" className="dsc-linkbtn" onClick={onOpenSaved}>
              Open my shortlist (<span className="nums">{savedCount}</span>) <span aria-hidden="true">→</span>
            </button>
          </>
        ) : (
          <button type="button" className="dsc-linkbtn" onClick={onSave}>
            Save to my shortlist
          </button>
        )}
      </div>
    </section>
  );
}
