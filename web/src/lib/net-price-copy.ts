// Who College Scorecard net price covers, in one place. Every surface that shows
// a net price takes its population wording from here.
//
// Source: College Scorecard Technical Documentation, Institution-Level Data
// (June 2024), "Average Net Price", p. 14 and footnote 15: NPT4_* is a weighted
// average over full-time, first-time Title IV recipients, after federal, state
// and institutional grants and scholarships; _PUB covers in-state tuition
// payers only. Quadfile loads only NPT4_PUB / NPT4_PRIV (and the matching
// NPT41..NPT45 brackets), never _PROG or _OTHER. The documentation (p. 14)
// gives _OTHER to "other academic calendar institutions"; both are empty in the
// June 2026 file, where program-calendar schools report inside _PUB / _PRIV
// (PRD 044 rev 2.1).

import { formatCurrency } from "./format";

export type NetPriceControl = "public" | "private" | "unknown";

/** What a disclosure needs to word one school's figure. */
export type NetPriceDetail = { control: NetPriceControl; outOfState?: OutOfStatePrice | null };

/** The published on-campus price gap for one year (lib/out-of-state-gap.ts). */
export type OutOfStatePrice = { school: string; year: string; gap: number };

export const NET_PRICE_ABOUT = "About this figure";
export const NET_PRICE_SOURCE = "Source: College Scorecard";
/** When the panel also states published prices. */
export const NET_PRICE_SOURCE_WITH_PRICES = "Sources: College Scorecard; IPEDS published prices";

/** The sentence as [before, amount, after], so the figure can be set in mono. */
export function netPriceOutOfStateParts({ school, year, gap }: OutOfStatePrice): [string, string, string] {
  return [
    `Coming from another state? In ${year}, ${school}'s published cost for living on campus was `,
    formatCurrency(gap),
    " higher for out-of-state students, before financial aid.",
  ];
}

export function netPriceOutOfStateSentence(gap: OutOfStatePrice): string {
  return netPriceOutOfStateParts(gap).join("");
}

/** IPEDS CONTROL code: 1 public; 2 and 3 private (Scorecard's PRIV columns). */
export function netPriceControlFromIpeds(control: number | null | undefined): NetPriceControl {
  if (control === 1) return "public";
  if (control === 2 || control === 3) return "private";
  return "unknown";
}

const SHORT: Record<NetPriceControl, string> = {
  public: "In-state students with federal aid, after grants",
  private: "Students with federal aid, after grants",
  unknown: "Students with federal aid, after grants (in-state only at public colleges)",
};

/** For cells, captions and column notes. */
export function netPriceShort(control: NetPriceControl): string {
  return SHORT[control];
}

const POPULATION: Record<NetPriceControl, string> = {
  public: "in-state students with federal aid",
  private: "students with federal aid",
  unknown: "students with federal aid (in-state only at public colleges)",
};

/** Noun phrase for use inside a sentence. */
export function netPricePopulation(control: NetPriceControl): string {
  return POPULATION[control];
}

export const NET_PRICE_IN_STATE_NOTE = "At public colleges this covers in-state students only.";

/** For sections, notes, briefings and AI prompt text. */
export function netPriceLong(control: NetPriceControl): string {
  if (control === "public") {
    return "Average for first-time, full-time students paying in-state tuition who received federal aid, after grants and scholarships. Students from other states usually pay more; the college's net price calculator gives a personal estimate.";
  }
  const base =
    "Average for first-time, full-time students who received federal aid, after grants and scholarships. The college's net price calculator gives a personal estimate.";
  return control === "private" ? base : `${base} ${NET_PRICE_IN_STATE_NOTE}`;
}
