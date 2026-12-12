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

export type NetPriceControl = "public" | "private" | "unknown";

/** What a disclosure needs to word one school's figure. */
export type NetPriceDetail = { control: NetPriceControl; state?: string | null };

export const NET_PRICE_ABOUT = "About this figure";
export const NET_PRICE_SOURCE = "Source: College Scorecard";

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

const STATE_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California",
  CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "District of Columbia", FL: "Florida",
  GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana",
  IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine",
  MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire",
  NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota",
  OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin",
  WY: "Wyoming", AS: "American Samoa", GU: "Guam", MP: "Northern Mariana Islands",
  PR: "Puerto Rico", VI: "U.S. Virgin Islands",
};

/** For sections, notes, briefings and AI prompt text. */
export function netPriceLong(control: NetPriceControl, state?: string | null): string {
  if (control === "public") {
    const name = state ? STATE_NAMES[state.trim().toUpperCase()] : undefined;
    const who = name ? `${name} residents` : "in-state students";
    return `Average for first-time, full-time ${who} who received federal aid, after grants and scholarships. Students from other states usually pay more; the college's net price calculator gives a personal estimate.`;
  }
  const base =
    "Average for first-time, full-time students who received federal aid, after grants and scholarships. The college's net price calculator gives a personal estimate.";
  return control === "private" ? base : `${base} ${NET_PRICE_IN_STATE_NOTE}`;
}
