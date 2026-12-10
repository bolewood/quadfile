"use client";

import { STARTER_PRESETS, type PresetId } from "@/lib/discovery-ui";

// Starter ids are local UI state only: they are never sent to analytics or
// written to the URL.
export function StarterPresets({
  active,
  onPreset,
  onBlank,
  onHaveList,
}: {
  active: PresetId | null;
  onPreset: (id: PresetId) => void;
  onBlank: () => void;
  onHaveList: () => void;
}) {
  return (
    <section className="dsc-starters" aria-labelledby="dsc-starters-heading">
      <h2 id="dsc-starters-heading" className="meta">
        Start from a goal
      </h2>
      <ul className="dsc-starters__list">
        {STARTER_PRESETS.map((p) => (
          <li key={p.id}>
            <button
              type="button"
              className="dsc-starter"
              aria-pressed={active === p.id}
              onClick={() => onPreset(p.id)}
            >
              <span className="dsc-starter__label">{p.label}</span>
              <span className="dsc-starter__blurb">{p.blurb}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="dsc-starters__more">
        <button type="button" className="cd-btn cd-btn--ghost" onClick={onBlank}>
          Start blank
        </button>
        <button type="button" className="cd-btn cd-btn--ghost" onClick={onHaveList}>
          I already have a list
        </button>
      </div>
    </section>
  );
}
