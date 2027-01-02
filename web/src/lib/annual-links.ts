import type { cdsHistory } from "./cds-history";

export type Observation = ReturnType<typeof cdsHistory>[number];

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

// Two reports describing one fall cannot both be that class. Only reports whose
// rate stands compete: a disputed report does not discredit a sound one.
export const comparable = (d: Observation) =>
  d.share != null && !d.reason && !d.withhold?.includes(d.topic === "C21" ? "ed_admit_rate" : "admit_rate");
// A dispute that names its holds leaves the review's other measures standing.
export const standsApart = (d: Observation) => !d.reason || !!d.withhold?.length;
export const sharesFall = (d: Observation, fall: number, records: Observation[]) =>
  records.some((o) => o !== d && o.topic === d.topic && comparable(o) && reportedFall(o.period) === fall);
