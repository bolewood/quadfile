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
import { readTabDiscoveryState, writeTabDiscoveryState, type DiscoverStage } from "@/lib/discovery-tab-memory";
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
  ORDERING_NON_PREDICTION_NOTE,
  SHOW_MORE_STEPS,
  activePriorityCount,
  activeRecipe,
  admitBucket,
  blankSettings,
  briefingPath,
  compactResultsSummary,
  computeRecoverySuggestions,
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
import { ResearchWorkbench } from "./ResearchWorkbench";
import { ResultCard } from "./ResultCard";
import { DEFAULT_SORT_DIR, ResultsTable, type SortDir } from "./ResultsTable";
import { AdoptedStatus, SharedListBanner } from "./SharedListBanner";
import { ShortlistBriefing, type BriefingEntry } from "./ShortlistBriefing";
import type { EarlyPlanInfo } from "@/lib/shortlist-observations";
import { ShortlistTray } from "./ShortlistTray";
import { StarterPresets } from "./StarterPresets";
import { useDataset } from "./useDiscoveryData";

export interface DiscoveryStudioProps {
  coreUrl: string;
  extendedUrl: string;
  concepts: ConceptInfo[];
  coreCount: number;
  brandColors?: Record<string, string[]>;
  earlyRoundPlans?: Readonly<Record<string, EarlyPlanInfo>>;
}

type Mode = "discover" | "briefing";

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Only the group picks differ: the one manual edit that keeps "students like me" selected. */
function onlyGroupsChanged(a: StudioSettings, b: StudioSettings): boolean {
  const { groups: _ga, ...wa } = a.weights;
  const { groups: _gb, ...wb } = b.weights;
  return JSON.stringify(wa) === JSON.stringify(wb) && JSON.stringify(a.filters) === JSON.stringify(b.filters) && a.selectivity === b.selectivity;
}

function PrivacyFootnote() {
  return (
    <p className="dsc-privacy">
      <strong>Your requirements, preferences, optional community selections, and notes stay in this browser tab.</strong> Your
      shortlist (just the school names) is saved in this browser so it follows you across pages: Quadfile doesn’t store it,
      and you can clear it anytime. We load one public file of college data and do all the ordering in your browser, so we
      never learn what criteria or groups you pick. Opening a school page or a shared shortlist link is an ordinary page visit,
      and Compare saved colleges asks Quadfile for those schools’ Common Data Set reports.
    </p>
  );
}

/**
 * PRD 049 / Phase 4B Hybrid /browse.
 * Mode 1 (Discover) has three distinct stages:
 *   1. "welcome" — welcoming doorway + 5 illustrated example questions
 *   2. "guided"  — 3 focused progressive steps with live count & skip-ahead
 *   3. "research"— compact two-lane live workbench (mobile collapsible),
 *                  Your search pills, and Matching colleges cards/table
 * Mode 2 (Shortlist Briefing) shows pinned or `?schools=` colleges side by side.
 */
export function DiscoveryStudio({
  coreUrl,
  extendedUrl,
  concepts,
  coreCount,
  brandColors,
  earlyRoundPlans,
}: DiscoveryStudioProps) {
  const [mode, setMode] = useState<Mode>("discover");
  const [stage, setStage] = useState<DiscoverStage>("welcome");
  const [settings, setSettings] = useState<StudioSettings>(blankSettings);
  const [preset, setPreset] = useState<PresetId | null>(null);
  const [panelKey, setPanelKey] = useState(0);
  const [excludeSpecialty, setExcludeSpecialty] = useState(true);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [tableSort, setTableSort] = useState<{ key: TableSortKey; dir: SortDir; ordered: boolean }>({
    ...defaultTableSort(false),
    ordered: false,
  });
  const [shown, setShown] = useState<number>(SHOW_MORE_STEPS[0]);
  const stored = useShortlist();
  const [shared, setShared] = useState<string[] | null>(null);
  const pins: readonly string[] = shared ?? stored;
  const [adopted, setAdopted] = useState<{ text: string; undo: { saved: string[]; shared: string[] } | null } | null>(null);
  const briefingHeadingRef = useRef<HTMLHeadingElement>(null);
  const [focusHeading, setFocusHeading] = useState(false);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [notes, setNotes] = useState("");
  const [pinNotice, setPinNotice] = useState("");
  const [coreWanted, setCoreWanted] = useState(false);
  const [wizardStep, setWizardStep] = useState(0);
  const [mobileEditOpen, setMobileEditOpen] = useState(false);
  const [examplesOpen, setExamplesOpen] = useState(false);
  const [proOpen, setProOpen] = useState(false);
  const [pulse, setPulse] = useState(0);
  const proButtonRef = useRef<HTMLButtonElement>(null);
  const lastProTriggerRef = useRef<HTMLElement | null>(null);
  const tabSyncedRef = useRef(false);
  const pendingScrollRestoreRef = useRef<{ scrollY: number; unitid: number | null } | null>(null);
  const [focusQuickAdd, setFocusQuickAdd] = useState(false);
  const [quickAddOpen, setQuickAddOpen] = useState(false);
  const quickAddRef = useRef<HTMLInputElement>(null);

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
      setMode("briefing");
      setCoreWanted(true);
      return;
    }
    setMode("discover");
    setCoreWanted(true);
    const savedTab = readTabDiscoveryState();
    if (savedTab) {
      setStage(savedTab.stage);
      setWizardStep(savedTab.guidedStep);
      setSettings(savedTab.settings);
      setPreset(savedTab.preset);
      setExcludeSpecialty(savedTab.excludeSpecialty);
      setChecklist(savedTab.checklist);
      setNotes(savedTab.notes);
      setView(savedTab.view);
      setTableSort(savedTab.tableSort);
      setShown(savedTab.shown);
      if (savedTab.scrollY > 0 || savedTab.lastSchoolUnitid !== null) {
        pendingScrollRestoreRef.current = { scrollY: savedTab.scrollY, unitid: savedTab.lastSchoolUnitid };
      }
    }
  }, []);

  useLayoutEffect(() => {
    applyUrl();
    document.getElementById("dsc-deeplink-style")?.remove();
    window.addEventListener("popstate", applyUrl);
    return () => window.removeEventListener("popstate", applyUrl);
  }, [applyUrl]);

  useEffect(() => {
    if (!tabSyncedRef.current) {
      tabSyncedRef.current = true;
      return;
    }
    if (mode !== "discover") return;
    writeTabDiscoveryState({
      stage,
      guidedStep: wizardStep,
      settings,
      preset,
      excludeSpecialty,
      checklist,
      notes,
      view,
      tableSort,
      shown,
      scrollY: 0,
      lastSchoolUnitid: null,
    });
  }, [mode, stage, wizardStep, settings, preset, excludeSpecialty, checklist, notes, view, tableSort, shown]);

  // Fast path: in the briefing, the Common Data Set comparison renders first
  // and the federal file loads once the browser is idle.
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

  const core = useDataset(coreUrl, coreWanted, earlyRoundPlans);
  const wantExtended = (mode === "discover" && !excludeSpecialty) || mode === "briefing";
  const extended = useDataset(extendedUrl, wantExtended && coreWanted, earlyRoundPlans);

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
    if (!focusQuickAdd || mode !== "discover" || stage !== "research" || !universe) return;
    if (!quickAddOpen) {
      setQuickAddOpen(true);
      return;
    }
    const el = quickAddRef.current;
    if (!el || el.disabled) return;
    el.scrollIntoView({ block: "center" });
    el.focus();
    setFocusQuickAdd(false);
  }, [focusQuickAdd, quickAddOpen, mode, stage, universe]);

  const { filters, weights, selectivity } = settings;
  const ordered = activeAxes(weights, filters).length > 0;
  const ranked = useMemo(
    () => (universe ? rankSchools(universe, filters, weights, selectivity) : []),
    [universe, filters, weights, selectivity],
  );
  const recoveryOptions = useMemo(
    () => (universe && ranked.length === 0 ? computeRecoverySuggestions(universe, settings, concepts) : []),
    [universe, ranked.length, settings, concepts],
  );
  const bracket = weights.netPriceBracket;
  const sort = tableSort.ordered === ordered ? { key: tableSort.key, dir: tableSort.dir } : defaultTableSort(ordered);
  const customSort = view === "table" && !isDefaultSort(sort, ordered) ? sort : null;
  const visible = visibleRows(ranked, shown, customSort, bracket);
  const selectiveInTop = ranked.slice(0, TOP_N).filter((r) => isSelective(r.school)).length;
  const capActive = !customSort && selectivity === "balanced" && ordered && selectiveInTop >= BALANCED_MAX_SELECTIVE;
  const summary = universe
    ? resultsSummary(ranked.length, Math.min(shown, ranked.length), selectivity, ordered, customSort ? { ...customSort, bracket } : null)
    : core.status === "error"
      ? "Couldn’t load the college data."
      : "Loading colleges…";
  const compactSummary = universe
    ? compactResultsSummary(ranked.length, ordered, customSort ? { ...customSort, bracket } : null)
    : summary;
  const caveats = majorCaveats(filters.majors, concepts);

  useEffect(() => {
    if (mode !== "discover" || stage !== "research" || !universe || ranked.length === 0) return;
    const pending = pendingScrollRestoreRef.current;
    if (!pending) return;
    pendingScrollRestoreRef.current = null;
    window.requestAnimationFrame(() => {
      if (pending.scrollY > 0) {
        window.scrollTo({ top: pending.scrollY, behavior: "instant" });
      }
      if (pending.unitid !== null) {
        const el = document.querySelector<HTMLElement>(`[data-unitid="${pending.unitid}"]`);
        if (el) {
          const rect = el.getBoundingClientRect();
          if (rect.bottom < 0 || rect.top > window.innerHeight) {
            el.scrollIntoView({ block: "center", behavior: "instant" });
          }
        }
      }
    });
  }, [mode, stage, universe, ranked.length, shown, view]);

  // Manual control edits only. Presets and startBlank never send the counter:
  // each preset switches on a distinctive number of priorities, so a count
  // sent right after one would identify the starter.
  const update = (patch: Partial<StudioSettings>) => {
    const next = dropOrphanWeights(settings, { ...settings, ...patch });
    const before = activePriorityCount(settings.weights, settings.filters);
    const after = activePriorityCount(next.weights, next.filters);
    setSettings(next);
    setShown(SHOW_MORE_STEPS[0]);
    if (preset !== null && !(preset === "outcomes_for_me" && onlyGroupsChanged(settings, next))) setPreset(null);
    if (after !== before) trackDiscovery("discovery_priority_changed", priorityChangedPayload(after));
  };

  function applyPreset(id: PresetId) {
    const p = presetById(id);
    const next = p.settings();
    setSettings(next);
    const nextOrdered = activeAxes(next.weights, next.filters).length > 0;
    setTableSort({ ...defaultTableSort(nextOrdered), ordered: nextOrdered });
    setPreset(id);
    setChecklist([]);
    setExcludeSpecialty(true);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
    setStage("research");
    setMobileEditOpen(false);
    setExamplesOpen(false);
    setPulse((n) => n + 1);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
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

  function enterResearchFromGuided() {
    setStage("research");
    setMobileEditOpen(false);
    setPulse((n) => n + 1);
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  }

  function openGuided(fromStep = 0) {
    setProOpen(false);
    setWizardStep(fromStep);
    setStage("guided");
    if (typeof window !== "undefined") window.scrollTo({ top: 0 });
  }

  function openProModal() {
    lastProTriggerRef.current =
      typeof document !== "undefined" && document.activeElement instanceof HTMLElement ? document.activeElement : proButtonRef.current;
    setProOpen(true);
  }

  function closePro() {
    setProOpen(false);
    window.requestAnimationFrame(() => (lastProTriggerRef.current ?? proButtonRef.current)?.focus());
  }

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

  function onTogglePin(s: DiscoverySchool) {
    const res = toggleShortlistKey(shortlistKey(s));
    trackDiscovery("shortlist_pin", shortlistPinPayload("browse", res.action, res.keys.length));
    if (res.action === "full") {
      setPinNotice(`Your shortlist is full at ${MAX_PINS} schools.`);
      return;
    }
    setPinNotice(
      res.action === "pin" ? `Added ${s.name}. ${res.keys.length} saved.` : `Removed ${s.name} from saved colleges.`,
    );
  }

  function unpinKey(key: string) {
    const next = removeFromShortlist(key);
    const label = byKey.get(key)?.name ?? key;
    setPinNotice(`Removed ${label}. ${next.length} saved.`);
    if (next.length === 0) setFocusQuickAdd(true);
    trackDiscovery("shortlist_pin", shortlistPinPayload("browse", "unpin", next.length));
  }

  function clearDevice() {
    clearShortlist();
    setPinNotice("Cleared your saved colleges on this device.");
    setFocusQuickAdd(true);
    if (mode === "briefing") backToDiscovery();
  }

  const slugPins = pins.filter(isSlugKey);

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

  function exploreHigherAdmitRates() {
    const next: StudioSettings = {
      ...settings,
      filters: { ...settings.filters, admitBand: { min: 50, max: null } },
    };
    const nextOrdered = activeAxes(next.weights, next.filters).length > 0;
    setSettings(next);
    setTableSort({ ...defaultTableSort(nextOrdered), ordered: nextOrdered });
    setPreset(null);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
    setStage("research");
    setMobileEditOpen(false);
    setExamplesOpen(false);
    setShared(null);
    setAdopted(null);
    setMode("discover");
    setCoreWanted(true);
    window.history.pushState(null, "", "/browse");
    window.scrollTo({ top: 0 });
  }

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== "/browse" || url.hash) return;
      const toView = url.search === "?view=shortlist";
      if (url.search && !toView) return;
      const already = toView ? mode === "briefing" && shared === null : mode === "discover";
      if (!toView && already) return;
      e.preventDefault();
      if (already) return;
      window.history.pushState(null, "", toView ? SHORTLIST_VIEW_PATH : "/browse");
      applyUrl();
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [mode, shared, applyUrl]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (mode === "briefing" && shared === null) root.setAttribute(BROWSE_VIEW_ATTR, "shortlist");
    else root.removeAttribute(BROWSE_VIEW_ATTR);
    return () => root.removeAttribute(BROWSE_VIEW_ATTR);
  }, [mode, shared]);

  function setBriefingPins(next: string[]) {
    if (!next.length) {
      if (shared === null) {
        writeShortlist([]);
        return;
      }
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

  function onBriefingSchoolsChange(nextSlugs: string[]) {
    setBriefingPins(pins.filter((k) => !isSlugKey(k) || nextSlugs.includes(k)));
  }

  function onBriefingRemove(key: string, label: string) {
    const next = pins.filter((k) => k !== key);
    setPinNotice(`Removed ${label}. ${next.length} on ${shared !== null ? "this list" : "your shortlist"}.`);
    if (shared === null) trackDiscovery("shortlist_pin", shortlistPinPayload("browse", "unpin", next.length));
    if (!next.length) {
      setStage("research");
      setFocusQuickAdd(true);
    }
    setBriefingPins(next);
  }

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
    trackDiscovery("shortlist_open", shortlistOpenPayload("browse", savedCount));
    window.history.pushState(null, "", shortlistHref(savedCount));
    applyUrl();
    window.scrollTo({ top: 0 });
    if (savedCount < 2) {
      setStage("research");
      setFocusQuickAdd(true);
    } else {
      setFocusHeading(true);
    }
  }

  useEffect(() => {
    if (!focusHeading || mode !== "briefing") return;
    setFocusHeading(false);
    briefingHeadingRef.current?.focus({ preventScroll: true });
  }, [focusHeading, mode, shared, adopted]);

  function onBriefingMove(key: string, action: MoveAction) {
    const visibleItems = pins.filter((k) => byKey.has(k));
    setBriefingPins(moveKey(pins, visibleItems, key, action));
  }

  const openSchool = (s: DiscoverySchool) => {
    if (typeof window !== "undefined") {
      writeTabDiscoveryState({
        stage,
        guidedStep: wizardStep,
        settings,
        preset,
        excludeSpecialty,
        checklist,
        notes,
        view,
        tableSort,
        shown,
        scrollY: Math.round(window.scrollY),
        lastSchoolUnitid: s.unitid,
      });
    }
    trackDiscovery("discovery_school_opened", schoolOpenedPayload(admitBucket(s)));
  };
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
          earlyRoundPlans={earlyRoundPlans}
          allSchools={universe}
          pins={pins}
          onTogglePin={shared === null ? onTogglePin : undefined}
          onBack={backToDiscovery}
          onExploreHigherAdmit={exploreHigherAdmitRates}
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
      label: RESEARCH_TOPICS.find((t) => t.id === c)?.label ?? c,
      kind: "research" as const,
    })),
  ];
  const recipeNotes: string[] = [];
  const full = pins.length >= MAX_PINS;

  const renderProModal = () =>
    proOpen ? (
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
    ) : null;

  if (stage === "welcome") {
    return (
      <div className="dsc-studio dsc-studio--welcome">
        <header className="dsc-hero dsc-welcome cd-card">
          <div className="dsc-welcome__main">
            <p className="meta">Schools · Discovery · {coreCount.toLocaleString("en-US")} four-year colleges</p>
            <h1 className="dsc-hero__title serif">
              What matters <em>to you</em>?
            </h1>
            <p className="dsc-hero__deck">
              Maybe you know exactly what you want in a college. Maybe you’re just starting to figure it out. Either way,
              we can help you find schools worth exploring.
            </p>
            <div className="dsc-welcome__actions">
              <button
                type="button"
                className="cd-btn dsc-btn-forest dsc-welcome__primary"
                onClick={() => openGuided(0)}
              >
                Help me get started <span aria-hidden="true">→</span>
              </button>
              <button
                type="button"
                className="cd-btn cd-btn--ghost"
                onClick={() => {
                  setStage("research");
                  setMobileEditOpen(false);
                }}
              >
                Explore on my own
              </button>
            </div>
            <p className="dsc-hero__links">
              <button
                type="button"
                className="dsc-linkbtn"
                onClick={() => {
                  setStage("research");
                  setMobileEditOpen(false);
                  setFocusQuickAdd(true);
                }}
              >
                I already have a list
              </button>
              <span aria-hidden="true"> · </span>
              <Link href="/schools">Open the A–Z directory →</Link>
              <span aria-hidden="true"> · </span>
              <Link href="/methodology/discovery">How this works & data sources</Link>
            </p>
          </div>

          <aside className="dsc-welcome__how" aria-label="How requirements and priorities work">
            <div className="dsc-welcome__how-row">
              <strong className="dsc-welcome__how-term">Must have</strong>
              <span>Requirements decide which colleges appear (majors, region, size, admit rate).</span>
            </div>
            <div className="dsc-welcome__how-row">
              <strong className="dsc-welcome__how-term dsc-welcome__how-term--forest">What matters most</strong>
              <span>Preferences lift qualifying colleges higher without hiding any school.</span>
            </div>
          </aside>
        </header>

        <StarterPresets active={preset} onPreset={applyPreset} variant="welcome" />

        {pins.length ? <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} onClear={clearDevice} /> : null}
        <PrivacyFootnote />
      </div>
    );
  }

  if (stage === "guided") {
    return (
      <div className="dsc-studio dsc-studio--guided" key={`w${panelKey}`}>
        <GuidedWizard
          step={wizardStep}
          onStep={setWizardStep}
          onDone={enterResearchFromGuided}
          onBackToWelcome={() => setStage("welcome")}
          onOpenPro={openProModal}
          proButtonRef={proButtonRef}
          matchCount={universe ? ranked.length : null}
          loading={core.status === "loading"}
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
        {renderProModal()}
        {pins.length ? <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} onClear={clearDevice} /> : null}
        <PrivacyFootnote />
      </div>
    );
  }

  return (
    <div className="dsc-studio dsc-studio--research">
      <header className="dsc-research-head">
        <div>
          <p className="meta">Schools · Discovery</p>
          <h1 className="dsc-research-head__title serif">Explore four-year colleges</h1>
        </div>
        <p className="dsc-hero__links dsc-research-head__links">
          <button type="button" className="dsc-linkbtn" onClick={() => openGuided(0)}>
            Guided setup
          </button>
          <span aria-hidden="true"> · </span>
          <button
            type="button"
            className="dsc-linkbtn"
            aria-expanded={examplesOpen}
            onClick={() => setExamplesOpen((v) => !v)}
          >
            {examplesOpen ? "Hide examples" : "Example searches"}
          </button>
          <span aria-hidden="true"> · </span>
          <Link href="/schools">A–Z directory →</Link>
        </p>
      </header>

      {examplesOpen ? <StarterPresets active={preset} onPreset={applyPreset} variant="compact" /> : null}

      <div key={`r${panelKey}`}>
        <ResearchWorkbench
          mobileOpen={mobileEditOpen}
          settings={settings}
          update={update}
          concepts={concepts}
          askForGroups={groupsPrompt}
          excludeSpecialty={excludeSpecialty}
          onOpenAll={openProModal}
          proButtonRef={proButtonRef}
        />
      </div>

      {renderProModal()}

      <div className={`dsc-results${pins.length ? " dsc-results--tray" : ""}`}>
        <div className="dsc-recipe-wrap">
          <RecipeBar
            pills={recipePills}
            notes={recipeNotes}
            pulse={pulse}
            mobileEditOpen={mobileEditOpen}
            onToggleMobileEdit={() => setMobileEditOpen((v) => !v)}
            onOpenAll={openProModal}
            onRemove={removeRecipe}
            onBlank={startBlank}
          />
        </div>

        <div className="dsc-results__top">
          <div className="dsc-results__lead">
            <div className={`dsc-results__head${pulse > 0 ? (pulse % 2 ? " dsc-pulse-a" : " dsc-pulse-b") : ""}`}>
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
            <p className="dsc-meta">
              <span className="dsc-summary nums" aria-live="polite" data-testid="dsc-summary">
                {compactSummary}
              </span>{ordered && !customSort ? (
                <span className="dsc-meta__order"> · {ORDERING_NON_PREDICTION_NOTE}</span>
              ) : null}
            </p>
            <div className="dsc-results__tools">
              <details className="dsc-order-info">
                <summary>How we order results</summary>
                <div className="dsc-order-info__body">
                  <p>{summary}</p>
                  {ordered && !customSort && selectivity === "balanced" ? (
                    <p>
                      {capActive ? "Balanced cap active: " : ""}Up to {BALANCED_MAX_SELECTIVE} under-15% admit schools appear in the top {TOP_N} so familiar high-selectivity brands do not crowd out strong matches (
                      <button type="button" className="dsc-linkbtn" onClick={() => update({ selectivity: "unconstrained" })}>
                        Remove the selectivity limit
                      </button>
                      ).
                    </p>
                  ) : ordered && !customSort && selectivity === "unconstrained" ? (
                    <p>
                      Ordering strictly by your priorities with no selectivity limit (
                      <button type="button" className="dsc-linkbtn" onClick={() => update({ selectivity: "balanced" })}>
                        Restore Balanced cap
                      </button>
                      ).
                    </p>
                  ) : null}
                  <p>
                    <Link href="/methodology/discovery">Full ordering methodology →</Link>
                  </p>
                </div>
              </details>
              <button
                type="button"
                className="dsc-linkbtn dsc-quickadd-toggle"
                aria-expanded={quickAddOpen}
                aria-controls="dsc-quickadd-panel"
                onClick={() => setQuickAddOpen((v) => !v)}
              >
                {quickAddOpen ? "Hide college lookup" : "+ Add a college you already have in mind"}
              </button>
            </div>
          </div>
          {quickAddOpen ? (
            <div id="dsc-quickadd-panel" className="dsc-quickadd-panel">
              <QuickAdd ref={quickAddRef} schools={universe} pins={pins} full={full} onToggle={onTogglePin} />
            </div>
          ) : null}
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
          <div className="dsc-empty" role="region" aria-label="No colleges match all requirements">
            <h3 className="dsc-empty__title">No colleges match all of your requirements</h3>
            <p>
              Remove one requirement to see matching colleges while keeping your other choices:
            </p>
            {recoveryOptions.length > 0 ? (
              <ul className="dsc-recovery-list">
                {recoveryOptions.map((opt) => (
                  <li key={opt.id}>
                    <button
                      type="button"
                      className="dsc-recovery-btn"
                      onClick={() => update(opt.nextSettings)}
                    >
                      <span>Remove “{opt.label}”</span>
                      <span className="dsc-recovery-count nums">
                        {opt.matchCount.toLocaleString("en-US")} {opt.matchCount === 1 ? "college" : "colleges"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div style={{ marginTop: 12 }}>
              <button type="button" className="cd-btn" onClick={resetFilters}>
                Clear all requirements (keep preferences)
              </button>
            </div>
          </div>
        ) : null}

        {view === "cards" ? (
          <ol className={`dsc-cards${reducedMotion() || pulse === 0 ? "" : pulse % 2 ? " dsc-pulse-a" : " dsc-pulse-b"}`} aria-labelledby="dsc-results-heading">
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
        {pins.length ? <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} onClear={clearDevice} /> : null}
      </div>

      <PrivacyFootnote />
    </div>
  );
}
