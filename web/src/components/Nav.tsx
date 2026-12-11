"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type FocusEvent,
} from "react";
import { REPO_URL } from "@/lib/repo";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { HeaderSchoolSearch } from "./HeaderSchoolSearch";
import { CmdKCatalog } from "./CmdKCatalog";
import { HeaderLockup } from "./Lockup";
import { dataQualityLaunched } from "@/lib/data-quality";
import { trackEvent } from "@/lib/analytics";
import { PRIMARY_NAV_LINKS, isActive, secondaryNavLinks } from "@/lib/nav-links";
import { trackShortlistOpen } from "@/lib/shortlist-analytics";
import { BROWSE_VIEW_ATTR, SHORTLIST_HTML_ATTR, getShortlistSnapshot, shortlistHref } from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";

/** Click counts per nav link; the href is the only property. */
const navClicked = (href: string) => trackEvent("nav_link_clicked", { href });

const navLinkStyle = (active: boolean): CSSProperties => ({
  textDecoration: "none",
  color: active ? "var(--ink)" : "var(--ink-3)",
  paddingBottom: 2,
  borderBottom: active ? "1px solid var(--ink)" : "1px solid transparent",
});

// <html data-browse-view="shortlist"> is set by /browse while your own
// Shortlist Briefing is on screen. Server and hydration render: not set.
function subscribeBrowseView(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: [BROWSE_VIEW_ATTR] });
  return () => observer.disconnect();
}
const browseViewSnapshot = () => document.documentElement.getAttribute(BROWSE_VIEW_ATTR);
const browseViewServerSnapshot = () => null;

export function Nav() {
  const pathname = usePathname();
  // Empty on the server and during hydration, so the link appears only after
  // hydration for a returning family; it never shows for a first visit.
  const shortlistCount = useShortlist().length;
  // Keep <html data-shortlist> in step with the saved list after hydration
  // (the layout's pre-paint script sets it for the first frame).
  // Reads the live store, not the rendered count: the hydration render still
  // holds the server's empty list and must not drop the attribute.
  useEffect(() => {
    document.documentElement.toggleAttribute(SHORTLIST_HTML_ATTR, getShortlistSnapshot().length > 0);
  }, [shortlistCount]);
  const browseView = useSyncExternalStore(subscribeBrowseView, browseViewSnapshot, browseViewServerSnapshot);
  const onOwnBriefing = pathname === "/browse" && browseView === "shortlist";
  const secondaryLinks = secondaryNavLinks(dataQualityLaunched());
  const secondaryActive = secondaryLinks.some((l) => isActive(pathname, l.href, l.alsoActiveOn));

  const moreMenuId = useId();
  const moreRef = useRef<HTMLDivElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLUListElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  // Conditionally load the Popover API polyfill only in browsers without native support.
  useEffect(() => {
    if (typeof HTMLElement !== "undefined" && !Object.hasOwn(HTMLElement.prototype, "popover")) {
      void import("@oddbird/popover-polyfill");
    }
  }, []);

  const syncFallbackPosition = useCallback(() => {
    const trigger = moreTriggerRef.current;
    const menu = moreMenuRef.current;
    if (!trigger || !menu) return;
    if (typeof CSS !== "undefined" && CSS.supports("position-area", "block-end")) return;

    const triggerRect = trigger.getBoundingClientRect();
    const menuRect = menu.getBoundingClientRect();
    const gap = 10;
    const pad = 8;
    const fitsBelow = triggerRect.bottom + gap + menuRect.height <= window.innerHeight - pad;
    const top = fitsBelow
      ? Math.max(pad, triggerRect.bottom + gap)
      : Math.max(pad, triggerRect.top - gap - menuRect.height);
    const maxLeft = Math.max(pad, window.innerWidth - menuRect.width - pad);
    const left = Math.min(Math.max(pad, triggerRect.right - menuRect.width), maxLeft);
    menu.style.top = `${Math.round(top)}px`;
    menu.style.left = `${Math.round(left)}px`;
    menu.style.right = "auto";
  }, []);

  const clearFallbackPosition = useCallback(() => {
    const menu = moreMenuRef.current;
    if (!menu) return;
    menu.style.top = "";
    menu.style.left = "";
    menu.style.right = "";
  }, []);

  const closeMore = useCallback(() => {
    const menu = moreMenuRef.current as (HTMLUListElement & { hidePopover?: () => void }) | null;
    if (!menu) return;
    try {
      if (menu.matches(":popover-open") && typeof menu.hidePopover === "function") {
        menu.hidePopover();
      }
    } catch {
      // Ignore selector mismatch before polyfill initialization on legacy engines.
    }
    setMoreOpen(false);
    clearFallbackPosition();
  }, [clearFallbackPosition]);

  useEffect(() => {
    const menu = moreMenuRef.current;
    if (!menu) return;
    const onToggle = (event: Event) => {
      const nextOpen = (event as ToggleEvent).newState === "open";
      setMoreOpen(nextOpen);
      if (nextOpen) {
        syncFallbackPosition();
      } else {
        clearFallbackPosition();
      }
    };
    menu.addEventListener("toggle", onToggle);
    return () => menu.removeEventListener("toggle", onToggle);
  }, [syncFallbackPosition, clearFallbackPosition]);

  useEffect(() => {
    if (!moreOpen) return;
    if (typeof CSS !== "undefined" && CSS.supports("position-area", "block-end")) return;
    const onReposition = () => syncFallbackPosition();
    window.addEventListener("resize", onReposition, { passive: true });
    window.addEventListener("scroll", onReposition, { passive: true });
    return () => {
      window.removeEventListener("resize", onReposition);
      window.removeEventListener("scroll", onReposition);
    };
  }, [moreOpen, syncFallbackPosition]);

  useEffect(() => {
    closeMore();
  }, [pathname, closeMore]);

  const handleMoreBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      const next = event.relatedTarget;
      if (next instanceof Node && moreRef.current && !moreRef.current.contains(next)) {
        closeMore();
      }
    },
    [closeMore],
  );

  return (
    <nav
      style={{
        borderBottom: "1px solid var(--rule)",
        background: "var(--paper)",
      }}
    >
      <div
        className="mx-auto max-w-5xl cd-nav-row"
        style={{ padding: "18px 24px" }}
      >
        <Link href="/" className="cd-nav-home" style={{ textDecoration: "none" }}>
          <HeaderLockup />
        </Link>
        {pathname !== "/" ? <HeaderSchoolSearch /> : null}
        <div className="cd-nav-links">
          {/* No header button: the catalog keeps its global ⌘K / Ctrl+K shortcut. */}
          <CmdKCatalog />
          {PRIMARY_NAV_LINKS.map((l) => {
            // Your own Shortlist Briefing lives at /browse but is the
            // Shortlist (N) page: Browse steps back there.
            const active = isActive(pathname, l.href, l.alsoActiveOn) && !onOwnBriefing;
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active ? "page" : undefined}
                style={navLinkStyle(active)}
                className="nav-link"
                onClick={() => navClicked(l.href)}
              >
                {l.label}
              </Link>
            );
          })}
          {/* Always rendered, shown by CSS only while <html data-shortlist> is
              set (before first paint by the layout's script, then by the
              effect above), so the header never changes shape on hydration. */}
          <Link
            href={shortlistHref(shortlistCount)}
            className="nav-link cd-nav-shortlist"
            data-testid="nav-shortlist"
            aria-current={onOwnBriefing ? "page" : undefined}
            style={navLinkStyle(onOwnBriefing)}
            onClick={() => {
              trackShortlistOpen("nav", shortlistCount);
              navClicked(shortlistHref(shortlistCount));
            }}
          >
            Shortlist{" "}
            <span className="nums cd-nav-shortlist__n">{shortlistCount > 0 ? `(${shortlistCount})` : ""}</span>
          </Link>
          <div
            ref={moreRef}
            className="cd-nav-more"
            data-active={secondaryActive ? "true" : "false"}
            onBlur={handleMoreBlur}
          >
            <button
              ref={moreTriggerRef}
              type="button"
              className="cd-nav-more__trigger"
              popoverTarget={moreMenuId}
              popoverTargetAction="toggle"
              aria-expanded={moreOpen}
              aria-controls={moreMenuId}
              aria-current={secondaryActive ? "page" : undefined}
            >
              More
            </button>
            <ul
              ref={moreMenuRef}
              id={moreMenuId}
              popover="auto"
              className="cd-nav-more__panel"
            >
              {secondaryLinks.map((l) => {
                const active = isActive(pathname, l.href, l.alsoActiveOn);
                return (
                  <li key={l.href}>
                    <Link
                      href={l.href}
                      aria-current={active ? "page" : undefined}
                      onClick={() => {
                        navClicked(l.href);
                        closeMore();
                      }}
                    >
                      {l.label}
                    </Link>
                  </li>
                );
              })}
              <li>
                <a
                  href={REPO_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => {
                    navClicked(REPO_URL);
                    closeMore();
                  }}
                >
                  GitHub ↗
                </a>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </nav>
  );
}
