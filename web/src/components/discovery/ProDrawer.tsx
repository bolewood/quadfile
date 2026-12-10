"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * "All filters (Pro view)": every control at once in a slide-over drawer, so
 * the page itself never grows a sidebar. A native modal <dialog> gives focus
 * containment and Esc for free, and makes the page behind it inert. The
 * guided setup stays mounted behind it (so the page never jumps); every
 * control uses useId, so the two copies never share an id.
 */
export function ProDrawer({
  matchLine,
  onClose,
  children,
}: {
  matchLine: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  // Open once on mount; Esc asks the studio to unmount the drawer.
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (!d.open) d.showModal();
    const onCancel = (e: Event) => {
      e.preventDefault();
      closeRef.current();
    };
    d.addEventListener("cancel", onCancel);
    return () => {
      d.removeEventListener("cancel", onCancel);
      if (d.open) d.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="dsc-pro"
      aria-labelledby="dsc-pro-heading"
      onClick={(e) => {
        // A click on the backdrop (the dialog box itself, outside the sheet) closes it.
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dsc-pro__sheet">
        <div className="dsc-pro__head">
          <h2 id="dsc-pro-heading" className="dsc-pro__title serif">
            All filters (Pro view)
          </h2>
          <p className="dsc-pro__count nums" aria-live="polite">
            {matchLine}
          </p>
          <button type="button" className="cd-btn" onClick={onClose}>
            Done
          </button>
        </div>
        <div className="dsc-pro__body">{children}</div>
      </div>
    </dialog>
  );
}
