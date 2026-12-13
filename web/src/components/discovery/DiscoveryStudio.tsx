"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { readSchoolsFromSearch } from "@/lib/browse-schools";
import {
  priorityChangedPayload,
  schoolOpenedPayload,
  sharedViewPayload,
  shortlistOpenPayload,
  shortlistPinPayload,
  trackDiscovery,
} from "@/lib/discovery-analytics";
import {
  SHORTLIST_VIEW_PATH,
  BROWSE_VIEW_ATTR,
  clearShortlist,
  getShortlistSnapshot,
  mergeShortlistKeys,
  normalizeShortlistKeys,
  readShortlist,
  removeFromShortlist,
  replaceShortlistKeys,
  sameShortlistSet,
  shortlistHref,
  toggleShortlistKey,
  writeShortlist,
} from "@/lib/shortlist-storage";
import { useShortlist } from "@/lib/use-shortlist";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import { BALANCED_MAX_SELECTIVE, TOP_N, activeAxes, isSelective, rankSchools } from "@/lib/discovery-ranker";
import {
  MAX_PINS,
  SHOW_MORE_STEPS,
  activePriorityCount,
  activeRecipe,
  admitBucket,
  blankSettings,
  briefingPath,
  defaultTableSort,
  dropOrphanWeights,
  isDefaultSort,
  isSlugKey,
  majorCaveats,
  moveKey,
  presetById,
  resultsSummary,
  shortlistKey,
  visibleRows,
  type MoveAction,
  type PresetId,
  type StudioSettings,
  type TableSortKey,
} from "@/lib/discovery-ui";
import type { ConceptInfo, DiscoverySchool } from "@/lib/discovery-types";
import { RESEARCH_TOPICS } from "./AiPromptStudio";
import { AlsoAskPanel } from "./AlsoAskPanel";
import { FilterPanel } from "./FilterPanel";
import { GuidedWizard } from "./GuidedWizard";
import { PriorityPanel } from "./PriorityPanel";
import { ProDrawer } from "./ProDrawer";
import { QuickAdd } from "./QuickAdd";
import { RecipeBar, type RecipePill } from "./RecipeBar";
import { ResultCard } from "./ResultCard";
import { DEFAULT_SORT_DIR, ResultsTable, type SortDir } from "./ResultsTable";
import { AdoptedStatus, SharedListBanner } from "./SharedListBanner";
import { ShortlistBriefing, type BriefingEntry } from "./ShortlistBriefing";
import { ShortlistTray } from "./ShortlistTray";
import { StarterPresets } from "./StarterPresets";
import { useDataset } from "./useDiscoveryData";

export interface DiscoveryStudioProps {
  coreUrl: string;
  extendedUrl: string;
  concepts: ConceptInfo[];
  coreCount: number;
  brandColors?: Record<string, string[]>;
}

type Mode = "discover" | "briefing";

const JOURNEY = [
  { title: "Pick a goal or answer 3 quick questions", body: "Your choices reorder every four-year college right away." },
  { title: "Add 3–10 favorites to your shortlist", body: "Use + Add to shortlist on any college you like." },
  { title: "Export a briefing or a custom AI deck", body: "A printable briefing and a prompt for your own AI." },
];

/**
 * Replays the short "gears turning" highlight without remounting anything:
 * each goal or guided Done flips between two identical animations, so the
 * browser starts the animation again on the same elements.
 */
const pulseClass = (pulse: number) => (pulse > 0 ? (pulse % 2 ? " dsc-pulse-a" : " dsc-pulse-b") : "");

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Only the group picks differ: the one manual edit that keeps "students like me" selected. */
function onlyGroupsChanged(a: StudioSettings, b: StudioSettings): boolean {
  const { groups: _ga, ...wa } = a.weights;
  const { groups: _gb, ...wb } = b.weights;
  return JSON.stringify(wa) === JSON.stringify(wb) && JSON.stringify(a.filters) === JSON.stringify(b.filters) && a.selectivity === b.selectivity;
}

/**
 * PRD 049 /browse. Mode 1 (Discover) orders the static federal dataset by the
 * family’s priorities, entirely in this tab. Mode 2 (Shortlist Briefing) shows
 * pinned schools or a `?schools=` link side by side. Priorities, groups and
 * notes live only in React state: the URL carries school slugs and nothing else.
 */
export function DiscoveryStudio({ coreUrl, extendedUrl, concepts, coreCount, brandColors }: DiscoveryStudioProps) {
  // The server renders Discovery (so /browse has its heading and controls in
  // the HTML); a `?schools=` link switches to the briefing before first paint.
  const [mode, setMode] = useState<Mode>("discover");
  const [settings, setSettings] = useState<StudioSettings>(blankSettings);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [panelKey, setPanelKey] = useState(0);
  const [excludeSpecialty, setExcludeSpecialty] = useState(true);
  const [view, setView] = useState<"cards" | "table">("cards");
  // The Table sort, remembered with the ordering it was chosen under: when the
  // list flips between priority order and A–Z, the table falls back to that
  // view's default instead of keeping a stale "#" sort.
  const [tableSort, setTableSort] = useState<{ key: TableSortKey; dir: SortDir; ordered: boolean }>({
    ...defaultTableSort(false),
    ordered: false,
  });
  const [shown, setShown] = useState<number>(SHOW_MORE_STEPS[0]);
  // The saved shortlist (quadfile.shortlist.v1): school keys only, shared with
  // school pages and /match. A `?schools=` link that isn't the saved list is
  // a shared view: it lives in `shared` (this tab's memory) and never touches
  // storage until the family adopts it from the banner.
  const stored = useShortlist();
  const [shared, setShared] = useState<string[] | null>(null);
  const pins: readonly string[] = shared ?? stored;
  // After a shared list is adopted: one visible line saying what changed, with
  // Undo (restore the saved list and return to the shared view) when it
  // changed a list the family already had.
  const [adopted, setAdopted] = useState<{ text: string; undo: { saved: string[]; shared: string[] } | null } | null>(null);
  const briefingHeadingRef = useRef<HTMLHeadingElement>(null);
  // Set when a banner action removes the focused button: focus the briefing
  // heading once the new view has rendered (WCAG 2.4.3).
  const [focusHeading, setFocusHeading] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  // Personal notes: in-tab memory only (never stored, never in the URL, never
  // sent). Held here so going back to Discovery to pin one more school keeps them.
  const [notes, setNotes] = useState("");
  const [pinNotice, setPinNotice] = useState("");
  const [coreWanted, setCoreWanted] = useState(false);
  // Guided setup starts folded on every screen (a slim bar under the goals),
  // so the server HTML and the hydrated page match and nothing jumps; the
  // family opens it with Start guided setup.
  const [wizardOpen, setWizardOpen] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [proOpen, setProOpen] = useState(false);
  // Bumped by a starter goal or guided Done: replays the results highlight.
  const [pulse, setPulse] = useState(0);
  const proButtonRef = useRef<HTMLButtonElement>(null);
  const wizardRef = useRef<HTMLDivElement>(null);
  const recipeRef = useRef<HTMLDivElement>(null);
  // Set by "I already have a list" and by removing the last pinned school:
  // focus the quick-add box once it exists and is enabled.
  const [focusQuickAdd, setFocusQuickAdd] = useState(false);
  const quickAddRef = useRef<HTMLInputElement>(null);

  // One decision from the URL, used on load, on Back/Forward, after a banner
  // action and for header links to this page:
  //   ?schools=…           the saved list (same schools) → your briefing;
  //                        anything else → a shared view, storage untouched
  //   ?view=shortlist      your briefing, or Discover when nothing is saved
  //   (nothing)            Discover, with the saved schools in the tray
  const applyUrl = useCallback(() => {
    const search = window.location.search;
    const linked = normalizeShortlistKeys(readSchoolsFromSearch(search));
    const saved = readShortlist();
    setAdopted(null);
    if (linked.length) {
      setShared(sameShortlistSet(linked, saved) ? null : linked);
      setMode("briefing");
      return;
    }
    setShared(null);
    if (new URLSearchParams(search).get("view") === "shortlist") {
      if (saved.length) {
        setMode("briefing");
        return;
      }
      window.history.replaceState(null, "", "/browse");
    }
    // Back from a briefing can land here before the idle load has run, so
    // Discovery asks for its data itself.
    setMode("discover");
    setCoreWanted(true);
  }, []);

  // Decide the mode from the URL once, after hydration and before paint (the
  // page is ISR, so the server never sees the query). The core file is not
  // requested until this has run, so a briefing link never waits on it.
  useLayoutEffect(() => {
    applyUrl();
    // The page's pre-paint script hid the studio for briefing links; the mode
    // is now decided, so hand rendering back to React.
    document.getElementById("dsc-deeplink-style")?.remove();
    window.addEventListener("popstate", applyUrl);
    return () => window.removeEventListener("popstate", applyUrl);
  }, [applyUrl]);

  // Fast path: in the briefing, the Common Data Set comparison renders first
  // and the 580 KB federal file loads once the browser is idle.
  useEffect(() => {
    if (mode !== "briefing" || coreWanted) return;
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback && w.cancelIdleCallback) {
      const id = w.requestIdleCallback(() => setCoreWanted(true));
      return () => w.cancelIdleCallback!(id);
    }
    const t = window.setTimeout(() => setCoreWanted(true), 300);
    return () => window.clearTimeout(t);
  }, [mode, coreWanted]);

  const core = useDataset(coreUrl, coreWanted);
  const wantExtended = (mode === "discover" && !excludeSpecialty) || mode === "briefing";
  const extended = useDataset(extendedUrl, wantExtended && coreWanted);

  const universe = useMemo<DiscoverySchool[] | null>(() => {
    if (!core.schools) return null;
    if (excludeSpecialty || !extended.schools) return core.schools;
    return [...core.schools, ...extended.schools];
  }, [core.schools, extended.schools, excludeSpecialty]);

  const byKey = useMemo(() => {
    const m = new Map<string, DiscoverySchool>();
    for (const s of [...(core.schools ?? []), ...(extended.schools ?? [])]) m.set(shortlistKey(s), s);
    return m;
  }, [core.schools, extended.schools]);

  useEffect(() => {
    if (!focusQuickAdd || mode !== "discover" || !universe) return;
    const el = quickAddRef.current;
    if (!el || el.disabled) return;
    el.scrollIntoView({ block: "center" });
    el.focus();
    setFocusQuickAdd(false);
  }, [focusQuickAdd, mode, universe]);

  const { filters, weights, selectivity } = settings;
  const ordered = activeAxes(weights, filters).length > 0;
  const ranked = useMemo(
    () => (universe ? rankSchools(universe, filters, weights, selectivity) : []),
    [universe, filters, weights, selectivity],
  );
  const bracket = weights.netPriceBracket;
  const sort = tableSort.ordered === ordered ? { key: tableSort.key, dir: tableSort.dir } : defaultTableSort(ordered);
  // A custom Table sort reorders the whole matching list before the cut.
  const customSort = view === "table" && !isDefaultSort(sort, ordered) ? sort : null;
  const visible = visibleRows(ranked, shown, customSort, bracket);
  const selectiveInTop = ranked.slice(0, TOP_N).filter((r) => isSelective(r.school)).length;
  const capActive = !customSort && selectivity === "balanced" && ordered && selectiveInTop >= BALANCED_MAX_SELECTIVE;
  const summary = universe
    ? resultsSummary(ranked.length, Math.min(shown, ranked.length), selectivity, ordered, customSort ? { ...customSort, bracket } : null)
    : core.status === "error"
      ? "Couldn’t load the college data."
      : "Loading colleges…";
  const caveats = majorCaveats(filters.majors, concepts);

  // Manual control edits only. Presets and Start blank never send the counter:
  // each preset switches on a distinctive number of priorities, so a count
  // sent right after one would identify the starter (and the international
  // preset is a community group).
  const update = (patch: Partial<StudioSettings>) => {
    const next = dropOrphanWeights(settings, { ...settings, ...patch });
    const before = activePriorityCount(settings.weights, settings.filters);
    const after = activePriorityCount(next.weights, next.filters);
    setSettings(next);
    setShown(SHOW_MORE_STEPS[0]);
    // A manual edit leaves the starter goal behind, except picking the groups
    // that "Strong outcomes for students like me" asks for.
    if (preset !== null && !(preset === "outcomes_for_me" && onlyGroupsChanged(settings, next))) setPreset(null);
    if (after !== before) trackDiscovery("discovery_priority_changed", priorityChangedPayload(after));
  };

  function applyPreset(id: PresetId) {
    const p = presetById(id);
    const next = p.settings();
    setSettings(next);
    // A fresh start drops any earlier Table sort, so an old Net price sort
    // never resurfaces when the ordering flips back.
    const nextOrdered = activeAxes(next.weights, next.filters).length > 0;
    setTableSort({ ...defaultTableSort(nextOrdered), ordered: nextOrdered });
    setPreset(id);
    // A goal is a fresh start: no AI research topics or wider school list
    // carried over from before, so no stale pill survives it.
    setChecklist([]);
    setExcludeSpecialty(true);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
    setWizardOpen(false);
    setPulse((n) => n + 1);
  }

  function startBlank() {
    setSettings(blankSettings());
    setTableSort({ ...defaultTableSort(false), ordered: false });
    setPreset(null);
    setChecklist([]);
    setExcludeSpecialty(true);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
  }

  // "Gears turning": after a starter goal or guided Done, bring the recipe and
  // count into view when they are off screen (smoothly unless motion is reduced).
  useEffect(() => {
    if (pulse === 0) return;
    const el = recipeRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.top > window.innerHeight * 0.6) {
      el.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
    }
  }, [pulse]);

  function wizardDone() {
    setWizardOpen(false);
    setPulse((n) => n + 1);
  }

  function editControls() {
    setProOpen(false);
    setWizardOpen(true);
    window.requestAnimationFrame(() => {
      wizardRef.current?.scrollIntoView({ block: "start", behavior: reducedMotion() ? "auto" : "smooth" });
      wizardRef.current?.querySelector<HTMLButtonElement>(".dsc-wizard__stepbtn[aria-current='step']")?.focus({ preventScroll: true });
    });
  }

  function closePro() {
    setProOpen(false);
    window.requestAnimationFrame(() => proButtonRef.current?.focus());
  }

  // A pill in the Active recipe: priorities and filters go through update()
  // (a manual edit); research topics and the specialty toggle are tab state.
  function removeRecipe(id: string) {
    if (id.startsWith("ai:")) {
      setChecklist((cur) => cur.filter((c) => `ai:${c}` !== id));
      return;
    }
    if (id === "universe") {
      setExcludeSpecialty(true);
      setShown(SHOW_MORE_STEPS[0]);
      return;
    }
    const item = activeRecipe(settings, concepts).find((r) => r.id === id);
    if (item) update(item.remove(settings));
  }

  // Empty results: clear the filters (and the custom admit-band text inside
  // FilterPanel, hence the remount) but keep the priorities.
  function resetFilters() {
    const blank = blankSettings();
    setSettings((cur) => ({ ...cur, filters: { ...blank.filters }, selectivity: blank.selectivity }));
    setExcludeSpecialty(true);
    setPreset(null);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
  }

  function onSort(key: TableSortKey) {
    setTableSort(() => {
      const next =
        sort.key === key ? { key, dir: (sort.dir === "asc" ? "desc" : "asc") as SortDir } : { key, dir: DEFAULT_SORT_DIR[key] };
      return { ...next, ordered };
    });
  }

  // Discover always edits the saved list (a shared view is only ever a briefing).
  function onTogglePin(s: DiscoverySchool) {
    const res = toggleShortlistKey(shortlistKey(s));
    trackDiscovery("shortlist_pin", shortlistPinPayload("browse", res.action, res.keys.length));
    if (res.action === "full") {
      setPinNotice(`Your shortlist is full at ${MAX_PINS} schools.`);
      return;
    }
    setPinNotice(
      res.action === "pin" ? `Added ${s.name}. ${res.keys.length} on your shortlist.` : `Removed ${s.name} from your shortlist.`,
    );
  }

  // From the shortlist bar: announce it, and when the bar is about to vanish
  // move focus to the quick-add box rather than letting it fall to <body>.
  function unpinKey(key: string) {
    const next = removeFromShortlist(key);
    const label = byKey.get(key)?.name ?? key;
    setPinNotice(`Removed ${label}. ${next.length} on your shortlist.`);
    if (next.length === 0) setFocusQuickAdd(true);
    trackDiscovery("shortlist_pin", shortlistPinPayload("browse", "unpin", next.length));
  }

  // "Clear shortlist on this device": forget the saved list in this browser.
  function clearDevice() {
    clearShortlist();
    setPinNotice("Cleared your shortlist on this device.");
    setFocusQuickAdd(true);
    if (mode === "briefing") backToDiscovery();
  }

  const slugPins = pins.filter(isSlugKey);

  // Your own list opens as ?view=shortlist, so Back from a school page (where
  // the list may have grown) still reads as yours, not as a shared link.
  function openBriefing() {
    if (!pins.length) return;
    trackDiscovery("shortlist_open", shortlistOpenPayload("browse", pins.length));
    window.history.pushState(null, "", SHORTLIST_VIEW_PATH);
    setMode("briefing");
    window.scrollTo({ top: 0 });
  }

  function backToDiscovery() {
    window.history.pushState(null, "", "/browse");
    setShared(null);
    setAdopted(null);
    setMode("discover");
    setCoreWanted(true);
    window.scrollTo({ top: 0 });
  }

  // Next's router state for this prerendered page does not change on our own
  // history writes, so a header link to /browse or /browse?view=shortlist
  // (Browse, Shortlist (N)) can be a no-op and leave the wrong view on screen.
  // A plain click on either does it here instead. Window capture runs before
  // React's Link handler.
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== "/browse" || url.hash) return;
      const toView = url.search === "?view=shortlist";
      if (url.search && !toView) return;
      // Already showing what the link asks for: plain /browse on Discover, or
      // Shortlist (N) on your own briefing. Prevent the router's no-op push so
      // History gets no duplicate entry; the link's own click handlers
      // (analytics) still run.
      const already = toView ? mode === "briefing" && shared === null : mode === "discover";
      if (!toView && already) return;
      e.preventDefault();
      if (already) return;
      // No stopPropagation: Next's <Link> skips navigation when the event is
      // defaultPrevented, and the nav's onClick analytics must still fire.
      window.history.pushState(null, "", toView ? SHORTLIST_VIEW_PATH : "/browse");
      applyUrl();
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [mode, shared, applyUrl]);

  // Your own briefing is the nav's "Shortlist (N)" page: mark it on <html> so
  // the header underlines Shortlist, not Browse. Cleared on Discover, on a
  // shared view and when /browse unmounts.
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (mode === "briefing" && shared === null) root.setAttribute(BROWSE_VIEW_ATTR, "shortlist");
    else root.removeAttribute(BROWSE_VIEW_ATTR);
    return () => root.removeAttribute(BROWSE_VIEW_ATTR);
  }, [mode, shared]);

  // Your briefing emptied from another tab or page: return to Discover.
  useEffect(() => {
    // The live store, not the rendered list (the hydration render is empty).
    if (mode === "briefing" && shared === null && getShortlistSnapshot().length === 0) {
      window.history.replaceState(null, "", "/browse");
      setMode("discover");
      setCoreWanted(true);
    }
  }, [mode, shared, stored.length]);

  // Edits in the briefing: a shared view changes only this tab's copy (and its
  // link); your own list writes through to the saved shortlist.
  function setBriefingPins(next: string[]) {
    if (!next.length) {
      if (shared === null) writeShortlist([]);
      backToDiscovery();
      return;
    }
    if (shared !== null) {
      setShared(next);
      window.history.replaceState(null, "", briefingPath(next));
      return;
    }
    writeShortlist(next);
    if (window.location.search !== "?view=shortlist") window.history.replaceState(null, "", SHORTLIST_VIEW_PATH);
  }

  // Removing a school inside the Common Data Set comparison removes its pin.
  function onBriefingSchoolsChange(nextSlugs: string[]) {
    setBriefingPins(pins.filter((k) => !isSlugKey(k) || nextSlugs.includes(k)));
  }

  // Removing a row from the federal table works for every school, including
  // those without a Quadfile page (which the comparison below can't show).
  function onBriefingRemove(key: string, label: string) {
    const next = pins.filter((k) => k !== key);
    setPinNotice(`Removed ${label}. ${next.length} on ${shared !== null ? "this list" : "your shortlist"}.`);
    if (shared === null) trackDiscovery("shortlist_pin", shortlistPinPayload("browse", "unpin", next.length));
    // The last removal returns to Discovery: focus the quick-add box there,
    // as unpinning the last school from the bar does.
    if (!next.length) setFocusQuickAdd(true);
    setBriefingPins(next);
  }

  // The shared-list banner. Adopting a shared list switches to your own
  // briefing; "Open my shortlist" leaves the shared view.
  function adoptShared(action: "merge" | "replace" | "save") {
    if (shared === null) return;
    const prior = readShortlist();
    const sharedCopy = [...shared];
    let saved: string[];
    let dropped = 0;
    if (action === "merge") {
      const res = mergeShortlistKeys(shared);
      saved = res.keys;
      dropped = res.dropped;
    } else {
      saved = replaceShortlistKeys(shared);
    }
    trackDiscovery("shortlist_shared_view", sharedViewPayload(action));
    setShared(null);
    window.history.replaceState(null, "", SHORTLIST_VIEW_PATH);
    const s = (n: number) => `${n} ${n === 1 ? "school" : "schools"}`;
    const overflow = dropped ? ` ${dropped} didn’t fit under the ${MAX_PINS}-school limit.` : "";
    const text =
      action === "merge"
        ? `Added to your shortlist (now ${s(saved.length)}).${overflow}`
        : prior.length
          ? `Replaced your ${prior.length} saved ${prior.length === 1 ? "school" : "schools"} with these ${saved.length}.`
          : `Saved ${s(saved.length)} as your shortlist.`;
    setAdopted({ text, undo: prior.length ? { saved: prior, shared: sharedCopy } : null });
    setPinNotice(text);
    setFocusHeading(true);
  }

  // Undo an adoption: the saved list goes back as it was, and the shared list
  // is on screen again with its banner.
  function undoAdopt() {
    const undo = adopted?.undo;
    if (!undo) return;
    writeShortlist(undo.saved);
    setShared(undo.shared);
    setAdopted(null);
    window.history.replaceState(null, "", briefingPath(undo.shared));
    setPinNotice(`Undone. Your saved shortlist is back to ${undo.saved.length} ${undo.saved.length === 1 ? "school" : "schools"}.`);
    setFocusHeading(true);
  }

  function openSaved() {
    const savedCount = stored.length;
    trackDiscovery("shortlist_shared_view", sharedViewPayload("back"));
    window.history.pushState(null, "", shortlistHref(savedCount));
    applyUrl();
    window.scrollTo({ top: 0 });
    // One saved school opens Discover (a briefing needs two): focus the
    // quick-add box there; otherwise the briefing heading.
    if (savedCount < 2) setFocusQuickAdd(true);
    else setFocusHeading(true);
  }

  useEffect(() => {
    if (!focusHeading || mode !== "briefing") return;
    setFocusHeading(false);
    briefingHeadingRef.current?.focus({ preventScroll: true });
  }, [focusHeading, mode, shared, adopted]);

  // Reorder from the briefing table: pins, the URL (replaceState), the
  // comparison's #1 anchor, the CSV and the prompt all follow `pins`.
  function onBriefingMove(key: string, action: MoveAction) {
    const visible = pins.filter((k) => byKey.has(k));
    setBriefingPins(moveKey(pins, visible, key, action));
  }

  const openSchool = (s: DiscoverySchool) => trackDiscovery("discovery_school_opened", schoolOpenedPayload(admitBucket(s)));

  const pinnedItems = pins.map((k) => ({ key: k, name: byKey.get(k)?.name ?? k }));

  if (mode === "briefing") {
    const entries: BriefingEntry[] = pins.map((k) => ({ key: k, school: byKey.get(k) ?? null }));
    return (
      <>
        <p className="sr-only" role="status" aria-live="polite">
          {pinNotice}
        </p>
        <ShortlistBriefing
          entries={entries}
          slugs={slugPins}
          status={core.status}
          onRetry={core.retry}
          weights={weights}
          checklist={checklist}
          notes={notes}
          onNotesChange={setNotes}
          brandColors={brandColors}
          onBack={backToDiscovery}
          onSchoolsChange={onBriefingSchoolsChange}
          onRemove={onBriefingRemove}
          onMove={onBriefingMove}
          onChecklistChange={setChecklist}
          isShared={shared !== null}
          headingRef={briefingHeadingRef}
          banner={
            shared !== null ? (
              <SharedListBanner
                savedCount={stored.length}
                onMerge={() => adoptShared("merge")}
                onReplace={() => adoptShared("replace")}
                onSave={() => adoptShared("save")}
                onOpenSaved={openSaved}
              />
            ) : adopted ? (
              <AdoptedStatus text={adopted.text} onUndo={adopted.undo ? undoAdopt : undefined} />
            ) : null
          }
          onClearDevice={shared === null ? clearDevice : undefined}
        />
      </>
    );
  }

  const groupsPrompt = preset !== null && presetById(preset).asksForGroups;
  const shownCount = Math.min(shown, ranked.length);
  const matchLine = universe
    ? ranked.length < universe.length
      ? `Showing ${shownCount.toLocaleString("en-US")} of ${ranked.length.toLocaleString("en-US")} matching colleges, narrowed from ${universe.length.toLocaleString("en-US")}`
      : `Showing ${shownCount.toLocaleString("en-US")} of ${universe.length.toLocaleString("en-US")} colleges`
    : core.status === "error"
      ? "Couldn’t load the college data."
      : "Loading colleges…";
  const recipePills: RecipePill[] = [
    ...activeRecipe(settings, concepts).map(({ id, label, kind }) => ({ id, label, kind })),
    ...(excludeSpecialty ? [] : [{ id: "universe", label: "Including specialty & online campuses", kind: "filter" as const }]),
    ...checklist.map((c) => ({
      id: `ai:${c}`,
      label: `AI research: ${RESEARCH_TOPICS.find((t) => t.id === c)?.label ?? c}`,
      kind: "research" as const,
    })),
  ];
  const recipeNotes = ordered && selectivity === "balanced" && !customSort ? ["Balanced selectivity"] : [];
  const full = pins.length >= MAX_PINS;

  return (
    <div className="dsc-studio">
      <header className="dsc-hero">
        <div className="dsc-hero__main">
          <p className="meta">Schools · Discovery</p>
          <h1 className="dsc-hero__title serif">Find colleges that fit what matters to you</h1>
          <p className="dsc-hero__deck">
            Choose what matters to your family and we order {coreCount.toLocaleString("en-US")} four-year colleges by federal
            graduation, cost and campus data, then build a side-by-side briefing from the ones you like.
          </p>
          <p className="dsc-hero__links">
            Looking for an alphabetical list? <Link href="/schools">Open the A–Z directory →</Link>
            <span aria-hidden="true"> · </span>
            <Link href="/methodology/discovery">How this works & data sources</Link>
          </p>
        </div>
        <ol className="dsc-journey" aria-label="How it works">
          {JOURNEY.map((j, i) => (
            <li key={j.title} className="dsc-journey__step">
              <span className="dsc-journey__num nums" aria-hidden="true">
                {i + 1}
              </span>
              <span className="dsc-journey__text">
                <strong>{j.title}</strong>
                <span>{j.body}</span>
              </span>
            </li>
          ))}
        </ol>
      </header>

      <StarterPresets
        active={preset}
        onPreset={applyPreset}
        onHaveList={() => setFocusQuickAdd(true)}
      />

      <div ref={wizardRef} className="dsc-wizard-wrap" key={`w${panelKey}`}>
        <GuidedWizard
          open={wizardOpen}
          onToggle={() => setWizardOpen((v) => !v)}
          step={wizardStep}
          onStep={setWizardStep}
          onDone={wizardDone}
          onOpenPro={() => setProOpen(true)}
          proButtonRef={proButtonRef}
          settings={settings}
          update={update}
          concepts={concepts}
          askForGroups={groupsPrompt}
          checklist={checklist}
          onChecklist={setChecklist}
          excludeSpecialty={excludeSpecialty}
          onExcludeSpecialty={(v) => {
            setExcludeSpecialty(v);
            setShown(SHOW_MORE_STEPS[0]);
          }}
        />
      </div>

      {proOpen ? (
        <ProDrawer matchLine={matchLine} onClose={closePro}>
          <div className="dsc-pro__cols" key={panelKey}>
            <div className="dsc-pro__col">
              <FilterPanel
                filters={filters}
                onChange={(f) => update({ filters: f })}
                selectivity={selectivity}
                onSelectivity={(m) => update({ selectivity: m })}
                excludeSpecialty={excludeSpecialty}
                onExcludeSpecialty={(v) => {
                  setExcludeSpecialty(v);
                  setShown(SHOW_MORE_STEPS[0]);
                }}
                concepts={concepts}
                extendedStatus={extended.status}
                majorDepth={weights.majorDepth}
                onMajorDepth={(v) => update({ weights: { ...weights, majorDepth: v } })}
              />
            </div>
            <div className="dsc-pro__col">
              <PriorityPanel weights={weights} askForGroups={groupsPrompt} onChange={(w) => update({ weights: w })} />
              <AlsoAskPanel selected={checklist} onChange={setChecklist} />
            </div>
          </div>
        </ProDrawer>
      ) : null}

      <div className={`dsc-results${pins.length ? " dsc-results--tray" : ""}`}>
        <div ref={recipeRef} className="dsc-recipe-wrap">
          <RecipeBar
            pills={recipePills}
            notes={recipeNotes}
            matchLine={matchLine}
            pulse={pulse}
            onRemove={removeRecipe}
            onEdit={editControls}
            onBlank={startBlank}
          />
        </div>

        <div className="dsc-results__top">
          <div className="dsc-results__lead">
            <div className={`dsc-results__head${pulseClass(pulse)}`}>
              <h2 className="dsc-h2" id="dsc-results-heading">
                Matching colleges
              </h2>
              <div className="cd-segmented" role="group" aria-label="Result view">
                <button
                  type="button"
                  className="cd-segmented__btn"
                  aria-pressed={view === "cards"}
                  data-active={view === "cards" ? "true" : "false"}
                  onClick={() => setView("cards")}
                >
                  Cards
                </button>
                <button
                  type="button"
                  className="cd-segmented__btn"
                  aria-pressed={view === "table"}
                  data-active={view === "table" ? "true" : "false"}
                  onClick={() => setView("table")}
                >
                  Table
                </button>
              </div>
            </div>
            {/* One meta line under the heading: the count, then (only when they
                apply) the selectivity cap and what the order means. The A–Z
                state is explained once, in the Active recipe. */}
            <p className="dsc-meta">
              <span className="dsc-summary nums" aria-live="polite" data-testid="dsc-summary">
                {summary}
              </span>{capActive ? (
                <span className="dsc-cap">
                  {" "}
                  · Up to {BALANCED_MAX_SELECTIVE} under-15% admit schools in the top {TOP_N} (
                  <button type="button" className="dsc-linkbtn" onClick={() => update({ selectivity: "unconstrained" })}>
                    switch to Unconstrained
                  </button>
                  )
                </span>
              ) : null}
              {ordered && !customSort ? <span className="dsc-meta__order"> · Ordered by your priorities, not a Quadfile grade.</span> : null}
            </p>
          </div>
          <QuickAdd ref={quickAddRef} schools={universe} pins={pins} full={full} onToggle={onTogglePin} />
        </div>
        <p className="sr-only" role="status" aria-live="polite">
          {pinNotice}
        </p>

        {caveats.length ? (
          <div className="dsc-caveat" role="note">
            {caveats.map((c) => (
              <p key={c.label}>
                <strong>{c.label}:</strong> {c.text}
              </p>
            ))}
          </div>
        ) : null}
        {core.status === "error" ? (
          <p className="dsc-hint dsc-error">
            Couldn’t load the college data.{" "}
            <button type="button" className="dsc-linkbtn" onClick={core.retry}>
              Try again
            </button>
          </p>
        ) : null}
        {universe && ranked.length === 0 ? (
          <div className="dsc-empty" role="note">
            <p>
              No colleges match all of these filters. Remove a filter, widen the admit-rate range, or start over with the filters
              cleared (your priorities stay).
            </p>
            <button type="button" className="cd-btn" onClick={resetFilters}>
              Reset filters
            </button>
          </div>
        ) : null}

        {pins.length === 0 && ranked.length ? (
          <p className="dsc-invite" data-testid="dsc-invite">
            <span className="dsc-invite__mark" aria-hidden="true">
              +
            </span>{" "}
            Add 3–10 colleges you like to unlock a printable side-by-side briefing and a custom AI prompt (charts, slide deck and
            campus research).
          </p>
        ) : null}

        {view === "cards" ? (
          <ol className={`dsc-cards${pulseClass(pulse)}`} aria-labelledby="dsc-results-heading">
            {visible.map((r, i) => {
              const key = shortlistKey(r.school);
              return (
                <li key={r.school.unitid}>
                  <ResultCard
                    ranked={r}
                    weights={weights}
                    filters={filters}
                    concepts={concepts}
                    ordered={ordered}
                    referenceCount={coreCount}
                    pinned={pins.includes(key)}
                    pinDisabled={full}
                    invite={i === 0 && pins.length === 0}
                    onTogglePin={() => onTogglePin(r.school)}
                    onOpenSchool={() => openSchool(r.school)}
                  />
                </li>
              );
            })}
          </ol>
        ) : ranked.length ? (
          <ResultsTable
            rows={visible}
            weights={weights}
            filters={filters}
            concepts={concepts}
            ordered={ordered}
            sort={sort}
            onSort={onSort}
            bracket={bracket}
            pins={pins}
            pinsFull={full}
            onTogglePin={onTogglePin}
            onOpenSchool={openSchool}
          />
        ) : null}

        {ranked.length > shown && shown < SHOW_MORE_STEPS[SHOW_MORE_STEPS.length - 1] ? (
          <button
            type="button"
            className="cd-btn cd-btn--ghost dsc-more"
            onClick={() => setShown(SHOW_MORE_STEPS.find((n) => n > shown) ?? shown)}
          >
            Show more ({Math.min(SHOW_MORE_STEPS.find((n) => n > shown) ?? shown, ranked.length)} of{" "}
            {ranked.length.toLocaleString("en-US")})
          </button>
        ) : null}
        {pins.length ? (
          <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} onClear={clearDevice} />
        ) : null}
      </div>

      <p className="dsc-privacy">
        <strong>Your priorities, groups and notes stay in this tab.</strong> Your shortlist (just the school names) is saved in
        this browser so it follows you across pages: Quadfile doesn’t store it, and you can clear it anytime. We load one
        public file of college data and do all the ordering in your browser, so we never learn which priorities or groups you
        pick. Opening a school page or a shared shortlist link is an
        ordinary page visit, and opening the Shortlist Briefing asks Quadfile for those schools’ Common Data Set reports. If you
        paste the copied prompt into an AI assistant, that company receives it under its own terms.
      </p>
    </div>
  );
}
