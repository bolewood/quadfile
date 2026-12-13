"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { RadioSegment } from "@/components/discovery/controls";
import { MajorPicker } from "@/components/discovery/FilterPanel";
import { BRACKET_OPTIONS } from "@/components/discovery/PriorityPanel";
import { DEFAULT_SORT_DIR, type SortDir } from "@/components/discovery/ResultsTable";
import { useDataset } from "@/components/discovery/useDiscoveryData";
import { RESEARCH_TOPICS } from "@/components/discovery/AiPromptStudio";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import { rankSchools } from "@/lib/discovery-ranker";
import {
  REGION_OPTIONS,
  SHOW_MORE_STEPS,
  STARTER_PRESETS,
  activePriorityCount,
  briefingPath,
  defaultTableSort,
  dropOrphanWeights,
  isDefaultSort,
  presetById,
  shortlistKey,
  togglePin,
  visibleRows,
  type PresetId,
  type StudioSettings,
  type TableSortKey,
} from "@/lib/discovery-ui";
import {
  NET_PRICE_BRACKETS,
  type ConceptInfo,
  type DiscoverySchool,
  type NetPriceBracket,
} from "@/lib/discovery-types";
import {
  blankExploreSettings,
  buildPlainChips,
  preferenceCount,
  requirementCount,
} from "../browse-explore/explore-helpers";
import {
  ExploreAllControlsDrawer,
  ExploreCaveats,
  ExploreEmptyState,
  ExplorePreviewBar,
  ExplorePrivacyFooter,
  ExploreQuickAdd,
  ExploreResultCard,
  ExploreResultsHeader,
  ExploreResultsTable,
  ExploreShortlistBar,
  OptionalCommunitySection,
  PlainActiveSearchBar,
  buildDemoSeedState,
} from "../browse-explore/ExploreShared";

const QUICK_REGIONS = REGION_OPTIONS.slice(0, 5);

export function LiveExplorationPreview({
  coreUrl,
  extendedUrl,
  concepts,
  coreCount,
}: {
  coreUrl: string;
  extendedUrl: string;
  concepts: readonly ConceptInfo[];
  coreCount: number;
}) {
  const core = useDataset(coreUrl, true);
  const [excludeSpecialty, setExcludeSpecialty] = useState(true);
  const extended = useDataset(extendedUrl, !excludeSpecialty);

  const [preset, setPreset] = useState<PresetId | null>(null);
  const [settings, setSettings] = useState<StudioSettings>(blankExploreSettings);
  const [checklist, setChecklist] = useState<ChecklistItem[]>([]);
  const [view, setView] = useState<"cards" | "table">("cards");
  const [customSort, setCustomSort] = useState<{ key: TableSortKey; dir: SortDir } | null>(null);
  const [shown, setShown] = useState<number>(SHOW_MORE_STEPS[0]);
  const [allOpen, setAllOpen] = useState(false);
  const [pins, setPins] = useState<string[]>([]);
  const [trayExpanded, setTrayExpanded] = useState(false);
  const [seeded, setSeeded] = useState(false);

  const quickAddRef = useRef<HTMLInputElement | null>(null);
  const seededOnce = useRef(false);

  const universe = useMemo(() => {
    if (!core.schools) return null;
    if (excludeSpecialty || !extended.schools) return core.schools;
    return [...core.schools, ...extended.schools];
  }, [core.schools, extended.schools, excludeSpecialty]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setTrayExpanded(window.innerWidth > 640);
    }
  }, []);

  useEffect(() => {
    if (seededOnce.current || !universe) return;
    seededOnce.current = true;
    const params = new URLSearchParams(window.location.search);
    const seed = buildDemoSeedState(params, universe);
    if (seed) {
      setSettings(seed.settings);
      setPreset(seed.preset);
      setPins(seed.savedKeys);
      setAllOpen(Boolean(seed.openPro));
      setSeeded(true);
    }
  }, [universe]);

  const ordered = activePriorityCount(settings.weights, settings.filters) > 0;

  const ranked = useMemo(() => {
    if (!universe) return [];
    return rankSchools(universe, settings.filters, settings.weights, settings.selectivity);
  }, [universe, settings]);
  const totalMatches = ranked.length;

  const sort = customSort ?? defaultTableSort(ordered);
  const bracket = settings.weights.netPriceBracket;
  const visible = useMemo(() => visibleRows(ranked, shown, customSort, bracket), [ranked, shown, customSort, bracket]);

  const update = (patch: Partial<StudioSettings>) => {
    setPreset(null);
    setSettings((s) => dropOrphanWeights(s, { ...s, ...patch }));
    setShown(SHOW_MORE_STEPS[0]);
  };

  const toggleRegion = (id: number) => {
    const cur = settings.filters.regions;
    const regions = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id];
    update({ filters: { ...settings.filters, regions } });
  };

  const togglePrefHigh = (key: "netPrice" | "instGrant" | "overallGrad" | "smallClasses") => {
    const nextVal = settings.weights[key] === "off" ? "high" : "off";
    update({ weights: { ...settings.weights, [key]: nextVal } });
  };

  const resetAll = () => {
    setPreset(null);
    setSettings(blankExploreSettings());
    setExcludeSpecialty(true);
    setChecklist([]);
    setCustomSort(null);
    setShown(SHOW_MORE_STEPS[0]);
  };

  const clearRequirementsOnly = () => {
    setPreset(null);
    setSettings((s) => ({
      ...s,
      filters: blankExploreSettings().filters,
      selectivity: "balanced",
    }));
    setExcludeSpecialty(true);
    setShown(SHOW_MORE_STEPS[0]);
  };

  const onSort = (key: TableSortKey) => {
    const nextDir: SortDir =
      sort.key === key ? (sort.dir === "asc" ? "desc" : "asc") : DEFAULT_SORT_DIR[key];
    const next = { key, dir: nextDir };
    setCustomSort(isDefaultSort(next, ordered) ? null : next);
  };

  const onTogglePin = (school: DiscoverySchool) => {
    const key = shortlistKey(school);
    setPins((prev) => togglePin(prev, key).pins);
  };

  const pinnedItems = useMemo(() => {
    const byKey = new Map((universe ?? []).map((s) => [shortlistKey(s), s.name]));
    return pins.map((k) => ({ key: k, name: byKey.get(k) ?? k }));
  }, [pins, universe]);

  const chips = useMemo(() => {
    const base = buildPlainChips(settings, concepts, excludeSpecialty);
    for (const c of checklist) {
      base.push({
        id: `ai:${c}`,
        label: RESEARCH_TOPICS.find((t) => t.id === c)?.label ?? c,
        kind: "research",
        remove: (s) => s,
      });
    }
    return base;
  }, [settings, concepts, excludeSpecialty, checklist]);

  const removeChip = (id: string) => {
    if (id === "universe") {
      setExcludeSpecialty(true);
      return;
    }
    if (id.startsWith("ai:")) {
      const k = id.slice(3) as ChecklistItem;
      setChecklist((prev) => prev.filter((x) => x !== k));
      return;
    }
    const target = chips.find((c) => c.id === id);
    if (!target) return;
    setPreset(null);
    setSettings((s) => dropOrphanWeights(s, target.remove(s)));
  };

  const totalBase = universe ? universe.length : coreCount;
  const reqN = requirementCount(settings.filters, settings.selectivity, excludeSpecialty);
  const prefN = preferenceCount(settings.weights, settings.filters);
  const capActive = ordered && settings.selectivity === "balanced" && !customSort;
  const selectivityNote = ordered && settings.selectivity === "balanced" && !customSort ? "Balanced mix" : null;

  const countText = !universe
    ? "Loading colleges…"
    : reqN > 0 || totalMatches < totalBase
      ? `${totalMatches.toLocaleString("en-US")} of ${totalBase.toLocaleString("en-US")} four-year colleges match`
      : `${totalBase.toLocaleString("en-US")} four-year colleges`;

  return (
    <div className="ex-shell" data-seeded={seeded ? "true" : "false"}>
      <ExplorePreviewBar active="b" />

      <header className="ex-b-header">
        <div>
          <p className="ex-kicker">College Finder · Live Exploration</p>
          <h1 className="ex-h1">
            Explore <em>four-year</em> colleges
          </h1>
          <p className="ex-lead" style={{ marginTop: 8, fontSize: 15 }}>
            Set <strong>must-have requirements</strong> to narrow the list, add{" "}
            <strong>preferences</strong> to lift your strongest matches to the top, and save favorites to compare side by side.
          </p>
        </div>
        <div className="ex-links" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="ex-linkbtn"
            onClick={() => quickAddRef.current?.focus()}
          >
            I already have a list
          </button>
          <span aria-hidden="true">·</span>
          <Link href="/schools">A–Z directory</Link>
          <span aria-hidden="true">·</span>
          <Link href="/methodology/discovery">Method</Link>
        </div>
      </header>

      <section className="ex-b-workbench" aria-label="Filter and preference controls">
        <div className="ex-lane ex-lane--req">
          <div className="ex-lane__head">
            <h2 className="ex-lane__title">Must have</h2>
            <span className="dsc-role-tag dsc-role-tag--filter mono">
              Determines who appears {reqN > 0 ? `(${reqN})` : ""}
            </span>
          </div>
          <p className="ex-lane__sub">Only colleges meeting these stay in the list.</p>
          <div className="ex-lane__controls">
            <MajorPicker
              compact
              concepts={concepts}
              selected={settings.filters.majors}
              onChange={(majors) => update({ filters: { ...settings.filters, majors } })}
            />
            <div>
              <span className="dsc-sublabel" style={{ marginTop: 0 }}>Quick region</span>
              <div className="ex-chip-selects" role="group" aria-label="Quick regions">
                {QUICK_REGIONS.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="ex-opt-chip"
                    aria-pressed={settings.filters.regions.includes(r.id)}
                    onClick={() => toggleRegion(r.id)}
                  >
                    {r.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="ex-linkbtn"
                  style={{ marginLeft: 4 }}
                  onClick={() => setAllOpen(true)}
                >
                  All controls ({reqN + prefN} on) →
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="ex-lane ex-lane--pref">
          <div className="ex-lane__head">
            <h2 className="ex-lane__title">Prioritize</h2>
            <span className="dsc-role-tag dsc-role-tag--priority mono">
              Determines who ranks higher {prefN > 0 ? `(${prefN})` : ""}
            </span>
          </div>
          <p className="ex-lane__sub">Pushes colleges higher without hiding anyone.</p>
          <div className="ex-lane__controls">
            <RadioSegment
              legend="Family income bracket"
              value={settings.weights.netPriceBracket}
              options={BRACKET_OPTIONS}
              layout="wrap"
              onChange={(v) =>
                update({
                  weights: {
                    ...settings.weights,
                    netPriceBracket: NET_PRICE_BRACKETS.includes(v) ? (v as NetPriceBracket) : "avg",
                  },
                })
              }
            />
            <div>
              <span className="dsc-sublabel" style={{ marginTop: 0 }}>Lift colleges with</span>
              <div className="ex-chip-selects" role="group" aria-label="Quick priorities">
                <button
                  type="button"
                  className="ex-opt-chip"
                  aria-pressed={settings.weights.netPrice !== "off"}
                  onClick={() => togglePrefHigh("netPrice")}
                >
                  Lower net price
                </button>
                <button
                  type="button"
                  className="ex-opt-chip"
                  aria-pressed={settings.weights.instGrant !== "off"}
                  onClick={() => togglePrefHigh("instGrant")}
                >
                  Grants from college
                </button>
                <button
                  type="button"
                  className="ex-opt-chip"
                  aria-pressed={settings.weights.overallGrad !== "off"}
                  onClick={() => togglePrefHigh("overallGrad")}
                >
                  Graduation rate
                </button>
                <button
                  type="button"
                  className="ex-opt-chip"
                  aria-pressed={settings.weights.smallClasses !== "off"}
                  onClick={() => togglePrefHigh("smallClasses")}
                >
                  Smaller classes
                </button>
              </div>
            </div>
            <details>
              <summary className="ex-linkbtn">
                Optional student community outcomes (private in tab)
              </summary>
              <div style={{ marginTop: 10 }}>
                <OptionalCommunitySection
                  weights={settings.weights}
                  onChange={(weights) => update({ weights })}
                />
              </div>
            </details>
          </div>
        </div>
      </section>

      <div className="ex-ribbon" role="group" aria-label="Example searches">
        <span className="ex-ribbon__label">Try an example:</span>
        {STARTER_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="ex-ribbon-chip"
            aria-pressed={preset === p.id}
            onClick={() => {
              setPreset(p.id);
              setSettings(presetById(p.id).settings());
              setCustomSort(null);
              setShown(SHOW_MORE_STEPS[0]);
            }}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div className={`dsc-results${pins.length ? " dsc-results--tray" : ""}`}>
        {chips.length > 0 || selectivityNote ? (
          <PlainActiveSearchBar
            chips={chips}
            selectivityNote={selectivityNote}
            onRemoveChip={removeChip}
            onOpenControls={() => setAllOpen(true)}
            onResetAll={resetAll}
          />
        ) : null}

        <ExploreResultsHeader
          headingId="ex-b-results-h"
          countText={countText}
          ordered={ordered}
          customSort={Boolean(customSort)}
          capActive={capActive}
          onIncludeAllSelective={() => update({ selectivity: "unconstrained" })}
          view={view}
          onView={setView}
          quickAdd={
            <ExploreQuickAdd
              schools={universe}
              pins={pins}
              full={pins.length >= 25}
              onToggle={onTogglePin}
              inputRefExternal={quickAddRef}
            />
          }
        />

        <ExploreCaveats filters={settings.filters} concepts={concepts} />

        {universe && totalMatches === 0 ? (
          <ExploreEmptyState
            universe={universe}
            settings={settings}
            concepts={concepts}
            onApplySettings={(next) => {
              setPreset(null);
              setSettings(dropOrphanWeights(settings, next));
            }}
            onClearRequirements={clearRequirementsOnly}
          />
        ) : null}

        {view === "cards" && visible.length > 0 ? (
          <ol className="dsc-cards" aria-labelledby="ex-b-results-h">
            {visible.map((r) => {
              const key = shortlistKey(r.school);
              return (
                <li key={r.school.unitid}>
                  <ExploreResultCard
                    ranked={r}
                    weights={settings.weights}
                    filters={settings.filters}
                    concepts={concepts}
                    ordered={ordered}
                    referenceCount={coreCount}
                    pinned={pins.includes(key)}
                    pinDisabled={pins.length >= 25}
                    onTogglePin={() => onTogglePin(r.school)}
                  />
                </li>
              );
            })}
          </ol>
        ) : null}

        {view === "table" && visible.length > 0 ? (
          <ExploreResultsTable
            rows={visible}
            weights={settings.weights}
            filters={settings.filters}
            concepts={concepts}
            ordered={ordered}
            sort={sort}
            onSort={onSort}
            bracket={bracket}
            pins={pins}
            pinsFull={pins.length >= 25}
            onTogglePin={onTogglePin}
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

        <ExploreShortlistBar
          items={pinnedItems}
          expanded={trayExpanded}
          onToggleExpanded={() => setTrayExpanded((v) => !v)}
          onUnpin={(key) => setPins((prev) => prev.filter((k) => k !== key))}
          onClear={() => setPins([])}
          briefingHref={briefingPath(pins)}
        />
      </div>

      <ExploreAllControlsDrawer
        open={allOpen}
        onClose={() => setAllOpen(false)}
        matchLine={countText}
        settings={settings}
        onUpdate={update}
        concepts={concepts}
        excludeSpecialty={excludeSpecialty}
        onExcludeSpecialty={setExcludeSpecialty}
        checklist={checklist}
        onChecklist={setChecklist}
      />

      <ExplorePrivacyFooter />
    </div>
  );
}
