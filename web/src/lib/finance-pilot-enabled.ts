// Shared by the request guard and the server-only pilot reader. The guard needs
// only these slugs, so never import the snapshot here.
export const FINANCE_PILOT_SLUGS: ReadonlySet<string> = new Set([
  "bates",
  "boston-university",
  "brown",
  "carnegie-mellon",
  "case-western-reserve-university",
  "colby",
  "duke",
  "earlham-college",
  "georgetown",
  "harvard",
  "pomona-college",
  "providence-college",
  "rice",
  "santa-clara-university",
  "stanford",
  "university-of-notre-dame",
  "upenn",
  "vanderbilt",
  "washington-university-in-st-louis",
  "wesleyan-university",
]);

/**
 * Production only: the live Vercel deployment, or a production server hosted
 * elsewhere. Vercel previews and development stay off. To turn the pilot off,
 * set FINANCE_PILOT_OFF to any value and redeploy.
 */
export function financePilotEnabled(): boolean {
  if (process.env.NODE_ENV !== "production" || process.env.FINANCE_PILOT_OFF) return false;
  const target = process.env.VERCEL_ENV;
  return target ? target === "production" : !process.env.VERCEL;
}

export function isFinancePilotSchool(slug: string): boolean {
  return financePilotEnabled() && FINANCE_PILOT_SLUGS.has(slug);
}

/** The exact path as requested: no alias, encoding, case change or trailing slash. */
export function isFinancePilotPath(pathname: string): boolean {
  const slug = /^\/schools\/([a-z0-9-]+)\/finances$/.exec(pathname)?.[1];
  return slug !== undefined && isFinancePilotSchool(slug);
}
