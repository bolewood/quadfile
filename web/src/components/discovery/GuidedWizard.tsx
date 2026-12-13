"use client";

import { useEffect, useRef, useState } from "react";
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

export const WIZARD_STEPS = [
  "What do you already know?",
  "What matters most to you?",
  "Anything else you’d like to explore?",
] as const;

const WIZARD_STEP_HINTS = [
  "Skip anything you haven’t decided yet — only choices you make here filter which colleges appear.",
  "Everything here helps lift stronger matches higher without hiding colleges or predicting individual admission chances.",
  "Both boxes below are optional, stay strictly in this browser tab, and never limit your list.",
] as const;

/**
 * Guided setup state of /browse: three focused steps with live matching count,
 * early exit to results on any step, and contextual family-income disclosure
 * when net price matters. Only the active step mounts so controls never repeat.
 */
export function GuidedWizard({
  step,
  onStep,
  onDone,
  onBackToWelcome,
  onOpenPro,
  matchCount,
  loading,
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
  step: number;
  onStep: (n: number) => void;
  onDone: () => void;
  onBackToWelcome: () => void;
  onOpenPro: () => void;
  matchCount: number | null;
  loading: boolean;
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
  const setW = <K extends keyof typeof weights>(key: K, value: (typeof weights)[K]) =>
    update({ weights: { ...weights, [key]: value } });
  const setF = <K extends keyof typeof filters>(key: K, value: (typeof filters)[K]) =>
    update({ filters: { ...filters, [key]: value } });
  const band = bandChoice(filters.admitBand);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stepChanged = useRef(false);
  const [incomeManualOpen, setIncomeManualOpen] = useState(
    weights.netPrice !== "off" || weights.netPriceBracket !== "avg",
  );
  const showIncome = incomeManualOpen || weights.netPrice !== "off" || weights.netPriceBracket !== "avg";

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
  const liveLabel =
    matchCount === null
      ? loading
        ? "Counting matching colleges…"
        : "Counting colleges…"
      : `${matchCount.toLocaleString("en-US")} matching ${matchCount === 1 ? "college" : "colleges"}`;

  return (
    <section className="dsc-guided-stage" aria-labelledby="dsc-guided-h1">
      <div className="dsc-guided-bar">
        <button type="button" className="dsc-linkbtn" onClick={onBackToWelcome}>
          ← Back to welcome
        </button>
        <div className="dsc-guided-bar__right">
          <span className="dsc-live-count nums" aria-live="polite" data-testid="dsc-guided-count">
            {liveLabel}
          </span>
          <button
            type="button"
            className="cd-btn cd-btn--ghost"
            onClick={onOpenPro}
            ref={proButtonRef}
            aria-haspopup="dialog"
          >
            All search options
          </button>
        </div>
      </div>

      <h1 id="dsc-guided-h1" className="dsc-hero__title serif dsc-guided-stage__title">
        Build <em>your</em> search
      </h1>
      <p className="dsc-hint dsc-guided-stage__deck">
        Three short steps. Answer what you know, skip what you don’t, and jump straight into results whenever you’re ready.
      </p>

      <div className="dsc-wizard cd-card" ref={bodyRef} id="dsc-wizard-body">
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

        <h2 className="dsc-wizard__steptitle" tabIndex={-1}>
          Step {step + 1} of 3: {WIZARD_STEPS[step]}
        </h2>
        <p className="dsc-hint dsc-wizard__rolehint">{WIZARD_STEP_HINTS[step]}</p>

        {step === 0 ? (
          <div className="dsc-wizard__grid dsc-wizard__grid--two">
            <div className="dsc-wizard__col dsc-rows">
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
              <RadioSegment<BandChoice>
                legend="Acceptance rate (optional filter)"
                value={band}
                layout="fill"
                options={[
                  ...ADMIT_BAND_PRESETS.map((p) => ({ id: p.id as BandChoice, label: p.label })),
                  ...(band === "custom" ? [{ id: "custom" as BandChoice, label: "Custom" }] : []),
                ]}
                onChange={(v) => {
                  if (v !== "custom") setF("admitBand", ADMIT_BAND_PRESETS.find((p) => p.id === v)?.band ?? null);
                }}
                hint="Need a custom admit range? Set it in All search options."
              />
            </div>

            <div className="dsc-wizard__col dsc-inline">
              <CheckList<number> legend="Regions" options={REGION_OPTIONS} selected={filters.regions} onChange={(v) => setF("regions", v)} />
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
              <CheckList<LocaleBucket>
                legend="Campus setting"
                options={(Object.keys(LOCALE_LABEL) as LocaleBucket[]).map((id) => ({ id, label: LOCALE_LABEL[id] }))}
                selected={filters.locales}
                onChange={(v) => setF("locales", v)}
              />
            </div>
          </div>
        ) : null}

        {step === 1 ? (
          <div className="dsc-wizard__grid dsc-wizard__grid--two">
            <div className="dsc-wizard__col dsc-rows">
              <LevelControl legend="Lower net price" value={weights.netPrice} onChange={(v) => setW("netPrice", v)} />
              {showIncome ? (
                <div className="dsc-income-reveal">
                  <RadioSegment
                    legend="Family income range (optional — stays in this browser tab)"
                    value={weights.netPriceBracket}
                    options={BRACKET_OPTIONS}
                    layout="wrap"
                    onChange={(v) =>
                      setW(
                        "netPriceBracket",
                        (NET_PRICE_BRACKETS as readonly string[]).includes(v) ? (v as NetPriceBracket) : "avg",
                      )
                    }
                    hint="Defaults to the overall average net price. Never saved or sent anywhere."
                  />
                </div>
              ) : (
                <p className="dsc-hint" style={{ margin: 0 }}>
                  Using overall average net price.{" "}
                  <button type="button" className="dsc-linkbtn" onClick={() => setIncomeManualOpen(true)}>
                    Choose a family income range (optional)
                  </button>
                </p>
              )}
              <LevelControl legend="Grants from the college" value={weights.instGrant} onChange={(v) => setW("instGrant", v)} />
              <LevelControl legend="Lower graduate debt" value={weights.lowDebt} onChange={(v) => setW("lowDebt", v)} />
              <LevelControl legend="10-year median earnings" value={weights.earnings} onChange={(v) => setW("earnings", v)} />
            </div>

            <div className="dsc-wizard__col dsc-rows">
              <LevelControl legend="Overall graduation rate" value={weights.overallGrad} onChange={(v) => setW("overallGrad", v)} />
              <LevelControl legend="Residential campus" value={weights.residential} onChange={(v) => setW("residential", v)} />
              <LevelControl legend="Smaller classes & faculty access" value={weights.smallClasses} onChange={(v) => setW("smallClasses", v)} />
              <RadioSegment
                legend="Very selective colleges in your top 20"
                value={selectivity}
                options={SELECTIVITY_OPTIONS}
                layout="fill"
                onChange={(m) => update({ selectivity: m })}
                hint="Balanced keeps up to 5 colleges under 15% admit rate in the top 20; Remove the selectivity limit orders purely by your choices."
              />
            </div>
          </div>
        ) : null}

        {step === 2 ? (
          <div className="dsc-wizard__grid dsc-wizard__grid--two">
            <div className="dsc-wizard__col">
              <GroupControls weights={weights} onChange={(w) => update({ weights: w })} askForGroups={askForGroups} />
              <CheckList legend="Institutional mission (optional filter)" options={MISSION_OPTIONS} selected={filters.missions} onChange={(v) => setF("missions", v)} />
            </div>

            <div className="dsc-wizard__col dsc-rows">
              <fieldset className="dsc-fieldset dsc-ai-box">
                <legend className="dsc-legend">Outside topics for a later AI prompt (optional · does not filter or reorder)</legend>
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
                  If you export an AI prompt after saving colleges, these remind your assistant to look up external guides.
                </p>
              </fieldset>

              <fieldset className="dsc-fieldset">
                <legend className="dsc-legend">Published Common Data Set requirements</legend>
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
                <div className="dsc-universe">
                  <Toggle checked={excludeSpecialty} onChange={onExcludeSpecialty}>
                    {"Exclude specialty, online-only & tiny (<250 undergrad) campuses"}
                  </Toggle>
                </div>
              </fieldset>
            </div>
          </div>
        ) : null}

        <div className="dsc-wizard__foot">
          {step > 0 ? (
            <button type="button" className="cd-btn cd-btn--ghost" onClick={() => go(step - 1, true)}>
              <span aria-hidden="true">← </span>Back
            </button>
          ) : null}
          {lastStep ? (
            <button type="button" className="cd-btn dsc-btn-forest" onClick={onDone}>
              {matchCount !== null ? `See ${matchCount.toLocaleString("en-US")} matching colleges` : "See matching colleges"}{" "}
              <span aria-hidden="true">→</span>
            </button>
          ) : (
            <>
              <button type="button" className="cd-btn cd-btn--ghost" onClick={onDone}>
                Skip ahead & see {matchCount !== null ? matchCount.toLocaleString("en-US") : "colleges"}
              </button>
              <button type="button" className="cd-btn dsc-btn-forest" onClick={() => go(step + 1, true)}>
                Next: {WIZARD_STEPS[step + 1]} <span aria-hidden="true">→</span>
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
