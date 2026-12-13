import { DEFAULT_FILTERS, DEFAULT_WEIGHTS, rankSchools } from "@/lib/discovery-ranker";
import {
  BRACKET_LABEL,
  LOCALE_LABEL,
  MISSION_OPTIONS,
  REGION_OPTIONS,
  SIZE_LABEL,
  activeRecipe,
  type StudioSettings,
} from "@/lib/discovery-ui";
import type { ConceptInfo, DiscoveryFilters, DiscoverySchool, DiscoveryWeights, Level, SelectivityMode } from "@/lib/discovery-types";

export type ChoiceKind = "requirement" | "preference" | "research";

export const SELECTIVITY_PLAIN: Record<SelectivityMode, { label: string; hint: string }> = {
  balanced: {
    label: "Balanced mix",
    hint: "Limits colleges admitting under 15% to 5 in the top 20 so your list spans multiple admission odds.",
  },
  exclude_under_15: {
    label: "15%+ admit rate only",
    hint: "Hides colleges that admit fewer than 15% of applicants.",
  },
  unconstrained: {
    label: "Include all selective colleges",
    hint: "Shows every qualifying college ordered purely by your preferences.",
  },
};

export const LEVEL_WORDS: Record<Level, string> = {
  off: "Off",
  nice: "Nice to have",
  high: "High priority",
};

export interface PlainChip {
  id: string;
  label: string;
  kind: ChoiceKind;
  remove: (s: StudioSettings) => StudioSettings;
}

export function blankExploreSettings(): StudioSettings {
  return {
    filters: {
      ...DEFAULT_FILTERS,
      majors: [],
      missions: [],
      locales: [],
      sizes: [],
      controls: [],
      regions: [],
    },
    weights: { ...DEFAULT_WEIGHTS, groups: [] },
    selectivity: "balanced",
  };
}

export function buildPlainChips(
  settings: StudioSettings,
  concepts: readonly ConceptInfo[],
  excludeSpecialty: boolean,
): PlainChip[] {
  const raw = activeRecipe(settings, concepts);
  const out: PlainChip[] = raw.map((item) => ({
    id: item.id,
    label:
      item.id === "selectivity"
        ? SELECTIVITY_PLAIN[settings.selectivity].label
        : item.label.replace(/: High$/, ": High priority").replace(/: Nice$/, ": Nice to have"),
    kind: item.kind === "filter" ? "requirement" : "preference",
    remove: item.remove,
  }));
  if (!excludeSpecialty) {
    out.push({
      id: "universe",
      label: "Include specialty & online campuses",
      kind: "requirement",
      remove: (s) => s,
    });
  }
  return out.toSorted((a, b) => {
    const rank = { requirement: 0, preference: 1, research: 2 } as const;
    return rank[a.kind] - rank[b.kind];
  });
}

export function requirementCount(f: DiscoveryFilters, selectivity: SelectivityMode, excludeSpecialty: boolean): number {
  return (
    f.majors.length +
    f.locales.length +
    f.sizes.length +
    f.controls.length +
    f.regions.length +
    f.missions.length +
    (f.admitBand ? 1 : 0) +
    (f.requireCdsMerit ? 1 : 0) +
    (f.requireCdsIntlAid ? 1 : 0) +
    (f.requireSmallClasses ? 1 : 0) +
    (selectivity === "exclude_under_15" ? 1 : 0) +
    (excludeSpecialty ? 0 : 1)
  );
}

export function preferenceCount(w: DiscoveryWeights, f: DiscoveryFilters): number {
  const levels: Level[] = [
    w.groups.length ? w.outcomes : "off",
    w.groups.length ? w.community : "off",
    w.overallGrad,
    f.majors.length ? w.majorDepth : "off",
    w.residential,
    w.smallClasses,
    w.netPrice,
    w.instGrant,
    w.lowDebt,
    w.earnings,
  ];
  return levels.filter((l) => l !== "off").length;
}

export interface EvidenceTag {
  text: string;
  kind: "requirement" | "priority";
}

/**
 * Connects each card evidence line explicitly back to the student's input
 * ("Must have" for chosen major requirements; "High priority" / "Nice to have"
 * for active ordering preferences).
 */
export function evidenceRoleTag(
  reasonKey: string,
  weights: DiscoveryWeights,
): EvidenceTag {
  if (reasonKey.startsWith("major_")) {
    return weights.majorDepth !== "off"
      ? { text: `${LEVEL_WORDS[weights.majorDepth]} · Required major`, kind: "priority" }
      : { text: "Must have", kind: "requirement" };
  }
  const levelFor = (): Level => {
    if (reasonKey.startsWith("outcome_")) return weights.outcomes;
    if (reasonKey.startsWith("community_")) return weights.community;
    if (reasonKey === "overall_grad") return weights.overallGrad;
    if (reasonKey === "residential") return weights.residential;
    if (reasonKey === "faculty_access") return weights.smallClasses;
    if (reasonKey.startsWith("net_price_")) return weights.netPrice;
    if (reasonKey === "inst_grant") return weights.instGrant;
    if (reasonKey === "low_debt") return weights.lowDebt;
    if (reasonKey === "earnings") return weights.earnings;
    return "nice";
  };
  const lvl = levelFor();
  return {
    text: lvl === "high" ? "High priority" : lvl === "nice" ? "Nice to have" : "Preference",
    kind: "priority",
  };
}

export interface RecoveryOption {
  id: string;
  label: string;
  matchCount: number;
  nextSettings: StudioSettings;
}

/**
 * Computes real single-requirement removals when zero schools qualify,
 * sorted by the largest restored set so students see concrete paths forward.
 */
export function computeRecoverySuggestions(
  universe: readonly DiscoverySchool[] | null,
  settings: StudioSettings,
  concepts: readonly ConceptInfo[],
): RecoveryOption[] {
  if (!universe) return [];
  const items = activeRecipe(settings, concepts).filter((item) => item.kind === "filter");
  const out: RecoveryOption[] = [];
  for (const item of items) {
    const candidate = item.remove(settings);
    const totalMatches = rankSchools(
      universe,
      candidate.filters,
      candidate.weights,
      candidate.selectivity,
    ).length;
    if (totalMatches > 0) {
      const cleanLabel =
        item.id === "selectivity"
          ? SELECTIVITY_PLAIN[settings.selectivity].label
          : item.label;
      out.push({
        id: item.id,
        label: cleanLabel,
        matchCount: totalMatches,
        nextSettings: candidate,
      });
    }
  }
  return out.toSorted((a, b) => b.matchCount - a.matchCount).slice(0, 4);
}

export function optionLabelForSummary(f: DiscoveryFilters): string[] {
  const parts: string[] = [];
  if (f.regions.length) {
    parts.push(
      f.regions.map((id) => REGION_OPTIONS.find((r) => r.id === id)?.label ?? String(id)).join(", "),
    );
  }
  if (f.locales.length) parts.push(f.locales.map((l) => LOCALE_LABEL[l]).join(", "));
  if (f.sizes.length) parts.push(f.sizes.map((s) => SIZE_LABEL[s]).join(", "));
  if (f.missions.length) {
    parts.push(
      f.missions.map((m) => MISSION_OPTIONS.find((x) => x.id === m)?.label ?? String(m)).join(", "),
    );
  }
  return parts;
}

export function bracketShortLabel(b: DiscoveryWeights["netPriceBracket"]): string {
  return b === "avg" ? "Average" : BRACKET_LABEL[b];
}
