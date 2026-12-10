// PRD 046 compact wire format for compare. The verbose v1 format repeats a
// seven-field source object and the column metadata in every cell (42% of a
// 15-school payload was source objects). Compact mode says each thing once:
//
// - `source_refs` holds one entry per school, source family and data year,
//   keyed "<school_id>:<family>:<vintage>" so the year reads without a lookup.
//   An entry keeps only what is specific to that school (the filing's URL);
//   what every entry of a family shares (name, generic URL, release type)
//   sits once in `source_layers[family]`.
// - Each column names its usual family (`source`). A cell carries `ref` only
//   when its source is not the school's single entry for that family.
// - Cells are { v, d?, ref?, flag?, note? }, or the bare v when nothing else
//   applies. Numbers are rounded to 4 decimals; percent v is a fraction. `d` is left out when it is just v
//   formatted for the column's `type` (percent: 0.046 is "4.6%", points are
//   signed "+3.6 pts") or, for a coded text value, the column's `labels[v]`; `flag` is
//   left out when it equals the column's `flag` (the most common; a column
//   without `flag` means "reported", so a null v without its own flag takes
//   the column's) and `note` when every cell shares the column's `note`.
// - `mixed_vintages` / `vintage_note` state the mix of data years once.
//
// Every omission is exact: the verbose cell can be rebuilt from the compact one.

import { graduationWindowVintage } from "../discovery-server";
import { EARLY_ROUNDS_CYCLE } from "../early-rounds";
import type { FactDefinitionInput, PublicFact, PublicFactQualityFlag, PublicFactSource } from "./types";
import { formatPoints, formatValue, isGenericNote } from "./values";

/** The display a reader can rebuild from v and the column alone. */
function defaultDisplay(value: string | number | boolean, column: CompactColumn): string {
  if (typeof value === "string" && column.labels?.[value] !== undefined) return column.labels[value];
  if (column.unit === "points" && typeof value === "number") return formatPoints(value);
  return formatValue(value, column.type);
}

export type CompactCell = {
  v: string | number | boolean | null;
  d?: string;
  ref?: string;
  flag?: PublicFactQualityFlag;
  note?: string;
};

export type CompactColumn = {
  key: string;
  label: string;
  type: FactDefinitionInput["value_type"];
  unit?: string;
  source?: Family;
  flag?: PublicFactQualityFlag;
  note?: string;
  /** For coded text values: the display text of each code, given once. */
  labels?: Record<string, string>;
  caveat?: string;
};

/** A cell with nothing but v is sent as the bare value. */
export type CompactValue = CompactCell | string | number | boolean | null;

export type CompactRow = {
  school_id: string;
  values: Record<string, CompactValue>;
};

/** Four decimals keep every displayed digit (percents are fractions) and drop float noise. */
function roundValue(value: CompactCell["v"]): CompactCell["v"] {
  return typeof value === "number" && !Number.isInteger(value) ? Math.round(value * 10000) / 10000 : value;
}

/** Units that only restate the type are left out. */
const UNIT_IMPLIED_BY_TYPE: Record<string, string> = { percent: "percent", money: "usd" };

/** Source families: the middle part of a source_refs key. */
export type Family = "cds" | "scorecard" | "ipeds" | "ipeds_gr" | "fsa" | "early" | "directory";

type RefDetail = Record<string, string>;
type RefParts = { family: Family; vintage: string; detail: RefDetail };

const FAMILY_NAMES: Record<Family, string> = {
  cds: "Common Data Set (school-published)",
  scorecard: "U.S. Department of Education College Scorecard",
  ipeds: "NCES/IPEDS",
  ipeds_gr: "NCES/IPEDS graduation rates by group (Quadfile Discovery dataset)",
  fsa: "Federal Student Aid institutional nonpayment",
  early: "Quadfile early-round tracker",
  directory: "Quadfile institution directory",
};

/** Derivable links: not repeated per school. */
const FAMILY_TEMPLATES: Partial<Record<Family, Record<string, string>>> = {
  cds: { archive_url: "https://www.quadfile.org/schools/{school_id}/{vintage}" },
  directory: { url: "https://www.quadfile.org/schools/{school_id}" },
};

function refParts(source: PublicFactSource, scorecardVintage: string | null): RefParts {
  const detail: RefDetail = {};
  if (source.url) detail.url = source.url;
  switch (source.layer) {
    case "cds":
    case "derived":
      return { family: "cds", vintage: source.canonical_year ?? "undated", detail };
    case "scorecard":
      return { family: "scorecard", vintage: scorecardVintage ?? String(source.data_year ?? "undated"), detail };
    case "ipeds":
      if (source.release_type) detail.release_type = source.release_type;
      if (source.cohort) return { family: "ipeds_gr", vintage: graduationWindowVintage(), detail };
      return { family: "ipeds", vintage: String(source.data_year ?? "undated"), detail };
    case "fsa":
      return { family: "fsa", vintage: String(source.data_year ?? "undated"), detail };
    case "early_rounds":
      return { family: "early", vintage: EARLY_ROUNDS_CYCLE, detail };
    case "directory":
      return { family: "directory", vintage: "current", detail: {} };
  }
}

const FAMILY_LABELS: Record<Exclude<Family, "directory">, (vintages: string[]) => string> = {
  cds: (v) => `Common Data Set ${joinList(v)} filings`,
  scorecard: (v) => `College Scorecard ${joinList(v)}`,
  ipeds: (v) => `IPEDS ${joinList(v)} releases`,
  ipeds_gr: () => "IPEDS graduation rates for 2016–18 entering classes",
  fsa: (v) => `FSA nonpayment data as of ${joinList(v)}`,
  early: (v) => `the ${joinList(v)} early-round tracker`,
};
const FAMILY_ORDER: Exclude<Family, "directory">[] = ["cds", "scorecard", "ipeds", "ipeds_gr", "fsa", "early"];
/** Families where two vintages side by side are a real comparison risk. */
const MIXABLE: ReadonlySet<Family> = new Set(["cds", "scorecard", "ipeds", "fsa"]);

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

function mostCommon<T>(items: T[]): T | undefined {
  const counts = new Map<T, number>();
  let best: T | undefined;
  let bestCount = 0;
  for (const item of items) {
    const count = (counts.get(item) ?? 0) + 1;
    counts.set(item, count);
    if (count > bestCount) [best, bestCount] = [item, count];
  }
  return best;
}

export type CompactSchoolInput = {
  schoolId: string;
  scorecardVintage: string | null;
  facts: Map<string, PublicFact>;
};

type CellDraft = { fact: PublicFact; family: Family | null; key: string | null; note: string | null };

export function buildCompactPayload(definitions: FactDefinitionInput[], schools: CompactSchoolInput[]) {
  const details = new Map<string, { family: Family; detail: RefDetail }>();
  const vintagesByFamily = new Map<Family, Set<string>>();
  /** Per school and family, the distinct ref keys used. */
  const keysBySchoolFamily = new Map<string, Set<string>>();

  const drafts = schools.map(({ schoolId, scorecardVintage, facts }) => {
    const cells = new Map<string, CellDraft>();
    for (const definition of definitions) {
      const fact = facts.get(definition.key);
      if (!fact) continue;
      const note = fact.quality.note && fact.quality.note !== definition.caveat && !isGenericNote(fact.quality.note) ? fact.quality.note : null;
      if (!fact.source) {
        cells.set(definition.key, { fact, family: null, key: null, note });
        continue;
      }
      const parts = refParts(fact.source, scorecardVintage);
      const key = `${schoolId}:${parts.family}:${parts.vintage}`;
      const known = details.get(key);
      if (!known) details.set(key, { family: parts.family, detail: { ...parts.detail } });
      else {
        // Two cells citing one school-year with different links: keep both, never drop one.
        for (const [field, value] of Object.entries(parts.detail)) {
          if (known.detail[field] === undefined) known.detail[field] = value;
          else if (known.detail[field] !== value && known.detail[`${field}_alt`] === undefined) known.detail[`${field}_alt`] = value;
        }
      }
      const schoolFamily = `${schoolId}:${parts.family}`;
      const used = keysBySchoolFamily.get(schoolFamily) ?? new Set<string>();
      used.add(key);
      keysBySchoolFamily.set(schoolFamily, used);
      if (parts.family !== "directory") {
        const set = vintagesByFamily.get(parts.family) ?? new Set<string>();
        set.add(parts.vintage);
        vintagesByFamily.set(parts.family, set);
      }
      cells.set(definition.key, { fact, family: parts.family, key, note });
    }
    return { schoolId, cells };
  });

  const columns: CompactColumn[] = definitions.map((definition) => {
    const cells = drafts.flatMap(({ cells }) => {
      const cell = cells.get(definition.key);
      return cell ? [cell] : [];
    });
    const column: CompactColumn = { key: definition.key, label: definition.label, type: definition.value_type };
    if (definition.unit && UNIT_IMPLIED_BY_TYPE[definition.value_type] !== definition.unit) column.unit = definition.unit;
    const family = mostCommon(cells.flatMap((cell) => (cell.family ? [cell.family] : [])));
    if (family) column.source = family;
    // The column flag is the most common one; cells carry theirs only when it differs.
    // A note moves up only when every cell shares it (a missing note means none).
    const flag = cells.length > 1 ? mostCommon(cells.map((cell) => cell.fact.quality.flag)) : undefined;
    if (flag && flag !== "reported") column.flag = flag;
    const notes = new Set(cells.map((cell) => cell.note));
    if (notes.size === 1 && cells.length > 1) {
      const [note] = notes;
      if (note) column.note = note;
    }
    // Coded text values (e.g. "private_nonprofit") whose display never varies: label them once.
    if (definition.value_type === "string") {
      const labels: Record<string, string> = {};
      let consistent = true;
      for (const { fact } of cells) {
        if (typeof fact.value !== "string") continue;
        if (labels[fact.value] !== undefined && labels[fact.value] !== fact.display_value) consistent = false;
        labels[fact.value] = fact.display_value;
      }
      const coded = Object.entries(labels).filter(([code, label]) => code !== label);
      if (consistent && coded.length) column.labels = Object.fromEntries(coded);
    }
    if (definition.caveat) column.caveat = definition.caveat;
    return column;
  });

  const rows: CompactRow[] = drafts.map(({ schoolId, cells }) => {
    const values: Record<string, CompactValue> = {};
    for (const column of columns) {
      const draft = cells.get(column.key);
      if (!draft) continue;
      const { fact } = draft;
      const cell: CompactCell = { v: roundValue(fact.value) };
      if (cell.v != null && fact.display_value !== defaultDisplay(cell.v, column)) cell.d = fact.display_value;
      if (draft.key) {
        const implied = draft.family === column.source && keysBySchoolFamily.get(`${schoolId}:${draft.family}`)!.size === 1;
        if (!implied) cell.ref = draft.key;
      }
      const flag = fact.quality.flag;
      if (flag !== (column.flag ?? "reported")) cell.flag = flag;
      if (draft.note && draft.note !== column.note) cell.note = draft.note;
      values[column.key] = Object.keys(cell).length === 1 ? cell.v : cell;
    }
    return { school_id: schoolId, values };
  });

  // What every entry of a family shares moves to source_layers.
  const sourceLayers: Record<string, Record<string, string>> = {};
  const sourceRefs: Record<string, RefDetail> = {};
  const families = [...new Set([...details.values()].map(({ family }) => family))];
  for (const family of families) {
    const entries = [...details.entries()].filter(([, value]) => value.family === family);
    const layer: Record<string, string> = { name: FAMILY_NAMES[family], ...FAMILY_TEMPLATES[family] };
    const fieldNames = new Set(entries.flatMap(([, value]) => Object.keys(value.detail)));
    const shared = new Set<string>();
    for (const field of fieldNames) {
      const values = new Set(entries.map(([, value]) => value.detail[field]));
      const [only] = values;
      if (values.size === 1 && only !== undefined && entries.length > 1) {
        layer[field] = only;
        shared.add(field);
      }
    }
    sourceLayers[family] = layer;
    for (const [key, value] of entries) {
      sourceRefs[key] = Object.fromEntries(Object.entries(value.detail).filter(([field]) => !shared.has(field)));
    }
  }

  const named = FAMILY_ORDER.filter((family) => vintagesByFamily.has(family));
  const sorted = (family: Family) => [...vintagesByFamily.get(family)!].sort();
  const mixed = named.some((family) => MIXABLE.has(family) && vintagesByFamily.get(family)!.size > 1);
  const vintageNote = named.length
    ? `This comparison spans ${joinList(named.map((family) => FAMILY_LABELS[family](sorted(family))))}.${
        mixed ? " Some values come from different years; compare like with like." : ""
      }`
    : null;

  return {
    mixed_vintages: mixed,
    vintage_note: vintageNote,
    columns,
    source_layers: sourceLayers,
    source_refs: sourceRefs,
    rows,
  };
}
