// The browser-local shortlist: the one thing Quadfile keeps between pages for
// a family building a college list. It holds school keys and nothing else
// (canonical slugs, or `unitid:<digits>` for a Discovery school without a
// Quadfile page). Priorities, groups, notes, scores and fit labels never go
// here. Nothing in this file talks to the network.
//
// Storage can fail (Safari private mode, a full quota, the server render), so
// every read and write is guarded and falls back to memory for the tab.
// No React here (server code imports these helpers); the hook is useShortlist
// in ./use-shortlist.

import retiredAliases from "@/data/school-redirects.json";

export const SHORTLIST_STORAGE_KEY = "quadfile.shortlist.v1";
export const SHORTLIST_CHANGED_EVENT = "quadfile:shortlist-changed";
export const MAX_PINS = 25;
export const SHORTLIST_MAX_AGE_DAYS = 180;
const MAX_AGE_MS = SHORTLIST_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

/** The briefing for the saved shortlist. History writes for your own list use this, never `?schools=`. */
export const SHORTLIST_VIEW_PATH = "/browse?view=shortlist";

/** Set on <html> before first paint when a saved shortlist exists, so the header reserves "Shortlist (N)". */
export const SHORTLIST_HTML_ATTR = "data-shortlist";

/** Set on <html> by /browse while your own Shortlist Briefing shows: the nav marks Shortlist (N) current. */
export const BROWSE_VIEW_ATTR = "data-browse-view";

/** CSS custom property holding the pre-paint count text, e.g. "(2)". */
export const SHORTLIST_COUNT_VAR = "--shortlist-n";

/**
 * Runs in <head> before first paint. The header always renders its Shortlist
 * link, hidden unless <html> carries data-shortlist, so a returning visitor's
 * header has its final shape from the first frame (on phones the link moves
 * the nav links to their own row). It also sets --shortlist-n ("(2)"), which
 * the empty count span shows until hydration fills in the same text, so the
 * count needs no reserved box. /browse reads the attribute too, to decide
 * whether ?view=shortlist hides Discover before paint. The hook re-syncs the
 * attribute after hydration, which also covers anything this check gets wrong.
 */
export const SHORTLIST_PREPAINT_SCRIPT = `try{var d=JSON.parse(localStorage.getItem(${JSON.stringify(SHORTLIST_STORAGE_KEY)})||"null"),r=document.documentElement;if(d&&d.v===1&&Array.isArray(d.keys)&&d.keys.length&&Date.now()-Date.parse(d.updatedAt)<=${SHORTLIST_MAX_AGE_DAYS}*864e5){r.setAttribute(${JSON.stringify(SHORTLIST_HTML_ATTR)},"");r.style.setProperty(${JSON.stringify(SHORTLIST_COUNT_VAR)},'"('+Math.min(d.keys.length,${MAX_PINS})+')"')}}catch(e){}`;

/** The server snapshot, and every empty read: one stable reference. */
export const EMPTY_KEYS: readonly string[] = Object.freeze([]);

const KEY_RE = /^(?:[a-z0-9-]+|unitid:\d+)$/;

type Redirect = { alias: string; school_id: string };

/**
 * Slugs resolved through the retired-alias list (the same file the server
 * redirects use), deduplicated in first-seen order. `unitid:` keys pass through.
 */
export function canonicalSlugs(slugs: readonly string[], redirects: readonly Redirect[]): string[] {
  const map = new Map(redirects.map((r) => [r.alias, r.school_id]));
  const out: string[] = [];
  for (const s of slugs) {
    const c = map.get(s) ?? s;
    if (!out.includes(c)) out.push(c);
  }
  return out;
}

export function isSlugKey(key: string): boolean {
  return !key.startsWith("unitid:");
}

/** Valid keys only, aliases resolved, deduplicated in order, capped at MAX_PINS. */
export function normalizeShortlistKeys(keys: readonly unknown[]): string[] {
  const valid = keys.filter((k): k is string => typeof k === "string" && KEY_RE.test(k));
  return canonicalSlugs(valid, retiredAliases as Redirect[]).slice(0, MAX_PINS);
}

// ---------------------------------------------------------------------------
// Raw storage with a memory fallback
// ---------------------------------------------------------------------------

let memoryRaw: string | null = null;
// Set after the first failed read or write. A failed setItem can leave getItem
// returning the old value, so from then on this tab trusts memory only.
let memoryOnly = false;

function storage(): Storage | null {
  try {
    const w = (globalThis as { window?: Window }).window;
    return w?.localStorage ?? null;
  } catch {
    return null;
  }
}

function readRaw(): string | null {
  if (memoryOnly) return memoryRaw;
  const s = storage();
  if (!s) return memoryRaw;
  try {
    return s.getItem(SHORTLIST_STORAGE_KEY);
  } catch {
    memoryOnly = true;
    return memoryRaw;
  }
}

function writeRaw(raw: string | null): void {
  memoryRaw = raw;
  if (memoryOnly) return;
  const s = storage();
  if (!s) return;
  try {
    if (raw === null) s.removeItem(SHORTLIST_STORAGE_KEY);
    else s.setItem(SHORTLIST_STORAGE_KEY, raw);
  } catch {
    memoryOnly = true;
  }
}

function emitChange(): void {
  try {
    const w = (globalThis as { window?: Window }).window;
    w?.dispatchEvent(new Event(SHORTLIST_CHANGED_EVENT));
  } catch {
    // A missing event target never blocks a pin.
  }
}

/** Test hook: forget the memory fallback between cases. */
export function resetShortlistMemoryForTests(): void {
  memoryRaw = null;
  memoryOnly = false;
  lastRaw = undefined;
  lastKeys = EMPTY_KEYS;
}

// ---------------------------------------------------------------------------
// Parse
// ---------------------------------------------------------------------------

type Parsed = { keys: string[]; valid: boolean };

function parse(raw: string | null, now: number): Parsed {
  if (raw === null) return { keys: [], valid: true };
  try {
    const data = JSON.parse(raw) as { v?: unknown; keys?: unknown; updatedAt?: unknown };
    if (!data || data.v !== 1 || !Array.isArray(data.keys) || typeof data.updatedAt !== "string") {
      return { keys: [], valid: false };
    }
    const at = Date.parse(data.updatedAt);
    if (!Number.isFinite(at) || now - at > MAX_AGE_MS) return { keys: [], valid: false };
    return { keys: normalizeShortlistKeys(data.keys), valid: true };
  } catch {
    return { keys: [], valid: false };
  }
}

// ---------------------------------------------------------------------------
// Public read and write helpers
// ---------------------------------------------------------------------------

/** The saved shortlist, canonical. Malformed or expired storage is cleared. */
export function readShortlist(now: number = Date.now()): string[] {
  const raw = readRaw();
  const parsed = parse(raw, now);
  if (!parsed.valid) writeRaw(null);
  return parsed.keys;
}

/** Save `keys` (normalized); an empty list clears storage. Returns what was saved. */
export function writeShortlist(keys: readonly string[], now: number = Date.now()): string[] {
  const next = normalizeShortlistKeys(keys);
  writeRaw(next.length ? JSON.stringify({ v: 1, keys: next, updatedAt: new Date(now).toISOString() }) : null);
  emitChange();
  return next;
}

export function clearShortlist(): void {
  writeRaw(null);
  emitChange();
}

function canonicalKey(key: string): string {
  return normalizeShortlistKeys([key])[0] ?? key;
}

export function addToShortlist(key: string): { added: boolean; full: boolean; keys: string[] } {
  const keys = readShortlist();
  const k = canonicalKey(key);
  if (!KEY_RE.test(k) || keys.includes(k)) return { added: false, full: false, keys };
  if (keys.length >= MAX_PINS) return { added: false, full: true, keys };
  return { added: true, full: false, keys: writeShortlist([...keys, k]) };
}

export function removeFromShortlist(key: string): string[] {
  const k = canonicalKey(key);
  return writeShortlist(readShortlist().filter((p) => p !== k));
}

export function toggleShortlistKey(key: string): { action: "pin" | "unpin" | "full"; keys: string[] } {
  const k = canonicalKey(key);
  if (readShortlist().includes(k)) return { action: "unpin", keys: removeFromShortlist(k) };
  const res = addToShortlist(k);
  return { action: res.full ? "full" : "pin", keys: res.keys };
}

/** Keep the saved order and append new keys until the cap; `dropped` counts the ones that didn't fit. */
export function mergeShortlistKeys(incoming: readonly string[]): { keys: string[]; dropped: number } {
  const keys = readShortlist();
  const fresh = normalizeShortlistKeys(incoming).filter((k) => !keys.includes(k));
  const room = Math.max(0, MAX_PINS - keys.length);
  return { keys: writeShortlist([...keys, ...fresh.slice(0, room)]), dropped: Math.max(0, fresh.length - room) };
}

export function replaceShortlistKeys(incoming: readonly string[]): string[] {
  return writeShortlist(incoming);
}

/**
 * Whether a `?schools=` link is the saved list: the same schools with a
 * Quadfile page, in any order. Only slug keys can be in a link, so the saved
 * `unitid:` keys are left out of the comparison. An empty side never matches.
 */
export function sameShortlistSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = normalizeShortlistKeys(a).filter(isSlugKey);
  const sb = normalizeShortlistKeys(b).filter(isSlugKey);
  if (!sa.length || sa.length !== sb.length) return false;
  const set = new Set(sb);
  return sa.every((k) => set.has(k));
}

/** Where "Your shortlist (N)" goes: one school opens Discover with it in the tray; two or more open the briefing. */
export function shortlistHref(count: number): string {
  return count >= 2 ? SHORTLIST_VIEW_PATH : "/browse";
}

// ---------------------------------------------------------------------------
// External store for useSyncExternalStore
// ---------------------------------------------------------------------------

let lastRaw: string | null | undefined;
let lastKeys: readonly string[] = EMPTY_KEYS;

/** Same array reference until the stored string changes (no render loops). */
export function getShortlistSnapshot(): readonly string[] {
  const raw = readRaw();
  if (raw === lastRaw) return lastKeys;
  const parsed = parse(raw, Date.now());
  if (!parsed.valid) writeRaw(null);
  lastRaw = parsed.valid ? raw : readRaw();
  lastKeys = parsed.keys.length ? parsed.keys : EMPTY_KEYS;
  return lastKeys;
}

export function getShortlistServerSnapshot(): readonly string[] {
  return EMPTY_KEYS;
}

/** Same-tab writes and other tabs' writes both notify. */
export function subscribeShortlist(onChange: () => void): () => void {
  const w = (globalThis as { window?: Window }).window;
  if (!w?.addEventListener) return () => {};
  const onStorage = (e: Event) => {
    const key = (e as StorageEvent).key;
    if (key === SHORTLIST_STORAGE_KEY || key === null) onChange();
  };
  w.addEventListener(SHORTLIST_CHANGED_EVENT, onChange);
  w.addEventListener("storage", onStorage);
  return () => {
    w.removeEventListener(SHORTLIST_CHANGED_EVENT, onChange);
    w.removeEventListener("storage", onStorage);
  };
}
