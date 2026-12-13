"use client";

import { useId, useState, type ReactNode } from "react";
import type { Level } from "@/lib/discovery-types";

// Native form primitives for the Discovery controls: fieldset/legend groups,
// radio segmented controls and checkbox lists. Selected state is shown by an
// inverted fill and a weight change, never by hue alone. A hint is wired to its
// fieldset with aria-describedby so screen readers hear it with the group.

const LEVELS: { id: Level; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "nice", label: "Nice to have" },
  { id: "high", label: "Very important" },
];

export function RadioSegment<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  disabled,
  hint,
  layout,
}: {
  legend: ReactNode;
  name?: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  hint?: ReactNode;
  /**
   * "fill": equal cells across the full width (a few long labels, one row).
   * "wrap": separate pills that wrap onto more lines (five income ranges).
   */
  layout?: "fill" | "wrap";
}) {
  const auto = useId();
  const hintId = useId();
  const group = name ?? auto;
  return (
    <fieldset className="dsc-fieldset" disabled={disabled} aria-describedby={hint ? hintId : undefined}>
      <legend className="dsc-legend">{legend}</legend>
      <div className={layout ? `dsc-seg dsc-seg--${layout}` : "dsc-seg"}>
        {options.map((o) => (
          <label key={o.id} className="dsc-seg__opt">
            <input
              type="radio"
              name={group}
              value={o.id}
              checked={value === o.id}
              onChange={() => onChange(o.id)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {hint ? (
        <p id={hintId} className="dsc-hint">
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}

export function LevelControl(props: {
  legend: ReactNode;
  value: Level;
  onChange: (v: Level) => void;
  disabled?: boolean;
  hint?: ReactNode;
}) {
  return <RadioSegment {...props} options={LEVELS} />;
}

export function CheckList<T extends string | number>({
  legend,
  options,
  selected,
  onChange,
  hint,
}: {
  legend: ReactNode;
  options: readonly { id: T; label: string }[];
  selected: readonly T[];
  onChange: (next: T[]) => void;
  hint?: ReactNode;
}) {
  const hintId = useId();
  return (
    <fieldset className="dsc-fieldset" aria-describedby={hint ? hintId : undefined}>
      <legend className="dsc-legend">{legend}</legend>
      <div className="dsc-checks">
        {options.map((o) => {
          const on = selected.includes(o.id);
          return (
            <label key={String(o.id)} className="dsc-check">
              <input
                type="checkbox"
                checked={on}
                onChange={() => onChange(on ? selected.filter((x) => x !== o.id) : [...selected, o.id])}
              />
              <span>{o.label}</span>
            </label>
          );
        })}
      </div>
      {hint ? (
        <p id={hintId} className="dsc-hint">
          {hint}
        </p>
      ) : null}
    </fieldset>
  );
}

export function Toggle({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="dsc-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/**
 * A collapsible group of controls. `active` counts what is switched on inside
 * it, shown on the summary so a closed section still says it is doing
 * something; a section with anything on starts open (the panels remount when a
 * starter goal is picked, so the goal's sections open themselves).
 */
export function Section({
  title,
  open,
  active = 0,
  children,
}: {
  title: string;
  open?: boolean;
  active?: number;
  children: ReactNode;
}) {
  // Open state is decided once, at mount: a preset or reset remounts the
  // panels (panelKey), so a section with active controls starts open. After
  // that the reader owns it; switching the last control off must not snap
  // the section shut around keyboard focus.
  const [startOpen] = useState(() => Boolean(open || active > 0));
  return (
    <details className="dsc-section" open={startOpen}>
      <summary className="dsc-section__summary">
        {title}
        {active > 0 ? <span className="dsc-section__count"> · {active} active</span> : null}
      </summary>
      <div className="dsc-section__body">{children}</div>
    </details>
  );
}
