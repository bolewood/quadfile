import { effectiveAdmitRate, formatAdmitRate } from "./discovery-ranker";
import { BRACKET_LABEL, isSlugKey, usd } from "./discovery-ui";
import type { DiscoverySchool, NetPriceBracket } from "./discovery-types";
import { netPriceShort, type NetPriceControl } from "./net-price-copy";

export interface EarlyPlanInfo {
  kind: "early-decision" | "early-action";
  label: string;
}

export interface EarlyPlanEntry {
  slug: string;
  name: string;
  planLabel: string;
  href: string;
}

export interface ShortlistObservations {
  selectivity: {
    under15: number;
    band15to50: number;
    over50OrOpen: number;
    unknown: number;
    reportedCount: number;
    minRatePct: number | null;
    maxRatePct: number | null;
    highConcentration: boolean;
    summary: string;
    caution: string | null;
  };
  cost: {
    publicCount: number;
    privateCount: number;
    controlMix: NetPriceControl;
    bracket: NetPriceBracket;
    bracketLabel: string;
    minNetPrice: { name: string; value: number } | null;
    maxNetPrice: { name: string; value: number } | null;
    spreadDollars: number | null;
    summary: string;
    qualification: string;
  };
  coverage: {
    inDiscovery: number;
    cdsCount: number;
    federalOnlyCount: number;
    notInData: number;
    cdsYears: string[];
    mixedYears: boolean;
    divergentHousingCount: number;
    summary: string;
  };
  earlyRounds: {
    edColleges: EarlyPlanEntry[];
    eaColleges: EarlyPlanEntry[];
    summary: string;
    scopeNote: string;
  };
}

function schoolCdsYear(s: DiscoverySchool): string | null {
  return s.cds.admissions?.year ?? s.cds.merit?.year ?? s.cds.campus?.year ?? null;
}

/**
 * Deterministic, source-backed observations across a family's saved shortlist.
 * Never computes composite scores, grades, or personal admission chances.
 */
export function buildShortlistObservations(
  schools: readonly DiscoverySchool[],
  totalEntries: number,
  notInData: number,
  bracket: NetPriceBracket,
  earlyRoundPlans: Readonly<Record<string, EarlyPlanInfo>> = {},
): ShortlistObservations {
  // 1. Selectivity mix
  let under15 = 0;
  let band15to50 = 0;
  let over50OrOpen = 0;
  let unknown = 0;
  const rateEntries: { rate: number; formatted: string }[] = [];

  for (const s of schools) {
    if (s.admit.open_admission) {
      over50OrOpen += 1;
      rateEntries.push({ rate: 100, formatted: "Open admission" });
      continue;
    }
    const r = effectiveAdmitRate(s);
    if (r === null) {
      unknown += 1;
    } else if (r < 15) {
      under15 += 1;
      rateEntries.push({ rate: r, formatted: formatAdmitRate(s) ?? `${r.toFixed(1)}%` });
    } else if (r < 50) {
      band15to50 += 1;
      rateEntries.push({ rate: r, formatted: formatAdmitRate(s) ?? `${Math.round(r)}%` });
    } else {
      over50OrOpen += 1;
      rateEntries.push({ rate: r, formatted: formatAdmitRate(s) ?? `${Math.round(r)}%` });
    }
  }

  const numericRates = schools
    .map((s) => effectiveAdmitRate(s))
    .filter((r): r is number => r !== null)
    .toSorted((a, b) => a - b);
  const minRatePct = numericRates.length ? numericRates[0] : null;
  const maxRatePct = numericRates.length ? numericRates[numericRates.length - 1] : null;
  const reportedCount = under15 + band15to50 + over50OrOpen;
  const highConcentration =
    reportedCount >= 2 && (under15 === reportedCount || (reportedCount >= 4 && under15 / reportedCount >= 0.75));

  const bandParts: string[] = [];
  if (under15 > 0) bandParts.push(`${under15} under 15%`);
  if (band15to50 > 0) bandParts.push(`${band15to50} at 15–50%`);
  if (over50OrOpen > 0) bandParts.push(`${over50OrOpen} at 50%+ or open admission`);
  if (unknown > 0) bandParts.push(`${unknown} not reported`);

  const sortedFormatted = rateEntries.toSorted((a, b) => a.rate - b.rate);
  const rangeText =
    sortedFormatted.length >= 2 && sortedFormatted[0].formatted !== sortedFormatted[sortedFormatted.length - 1].formatted
      ? ` Reported admit rates span ${sortedFormatted[0].formatted} to ${sortedFormatted[sortedFormatted.length - 1].formatted}.`
      : sortedFormatted.length === 1
        ? ` Reported admit rate: ${sortedFormatted[0].formatted}.`
        : "";

  const selectivitySummary =
    bandParts.length > 0
      ? `Among ${schools.length} ${schools.length === 1 ? "college" : "colleges"} in federal data: ${bandParts.join(", ")}.${rangeText}`
      : "No saved colleges have federal selectivity figures loaded here.";

  const caution = highConcentration
    ? under15 === reportedCount
      ? "Every college on this list admits under 15% of applicants — historical institutional rates, not personal admission odds."
      : `${under15} of ${reportedCount} colleges with reported rates admit under 15% of applicants — historical institutional rates, not personal admission odds.`
    : null;

  // 2. Average net price spread & public/private control mix
  let publicCount = 0;
  let privateCount = 0;
  const priced: { name: string; value: number }[] = [];
  for (const s of schools) {
    if (s.control === 1) publicCount += 1;
    else privateCount += 1;
    const val = s.cost.net_price[bracket];
    if (val !== null && Number.isFinite(val)) {
      priced.push({ name: s.name, value: val });
    }
  }
  const controlMix: NetPriceControl =
    publicCount > 0 && privateCount > 0 ? "unknown" : publicCount > 0 ? "public" : privateCount > 0 ? "private" : "unknown";

  const sortedPrice = priced.toSorted((a, b) => a.value - b.value);
  const minNetPrice = sortedPrice.length ? sortedPrice[0] : null;
  const maxNetPrice = sortedPrice.length ? sortedPrice[sortedPrice.length - 1] : null;
  const spreadDollars =
    minNetPrice && maxNetPrice && sortedPrice.length >= 2 ? Math.round(maxNetPrice.value - minNetPrice.value) : null;

  const bracketLabel = BRACKET_LABEL[bracket];
  const bracketPhrase = bracket === "avg" ? "Average net price (overall)" : `Average net price (${bracketLabel} income)`;
  let costSummary: string;
  if (sortedPrice.length >= 2 && minNetPrice && maxNetPrice && spreadDollars !== null) {
    costSummary =
      spreadDollars === 0
        ? `${bracketPhrase} is ${usd(minNetPrice.value)} across ${sortedPrice.length} reporting colleges.`
        : `${bracketPhrase} ranges from ${usd(minNetPrice.value)} (${minNetPrice.name}) to ${usd(maxNetPrice.value)} (${maxNetPrice.name}), a $${spreadDollars.toLocaleString("en-US")} gap.`;
  } else if (minNetPrice) {
    costSummary = `${bracketPhrase} for ${minNetPrice.name} is ${usd(minNetPrice.value)}.`;
  } else {
    costSummary = `${bracketPhrase} is not reported in federal records for these saved colleges.`;
  }

  const mixNote =
    publicCount > 0 && privateCount > 0
      ? `Includes ${publicCount} public ${publicCount === 1 ? "college" : "colleges"} and ${privateCount} private nonprofit ${privateCount === 1 ? "college" : "colleges"}. ${netPriceShort("unknown")}.`
      : `${netPriceShort(controlMix)} · College Scorecard.`;

  // 3. Data coverage & mixed reporting years
  const cdsSchools = schools.filter((s) => s.cds.admissions !== null || schoolCdsYear(s) !== null);
  const cdsCount = cdsSchools.length;
  const federalOnlyCount = schools.length - cdsCount;
  const cdsYears = Array.from(
    new Set(cdsSchools.map(schoolCdsYear).filter((y): y is string => Boolean(y))),
  ).toSorted((a, b) => b.localeCompare(a));
  const mixedYears = cdsYears.length > 1;
  const divergentHousingCount = schools.filter((s) => s.campus.housing_diverges).length;

  const covParts: string[] = [];
  if (cdsCount > 0) covParts.push(`${cdsCount} with Common Data Set figures (${cdsYears.join(", ")})`);
  if (federalOnlyCount > 0) covParts.push(`${federalOnlyCount} with federal IPEDS & College Scorecard data only`);
  if (notInData > 0) covParts.push(`${notInData} outside Discovery’s four-year dataset`);
  const coverageSummary = covParts.length
    ? `${covParts.join("; ")}.${mixedYears ? " Latest Common Data Set report years differ across colleges." : ""}`
    : `Coverage details cover ${totalEntries} saved ${totalEntries === 1 ? "college" : "colleges"}.`;

  // 4. Tracked Early Decision / Early Action plans (from Quadfile's 66-school Early Index)
  const edColleges: EarlyPlanEntry[] = [];
  const eaColleges: EarlyPlanEntry[] = [];
  for (const s of schools) {
    if (!s.slug || !isSlugKey(s.slug)) continue;
    const plan = earlyRoundPlans[s.slug];
    if (!plan) continue;
    const entry: EarlyPlanEntry = {
      slug: s.slug,
      name: s.name,
      planLabel: plan.label,
      href: `/schools/${s.slug}/${plan.kind}`,
    };
    if (plan.kind === "early-decision") edColleges.push(entry);
    else eaColleges.push(entry);
  }

  let earlySummary: string;
  if (edColleges.length && eaColleges.length) {
    earlySummary = `${edColleges.length} in binding Early Decision index (${edColleges.map((c) => c.name).join(", ")}) and ${eaColleges.length} in Early Action index (${eaColleges.map((c) => c.name).join(", ")}).`;
  } else if (edColleges.length) {
    earlySummary = `${edColleges.length} with tracked binding Early Decision (${edColleges.map((c) => `${c.name} · ${c.planLabel}`).join(", ")}).`;
  } else if (eaColleges.length) {
    earlySummary = `${eaColleges.length} with tracked Early Action / Restrictive EA (${eaColleges.map((c) => `${c.name} · ${c.planLabel}`).join(", ")}).`;
  } else {
    earlySummary = "None of these saved colleges are among the 66 colleges tracked in Quadfile’s Early Index.";
  }

  return {
    selectivity: {
      under15,
      band15to50,
      over50OrOpen,
      unknown,
      reportedCount,
      minRatePct,
      maxRatePct,
      highConcentration,
      summary: selectivitySummary,
      caution,
    },
    cost: {
      publicCount,
      privateCount,
      controlMix,
      bracket,
      bracketLabel,
      minNetPrice,
      maxNetPrice,
      spreadDollars,
      summary: costSummary,
      qualification: mixNote,
    },
    coverage: {
      inDiscovery: schools.length,
      cdsCount,
      federalOnlyCount,
      notInData,
      cdsYears,
      mixedYears,
      divergentHousingCount,
      summary: coverageSummary,
    },
    earlyRounds: {
      edColleges,
      eaColleges,
      summary: earlySummary,
      scopeNote: "Checked against the 66 colleges in Quadfile’s Early Index; other colleges on your list may also offer early plans.",
    },
  };
}
