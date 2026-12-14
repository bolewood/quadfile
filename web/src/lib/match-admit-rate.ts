/** Match filters use the unrounded CDS fraction. Keep the school profile
 * and Match results on the same side of each exclusive upper bound. */
export function formatMatchAdmitRate(rate: number | null, missing = "Not reported"): string {
  if (rate == null) return missing;
  const pct = rate * 100;
  if (pct > 0 && pct < 10) return `${pct.toFixed(1)}%`;

  const rounded = Math.round(pct);
  if ((rounded === 25 || rounded === 50) && pct < rounded) {
    const tenths = pct.toFixed(1);
    return Number(tenths) < rounded ? `${tenths}%` : `Under ${rounded}%`;
  }
  return `${rounded}%`;
}
