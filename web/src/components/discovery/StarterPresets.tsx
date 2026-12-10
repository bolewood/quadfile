"use client";

import { STARTER_PRESETS, type PresetId } from "@/lib/discovery-ui";

// Starter ids are local UI state only: they are never sent to analytics or
// written to the URL. Start blank lives in the Active recipe bar.
export function StarterPresets({
  active,
  onPreset,
  onHaveList,
}: {
  active: PresetId | null;
  onPreset: (id: PresetId) => void;
  onHaveList: () => void;
}) {
  return (
    <section className="dsc-starters" aria-labelledby="dsc-starters-heading">
      <div className="dsc-starters__bar">
        <h2 id="dsc-starters-heading" className="dsc-starters__title">
          Start from a goal
        </h2>
        <button type="button" className="dsc-linkbtn dsc-starters__have" onClick={onHaveList}>
          I already have a list
        </button>
      </div>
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
              {active === p.id ? (
                <span className="dsc-starter__on" aria-hidden="true">
                  ✓ Applied below
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
