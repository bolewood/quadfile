"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import {
  ADMIT_BAND_PRESETS,
  LOCALE_LABEL,
  MISSION_OPTIONS,
  REGION_OPTIONS,
  SELECTIVITY_OPTIONS,
  SIZE_LABEL,
  admitBandFromInputs,
  admitBandInverted,
  filterConcepts,
  MAJOR_CAVEAT,
} from "@/lib/discovery-ui";
import type {
  ConceptInfo,
  ControlFilter,
  DiscoveryFilters,
  Level,
  LocaleBucket,
  SelectivityMode,
  SizeBucket,
} from "@/lib/discovery-types";
import { CheckList, LevelControl, RadioSegment, Section, Toggle } from "./controls";

export type BandChoice = "any" | "25_75" | "50_plus" | "custom";

export function bandChoice(band: DiscoveryFilters["admitBand"]): BandChoice {
  if (band === null) return "any";
  const preset = ADMIT_BAND_PRESETS.find((p) => p.band && p.band.min === band.min && p.band.max === band.max);
  return preset ? preset.id : "custom";
}

/**
 * Intended-major search. `compact` (the guided setup) lists majors only once
 * the reader types, so the step stays a few lines tall; the full panel shows
 * the whole scrolling list.
 */
export function MajorPicker({
  concepts,
  selected,
  onChange,
  compact = false,
}: {
  concepts: readonly ConceptInfo[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
  compact?: boolean;
}) {
  const [query, setQuery] = useState("");
  const [removed, setRemoved] = useState("");
  const inputId = useId();
  const listId = useId();
  const hintId = useId();
  const pillsRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // Index of the pill just removed: after the re-render, focus moves to the pill
  // now in that place (or the one before), else to the search box, never to <body>.
  const pendingFocus = useRef<number | null>(null);
  const listed = !compact || query.trim() !== "";
  const matches = listed ? filterConcepts(concepts, query) : [];
  const label = (id: string) => concepts.find((c) => c.id === id)?.label ?? id;

  useEffect(() => {
    const i = pendingFocus.current;
    if (i === null) return;
    pendingFocus.current = null;
    const pills = pillsRef.current?.querySelectorAll<HTMLButtonElement>("button.dsc-pill") ?? [];
    const target = pills[Math.min(i, pills.length - 1)];
    if (target) target.focus();
    else searchRef.current?.focus();
  }, [selected]);

  function remove(id: string, index: number) {
    pendingFocus.current = index;
    setRemoved(`Removed ${label(id)}.`);
    onChange(selected.filter((x) => x !== id));
  }

  return (
    <div className="dsc-fieldset dsc-majorpick">
      <label htmlFor={inputId} className="dsc-legend">
        Intended major
      </label>
      {selected.length ? (
        <ul className="dsc-picked" aria-label="Chosen majors" ref={pillsRef}>
          {selected.map((id, i) => (
            <li key={id}>
              <button type="button" className="dsc-pill" aria-label={`Remove ${label(id)}`} onClick={() => remove(id, i)}>
                {label(id)} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <p className="sr-only" role="status">
        {removed}
      </p>
      <input
        ref={searchRef}
        id={inputId}
        type="search"
        className="dsc-input"
        value={query}
        placeholder="Search majors, e.g. nursing"
        onChange={(e) => setQuery(e.target.value)}
        aria-controls={listId}
        aria-describedby={hintId}
        autoComplete="off"
      />
      <div id={listId} className={listed ? "dsc-majors" : "dsc-majors dsc-majors--idle"} role="group" aria-label="Majors">
        {listed && matches.length === 0 ? <p className="dsc-hint">No major matches that search.</p> : null}
        {matches.map((c) => {
          const on = selected.includes(c.id);
          return (
            <label key={c.id} className="dsc-check">
              <input
                type="checkbox"
                checked={on}
                onChange={() => onChange(on ? selected.filter((x) => x !== c.id) : [...selected, c.id])}
              />
              <span>{c.label}</span>
            </label>
          );
        })}
      </div>
      <p id={hintId} className="dsc-hint">
        A school qualifies if federal records report bachelor’s degrees awarded in any chosen major — confirm current first-year program entry directly.
      </p>
    </div>
  );
}

/** The text a custom admit band shows in its inputs, so reopening the drawer keeps what the family typed. */
function customInputs(band: DiscoveryFilters["admitBand"]): { min: string; max: string } {
  if (band === null || bandChoice(band) !== "custom") return { min: "", max: "" };
  return { min: band.min === null ? "" : String(band.min), max: band.max === null ? "" : String(band.max) };
}

export function FilterPanel({
  filters,
  onChange,
  selectivity,
  onSelectivity,
  excludeSpecialty,
  onExcludeSpecialty,
  concepts,
  extendedStatus,
  majorDepth,
  onMajorDepth,
  headingId = "dsc-filters-heading",
}: {
  filters: DiscoveryFilters;
  onChange: (next: DiscoveryFilters) => void;
  selectivity: SelectivityMode;
  onSelectivity: (m: SelectivityMode) => void;
  excludeSpecialty: boolean;
  onExcludeSpecialty: (v: boolean) => void;
  concepts: readonly ConceptInfo[];
  extendedStatus: "idle" | "loading" | "ready" | "error";
  /** The Major depth priority, shown right under the major it depends on. */
  majorDepth: Level;
  onMajorDepth: (v: Level) => void;
  headingId?: string;
}) {
  const set = <K extends keyof DiscoveryFilters>(key: K, value: DiscoveryFilters[K]) => onChange({ ...filters, [key]: value });
  // Lazily from the active band: the drawer unmounts on close, and reopening
  // it must show the custom range still in force, not blank inputs.
  const [custom, setCustom] = useState<{ min: string; max: string }>(() => customInputs(filters.admitBand));
  const choice = bandChoice(filters.admitBand);
  const [customOpen, setCustomOpen] = useState(choice === "custom");
  const minId = useId();
  const maxId = useId();
  const bandErrorId = useId();
  const inverted = customOpen && admitBandInverted(custom.min, custom.max);
  // An inverted band is never applied: the list keeps its last good band and
  // the inputs say what to fix, instead of silently matching nothing.
  const applyCustom = (next: { min: string; max: string }) => {
    setCustom(next);
    if (!admitBandInverted(next.min, next.max)) set("admitBand", admitBandFromInputs(next.min, next.max));
  };
  const count = (...xs: (boolean | number)[]) => xs.reduce<number>((n, x) => n + (typeof x === "number" ? x : x ? 1 : 0), 0);

  return (
    <section className="dsc-panel" aria-labelledby={headingId}>
      <div className="dsc-panel__head">
        <h2 id={headingId} className="dsc-panel__title">
          Must have
        </h2>
      </div>
      <p className="dsc-hint">Only colleges meeting these appear in results. They never change result order.</p>

      <Section title="Major" open active={filters.majors.length}>
        <MajorPicker concepts={concepts} selected={filters.majors} onChange={(m) => set("majors", m)} />
        {filters.majors.length ? (
          <LevelControl legend="Major depth: many degrees in my major" value={majorDepth} onChange={onMajorDepth} hint={MAJOR_CAVEAT} />
        ) : null}
      </Section>

      <Section title="Selectivity" open active={count(selectivity !== "balanced", filters.admitBand !== null)}>
        <RadioSegment
          legend="Very selective schools"
          value={selectivity}
          options={SELECTIVITY_OPTIONS}
          layout="fill"
          onChange={onSelectivity}
          hint="Balanced shows up to 5 schools that admit under 15% in the top 20."
        />
        <RadioSegment<BandChoice>
          legend="Admit rate"
          value={customOpen ? "custom" : choice}
          layout="fill"
          options={[...ADMIT_BAND_PRESETS.map((p) => ({ id: p.id as BandChoice, label: p.label })), { id: "custom", label: "Custom" }]}
          onChange={(v) => {
            if (v === "custom") {
              setCustomOpen(true);
              applyCustom(custom);
              return;
            }
            setCustomOpen(false);
            set("admitBand", ADMIT_BAND_PRESETS.find((p) => p.id === v)?.band ?? null);
          }}
        />
        {customOpen ? (
          <div className="dsc-range">
            <label htmlFor={minId} className="dsc-sublabel">
              Lowest admit %
            </label>
            <input
              id={minId}
              className="dsc-input dsc-input--num"
              inputMode="decimal"
              value={custom.min}
              aria-invalid={inverted || undefined}
              aria-describedby={inverted ? bandErrorId : undefined}
              onChange={(e) => applyCustom({ ...custom, min: e.target.value })}
            />
            <label htmlFor={maxId} className="dsc-sublabel">
              Highest admit %
            </label>
            <input
              id={maxId}
              className="dsc-input dsc-input--num"
              inputMode="decimal"
              value={custom.max}
              aria-invalid={inverted || undefined}
              aria-describedby={inverted ? bandErrorId : undefined}
              onChange={(e) => applyCustom({ ...custom, max: e.target.value })}
            />
            {inverted ? (
              <p id={bandErrorId} className="dsc-error dsc-range__msg" role="alert">
                The lowest admit % must be less than or equal to the highest.
              </p>
            ) : null}
          </div>
        ) : null}
      </Section>

      <Section
        title="Setting & size"
        active={count(filters.locales.length, filters.sizes.length, filters.controls.length, filters.regions.length)}
      >
        <CheckList<LocaleBucket>
          legend="Campus setting"
          options={(Object.keys(LOCALE_LABEL) as LocaleBucket[]).map((id) => ({ id, label: LOCALE_LABEL[id] }))}
          selected={filters.locales}
          onChange={(v) => set("locales", v)}
        />
        <CheckList<SizeBucket>
          legend="Undergraduate size"
          options={(Object.keys(SIZE_LABEL) as SizeBucket[]).map((id) => ({ id, label: SIZE_LABEL[id] }))}
          selected={filters.sizes}
          onChange={(v) => set("sizes", v)}
        />
        <CheckList<ControlFilter>
          legend="Public or private"
          options={[
            { id: "public", label: "Public" },
            { id: "private", label: "Private nonprofit" },
          ]}
          selected={filters.controls}
          onChange={(v) => set("controls", v)}
        />
        <CheckList<number> legend="Region" options={REGION_OPTIONS} selected={filters.regions} onChange={(v) => set("regions", v)} />
      </Section>

      <Section title="Mission" active={filters.missions.length}>
        <CheckList
          legend="Institutional mission"
          options={MISSION_OPTIONS}
          selected={filters.missions}
          onChange={(v) => set("missions", v)}
          hint="Religious affiliation is the institution’s, not its students’ religion. HBCU status is from federal data; HSI and women’s college status are from the College Scorecard."
        />
      </Section>

      <Section
        title="From the school’s own report"
        active={count(filters.requireCdsMerit, filters.requireCdsIntlAid, filters.requireSmallClasses)}
      >
        <fieldset className="dsc-fieldset">
          <legend className="dsc-legend">Only schools whose Common Data Set shows</legend>
          <div className="dsc-checks">
            <Toggle checked={filters.requireCdsMerit} onChange={(v) => set("requireCdsMerit", v)}>
              Merit aid for students without need
            </Toggle>
            <Toggle checked={filters.requireCdsIntlAid} onChange={(v) => set("requireCdsIntlAid", v)}>
              Aid for international students
            </Toggle>
            <Toggle checked={filters.requireSmallClasses} onChange={(v) => set("requireSmallClasses", v)}>
              At least half of classes under 20 students
            </Toggle>
          </div>
          <p className="dsc-hint">Many schools don’t publish one, so these narrow the list a lot.</p>
          <p className="dsc-hint">Looking for named scholarship programs? <Link href="/scholarships">Browse scholarships →</Link></p>
        </fieldset>
      </Section>

      <div className="dsc-universe">
        <Toggle checked={excludeSpecialty} onChange={onExcludeSpecialty}>
          {"Exclude specialty, online-only & tiny (<250 undergrad) campuses"}
        </Toggle>
        {!excludeSpecialty && extendedStatus === "loading" ? <p className="dsc-hint">Loading more schools…</p> : null}
        {!excludeSpecialty && extendedStatus === "error" ? (
          <p className="dsc-hint">Couldn’t load the extra schools. Try again in a moment.</p>
        ) : null}
      </div>
    </section>
  );
}
