"use client";

import { useId, useState } from "react";
import {
  ADMIT_BAND_PRESETS,
  LOCALE_LABEL,
  MISSION_OPTIONS,
  REGION_OPTIONS,
  SELECTIVITY_OPTIONS,
  SIZE_LABEL,
  admitBandFromInputs,
  filterConcepts,
} from "@/lib/discovery-ui";
import type {
  ControlFilter,
  DiscoveryFilters,
  LocaleBucket,
  MajorConcept,
  SelectivityMode,
  SizeBucket,
} from "@/lib/discovery-types";
import { CheckList, RadioSegment, Section, Toggle } from "./controls";

type BandChoice = "any" | "25_75" | "50_plus" | "custom";

function bandChoice(band: DiscoveryFilters["admitBand"]): BandChoice {
  if (band === null) return "any";
  const preset = ADMIT_BAND_PRESETS.find((p) => p.band && p.band.min === band.min && p.band.max === band.max);
  return preset ? preset.id : "custom";
}

function MajorPicker({
  concepts,
  selected,
  onChange,
}: {
  concepts: readonly MajorConcept[];
  selected: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const inputId = useId();
  const listId = useId();
  const matches = filterConcepts(concepts, query);
  const label = (id: string) => concepts.find((c) => c.id === id)?.label ?? id;
  return (
    <fieldset className="dsc-fieldset">
      <legend className="dsc-legend">Intended major</legend>
      {selected.length ? (
        <ul className="dsc-picked" aria-label="Chosen majors">
          {selected.map((id) => (
            <li key={id}>
              <button
                type="button"
                className="dsc-pill"
                aria-label={`Remove ${label(id)}`}
                onClick={() => onChange(selected.filter((x) => x !== id))}
              >
                {label(id)} <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <label htmlFor={inputId} className="dsc-sublabel">
        Search majors
      </label>
      <input
        id={inputId}
        type="search"
        className="dsc-input"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        aria-controls={listId}
        autoComplete="off"
      />
      <div id={listId} className="dsc-majors" role="group" aria-label="Majors">
        {matches.length === 0 ? <p className="dsc-hint">No major matches that search.</p> : null}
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
      <p className="dsc-hint">A school qualifies if it awarded a bachelor’s degree in any chosen major.</p>
    </fieldset>
  );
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
}: {
  filters: DiscoveryFilters;
  onChange: (next: DiscoveryFilters) => void;
  selectivity: SelectivityMode;
  onSelectivity: (m: SelectivityMode) => void;
  excludeSpecialty: boolean;
  onExcludeSpecialty: (v: boolean) => void;
  concepts: readonly MajorConcept[];
  extendedStatus: "idle" | "loading" | "ready" | "error";
}) {
  const set = <K extends keyof DiscoveryFilters>(key: K, value: DiscoveryFilters[K]) => onChange({ ...filters, [key]: value });
  const [custom, setCustom] = useState<{ min: string; max: string }>({ min: "", max: "" });
  const choice = bandChoice(filters.admitBand);
  const [customOpen, setCustomOpen] = useState(choice === "custom");
  const minId = useId();
  const maxId = useId();

  return (
    <section className="dsc-panel" aria-labelledby="dsc-filters-heading">
      <h2 id="dsc-filters-heading" className="dsc-panel__title">
        Filters
      </h2>
      <p className="dsc-hint">Filters include or exclude schools. They never change the order.</p>

      <Section title="Major" open>
        <MajorPicker concepts={concepts} selected={filters.majors} onChange={(m) => set("majors", m)} />
      </Section>

      <Section title="Selectivity" open>
        <RadioSegment
          legend="Very selective schools"
          value={selectivity}
          options={SELECTIVITY_OPTIONS}
          onChange={onSelectivity}
          hint="Balanced shows up to 5 schools that admit under 15% in the top 20."
        />
        <RadioSegment<BandChoice>
          legend="Admit rate"
          value={customOpen ? "custom" : choice}
          options={[...ADMIT_BAND_PRESETS.map((p) => ({ id: p.id as BandChoice, label: p.label })), { id: "custom", label: "Custom" }]}
          onChange={(v) => {
            if (v === "custom") {
              setCustomOpen(true);
              set("admitBand", admitBandFromInputs(custom.min, custom.max));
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
              onChange={(e) => {
                const next = { ...custom, min: e.target.value };
                setCustom(next);
                set("admitBand", admitBandFromInputs(next.min, next.max));
              }}
            />
            <label htmlFor={maxId} className="dsc-sublabel">
              Highest admit %
            </label>
            <input
              id={maxId}
              className="dsc-input dsc-input--num"
              inputMode="decimal"
              value={custom.max}
              onChange={(e) => {
                const next = { ...custom, max: e.target.value };
                setCustom(next);
                set("admitBand", admitBandFromInputs(next.min, next.max));
              }}
            />
          </div>
        ) : null}
      </Section>

      <Section title="Setting & size">
        <CheckList<LocaleBucket>
          legend="Setting"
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

      <Section title="Mission">
        <CheckList
          legend="Institutional mission"
          options={MISSION_OPTIONS}
          selected={filters.missions}
          onChange={(v) => set("missions", v)}
          hint="Religious affiliation is the institution’s, not its students' religion. HBCU status is from federal IPEDS; HSI and women’s college status are from the College Scorecard."
        />
      </Section>

      <Section title="From the school’s own report">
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
