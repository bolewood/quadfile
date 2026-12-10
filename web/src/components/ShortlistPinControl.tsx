"use client";

import Link from "next/link";
import { useState } from "react";
import { trackShortlistOpen, trackShortlistPin, type ShortlistSurface } from "@/lib/shortlist-analytics";
import {
  MAX_PINS,
  SHORTLIST_VIEW_PATH,
  shortlistHref,
  toggleShortlistKey,
} from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

/**
 * "+ Add to shortlist" on a school page. It saves only this school's slug in
 * this browser (quadfile.shortlist.v1). The server renders the unpinned
 * state; the box has a fixed width and always reserves the second line, so
 * the saved state arriving after hydration never moves the page. The
 * confirmation under it appears only after a click.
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
  /** A past CDS year page: the confirmation says briefings use the latest figures. */
  historicalYear?: string | null;
  /** "stack" in a header aside; "row" as one compact line under a lead. */
  layout?: "stack" | "row";
}) {
  const keys = useShortlist();
  const n = keys.length;
  const pinned = keys.includes(schoolKey);
  const full = !pinned && n >= MAX_PINS;
  const [confirm, setConfirm] = useState<{ count: number } | null>(null);
  const [notice, setNotice] = useState("");

  function onClick() {
    if (full) {
      setConfirm(null);
      setNotice(`Your shortlist is full at ${MAX_PINS} schools. Remove one in Browse to add another.`);
      trackShortlistPin(surface, "full", n);
      return;
    }
    const res = toggleShortlistKey(schoolKey);
    trackShortlistPin(surface, res.action, res.keys.length);
    if (res.action === "pin") {
      setConfirm({ count: res.keys.length });
      setNotice("");
    } else if (res.action === "unpin") {
      setConfirm(null);
      setNotice(`Removed ${schoolName} from your shortlist.`);
    }
  }

  const line = full
    ? { href: SHORTLIST_VIEW_PATH, text: `Shortlist full (${MAX_PINS})` }
    : n === 0
      ? { href: "/browse", text: "Compare with other schools" }
      : { href: shortlistHref(n), text: `Your shortlist (${n})` };

  const yearNote = historicalYear ? ` Briefings use the latest figures, not ${historicalYear}.` : "";

  return (
    <div className={`cd-shortlist-pin${layout === "row" ? " cd-shortlist-pin--row" : ""}`} data-surface={surface}>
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
          {line.text} <span aria-hidden="true">→</span>
        </Link>
      </p>
      <p className="cd-shortlist-pin__note" role="status" aria-live="polite" data-testid="shortlist-pin-note">
        {confirm ? (
          confirm.count <= 1 ? (
            <>
              Added to your shortlist. Search above to add another, or{" "}
              <Link href="/browse" onClick={() => trackShortlistOpen(surface, confirm.count)}>
                open Browse →
              </Link>
              {yearNote}
            </>
          ) : (
            <>
              Added to your shortlist (<span className="nums">{confirm.count}</span>).{" "}
              <Link href={SHORTLIST_VIEW_PATH} onClick={() => trackShortlistOpen(surface, confirm.count)}>
                Open your side-by-side briefing →
              </Link>
              {yearNote}
            </>
          )
        ) : (
          notice
        )}
      </p>
    </div>
  );
}
