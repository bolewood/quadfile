import { useEffect, useRef, type ReactNode } from "react";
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

/** Keeps the chosen year in view in a chart that scrolls sideways, without moving the page. */
export function useChosenInView(fy: number) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    const chosen = ref.current?.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    if (!box || !chosen) return;
    if (chosen.left < box.left) ref.current!.scrollLeft -= box.left - chosen.left;
    else if (chosen.right > box.right) ref.current!.scrollLeft += chosen.right - box.right;
  }, [fy]);
  return ref;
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
