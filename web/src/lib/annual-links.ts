import type { cdsHistory } from "./cds-history";

export type Observation = ReturnType<typeof cdsHistory>[number];

export const septemberOnly = (note?: string | null) => note?.startsWith("September admits only:") === true;

// Positions, never question codes. A replacement filing must not inherit a
// deep link to a different question. Keep the section as the coarse fallback.
export function questionTarget(digest: string, pointer: string | null) {
  const match = pointer?.match(/^\/edition\/sections\/(\d+)\/questions\/(\d+)(?:\/|$)/);
  return match && /^[a-f0-9]{64}$/.test(digest) ? `q-${match[1]}-${match[2]}-${digest}` : null;
}

export function annualHref(d: Observation) {
  const target = questionTarget(d.editionHash, d.path) ?? "library";
  return `/schools/${d.school}/${d.source.edition}#${target}`;
}

export function reportedFall(period: string | null) {
  const match = period?.match(/^fall (\d{4})(?: admissions?| entering class| term)?$/i);
  return match ? Number(match[1]) : null;
}
