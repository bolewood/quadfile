/** Match filters and admit-rate groups use the unrounded CDS fraction, with
 * exclusive upper bounds at 10, 25, 50 and 75 percent. Keep the school
 * profile and Match results on the same side of each bound: a rate just
 * under one never displays as the bound itself. */
const BOUNDS = [10, 25, 50, 75] as const;

export function formatMatchAdmitRate(rate: number | null, missing = "Not reported"): string {
  if (rate == null) return missing;
  const pct = rate * 100;
  if (pct > 0 && pct < 10) {
    const tenths = pct.toFixed(1);
    return Number(tenths) < 10 ? `${tenths}%` : "Under 10%";
  }

  const rounded = Math.round(pct);
  if ((BOUNDS as readonly number[]).includes(rounded) && pct < rounded) {
    const tenths = pct.toFixed(1);
    return Number(tenths) < rounded ? `${tenths}%` : `Under ${rounded}%`;
  }
  return `${rounded}%`;
}
