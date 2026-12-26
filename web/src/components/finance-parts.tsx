import type { ReactNode } from "react";
import type { Year } from "./finance-model";

// Small pieces shared by the exhibits on the college finance page.
export function Toggle<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Record<T, string>;
  value: T;
  onChange: (next: T) => void;
}) {
  return (
    <div className="fin-toggle" role="group" aria-label={label}>
      {(Object.keys(options) as T[]).map((key) => (
        <button key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}>
          {options[key]}
        </button>
      ))}
    </div>
  );
}

export function Source({ year }: { year: Year }) {
  return (
    <a className="fin-source" href={year.source.url} target="_blank" rel="noopener">
      Download fiscal {year.fy} federal finance data (ZIP, opens in a new tab) ↗
    </a>
  );
}

export const Held = ({ children }: { children: ReactNode }) => <p className="fin-held">{children}</p>;

export const say = (parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");
