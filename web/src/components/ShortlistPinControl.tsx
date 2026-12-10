"use client";

import Link from "next/link";
import { useState, useSyncExternalStore } from "react";
import { trackShortlistOpen, trackShortlistPin, type ShortlistSurface } from "@/lib/shortlist-analytics";
import { MAX_PINS, SHORTLIST_VIEW_PATH, shortlistHref, toggleShortlistKey } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

const noopSubscribe = () => () => {};

/**
 * "+ Add to shortlist" on a school page. It saves only this school's slug in
 * this browser (quadfile.shortlist.v1). The server renders the unpinned
 * state; the box has a fixed width and every line it will ever show is
 * present from the server HTML (the link line, the optional past-year line),
 * so neither hydration nor a click moves the page. A click changes only the
 * text of the link line ("Added · Your shortlist (N) →"); screen readers hear
 * a sentence from a separate, empty-until-used status line.
 */
export function ShortlistPinControl({
  schoolKey,
  schoolName,
  surface,
  historicalYear = null,
  layout = "stack",
}: {
  schoolKey: string;
  schoolName: string;
  surface: Exclude<ShortlistSurface, "match" | "browse">;
  /** A past CDS year page: a quiet line says briefings use the latest figures. */
  historicalYear?: string | null;
  /** "stack" in a header aside; "row" as one compact line under a lead. */
  layout?: "stack" | "row";
}) {
  const keys = useShortlist();
  // False in the server HTML and the hydration render. A returning visitor's
  // control stays invisible until then (CSS, keyed on <html data-shortlist>),
  // so "+ Add to shortlist" never flashes before "✓ Shortlisted".
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const n = keys.length;
  const pinned = keys.includes(schoolKey);
  const full = !pinned && n >= MAX_PINS;
  // Pinned by a click in this tab. Shown only while still pinned, so an unpin
  // or clear in another tab drops "Added" at once.
  const [clicked, setClicked] = useState(false);
  const [notice, setNotice] = useState("");
  const justAdded = clicked && pinned;

  function onClick() {
    if (full) {
      setClicked(false);
      setNotice(`Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`);
      trackShortlistPin(surface, "full", n);
      return;
    }
    const res = toggleShortlistKey(schoolKey);
    trackShortlistPin(surface, res.action, res.keys.length);
    if (res.action === "pin") {
      setClicked(true);
      setNotice(`Added ${schoolName} to your shortlist (${res.keys.length}).`);
    } else if (res.action === "unpin") {
      setClicked(false);
      setNotice(`Removed ${schoolName} from your shortlist.`);
    } else {
      // Another tab filled the list between render and click.
      setClicked(false);
      setNotice(`Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`);
    }
  }

  const line = full
    ? { href: SHORTLIST_VIEW_PATH, text: `Shortlist full (${MAX_PINS})` }
    : n === 0
      ? { href: "/browse", text: "Compare with other schools" }
      : { href: shortlistHref(n), text: `Your shortlist (${n})` };

  return (
    <div
      className={`cd-shortlist-pin${layout === "row" ? " cd-shortlist-pin--row" : ""}`}
      data-surface={surface}
      data-ready={hydrated ? "" : undefined}
    >
      <button
        type="button"
        className={`cd-btn cd-shortlist-pin__btn${pinned ? "" : " cd-btn--ghost"}`}
        aria-pressed={pinned}
        aria-disabled={full || undefined}
        data-testid="shortlist-pin"
        onClick={onClick}
      >
        {pinned ? (
          <>
            <span aria-hidden="true">✓</span> Shortlisted
          </>
        ) : (
          <>
            <span aria-hidden="true">+</span> Add to shortlist
          </>
        )}
        <span className="sr-only">: {schoolName}</span>
      </button>
      <p className="cd-shortlist-pin__line mono">
        <Link
          href={line.href}
          data-testid="shortlist-pin-line"
          onClick={() => {
            if (n > 0) trackShortlistOpen(surface, n);
          }}
        >
          {justAdded ? <span className="cd-shortlist-pin__added" data-testid="shortlist-pin-added">{"Added · "}</span> : null}
          {line.text} <span aria-hidden="true">→</span>
        </Link>
      </p>
      {historicalYear ? (
        <p className="cd-shortlist-pin__year mono" data-testid="shortlist-pin-year">
          Briefings use latest figures, not {historicalYear}
        </p>
      ) : null}
      <p className="sr-only" role="status" aria-live="polite" data-testid="shortlist-pin-note">
        {notice}
      </p>
    </div>
  );
}
