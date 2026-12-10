// Value normalization and display formatting for the friendly facts API.

import type { PublicFieldDefinition } from "./types";

/**
 * Notes that only restate a cell's flag. The verbose format keeps them for v1
 * callers; the compact format drops them because the flag already says it.
 */
export const GENERIC_NOTES = {
  cdsNotAvailable: "No public CDS-backed value is available for this field.",
  notAvailable: "No public value is available for this field.",
  requestedNotAvailable: "No public value is available for this requested field.",
  notTracked: "This school is outside the coverage of the dataset behind this field.",
} as const;

const GENERIC_NOTE_SET: ReadonlySet<string> = new Set(Object.values(GENERIC_NOTES));

export function isGenericNote(note: string | null): boolean {
  return note != null && GENERIC_NOTE_SET.has(note);
}

export function normalizeNumber(value: unknown): number | null {
  if (value == null || value === "") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const parsed = Number(String(value).replace(/[$,%\s,]/g, ""));
  return Number.isFinite(parsed) ? parsed : null;
}

export function normalizePercent(value: unknown): number | null {
  const parsed = normalizeNumber(value);
  if (parsed == null) return null;
  return parsed > 1 ? parsed / 100 : parsed;
}

export function formatPercent(fraction: number): string {
  return `${(fraction * 100).toFixed(fraction * 100 < 10 ? 1 : 0)}%`;
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

export function formatValue(
  value: string | number | boolean | null,
  valueType: PublicFieldDefinition["value_type"],
): string {
  if (value == null) return "Not available";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (valueType === "percent" && typeof value === "number") return formatPercent(value);
  if (valueType === "money" && typeof value === "number") {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0,
    }).format(value);
  }
  if (typeof value === "number") return formatCount(value);
  return value;
}

export function normalizeValue(
  raw: unknown,
  valueType: PublicFieldDefinition["value_type"],
): string | number | boolean | null {
  if (raw == null) return null;
  if (valueType === "boolean") return typeof raw === "boolean" ? raw : String(raw).toLowerCase() === "true";
  if (valueType === "percent") return normalizePercent(raw);
  if (valueType === "number" || valueType === "money") return normalizeNumber(raw);
  return String(raw);
}

/** Percentage points, signed with a true minus: "+3.6 pts", "−1.5 pts". */
export function formatPoints(points: number): string {
  const sign = points > 0 ? "+" : points < 0 ? "−" : "";
  return `${sign}${Math.abs(points).toFixed(1)} pts`;
}
