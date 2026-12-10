"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import retiredAliases from "@/data/school-redirects.json";
import { readSchoolsFromSearch } from "@/lib/browse-schools";
import {
  pinActionPayload,
  priorityChangedPayload,
  schoolOpenedPayload,
  trackDiscovery,
} from "@/lib/discovery-analytics";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import { BALANCED_MAX_SELECTIVE, TOP_N, activeAxes, isSelective, rankSchools } from "@/lib/discovery-ranker";
import {
  MAX_PINS,
  SHOW_MORE_STEPS,
  activePriorityCount,
  admitBucket,
  blankSettings,
  briefingPath,
  canonicalSlugs,
  defaultTableSort,
  isDefaultSort,
  isSlugKey,
  majorCaveats,
  presetById,
  resultsSummary,
  shortlistKey,
  togglePin,
  visibleRows,
  type PresetId,
  type StudioSettings,
  type TableSortKey,
} from "@/lib/discovery-ui";
import type { ConceptInfo, DiscoveryFilters, DiscoverySchool } from "@/lib/discovery-types";
import { AlsoAskPanel } from "./AlsoAskPanel";
import { FilterPanel } from "./FilterPanel";
import { PriorityPanel } from "./PriorityPanel";
import { QuickAdd } from "./QuickAdd";
import { ResultCard } from "./ResultCard";
import { DEFAULT_SORT_DIR, ResultsTable, type SortDir } from "./ResultsTable";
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

/** How many filters narrow the list (for the mobile controls toggle). */
function activeFilterCount(f: DiscoveryFilters, selectivityChanged: boolean): number {
  return (
    f.majors.length +
    f.missions.length +
    f.locales.length +
    f.sizes.length +
    f.controls.length +
    f.regions.length +
    (f.admitBand ? 1 : 0) +
    (f.requireCdsMerit ? 1 : 0) +
    (f.requireCdsIntlAid ? 1 : 0) +
    (f.requireSmallClasses ? 1 : 0) +
    (selectivityChanged ? 1 : 0)
  );
}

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
  const [pins, setPins] = useState<string[]>([]);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  // Personal notes: in-tab memory only (never stored, never in the URL, never
  // sent). Held here so going back to Discovery to pin one more school keeps them.
  const [notes, setNotes] = useState("");
  const [pinNotice, setPinNotice] = useState("");
  const [coreWanted, setCoreWanted] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  // Set by "I already have a list" and by removing the last pinned school:
  // focus the quick-add box once it exists and is enabled.
  const [focusQuickAdd, setFocusQuickAdd] = useState(false);
  const quickAddRef = useRef<HTMLInputElement>(null);

  // Decide the mode from the URL once, after hydration and before paint (the
  // page is ISR, so the server never sees the query). The core file is not
  // requested until this has run, so a `?schools=` link never waits on it.
  useLayoutEffect(() => {
    const slugs = canonicalSlugs(readSchoolsFromSearch(window.location.search), retiredAliases);
    if (slugs.length) {
      setPins(slugs.slice(0, MAX_PINS));
      setMode("briefing");
    } else {
      setMode("discover");
      setCoreWanted(true);
    }
    // The page's pre-paint script hid the studio for `?schools=` links; the
    // mode is now decided, so hand rendering back to React.
    document.getElementById("dsc-deeplink-style")?.remove();
    const onPop = () => {
      const next = canonicalSlugs(readSchoolsFromSearch(window.location.search), retiredAliases);
      if (next.length) {
        setPins(next.slice(0, MAX_PINS));
        setMode("briefing");
      } else {
        // Back from a deep-link briefing lands here before the idle load has
        // run, so Discovery must ask for its data itself.
        setMode("discover");
        setCoreWanted(true);
      }
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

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
    const next = { ...settings, ...patch };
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
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
  }

  function startBlank() {
    setSettings(blankSettings());
    setTableSort({ ...defaultTableSort(false), ordered: false });
    setPreset(null);
    setChecklist([]);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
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

  function onTogglePin(s: DiscoverySchool) {
    const key = shortlistKey(s);
    const res = togglePin(pins, key);
    if (res.action === "full") {
      setPinNotice(`Your shortlist is full at ${MAX_PINS} schools.`);
      return;
    }
    setPins(res.pins);
    setPinNotice(res.action === "pin" ? `Pinned ${s.name}. ${res.pins.length} on your shortlist.` : `Unpinned ${s.name}.`);
    trackDiscovery("discovery_pin_action", pinActionPayload(res.action, res.pins.length));
  }

  // From the shortlist bar: announce it, and when the bar is about to vanish
  // move focus to the quick-add box rather than letting it fall to <body>.
  function unpinKey(key: string) {
    const next = pins.filter((p) => p !== key);
    const name = byKey.get(key)?.name ?? key;
    setPins(next);
    setPinNotice(`Unpinned ${name}. ${next.length} on your shortlist.`);
    if (next.length === 0) setFocusQuickAdd(true);
    trackDiscovery("discovery_pin_action", pinActionPayload("unpin", next.length));
  }

  const slugPins = pins.filter(isSlugKey);

  function openBriefing() {
    if (!pins.length) return;
    window.history.pushState(null, "", briefingPath(pins));
    setMode("briefing");
    window.scrollTo({ top: 0 });
  }

  function backToDiscovery() {
    window.history.pushState(null, "", "/browse");
    setMode("discover");
    setCoreWanted(true);
    window.scrollTo({ top: 0 });
  }

  // A briefing opened from a `?schools=` link: Next's router state for this
  // prerendered page does not change on our own history writes, so the header
  // "Schools" link (plain /browse) can be a no-op and leave the briefing on
  // screen. While the briefing shows, a plain click on any link to /browse
  // does what Back does. Window capture runs before React's Link handler.
  useEffect(() => {
    if (mode !== "briefing") return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]");
      if (!(a instanceof HTMLAnchorElement) || (a.target && a.target !== "_self")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== "/browse" || url.search || url.hash) return;
      e.preventDefault();
      e.stopPropagation();
      window.history.pushState(null, "", "/browse");
      setMode("discover");
      setCoreWanted(true);
      window.scrollTo({ top: 0 });
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [mode]);

  function setBriefingPins(next: string[]) {
    setPins(next);
    if (!next.length) {
      backToDiscovery();
      return;
    }
    window.history.replaceState(null, "", briefingPath(next));
  }

  // Removing a school inside the Common Data Set comparison removes its pin.
  function onBriefingSchoolsChange(nextSlugs: string[]) {
    setBriefingPins(pins.filter((k) => !isSlugKey(k) || nextSlugs.includes(k)));
  }

  // Removing a row from the federal table works for every school, including
  // those without a Quadfile page (which the comparison below can't show).
  function onBriefingRemove(key: string, name: string) {
    const next = pins.filter((k) => k !== key);
    setPinNotice(`Removed ${name}. ${next.length} on your shortlist.`);
    trackDiscovery("discovery_pin_action", pinActionPayload("unpin", next.length));
    // The last removal returns to Discovery: focus the quick-add box there,
    // as unpinning the last school from the bar does.
    if (!next.length) setFocusQuickAdd(true);
    setBriefingPins(next);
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
        />
      </>
    );
  }

  const groupsPrompt = preset !== null && presetById(preset).asksForGroups;
  const priorityCount = activePriorityCount(weights, filters);
  const filterCount = activeFilterCount(filters, selectivity !== "balanced");

  return (
    <div className="dsc-studio">
      <header className="dsc-hero">
        <p className="meta">Schools · Discovery</p>
        <h1 className="dsc-hero__title serif">Find colleges that fit what matters to you</h1>
        <p className="dsc-hero__deck">
          Choose the priorities that matter to your family and we order {coreCount.toLocaleString("en-US")} four-year colleges by
          federal graduation, cost and campus data. Pin the ones you like and compare them side by side.
        </p>
        <p className="dsc-hero__links">
          Looking for an alphabetical list? <Link href="/schools">Open the A–Z directory →</Link>
          <span aria-hidden="true"> · </span>
          <Link href="/methodology/discovery">How this works & data sources</Link>
        </p>
      </header>

      <StarterPresets
        active={preset}
        onPreset={applyPreset}
        onBlank={startBlank}
        onHaveList={() => setFocusQuickAdd(true)}
      />

      <div className="dsc-layout">
        <div className="dsc-controls" key={panelKey}>
          {/* Narrow screens: the controls fold behind this button, which sits
              before the results in both the DOM and the visual order. */}
          <button
            type="button"
            className="dsc-controls__toggle"
            aria-expanded={controlsOpen}
            aria-controls="dsc-controls-body"
            onClick={() => setControlsOpen((v) => !v)}
          >
            <span>
              Priorities & filters<span className="sr-only">:</span>
            </span>
            <span className="dsc-controls__count nums">
              {priorityCount} {priorityCount === 1 ? "priority" : "priorities"} · {filterCount}{" "}
              {filterCount === 1 ? "filter" : "filters"}
            </span>
          </button>
          <div id="dsc-controls-body" className="dsc-controls__body" data-open={controlsOpen ? "true" : "false"}>
            <PriorityPanel
              weights={weights}
              filters={filters}
              askForGroups={groupsPrompt}
              onChange={(w) => update({ weights: w })}
            />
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
            />
            <AlsoAskPanel selected={checklist} onChange={setChecklist} />
            <p className="dsc-privacy">
              <strong>Your choices stay in this tab.</strong> We load one public file of college data and do all the ordering in
              your browser, so we never learn which priorities or groups you pick. Opening a school page or a shared shortlist
              link is an ordinary page visit, and opening the Shortlist Briefing asks Quadfile for those schools’ Common Data
              Set reports. If you paste the copied prompt into an AI assistant, that company receives it under its own terms.
            </p>
          </div>
        </div>

        <div className={`dsc-results${pins.length ? " dsc-results--tray" : ""}`}>
          <QuickAdd ref={quickAddRef} schools={universe} pins={pins} full={pins.length >= MAX_PINS} onToggle={onTogglePin} />
          <p className="sr-only" role="status" aria-live="polite">
            {pinNotice}
          </p>
          {pins.length === 0 ? (
            <p className="dsc-hint dsc-trayhint">
              Pin schools from the list or the search to compare them side by side. Two to 25 works best.
            </p>
          ) : null}

          <div className="dsc-results__head">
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
          <p className="dsc-summary nums" aria-live="polite" data-testid="dsc-summary">
            {summary}
          </p>
          {capActive ? (
            <p className="dsc-cap">
              Showing up to {BALANCED_MAX_SELECTIVE} under-15% admit schools in the top {TOP_N} ·{" "}
              <button type="button" className="dsc-linkbtn" onClick={() => update({ selectivity: "unconstrained" })}>
                Switch to Unconstrained
              </button>
            </p>
          ) : null}
          {ordered && !customSort ? <p className="dsc-caption">Ordered by your selected priorities, not a Quadfile grade.</p> : null}
          {!ordered && universe && !customSort ? (
            <p className="dsc-caption">No priorities are on, so colleges are listed A–Z. Pick a goal above or switch on a priority.</p>
          ) : null}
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
                No colleges match all of these filters. Remove a filter, widen the admit-rate range, or start over with the
                filters cleared (your priorities stay).
              </p>
              <button type="button" className="cd-btn" onClick={resetFilters}>
                Reset filters
              </button>
            </div>
          ) : null}

          {view === "cards" ? (
            <ol className="dsc-cards" aria-labelledby="dsc-results-heading">
              {visible.map((r) => {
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
                      pinDisabled={pins.length >= MAX_PINS}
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
              pinsFull={pins.length >= MAX_PINS}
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
          {pins.length ? <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} /> : null}
        </div>
      </div>
    </div>
  );
}
