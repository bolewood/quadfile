"use client";

import { useEffect, useRef } from "react";
import type { ChecklistItem } from "@/lib/discovery-prompt";
import {
  ADMIT_BAND_PRESETS,
  LOCALE_LABEL,
  MAJOR_CAVEAT,
  MISSION_OPTIONS,
  REGION_OPTIONS,
  SELECTIVITY_OPTIONS,
  SIZE_LABEL,
  type StudioSettings,
} from "@/lib/discovery-ui";
import type { ConceptInfo, ControlFilter, LocaleBucket, NetPriceBracket, SizeBucket } from "@/lib/discovery-types";
import { NET_PRICE_BRACKETS } from "@/lib/discovery-types";
import { RESEARCH_TOPICS } from "./AiPromptStudio";
import { CheckList, LevelControl, RadioSegment, Toggle } from "./controls";
import { bandChoice, MajorPicker, type BandChoice } from "./FilterPanel";
import { BRACKET_OPTIONS, GroupControls } from "./PriorityPanel";

export const WIZARD_STEPS = ["Major & community", "Cost & campus", "Selectivity & filters"] as const;

const WIZARD_STEP_ROLE_HINTS = [
  "Major narrows who qualifies; group outcomes and major depth set result order.",
  "Setting, size, and public/private narrow who qualifies; cost and graduation set result order.",
  "Every option here narrows eligibility and published data requirements — none change result order.",
] as const;

/**
 * PRD 049 guided setup: three short steps, full width, with each priority
 * beside the filter it depends on (Major depth under the major; group weights
 * under the groups). Only the current step is mounted, so no control ever
 * exists twice on the page; the Pro drawer holds every control at once.
 */
export function GuidedWizard({
  open,
  onToggle,
  step,
  onStep,
  onDone,
  onOpenPro,
  settings,
  update,
  concepts,
  askForGroups,
  checklist,
  onChecklist,
  excludeSpecialty,
  onExcludeSpecialty,
  proButtonRef,
}: {
  open: boolean;
  onToggle: () => void;
  step: number;
  onStep: (n: number) => void;
  onDone: () => void;
  onOpenPro: () => void;
  settings: StudioSettings;
  update: (patch: Partial<StudioSettings>) => void;
  concepts: readonly ConceptInfo[];
  askForGroups: boolean;
  checklist: readonly ChecklistItem[];
  onChecklist: (next: ChecklistItem[]) => void;
  excludeSpecialty: boolean;
  onExcludeSpecialty: (v: boolean) => void;
  proButtonRef: React.Ref<HTMLButtonElement>;
}) {
  const { filters, weights, selectivity } = settings;
  const setW = <K extends keyof typeof weights>(key: K, value: (typeof weights)[K]) => update({ weights: { ...weights, [key]: value } });
  const setF = <K extends keyof typeof filters>(key: K, value: (typeof filters)[K]) => update({ filters: { ...filters, [key]: value } });
  const band = bandChoice(filters.admitBand);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stepChanged = useRef(false);

  // Next and Back put focus on the new step's heading (the step buttons were
  // left behind). A step button clicked directly keeps focus: its
  // aria-current changes in place, and the reader is already there.
  useEffect(() => {
    if (!stepChanged.current) return;
    stepChanged.current = false;
    bodyRef.current?.querySelector<HTMLElement>(".dsc-wizard__steptitle")?.focus();
  }, [step]);

  const go = (n: number, moveFocus: boolean) => {
    stepChanged.current = moveFocus;
    onStep(n);
  };
  const lastStep = step === WIZARD_STEPS.length - 1;

  return (
    <section className="dsc-wizard cd-card" aria-labelledby="dsc-wizard-heading" data-open={open ? "true" : "false"}>
      <div className="dsc-wizard__head">
        <div className="dsc-wizard__intro">
          <h2 id="dsc-wizard-heading" className="dsc-wizard__title">
            Or answer three quick questions
          </h2>
          <p className="dsc-wizard__sub">
            {WIZARD_STEPS.map((label, i) => (
              <span key={label} className="dsc-wizard__preview">
                {i > 0 ? <span aria-hidden="true"> · </span> : null}
                <span className="dsc-wizard__previewnum nums">{i + 1}</span> {label}
              </span>
            ))}
          </p>
        </div>
        <div className="dsc-wizard__headbtns">
          <button
            type="button"
            className={open ? "cd-btn cd-btn--ghost" : "cd-btn"}
            aria-expanded={open}
            aria-controls="dsc-wizard-body"
            onClick={onToggle}
          >
            {open ? (
              "Hide guided setup"
            ) : (
              <>
                Start guided setup <span aria-hidden="true">→</span>
              </>
            )}
          </button>
          <button type="button" className="cd-btn cd-btn--ghost" onClick={onOpenPro} ref={proButtonRef} aria-haspopup="dialog">
            All filters (Pro view)
          </button>
        </div>
      </div>

      <div id="dsc-wizard-body" className="dsc-wizard__body" hidden={!open} ref={bodyRef}>
        {open ? (
          <>
            <nav aria-label="Guided setup steps">
              <ol className="dsc-wizard__steps">
                {WIZARD_STEPS.map((label, i) => (
                  <li key={label}>
                    <button
                      type="button"
                      className="dsc-wizard__stepbtn"
                      aria-current={step === i ? "step" : undefined}
                      onClick={() => go(i, false)}
                    >
                      <span className="dsc-wizard__stepnum nums">{i + 1}</span> {label}
                    </button>
                  </li>
                ))}
              </ol>
            </nav>

            <h3 className="dsc-wizard__steptitle" tabIndex={-1}>
              Step {step + 1} of 3: {WIZARD_STEPS[step]}
            </h3>
            <p className="dsc-hint dsc-wizard__rolehint">{WIZARD_STEP_ROLE_HINTS[step]}</p>

            {step === 0 ? (
              <div className="dsc-wizard__grid">
                <div className="dsc-wizard__col">
                  <MajorPicker compact concepts={concepts} selected={filters.majors} onChange={(m) => setF("majors", m)} />
                  {filters.majors.length ? (
                    <div className="dsc-reveal">
                      <LevelControl
                        legend="Major depth: many degrees in my major"
                        value={weights.majorDepth}
                        onChange={(v) => setW("majorDepth", v)}
                        hint={MAJOR_CAVEAT}
                      />
                    </div>
                  ) : null}
                </div>
                <div className="dsc-wizard__col">
                  <GroupControls weights={weights} onChange={(w) => update({ weights: w })} askForGroups={askForGroups} />
                </div>
                <div className="dsc-wizard__col">
                  <fieldset className="dsc-fieldset">
                    <legend className="dsc-legend">Outside topics for your AI research</legend>
                    <div className="dsc-checks">
                      {RESEARCH_TOPICS.map((t) => {
                        const on = checklist.includes(t.id);
                        return (
                          <label key={t.id} className="dsc-check">
                            <input
                              type="checkbox"
                              checked={on}
                              onChange={() => onChecklist(on ? checklist.filter((x) => x !== t.id) : [...checklist, t.id])}
                            />
                            <span>{t.label}</span>
                          </label>
                        );
                      })}
                    </div>
                    <p className="dsc-hint">
                      Your AI will research these for every school on your shortlist; they don’t filter or reorder the list.
                    </p>
                  </fieldset>
                </div>
              </div>
            ) : null}

            {step === 1 ? (
              <div className="dsc-wizard__grid">
                <div className="dsc-wizard__col dsc-rows">
                  <RadioSegment
                    legend="Family income"
                    value={weights.netPriceBracket}
                    options={BRACKET_OPTIONS}
                    layout="wrap"
                    onChange={(v) => setW("netPriceBracket", (NET_PRICE_BRACKETS as readonly string[]).includes(v) ? (v as NetPriceBracket) : "avg")}
                  />
                  <LevelControl legend="Lower net price" value={weights.netPrice} onChange={(v) => setW("netPrice", v)} />
                  <LevelControl legend="Grants from the college" value={weights.instGrant} onChange={(v) => setW("instGrant", v)} />
                  <LevelControl legend="Lower graduate debt" value={weights.lowDebt} onChange={(v) => setW("lowDebt", v)} />
                  <LevelControl legend="10-year median earnings" value={weights.earnings} onChange={(v) => setW("earnings", v)} />
                </div>
                <div className="dsc-wizard__col dsc-rows">
                  <LevelControl legend="Overall graduation rate" value={weights.overallGrad} onChange={(v) => setW("overallGrad", v)} />
                  <LevelControl legend="Residential campus" value={weights.residential} onChange={(v) => setW("residential", v)} />
                  <LevelControl legend="Smaller classes" value={weights.smallClasses} onChange={(v) => setW("smallClasses", v)} />
                </div>
                <div className="dsc-wizard__col dsc-inline">
                  <CheckList<LocaleBucket>
                    legend="Setting"
                    options={(Object.keys(LOCALE_LABEL) as LocaleBucket[]).map((id) => ({ id, label: LOCALE_LABEL[id] }))}
                    selected={filters.locales}
                    onChange={(v) => setF("locales", v)}
                  />
                  <CheckList<SizeBucket>
                    legend="Undergraduate size"
                    options={(Object.keys(SIZE_LABEL) as SizeBucket[]).map((id) => ({ id, label: SIZE_LABEL[id] }))}
                    selected={filters.sizes}
                    onChange={(v) => setF("sizes", v)}
                  />
                  <CheckList<ControlFilter>
                    legend="Public or private"
                    options={[
                      { id: "public", label: "Public" },
                      { id: "private", label: "Private nonprofit" },
                    ]}
                    selected={filters.controls}
                    onChange={(v) => setF("controls", v)}
                  />
                </div>
              </div>
            ) : null}

            {step === 2 ? (
              <div className="dsc-wizard__grid">
                <div className="dsc-wizard__col dsc-rows">
                  <RadioSegment
                    legend="Very selective schools"
                    value={selectivity}
                    options={SELECTIVITY_OPTIONS}
                    layout="fill"
                    onChange={(m) => update({ selectivity: m })}
                    hint="Balanced shows up to 5 schools that admit under 15% in the top 20."
                  />
                  <RadioSegment<BandChoice>
                    legend="Admit rate"
                    value={band}
                    layout="fill"
                    options={[
                      ...ADMIT_BAND_PRESETS.map((p) => ({ id: p.id as BandChoice, label: p.label })),
                      ...(band === "custom" ? [{ id: "custom" as BandChoice, label: "Custom" }] : []),
                    ]}
                    onChange={(v) => {
                      if (v !== "custom") setF("admitBand", ADMIT_BAND_PRESETS.find((p) => p.id === v)?.band ?? null);
                    }}
                    hint="Set your own range under All filters."
                  />
                </div>
                <div className="dsc-wizard__col dsc-inline">
                  <CheckList<number> legend="Region" options={REGION_OPTIONS} selected={filters.regions} onChange={(v) => setF("regions", v)} />
                  <CheckList legend="Institutional mission" options={MISSION_OPTIONS} selected={filters.missions} onChange={(v) => setF("missions", v)} />
                </div>
                <div className="dsc-wizard__col">
                  <fieldset className="dsc-fieldset">
                    <legend className="dsc-legend">Only schools whose Common Data Set shows</legend>
                    <div className="dsc-checks">
                      <Toggle checked={filters.requireCdsMerit} onChange={(v) => setF("requireCdsMerit", v)}>
                        Merit aid for students without need
                      </Toggle>
                      <Toggle checked={filters.requireCdsIntlAid} onChange={(v) => setF("requireCdsIntlAid", v)}>
                        Aid for international students
                      </Toggle>
                      <Toggle checked={filters.requireSmallClasses} onChange={(v) => setF("requireSmallClasses", v)}>
                        Classes under 20 students
                      </Toggle>
                    </div>
                  </fieldset>
                  <div className="dsc-universe">
                    <Toggle checked={excludeSpecialty} onChange={onExcludeSpecialty}>
                      {"Exclude specialty, online-only & tiny (<250 undergrad) campuses"}
                    </Toggle>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="dsc-wizard__foot">
              {/* One filled button per step: Next until the last step, then Done. */}
              {step > 0 ? (
                <button type="button" className="cd-btn cd-btn--ghost" onClick={() => go(step - 1, true)}>
                  <span aria-hidden="true">← </span>Back
                </button>
              ) : null}
              <button type="button" className={lastStep ? "cd-btn dsc-btn-forest" : "cd-btn cd-btn--ghost"} onClick={onDone}>
                Done, view results <span aria-hidden="true">↓</span>
              </button>
              {lastStep ? null : (
                <button type="button" className="cd-btn" onClick={() => go(step + 1, true)}>
                  Next: {WIZARD_STEPS[step + 1]} <span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          </>
        ) : null}
      </div>
    </section>
  );
}
