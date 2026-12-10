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
  isSlugKey,
  presetById,
  resultsSummary,
  shortlistKey,
  togglePin,
  type PresetId,
  type StudioSettings,
} from "@/lib/discovery-ui";
import type { DiscoverySchool, MajorConcept } from "@/lib/discovery-types";
import { AlsoAskPanel } from "./AlsoAskPanel";
import { FilterPanel } from "./FilterPanel";
import { PriorityPanel } from "./PriorityPanel";
import { QuickAdd } from "./QuickAdd";
import { ResultCard } from "./ResultCard";
import { ResultsTable } from "./ResultsTable";
import { ShortlistBriefing, type BriefingEntry } from "./ShortlistBriefing";
import { ShortlistTray } from "./ShortlistTray";
import { StarterPresets } from "./StarterPresets";
import { useDataset } from "./useDiscoveryData";

export interface DiscoveryStudioProps {
  coreUrl: string;
  extendedUrl: string;
  concepts: MajorConcept[];
  coreCount: number;
  brandColors?: Record<string, string[]>;
}

type Mode = "discover" | "briefing";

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
  const [shown, setShown] = useState<number>(SHOW_MORE_STEPS[0]);
  const [pins, setPins] = useState<string[]>([]);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [pinNotice, setPinNotice] = useState("");
  const [coreWanted, setCoreWanted] = useState(false);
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
      } else setMode("discover");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  // Fast path: in the briefing, the Common Data Set comparison renders first
  // and the 580 KB federal file loads once the browser is idle.
  useEffect(() => {
    if (mode !== "briefing" || coreWanted) return;
    const w = window as Window & { requestIdleCallback?: (cb: () => void) => number };
    if (w.requestIdleCallback) w.requestIdleCallback(() => setCoreWanted(true));
    else window.setTimeout(() => setCoreWanted(true), 300);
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

  const { filters, weights, selectivity } = settings;
  const ordered = activeAxes(weights, filters).length > 0;
  const ranked = useMemo(
    () => (universe ? rankSchools(universe, filters, weights, selectivity) : []),
    [universe, filters, weights, selectivity],
  );
  const visible = ranked.slice(0, shown);
  const selectiveInTop = ranked.slice(0, TOP_N).filter((r) => isSelective(r.school)).length;
  const capActive = selectivity === "balanced" && ordered && selectiveInTop >= BALANCED_MAX_SELECTIVE;
  const summary = universe ? resultsSummary(ranked.length, Math.min(shown, ranked.length), selectivity, ordered) : "Loading colleges…";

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
    if (after !== before) trackDiscovery("discovery_priority_changed", priorityChangedPayload(after));
  };

  function applyPreset(id: PresetId) {
    const p = presetById(id);
    setSettings(p.settings());
    setPreset(id);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
  }

  function startBlank() {
    setSettings(blankSettings());
    setPreset(null);
    setChecklist([]);
    setPanelKey((k) => k + 1);
    setShown(SHOW_MORE_STEPS[0]);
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

  function unpinKey(key: string) {
    const next = pins.filter((p) => p !== key);
    setPins(next);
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
      backToDiscovery();
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  });

  // Removing a school inside the Common Data Set comparison removes its pin.
  function onBriefingSchoolsChange(nextSlugs: string[]) {
    const next = pins.filter((k) => !isSlugKey(k) || nextSlugs.includes(k));
    setPins(next);
    if (!next.length) {
      backToDiscovery();
      return;
    }
    window.history.replaceState(null, "", briefingPath(next));
  }

  const openSchool = (s: DiscoverySchool) => trackDiscovery("discovery_school_opened", schoolOpenedPayload(admitBucket(s)));

  const pinnedItems = pins.map((k) => ({ key: k, name: byKey.get(k)?.name ?? k }));

  if (mode === "briefing") {
    const entries: BriefingEntry[] = pins.map((k) => ({ key: k, school: byKey.get(k) ?? null }));
    return (
      <ShortlistBriefing
        entries={entries}
        slugs={slugPins}
        status={core.status}
        weights={weights}
        checklist={checklist}
        brandColors={brandColors}
        onBack={backToDiscovery}
        onSchoolsChange={onBriefingSchoolsChange}
      />
    );
  }

  const groupsPrompt = preset !== null && presetById(preset).asksForGroups;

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
        onHaveList={() => quickAddRef.current?.focus()}
      />

      <div className="dsc-layout">
        <div className="dsc-controls" key={panelKey}>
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
            link is an ordinary page visit. If you paste the copied prompt into an AI assistant, that company receives it
            under its own terms.
          </p>
        </div>

        <div className="dsc-results">
          <QuickAdd ref={quickAddRef} schools={universe} pins={pins} full={pins.length >= MAX_PINS} onToggle={onTogglePin} />
          <p className="sr-only" role="status" aria-live="polite">
            {pinNotice}
          </p>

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
          <p className="dsc-summary nums" aria-live="polite">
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
          {ordered ? <p className="dsc-caption">Ordered by your selected priorities, not a Quadfile grade.</p> : null}
          {!ordered && universe ? (
            <p className="dsc-caption">No priorities are on, so colleges are listed A–Z. Pick a goal above or switch on a priority.</p>
          ) : null}
          {core.status === "error" ? (
            <p className="dsc-hint">Couldn’t load the college data. Try again in a moment.</p>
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
          ) : (
            <ResultsTable
              key={ordered ? "ordered" : "az"}
              rows={visible}
              weights={weights}
              filters={filters}
              concepts={concepts}
              ordered={ordered}
              pins={pins}
              pinsFull={pins.length >= MAX_PINS}
              onTogglePin={onTogglePin}
              onOpenSchool={openSchool}
            />
          )}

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
          <ShortlistTray items={pinnedItems} onUnpin={unpinKey} onOpen={openBriefing} />
        </div>
      </div>
    </div>
  );
}
