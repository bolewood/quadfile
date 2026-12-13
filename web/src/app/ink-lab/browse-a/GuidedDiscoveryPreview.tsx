"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CheckList, LevelControl, RadioSegment } from "@/components/discovery/controls";
import { AlsoAskPanel } from "@/components/discovery/AlsoAskPanel";
import { MajorPicker } from "@/components/discovery/FilterPanel";
import { BRACKET_OPTIONS } from "@/components/discovery/PriorityPanel";
import { DEFAULT_SORT_DIR, type SortDir } from "@/components/discovery/ResultsTable";
import { RESEARCH_TOPICS } from "@/components/discovery/AiPromptStudio";
import { useDataset } from "@/components/discovery/useDiscoveryData";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import { DEFAULT_WEIGHTS, rankSchools } from "@/lib/discovery-ranker";
import {
  ADMIT_BAND_PRESETS,
  REGION_OPTIONS,
  SHOW_MORE_STEPS,
  SIZE_LABEL,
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
  type SizeBucket,
} from "@/lib/discovery-types";
import {
  blankExploreSettings,
  buildPlainChips,
  preferenceCount,
  requirementCount,
} from "../browse-explore/explore-helpers";
import {
  EXAMPLE_ROLE_TAGS,
  ExampleMotifIcon,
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

type GuidedStage = "welcome" | "guided" | "results";

const GUIDED_STEPS = [
  { id: "req", title: "Must have", sub: "Determines which colleges appear" },
  { id: "pref", title: "Matters most", sub: "Determines which colleges appear higher" },
  { id: "opt", title: "Optional community & notes", sub: "Private in tab · export notes optional" },
] as const;

export function GuidedDiscoveryPreview({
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

  const [stage, setStage] = useState<GuidedStage>("welcome");
  const [step, setStep] = useState(0);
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

  // Expand shortlist bar on wide screens; keep collapsed by default on mobile (<= 640px).
  useEffect(() => {
    if (typeof window !== "undefined") {
      setTrayExpanded(window.innerWidth > 640);
    }
  }, []);

  // Preview-only URL seed helper (?demoState=... & ?demoSaved=...)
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
      if (seed.startAtResults) setStage("results");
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

  const applyExample = (id: PresetId) => {
    setPreset(id);
    setSettings(presetById(id).settings());
    setCustomSort(null);
    setShown(SHOW_MORE_STEPS[0]);
    setStage("results");
  };

  const resetAll = () => {
    setPreset(null);
    setSettings(blankExploreSettings());
    setExcludeSpecialty(true);
    setChecklist([]);
    setCustomSort(null);
    setShown(SHOW_MORE_STEPS[0]);
    setStage("results");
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

  const gotoHaveList = () => {
    setStage("results");
    setTimeout(() => quickAddRef.current?.focus(), 60);
  };

  return (
    <div className="ex-shell" data-seeded={seeded ? "true" : "false"}>
      <ExplorePreviewBar active="a" />

      <header className="ex-a-hero">
        <div>
          <p className="ex-kicker">College Finder · {coreCount.toLocaleString("en-US")} four-year colleges</p>
          <h1 className="ex-h1">
            What matters <em>to you</em>?
          </h1>
          <p className="ex-lead">
            Tell us which colleges meet your <strong>must-have requirements</strong> and what{" "}
            <strong>preferences</strong> should lift schools to the top — computed privately in your browser over federal data and Common Data Sets.
          </p>
          <div className="ex-a-hero__actions">
            {stage !== "guided" ? (
              <button
                type="button"
                className="cd-btn ex-a-hero__primary"
                onClick={() => {
                  setStep(0);
                  setStage("guided");
                }}
              >
                Start with 3 quick questions →
              </button>
            ) : (
              <button
                type="button"
                className="cd-btn cd-btn--ghost ex-a-hero__primary"
                onClick={() => setStage("results")}
              >
                Jump to {totalMatches.toLocaleString("en-US")} colleges →
              </button>
            )}
            <button type="button" className="cd-btn cd-btn--ghost" onClick={() => setAllOpen(true)}>
              All controls
            </button>
          </div>
          <div className="ex-links">
            <button type="button" className="ex-linkbtn" onClick={gotoHaveList}>
              I already have a list
            </button>
            <span aria-hidden="true">·</span>
            {stage === "welcome" ? (
              <button type="button" className="ex-linkbtn" onClick={() => setStage("results")}>
                Browse all {coreCount.toLocaleString("en-US")} A–Z
              </button>
            ) : (
              <Link href="/schools">Open A–Z directory →</Link>
            )}
            <span aria-hidden="true">·</span>
            <Link href="/methodology/discovery">How ordering works</Link>
          </div>
        </div>

        <aside className="ex-a-diagram" aria-label="How requirements and preferences work">
          <div className="ex-a-diagram__row">
            <span className="ex-a-diagram__badge ex-a-diagram__badge--req">Must have</span>
            <div className="ex-a-diagram__copy">
              <strong>Requirements filter the list</strong>
              <span>Determines which colleges appear (majors, region, size, admit rate).</span>
            </div>
          </div>
          <div className="ex-a-diagram__row">
            <span className="ex-a-diagram__badge ex-a-diagram__badge--pref">Prioritize</span>
            <div className="ex-a-diagram__copy">
              <strong>Preferences set the order</strong>
              <span>Determines which qualifying colleges appear higher (price, grants, graduation).</span>
            </div>
          </div>
        </aside>
      </header>

      {stage === "welcome" ? (
        <section className="ex-examples" aria-labelledby="ex-examples-a-h">
          <div className="ex-examples__head">
            <h2 id="ex-examples-a-h" className="ex-h2">
              Or try an example search
            </h2>
            <span className="dsc-hint" style={{ margin: 0 }}>
              Notice how each combines requirements with preferences
            </span>
          </div>
          <ul className="ex-examples__grid">
            {STARTER_PRESETS.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="ex-example-btn"
                  aria-pressed={preset === p.id}
                  onClick={() => applyExample(p.id)}
                >
                  <span className="ex-example-btn__icon">
                    <ExampleMotifIcon id={p.id} />
                  </span>
                  <span className="ex-example-btn__title">{p.label}</span>
                  <span className="ex-example-btn__blurb">{p.blurb}</span>
                  <div className="ex-example-btn__tags">
                    {EXAMPLE_ROLE_TAGS[p.id].map((t) => (
                      <span
                        key={t.text}
                        className={`ex-mini-tag${t.kind === "pref" ? " ex-mini-tag--pref" : ""}`}
                      >
                        {t.text}
                      </span>
                    ))}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {stage === "guided" ? (
        <section className="ex-guided-card" aria-labelledby="ex-guided-step-title">
          <div className="ex-guided-top">
            <ol className="ex-steps-nav" aria-label="Guided questions">
              {GUIDED_STEPS.map((gs, i) => (
                <li key={gs.id}>
                  <button
                    type="button"
                    className="ex-step-pill"
                    aria-current={step === i ? "step" : undefined}
                    onClick={() => setStep(i)}
                  >
                    <span className="nums">{i + 1}.</span> {gs.title}
                  </button>
                </li>
              ))}
            </ol>
            <button type="button" className="ex-linkbtn" onClick={() => setStage("welcome")}>
              Back to welcome
            </button>
          </div>

          <div className="ex-guided-role">
            <h2 id="ex-guided-step-title" className="ex-h2">
              Step {step + 1}: {GUIDED_STEPS[step].title}
            </h2>
            <span className={`dsc-role-tag mono ${step === 0 ? "dsc-role-tag--filter" : "dsc-role-tag--priority"}`}>
              {GUIDED_STEPS[step].sub}
            </span>
          </div>

          {step === 0 ? (
            <div className="ex-guided-cols">
              <div>
                <MajorPicker
                  compact
                  concepts={concepts}
                  selected={settings.filters.majors}
                  onChange={(majors) => update({ filters: { ...settings.filters, majors } })}
                />
              </div>
              <div>
                <CheckList<number>
                  legend="Regions (leave blank for all U.S.)"
                  options={REGION_OPTIONS}
                  selected={settings.filters.regions}
                  onChange={(regions) => update({ filters: { ...settings.filters, regions } })}
                />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <CheckList<SizeBucket>
                  legend="Campus size"
                  options={(Object.keys(SIZE_LABEL) as SizeBucket[]).map((id) => ({ id, label: SIZE_LABEL[id] }))}
                  selected={settings.filters.sizes}
                  onChange={(sizes) => update({ filters: { ...settings.filters, sizes } })}
                />
                <RadioSegment
                  legend="Acceptance rate"
                  value={settings.filters.admitBand ? "25_75" : "any"}
                  layout="fill"
                  options={[
                    { id: "any", label: "Any rate" },
                    { id: "25_75", label: "25–75%" },
                    { id: "50_plus", label: "50%+" },
                  ]}
                  onChange={(id) =>
                    update({
                      filters: {
                        ...settings.filters,
                        admitBand: ADMIT_BAND_PRESETS.find((p) => p.id === id)?.band ?? null,
                      },
                    })
                  }
                />
              </div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="ex-guided-cols">
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <RadioSegment
                  legend="Family income bracket for net price"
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
                <LevelControl
                  legend="Lower net price"
                  value={settings.weights.netPrice}
                  onChange={(v) => update({ weights: { ...settings.weights, netPrice: v } })}
                />
                <LevelControl
                  legend="Grants from the college"
                  value={settings.weights.instGrant}
                  onChange={(v) => update({ weights: { ...settings.weights, instGrant: v } })}
                />
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                <LevelControl
                  legend="Overall 6-year graduation rate"
                  value={settings.weights.overallGrad}
                  onChange={(v) => update({ weights: { ...settings.weights, overallGrad: v } })}
                />
                <LevelControl
                  legend="Smaller classes & faculty access"
                  value={settings.weights.smallClasses}
                  onChange={(v) => update({ weights: { ...settings.weights, smallClasses: v } })}
                />
                <LevelControl
                  legend="10-year median earnings"
                  value={settings.weights.earnings}
                  onChange={(v) => update({ weights: { ...settings.weights, earnings: v } })}
                />
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            <div className="ex-guided-cols">
              <OptionalCommunitySection
                weights={settings.weights}
                onChange={(weights) => update({ weights })}
                promptNote
              />
              <div>
                <AlsoAskPanel selected={checklist} onChange={setChecklist} />
              </div>
            </div>
          ) : null}

          <div className="ex-guided-foot">
            <span className="dsc-hint" style={{ margin: 0 }}>
              {reqN} {reqN === 1 ? "requirement" : "requirements"} · {prefN} {prefN === 1 ? "preference" : "preferences"}
            </span>
            <div className="ex-guided-foot__actions">
              {step > 0 ? (
                <button type="button" className="cd-btn cd-btn--ghost" onClick={() => setStep(step - 1)}>
                  ← Back
                </button>
              ) : null}
              {step < 2 ? (
                <button type="button" className="cd-btn cd-btn--ghost" onClick={() => setStep(step + 1)}>
                  Next: {GUIDED_STEPS[step + 1].title} →
                </button>
              ) : null}
              <button type="button" className="cd-btn" onClick={() => setStage("results")}>
                See {totalMatches.toLocaleString("en-US")} matching colleges →
              </button>
            </div>
          </div>
        </section>
      ) : null}

      {stage === "results" ? (
        <div className={`dsc-results${pins.length ? " dsc-results--tray" : ""}`}>
          <div style={{ marginTop: 14, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <button
              type="button"
              className="ex-linkbtn"
              onClick={() => setStage("guided")}
            >
              ← Edit guided questions
            </button>
            <span aria-hidden="true" className="dsc-hint" style={{ margin: 0 }}>·</span>
            <button
              type="button"
              className="ex-linkbtn"
              onClick={() => setStage("welcome")}
            >
              View examples
            </button>
          </div>

          <PlainActiveSearchBar
            chips={chips}
            selectivityNote={selectivityNote}
            onRemoveChip={removeChip}
            onOpenControls={() => setAllOpen(true)}
            onResetAll={resetAll}
          />

          <ExploreResultsHeader
            headingId="ex-a-results-h"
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
            <ol className="dsc-cards" aria-labelledby="ex-a-results-h">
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
      ) : null}

      <ExploreAllControlsDrawer
        open={allOpen}
        onClose={() => {
          setAllOpen(false);
          setStage("results");
        }}
        matchLine={countText}
        settings={settings}
        onUpdate={(patch) => {
          update(patch);
        }}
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
