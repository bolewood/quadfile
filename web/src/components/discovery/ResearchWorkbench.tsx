"use client";

import { useState, type Ref } from "react";
import { BRACKET_LABEL, REGION_OPTIONS, activePriorityCount, type StudioSettings } from "@/lib/discovery-ui";
import { NET_PRICE_BRACKETS, type ConceptInfo, type DiscoveryWeights, type Level, type NetPriceBracket } from "@/lib/discovery-types";
import { MajorPicker } from "./FilterPanel";
import { BRACKET_OPTIONS, GroupControls } from "./PriorityPanel";
import { RadioSegment } from "./controls";

type QuickPrefKey = "netPrice" | "instGrant" | "overallGrad" | "smallClasses" | "earnings" | "residential";

const QUICK_PREFS: readonly { key: QuickPrefKey; label: string }[] = [
  { key: "netPrice", label: "Lower net price" },
  { key: "instGrant", label: "Grants from the college" },
  { key: "overallGrad", label: "Graduation rate" },
  { key: "smallClasses", label: "Smaller classes" },
  { key: "earnings", label: "10-year earnings" },
  { key: "residential", label: "Residential campus" },
];

/**
 * Alternative B's compact two-lane live workbench integrated inside Research mode.
 * On desktop it remains cleanly accessible above the results; on phones (<= 768px)
 * it hides behind `Edit search` so configured or guided arrivals see #1 immediately.
 */
export function ResearchWorkbench({
  id = "dsc-workbench",
  mobileOpen,
  settings,
  update,
  concepts,
  askForGroups,
  excludeSpecialty,
  onOpenAll,
  proButtonRef,
}: {
  id?: string;
  mobileOpen: boolean;
  settings: StudioSettings;
  update: (patch: Partial<StudioSettings>) => void;
  concepts: readonly ConceptInfo[];
  askForGroups: boolean;
  excludeSpecialty: boolean;
  onOpenAll: () => void;
  proButtonRef: Ref<HTMLButtonElement>;
}) {
  const { filters, weights, selectivity } = settings;
  const [incomeOpen, setIncomeOpen] = useState(false);
  const [groupsOpen, setGroupsOpen] = useState(askForGroups || weights.groups.length > 0);
  const showIncome = incomeOpen || weights.netPrice !== "off" || weights.netPriceBracket !== "avg";
  const showGroups = groupsOpen || askForGroups || weights.groups.length > 0;

  const setF = <K extends keyof typeof filters>(key: K, value: (typeof filters)[K]) =>
    update({ filters: { ...filters, [key]: value } });

  const toggleRegion = (regionId: number) => {
    const on = filters.regions.includes(regionId);
    setF("regions", on ? filters.regions.filter((r) => r !== regionId) : [...filters.regions, regionId]);
  };

  const toggleQuickPref = (key: QuickPrefKey) => {
    const next: Level = weights[key] === "off" ? "high" : "off";
    update({ weights: { ...weights, [key]: next } as DiscoveryWeights });
  };

  const activeTotal =
    filters.majors.length +
    filters.regions.length +
    filters.locales.length +
    filters.sizes.length +
    filters.controls.length +
    filters.missions.length +
    (filters.admitBand ? 1 : 0) +
    (filters.requireCdsMerit ? 1 : 0) +
    (filters.requireCdsIntlAid ? 1 : 0) +
    (filters.requireSmallClasses ? 1 : 0) +
    (selectivity !== "balanced" ? 1 : 0) +
    (excludeSpecialty ? 0 : 1) +
    activePriorityCount(weights, filters);

  return (
    <section
      id={id}
      className="dsc-wb"
      data-mobile-open={mobileOpen ? "true" : "false"}
      aria-label="Edit requirements and what matters most"
    >
      <div className="dsc-wb__lane dsc-wb__lane--req">
        <div className="dsc-wb__head">
          <h2 className="dsc-wb__title">Must have</h2>
          <span className="dsc-wb__sub">Only colleges meeting these appear in results</span>
        </div>

        <MajorPicker compact concepts={concepts} selected={filters.majors} onChange={(m) => setF("majors", m)} />

        <div className="dsc-wb__block">
          <p className="dsc-legend" style={{ margin: "0 0 6px" }}>
            Region (optional)
          </p>
          <div className="dsc-wb__chips" role="group" aria-label="Quick region filter">
            {REGION_OPTIONS.map((r) => {
              const on = filters.regions.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  className="dsc-wb-chip"
                  aria-pressed={on}
                  onClick={() => toggleRegion(r.id)}
                >
                  {r.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="dsc-wb__foot">
          <button
            type="button"
            className="dsc-linkbtn"
            ref={proButtonRef}
            onClick={onOpenAll}
            aria-haspopup="dialog"
          >
            All search options ({activeTotal} active) →
          </button>
        </div>
      </div>

      <div className="dsc-wb__lane dsc-wb__lane--pref">
        <div className="dsc-wb__head">
          <h2 className="dsc-wb__title">What matters most</h2>
          <span className="dsc-wb__sub">Reorders qualifying colleges — not admission odds</span>
        </div>

        <div className="dsc-wb__block">
          <p className="dsc-legend" style={{ margin: "0 0 6px" }}>
            Lift colleges with
          </p>
          <div className="dsc-wb__chips" role="group" aria-label="Quick priorities">
            {QUICK_PREFS.map((p) => {
              const active = weights[p.key] !== "off";
              return (
                <button
                  key={p.key}
                  type="button"
                  className="dsc-wb-chip"
                  aria-pressed={active}
                  onClick={() => toggleQuickPref(p.key)}
                >
                  {p.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="dsc-wb__block">
          {showIncome ? (
            <div className="dsc-income-reveal">
              <RadioSegment
                legend="Family income range (optional — stays in this browser tab)"
                value={weights.netPriceBracket}
                options={BRACKET_OPTIONS}
                layout="wrap"
                onChange={(v) =>
                  update({
                    weights: {
                      ...weights,
                      netPriceBracket: (NET_PRICE_BRACKETS as readonly string[]).includes(v)
                        ? (v as NetPriceBracket)
                        : "avg",
                    },
                  })
                }
                hint={`Showing ${BRACKET_LABEL[weights.netPriceBracket]} net price; Lower net price uses this range when enabled.`}
              />
            </div>
          ) : (
            <p className="dsc-hint" style={{ margin: 0 }}>
              Cost uses overall average net price.{" "}
              <button type="button" className="dsc-linkbtn" onClick={() => setIncomeOpen(true)}>
                Set family income range (optional)
              </button>
            </p>
          )}
        </div>

        <div className="dsc-wb__block">
          {showGroups ? (
            <div className="dsc-wb__groups">
              <GroupControls weights={weights} onChange={(w) => update({ weights: w })} askForGroups={askForGroups} />
            </div>
          ) : (
            <button type="button" className="dsc-linkbtn" onClick={() => setGroupsOpen(true)}>
              + Optional student community outcomes (private in tab)
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
