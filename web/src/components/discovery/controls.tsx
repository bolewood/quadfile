"use client";

import { useId, type ReactNode } from "react";
import type { Level } from "@/lib/discovery-types";

// Native form primitives for the Discovery controls: fieldset/legend groups,
// radio segmented controls and checkbox lists. Selected state is shown by an
// inverted fill and a weight change, never by hue alone.

const LEVELS: { id: Level; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "nice", label: "Nice" },
  { id: "high", label: "High" },
];

export function RadioSegment<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
  disabled,
  hint,
}: {
  legend: ReactNode;
  name?: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (v: T) => void;
  disabled?: boolean;
  hint?: ReactNode;
}) {
  const auto = useId();
  const group = name ?? auto;
  return (
    <fieldset className="dsc-fieldset" disabled={disabled}>
      <legend className="dsc-legend">{legend}</legend>
      <div className="dsc-seg">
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
      {hint ? <p className="dsc-hint">{hint}</p> : null}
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
  return (
    <fieldset className="dsc-fieldset">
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
      {hint ? <p className="dsc-hint">{hint}</p> : null}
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

export function Section({ title, open, children }: { title: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="dsc-section" open={open}>
      <summary className="dsc-section__summary">{title}</summary>
      <div className="dsc-section__body">{children}</div>
    </details>
  );
}
