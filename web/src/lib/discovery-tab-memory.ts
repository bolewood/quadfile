import type { ChecklistItem } from "./discovery-prompt";
import type { PresetId, StudioSettings, TableSortKey } from "./discovery-ui";

export type DiscoverStage = "welcome" | "guided" | "research";

export interface TabDiscoverySnapshot {
  stage: DiscoverStage;
  guidedStep: number;
  settings: StudioSettings;
  preset: PresetId | null;
  excludeSpecialty: boolean;
  checklist: ChecklistItem[];
  notes: string;
  view: "cards" | "table";
  tableSort: { key: TableSortKey; dir: "asc" | "desc"; ordered: boolean };
  shown: number;
  scrollY: number;
  lastSchoolUnitid: number | null;
}

/**
 * In-tab RAM cache only (never localStorage, sessionStorage, cookies, URL params,
 * or network). Restores the family's active discovery criteria when returning
 * via Browser Back from a school profile within the same tab, and clears when
 * the tab closes or hard-reloads.
 */
let tabSnapshot: TabDiscoverySnapshot | null = null;

function cloneSnapshot(s: TabDiscoverySnapshot): TabDiscoverySnapshot {
  return {
    ...s,
    settings: {
      selectivity: s.settings.selectivity,
      filters: {
        ...s.settings.filters,
        majors: [...s.settings.filters.majors],
        missions: [...s.settings.filters.missions],
        locales: [...s.settings.filters.locales],
        sizes: [...s.settings.filters.sizes],
        controls: [...s.settings.filters.controls],
        regions: [...s.settings.filters.regions],
        admitBand: s.settings.filters.admitBand ? { ...s.settings.filters.admitBand } : null,
      },
      weights: {
        ...s.settings.weights,
        groups: [...s.settings.weights.groups],
      },
    },
    checklist: [...s.checklist],
    tableSort: { ...s.tableSort },
    scrollY: s.scrollY ?? 0,
    lastSchoolUnitid: s.lastSchoolUnitid ?? null,
  };
}

export function readTabDiscoveryState(): TabDiscoverySnapshot | null {
  return tabSnapshot ? cloneSnapshot(tabSnapshot) : null;
}

export function writeTabDiscoveryState(next: TabDiscoverySnapshot | null): void {
  tabSnapshot = next ? cloneSnapshot(next) : null;
}

export function clearTabDiscoveryState(): void {
  tabSnapshot = null;
}
