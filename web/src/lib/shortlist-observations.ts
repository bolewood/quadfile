import { effectiveAdmitRate, formatAdmitRate } from "./discovery-ranker";
import { shortComparisonName } from "./comparison-insights";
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

export interface ShortlistCaution {
  id: "selectivity_concentration" | "mixed_cds_years" | "federal_only" | "housing_divergence";
  headline: string;
  body: string;
  action?: {
    label: string;
    href: string;
  };
}

export interface ShortlistObservation {
  id: "selectivity" | "cost" | "early";
  heading: string;
  headline: string;
  detail: string;
  qualification: string;
  links?: EarlyPlanEntry[];
  action?: {
    label: string;
    href: string;
  };
}

export interface ShortlistObservations {
  cautions: ShortlistCaution[];
  observations: ShortlistObservation[];
  routineCoverageNote: string | null;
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
    minNetPrice: { name: string; value: number; isPublic: boolean } | null;
    maxNetPrice: { name: string; value: number; isPublic: boolean } | null;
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

function formatPricedCollege(entry: { name: string; value: number; isPublic: boolean }): string {
  return `${usd(entry.value)}${entry.isPublic ? " in-state" : ""} at ${shortComparisonName(entry.name)}`;
}

/**
 * Deterministic, source-backed editorial observations across a family's saved shortlist.
 * Separates material comparability cautions from routine coverage notes and never
 * computes composite scores, grades, or personal admission odds.
 */
export function buildShortlistObservations(
  schools: readonly DiscoverySchool[],
  totalEntries: number,
  notInData: number,
  bracket: NetPriceBracket,
  earlyRoundPlans: Readonly<Record<string, EarlyPlanInfo>> = {},
): ShortlistObservations {
  // 1. Selectivity span
  let under15 = 0;
  let band15to50 = 0;
  let over50OrOpen = 0;
  let unknown = 0;
  const rateEntries: { name: string; rate: number; formatted: string }[] = [];

  for (const s of schools) {
    if (s.admit.open_admission) {
      over50OrOpen += 1;
      rateEntries.push({ name: s.name, rate: 100, formatted: "Open admission" });
      continue;
    }
    const r = effectiveAdmitRate(s);
    if (r === null) {
      unknown += 1;
    } else if (r < 15) {
      under15 += 1;
      rateEntries.push({ name: s.name, rate: r, formatted: formatAdmitRate(s) ?? `${r.toFixed(1)}%` });
    } else if (r < 50) {
      band15to50 += 1;
      rateEntries.push({ name: s.name, rate: r, formatted: formatAdmitRate(s) ?? `${Math.round(r)}%` });
    } else {
      over50OrOpen += 1;
      rateEntries.push({ name: s.name, rate: r, formatted: formatAdmitRate(s) ?? `${Math.round(r)}%` });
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
  let selectivityHeadline: string;
  if (sortedFormatted.length >= 2) {
    const low = sortedFormatted[0];
    const high = sortedFormatted[sortedFormatted.length - 1];
    selectivityHeadline =
      under15 === reportedCount
        ? `Every saved college admits under 15% (${low.formatted} at ${shortComparisonName(low.name)} to ${high.formatted} at ${shortComparisonName(high.name)}).`
        : low.formatted === high.formatted
          ? `Reported admit rates sit around ${low.formatted} across ${sortedFormatted.length} colleges.`
          : `Admit rates range from ${low.formatted} at ${shortComparisonName(low.name)} to ${high.formatted} at ${shortComparisonName(high.name)}.`;
  } else if (sortedFormatted.length === 1) {
    selectivityHeadline = `Only ${shortComparisonName(sortedFormatted[0].name)} reports an admit rate here (${sortedFormatted[0].formatted}).`;
  } else {
    selectivityHeadline = "None of these saved colleges have admit rates reported in this dataset.";
  }

  const selectivitySummary =
    bandParts.length > 0
      ? `Selectivity breakdown across ${schools.length} ${schools.length === 1 ? "college" : "colleges"}: ${bandParts.join(", ")}.`
      : "No saved colleges have federal selectivity figures loaded here.";

  const spanDetail =
    sortedFormatted.length >= 2
      ? `Reported institutional admit rates span ${sortedFormatted[0].formatted} at ${shortComparisonName(sortedFormatted[0].name)} to ${sortedFormatted[sortedFormatted.length - 1].formatted} at ${shortComparisonName(sortedFormatted[sortedFormatted.length - 1].name)}.`
      : "";

  const caution = highConcentration
    ? under15 === reportedCount
      ? `All ${reportedCount} colleges with reported rates admit under 15% of applicants. ${spanDetail ? `${spanDetail} ` : ""}These historical institutional rates do not predict individual outcomes, and many families also explore colleges with higher admit rates.`
      : `${under15} of ${reportedCount} colleges with reported rates admit under 15% of applicants. ${spanDetail ? `${spanDetail} ` : ""}These historical institutional rates do not predict individual outcomes.`
    : null;

  // 2. Average net price spread & public/private control mix
  let publicCount = 0;
  let privateCount = 0;
  const priced: { name: string; value: number; isPublic: boolean }[] = [];
  for (const s of schools) {
    const isPublic = s.control === 1;
    if (isPublic) publicCount += 1;
    else privateCount += 1;
    const val = s.cost.net_price[bracket];
    if (val !== null && Number.isFinite(val)) {
      priced.push({ name: s.name, value: val, isPublic });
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
  const bracketPhrase = bracket === "avg" ? "average net price" : `average net price at ${bracketLabel}`;
  let costSummary: string;
  if (sortedPrice.length >= 2 && minNetPrice && maxNetPrice && spreadDollars !== null) {
    costSummary =
      spreadDollars === 0
        ? `Same reported ${bracketPhrase} near ${usd(minNetPrice.value)} across ${sortedPrice.length} reporting colleges`
        : `$${spreadDollars.toLocaleString("en-US")} gap in ${bracketPhrase}`;
  } else if (minNetPrice) {
    costSummary = `Reported ${bracketPhrase} is ${formatPricedCollege(minNetPrice)}`;
  } else {
    costSummary = `No federal ${bracketPhrase} figures on file for these colleges`;
  }

  const rangeSentence =
    sortedPrice.length >= 2 && minNetPrice && maxNetPrice
      ? `Published figures range from ${formatPricedCollege(minNetPrice)} to ${formatPricedCollege(maxNetPrice)}.`
      : minNetPrice
        ? `Reported figure: ${formatPricedCollege(minNetPrice)}.`
        : `No federal net-price average is published in this dataset for these colleges.`;

  let costDetail: string;
  if (publicCount > 0 && privateCount > 0) {
    costDetail = `${rangeSentence} This list mixes ${publicCount} public ${publicCount === 1 ? "university" : "universities"} and ${privateCount} private nonprofit ${privateCount === 1 ? "college" : "colleges"} — public figures cover in-state students only; out-of-state prices are usually higher.`;
  } else if (publicCount > 0) {
    costDetail = `${rangeSentence} Federal net prices for public universities cover in-state students only.`;
  } else {
    costDetail = rangeSentence;
  }

  const mixNote = `${netPriceShort(controlMix)} · College Scorecard. Published averages vary by aid package and are not personalized financial aid offers.`;

  // 3. Data coverage, mixed CDS years & federal-only gaps
  const cdsSchools = schools.filter((s) => s.cds.admissions !== null || schoolCdsYear(s) !== null);
  const federalOnlySchools = schools.filter((s) => s.cds.admissions === null && schoolCdsYear(s) === null);
  const cdsCount = cdsSchools.length;
  const federalOnlyCount = federalOnlySchools.length;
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

  // 4. Tracked Early Decision / Early Action plans (66-school Early Index)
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

  let earlyHeadline: string;
  let earlyDetail: string;
  if (edColleges.length && eaColleges.length) {
    earlyHeadline = `${edColleges.length} ${edColleges.length === 1 ? "college offers" : "colleges offer"} binding Early Decision and ${eaColleges.length} ${eaColleges.length === 1 ? "uses" : "use"} Early Action in the Early Index.`;
    earlyDetail = `Binding ED: ${edColleges.map((c) => `${shortComparisonName(c.name)} (${c.planLabel})`).join(", ")}. Non-binding EA/REA: ${eaColleges.map((c) => `${shortComparisonName(c.name)} (${c.planLabel})`).join(", ")}.`;
  } else if (edColleges.length) {
    earlyHeadline = `${edColleges.length} of your saved colleges ${edColleges.length === 1 ? "uses" : "use"} binding Early Decision (${edColleges.map((c) => shortComparisonName(c.name)).join(", ")}).`;
    earlyDetail = `Applying Early Decision commits you to attend if admitted (${edColleges.map((c) => `${shortComparisonName(c.name)}: ${c.planLabel}`).join("; ")}). Review each school’s ED class share before choosing a binding round.`;
  } else if (eaColleges.length) {
    earlyHeadline = `${eaColleges.length} of your saved colleges ${eaColleges.length === 1 ? "appears" : "appear"} in Quadfile’s Early Action tracker (${eaColleges.map((c) => shortComparisonName(c.name)).join(", ")}).`;
    earlyDetail = `Tracked plans: ${eaColleges.map((c) => `${shortComparisonName(c.name)} (${c.planLabel})`).join(", ")}. Check whether Restrictive or Single-Choice EA rules limit other early applications.`;
  } else {
    earlyHeadline = "None of these colleges are among the 66 selective early-round schools tracked in Quadfile’s Early Index.";
    earlyDetail = "Other colleges on your list may still offer Early Action or Early Decision — confirm deadlines on each school’s admissions page.";
  }
  const earlySummary =
    edColleges.length || eaColleges.length
      ? `${earlyHeadline} ${earlyDetail}`
      : earlyHeadline;

  // Build cautions (material comparability warnings ONLY) vs observations vs routine coverage note.
  const cautions: ShortlistCaution[] = [];
  if (caution) {
    cautions.push({
      id: "selectivity_concentration",
      headline:
        under15 === reportedCount
          ? `All ${reportedCount} colleges admit under 15%`
          : `${under15} of ${reportedCount} colleges admit under 15%`,
      body: caution,
      action: { label: "Compare your scores in Match →", href: "/match?scope=shortlist" },
    });
  }
  if (mixedYears) {
    cautions.push({
      id: "mixed_cds_years",
      headline: "Different Common Data Set years",
      body: `Latest available reports cover different academic cycles (${cdsYears.join(" and ")}), so side-by-side figures describe slightly different entering classes.`,
    });
  }
  if (federalOnlyCount > 0 || notInData > 0) {
    const parts: string[] = [];
    if (federalOnlyCount > 0) {
      const names = federalOnlySchools.slice(0, 3).map((s) => shortComparisonName(s.name)).join(", ");
      const more = federalOnlySchools.length > 3 ? `, and ${federalOnlySchools.length - 3} more` : "";
      parts.push(
        `${names}${more} ${federalOnlyCount === 1 ? "relies" : "rely"} on federal IPEDS and College Scorecard data without a Common Data Set extract here`,
      );
    }
    if (notInData > 0) {
      parts.push(`${notInData} saved ${notInData === 1 ? "entry falls" : "entries fall"} outside this four-year federal dataset`);
    }
    cautions.push({
      id: "federal_only",
      headline: "Partial data coverage on this list",
      body: `${parts.join("; ")}. Available federal rows stay in the outcomes table below, while Common Data Set comparison charts include only reporting colleges.`,
    });
  }
  if (divergentHousingCount > 0) {
    cautions.push({
      id: "housing_divergence",
      headline: "Housing figures use different groups",
      body: `${divergentHousingCount === 1 ? "One college on your list" : `${divergentHousingCount} colleges on your list`} defines campus housing differently between its Common Data Set (first-years) and federal reporting (all undergraduates).`,
    });
  }

  const observations: ShortlistObservation[] = [];
  if (!highConcentration) {
    observations.push({
      id: "selectivity",
      heading: "Selectivity across your list",
      headline: selectivityHeadline,
      detail: selectivitySummary,
      qualification: "Based on recent institutional admit rates, not personal admission odds.",
      action: { label: "Compare your scores in Match →", href: "/match?scope=shortlist" },
    });
  }
  observations.push(
    {
      id: "cost",
      heading: bracket === "avg" ? "Published net-price differences" : `Published net price (${bracketLabel})`,
      headline: costSummary,
      detail: costDetail,
      qualification: mixNote,
      action: { label: "See grants, debt & earnings below ↓", href: "#dsc-brief-fed" },
    },
    {
      id: "early",
      heading: "Early Decision & Early Action",
      headline: earlyHeadline,
      detail: earlyDetail,
      qualification: "Checked against the 66 colleges in Quadfile’s Early Index.",
      links: [...edColleges, ...eaColleges],
      action: { label: "Explore the Early Index →", href: "/early-index" },
    },
  );

  // Quiet source note only needed when CDS years are uniform and no federal-only gap exists
  const routineCoverageNote =
    !mixedYears && federalOnlyCount === 0 && notInData === 0 && cdsCount > 0
      ? `All ${cdsCount} ${cdsCount === 1 ? "college includes" : "colleges include"} ${cdsYears[0]} Common Data Set records alongside federal IPEDS and College Scorecard data.`
      : null;

  return {
    cautions,
    observations,
    routineCoverageNote,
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
