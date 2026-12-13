"use client";

import { STARTER_PRESETS, type PresetId } from "@/lib/discovery-ui";

// Hand-drawn Library line art matched to the homepage StartCardArt style
// (80x56 viewBox, strokeWidth 1.9, round caps/joins in --forest).
const PRESET_ART_PATHS: Record<PresetId, string> = {
  outcomes_for_me:
    "M8 47L5 18Q12 15 24 10L45 17L66 7L73 41L51 51L28 43Z M24 10L28 43 M45 17L51 51 M51 24Q42 10 56 9Q70 9 58 28L56 31Z M53 16a3 3 0 1 0 6 0a3 3 0 1 0-6 0 M12 41L22 36M32 19L40 22",
  affordable_nursing:
    "M3 23L39 7L76 21L40 38Z M4 26L40 41L75 24 M18 33L18 43Q41 56 61 42L61 32 M36 21q3-4 7 0q-4 4-7 0 M23 38L23 44 M27 40L27 46 M31 41L31 46",
  cs_engineering:
    "M7 45L5 12L49 8L52 45L9 49Z M10 14L45 11 M13 41L12 34L18 33L19 40Z M24 39L23 28L29 27L30 39Z M35 38L34 22L41 21L42 37Z M34 47L43 36L65 6Q68 4 73 11L48 42Z",
  intl_support:
    "M40 9a18 18 0 1 0 0 36a18 18 0 1 0 0-36 M40 9c-7 5-7 31 0 36 M40 9c7 5 7 31 0 36 M22 27h36 M25 18h30 M25 36h30",
  grants_residential:
    "M8 25L40 9L72 25 M14 25v22 M28 25v22 M40 25v22 M52 25v22 M66 25v22 M6 47h68 M32 17q8-5 16 0",
};

export function PresetIllustration({ id }: { id: PresetId }) {
  return (
    <svg
      className="dsc-starter__art"
      width="56"
      height="38"
      viewBox="0 0 80 56"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={PRESET_ART_PATHS[id]} />
    </svg>
  );
}

// Starter ids are local UI state only: they are never sent to analytics or
// written to the URL. Start over lives in the Your search bar.
export function StarterPresets({
  active,
  onPreset,
  variant = "welcome",
}: {
  active: PresetId | null;
  onPreset: (id: PresetId) => void;
  variant?: "welcome" | "compact";
}) {
  if (variant === "compact") {
    return (
      <div className="dsc-examples-ribbon" role="region" aria-label="Example searches">
        <span className="dsc-examples-ribbon__label meta">Try an example:</span>
        {STARTER_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            className="dsc-ribbon-chip"
            aria-pressed={active === p.id}
            onClick={() => onPreset(p.id)}
          >
            {p.label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <section className="dsc-starters" aria-labelledby="dsc-starters-heading">
      <div className="dsc-starters__bar">
        <div>
          <h2 id="dsc-starters-heading" className="dsc-starters__title">
            Or start from an example question
          </h2>
          <p className="dsc-hint dsc-starters__sub">
            Each example sets starting criteria you can adjust — income assumptions are noted on each card.
          </p>
        </div>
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
              <div className="dsc-starter__top">
                <PresetIllustration id={p.id} />
                <span className="dsc-starter__arrow" aria-hidden="true">→</span>
              </div>
              <span className="dsc-starter__label">{p.label}</span>
              <span className="dsc-starter__blurb">{p.blurb}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
