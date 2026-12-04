// Display strings shared by the fact sheet, both writers and the checker.
// A writer may only print a number that appears here, so every change is
// computed from the rounded endpoints the reader sees ("31% to 24%, down 7
// points" always adds up).

import { share } from "../../../web/src/lib/school-summary.ts";

export { share };

export const count = (n: number) => Math.round(n).toLocaleString("en-US");
export const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

/** "2024-25" → "2024–25" (en dash, as on the site). */
export const yearLabel = (start: number) => `${start}–${String((start + 1) % 100).padStart(2, "0")}`;
export const fallLabel = (start: number) => `fall ${start}`;

function decimals(display: string): number {
  const m = /\.(\d+)/.exec(display);
  return m ? m[1].length : 0;
}

const numeric = (display: string) => Number(display.replace(/[^0-9.\-]/g, ""));

/** Point change between two displayed shares, from the rounded displays. */
export function pointsChange(fromDisplay: string, toDisplay: string): { value: number; display: string } {
  const d = Math.max(decimals(fromDisplay), decimals(toDisplay));
  const raw = numeric(toDisplay) - numeric(fromDisplay);
  const value = Number(raw.toFixed(d));
  return { value, display: Math.abs(value).toFixed(d) };
}

/** Relative change of a count or dollar amount, whole percent. */
export function relativeChange(from: number, to: number): { value: number; display: string } {
  const value = (to - from) / from;
  return { value, display: `${Math.round(Math.abs(value) * 100)}%` };
}
