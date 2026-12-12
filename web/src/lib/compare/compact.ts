// PRD 046 compact wire format for compare. The verbose v1 format repeats a
// seven-field source object and the column metadata in every cell (42% of a
// 15-school payload was source objects). Compact mode says each thing once.
// Every omission is exact: decodeCompactCell below rebuilds the full cell,
// and the round-trip test holds it to the verbose payload.
//
// Sources
// - A source is named by a ref key "<school_id>:<family>:<vintage>", with
//   ":2", ":3"... appended when cells citing the same school, family and
//   vintage disagree on a detail (a different file URL or release type).
// - source_layers[family] holds what the whole family shares: its name,
//   link templates ({school_id} and {vintage} filled from the key), any detail
//   every entry has in common, its usual `vintage`, and a caveat two or more
//   of its columns share. source_refs lists only keys with fields of their own
//   (the key itself already names school, family and vintage).
// - A column's `vintage` is set only when every valued cell of the column is
//   on one year other than the layer's (SFA2324 shares beside 2024 IPEDS).
// - A row's `refs` names its usual key per family (over columns without a
//   vintage) only when that differs from the layer default.
// - A cell without `ref` cites "<school_id>:<source>:<column.vintage>", else
//   row.refs[source], else "<school_id>:<source>:<layer vintage>". A
//   not_available cell cites a source only through `ref`; `ref: null` means
//   none.
//
// Cells
// - { v, d?, ref?, flag?, note? }, or the bare v when nothing else applies.
//   Numbers are rounded to 4 decimals; percent v is a fraction.
// - `d` is left out when it is v formatted by the column: its `labels[v]` for
//   coded text, signed points for unit "points", else by `type`.
// - A missing `flag` is fixed by v and the column, never by other cells:
//   not_available for a null v, else the column's `flag` (only ever "derived",
//   set when every valued cell is derived) or "reported". not_tracked,
//   suppressed, low_confidence_extract and every other state sit on the cell.
// - A missing `note` is the column's `note` (set only when saying it once is
//   shorter); `note: null` means none. Generic notes that only restate the
//   flag, and the field caveat, are never repeated in cells.

import { graduationWindowVintage } from "../discovery-server";
import { EARLY_ROUNDS_CYCLE } from "../early-rounds";
import type { FactDefinitionInput, PublicFact, PublicFactQualityFlag, PublicFactSource } from "./types";
import { formatPoints, formatValue, isGenericNote } from "./values";

export type CompactCell = {
  v: string | number | boolean | null;
  d?: string;
  /** A ref key, or null for a value that has no source. */
  ref?: string | null;
  flag?: PublicFactQualityFlag;
  /** null: this cell has no note, though its column has one. */
  note?: string | null;
};

/** Source families: the middle part of a ref key. */
export type Family = "cds" | "scorecard" | "ipeds" | "ipeds_gr" | "fsa" | "early" | "directory";

export type CompactColumn = {
  key: string;
  label: string;
  type: FactDefinitionInput["value_type"];
  unit?: string;
  source?: Family;
  /** The column's usual vintage for its source family, when not the layer's. */
  vintage?: string;
  flag?: "derived";
  note?: string;
  /** For coded text values: the display text of each code, given once. */
  labels?: Record<string, string>;
  /** Absent: the source layer's caveat, if any. null: none, though the layer has one. */
  caveat?: string | null;
};

/** A cell with nothing but v is sent as the bare value. */
export type CompactValue = CompactCell | string | number | boolean | null;

export type CompactRow = {
  school_id: string;
  /** Only families whose usual key for this school is not the layer default. */
  refs?: Partial<Record<Family, string>>;
  values: Record<string, CompactValue>;
};

export type CompactLayer = { name: string; vintage: string } & Record<string, string>;

/** Four decimals keep every displayed digit (percents are fractions) and drop float noise. */
function roundValue(value: CompactCell["v"]): CompactCell["v"] {
  return typeof value === "number" && !Number.isInteger(value) ? Math.round(value * 10000) / 10000 : value;
}

/** Units that only restate the type are left out. */
const UNIT_IMPLIED_BY_TYPE: Record<string, string> = { percent: "percent", money: "usd" };

/** Flags a column may carry as its default. Empty and warning states never qualify. */
const HOISTABLE_FLAG = "derived" as const;
/** What `,"note":null` costs a cell (a bare value also grows into an object). */
const NULL_NOTE_BYTES = 12;

/** The flag a cell has when it names none: fixed by v and the column, never by other cells. */
function defaultFlag(v: CompactCell["v"], column: Pick<CompactColumn, "flag">): PublicFactQualityFlag {
  return v == null ? "not_available" : (column.flag ?? "reported");
}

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
      if (source.release_id) {
        detail.release_id = source.release_id;
        detail.is_current_release = String(source.is_current_release);
      }
      return { family: "scorecard", vintage: scorecardVintage ?? String(source.data_year ?? "undated"), detail };
    case "ipeds":
      if (source.release_type) detail.release_type = source.release_type;
      if (source.cohort) return { family: "ipeds_gr", vintage: graduationWindowVintage(), detail };
      return { family: "ipeds", vintage: source.academic_year ?? String(source.data_year ?? "undated"), detail };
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
  ipeds: (v) => `IPEDS ${joinList(v)} data`,
  ipeds_gr: () => "IPEDS graduation rates for 2016–18 entering classes",
  fsa: (v) => `FSA nonpayment data as of ${joinList(v)}`,
  early: (v) => `the ${joinList(v)} early-round tracker`,
};
const FAMILY_ORDER: Exclude<Family, "directory">[] = ["cds", "scorecard", "ipeds", "ipeds_gr", "fsa", "early"];
/** Families where two vintages in one column are a real comparison risk. */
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

/** The display a reader can rebuild from v and the column alone. */
export function defaultDisplay(value: string | number | boolean, column: Pick<CompactColumn, "type" | "unit" | "labels">): string {
  if (typeof value === "string" && column.labels?.[value] !== undefined) return column.labels[value];
  if (column.unit === "points" && typeof value === "number") return formatPoints(value);
  return formatValue(value, column.type);
}

export type CompactSchoolInput = {
  schoolId: string;
  scorecardVintage: string | null;
  facts: Map<string, PublicFact>;
};

type CellDraft = {
  fact: PublicFact;
  v: CompactCell["v"];
  note: string | null;
  /** Null when the fact has no source. */
  ref: { family: Family; vintage: string; key: string; retained: boolean } | null;
};

export function buildCompactPayload(definitions: FactDefinitionInput[], schools: CompactSchoolInput[]) {
  /** Every distinct detail per base key, in first-seen order: index i is variant i+1. */
  const variants = new Map<string, { family: Family; vintage: string; details: string[] }>();

  const drafts = schools.map(({ schoolId, scorecardVintage, facts }) => {
    const cells = new Map<string, CellDraft>();
    for (const definition of definitions) {
      const fact = facts.get(definition.key);
      if (!fact) continue;
      const rawNote = fact.quality.note;
      const note = rawNote && rawNote !== definition.caveat && !isGenericNote(rawNote) ? rawNote : null;
      let ref: CellDraft["ref"] = null;
      if (fact.source) {
        const parts = refParts(fact.source, scorecardVintage);
        const base = `${schoolId}:${parts.family}:${parts.vintage}`;
        const detail = JSON.stringify(Object.entries(parts.detail).sort(([a], [b]) => a.localeCompare(b)));
        const known = variants.get(base) ?? { family: parts.family, vintage: parts.vintage, details: [] };
        let index = known.details.indexOf(detail);
        if (index < 0) index = known.details.push(detail) - 1;
        variants.set(base, known);
        ref = {
          family: parts.family,
          vintage: parts.vintage,
          key: index === 0 ? base : `${base}:${index + 1}`,
          retained: fact.source.release_id != null,
        };
      }
      cells.set(definition.key, { fact, v: roundValue(fact.value), note, ref });
    }
    return { schoolId, cells };
  });

  // Each family's usual vintage, weighted by the cells that cite it. A retained
  // Scorecard row (PRD 050) sets it only when every cited row is retained.
  const allRefs = drafts.flatMap(({ cells }) => [...cells.values()].flatMap((cell) => (cell.ref ? [cell.ref] : [])));
  const families = [...new Set(allRefs.map((ref) => ref.family))];
  const layerVintage = new Map(
    families.map((family) => {
      const refs = allRefs.filter((ref) => ref.family === family);
      const current = refs.filter((ref) => !ref.retained);
      return [family, mostCommon((current.length ? current : refs).map((ref) => ref.vintage))!];
    }),
  );
  const layerKey = (schoolId: string, family: Family) => `${schoolId}:${family}:${layerVintage.get(family)}`;
  const impliedRef = (column: CompactColumn, refs: CompactRow["refs"], schoolId: string) => {
    if (!column.source) return null;
    if (column.vintage) return `${schoolId}:${column.source}:${column.vintage}`;
    return refs?.[column.source] ?? layerKey(schoolId, column.source);
  };

  const columns: CompactColumn[] = definitions.map((definition) => {
    const cells = drafts.flatMap(({ cells }) => {
      const cell = cells.get(definition.key);
      return cell ? [cell] : [];
    });
    const column: CompactColumn = { key: definition.key, label: definition.label, type: definition.value_type };
    if (definition.unit && UNIT_IMPLIED_BY_TYPE[definition.value_type] !== definition.unit) column.unit = definition.unit;
    const family = mostCommon(cells.flatMap((cell) => (cell.v != null && cell.ref ? [cell.ref.family] : [])));
    if (family) {
      column.source = family;
      // Only a whole column on another year (e.g. SFA2324 shares beside 2024 IPEDS) gets its own
      // vintage; per-school differences stay with row.refs.
      const vintages = new Set(cells.flatMap((cell) => (cell.v != null && cell.ref?.family === family ? [cell.ref.vintage] : [])));
      const [vintage] = vintages;
      if (vintages.size === 1 && vintage !== layerVintage.get(family)) column.vintage = vintage;
    }
    const valued = cells.filter((cell) => cell.v != null);
    if (valued.length > 0 && valued.every((cell) => cell.fact.quality.flag === HOISTABLE_FLAG)) column.flag = HOISTABLE_FLAG;
    // The note most cells share is said once, when that is shorter than repeating
    // it: every cell without it then has to say note: null.
    const notes = cells.flatMap((cell) => (cell.note ? [cell.note] : []));
    const common = mostCommon(notes);
    if (common) {
      const sharing = notes.filter((note) => note === common).length;
      const unnoted = cells.filter((cell) => !cell.note).length;
      const saved = (sharing - 1) * (JSON.stringify(common).length + 8) - unnoted * NULL_NOTE_BYTES;
      if (saved > 0) column.note = common;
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

  // A caveat two or more columns of one source family share is said once, on the layer.
  const layerCaveat = new Map<Family, string>();
  for (const family of families) {
    const own = columns.filter((column) => column.source === family);
    const common = mostCommon(own.flatMap((column) => (column.caveat ? [column.caveat] : [])));
    if (!common || own.filter((column) => column.caveat === common).length < 2) continue;
    layerCaveat.set(family, common);
    for (const column of own) {
      if (column.caveat === common) delete column.caveat;
      else if (!column.caveat) column.caveat = null;
    }
  }

  const columnByKey = new Map(columns.map((column) => [column.key, column]));
  const rows: CompactRow[] = drafts.map(({ schoolId, cells }) => {
    // The row's usual key per family, among valued cells of columns without a vintage of their own.
    const refs: Partial<Record<Family, string>> = {};
    for (const family of families) {
      const keys = [...cells.entries()].flatMap(([key, cell]) =>
        cell.v != null && cell.ref?.family === family && !columnByKey.get(key)?.vintage ? [cell.ref.key] : [],
      );
      const usual = mostCommon(keys);
      if (usual && usual !== layerKey(schoolId, family)) refs[family] = usual;
    }
    const values: Record<string, CompactValue> = {};
    for (const column of columns) {
      const draft = cells.get(column.key);
      if (!draft) continue;
      const { fact, v } = draft;
      const cell: CompactCell = { v };
      if (v != null && fact.display_value !== defaultDisplay(v, column)) cell.d = fact.display_value;
      // A not_available cell (no public value) cites nothing unless it names a ref.
      // Every other cell, valued or withheld, cites the implied key unless it names one.
      const implied = fact.quality.flag === "not_available" ? null : impliedRef(column, refs, schoolId);
      const actual = draft.ref?.key ?? null;
      if (actual !== implied) cell.ref = actual;
      if (fact.quality.flag !== defaultFlag(v, column)) cell.flag = fact.quality.flag;
      if (draft.note !== (column.note ?? null)) cell.note = draft.note;
      values[column.key] = Object.keys(cell).length === 1 ? cell.v : cell;
    }
    return Object.keys(refs).length ? { school_id: schoolId, refs, values } : { school_id: schoolId, values };
  });

  // Shared detail moves to source_layers; source_refs keeps only keys with something of their own.
  const sourceLayers: Record<string, CompactLayer> = {};
  const sourceRefs: Record<string, RefDetail> = {};
  for (const family of families) {
    const entries = [...variants.entries()]
      .filter(([, value]) => value.family === family)
      .flatMap(([base, value]) =>
        value.details.map((detail, i) => ({
          key: i === 0 ? base : `${base}:${i + 1}`,
          vintage: value.vintage,
          detail: Object.fromEntries(JSON.parse(detail) as Array<[string, string]>) as RefDetail,
        })),
      );
    const layer: CompactLayer = { name: FAMILY_NAMES[family], vintage: layerVintage.get(family)!, ...FAMILY_TEMPLATES[family] };
    const caveat = layerCaveat.get(family);
    if (caveat) layer.caveat = caveat;
    const shared = new Set<string>();
    if (entries.length > 1) {
      for (const field of new Set(entries.flatMap((entry) => Object.keys(entry.detail)))) {
        const values = new Set(entries.map((entry) => entry.detail[field]));
        const [only] = values;
        if (values.size === 1 && only !== undefined) {
          layer[field] = only;
          shared.add(field);
        }
      }
    }
    sourceLayers[family] = layer;
    for (const entry of entries) {
      const own = Object.fromEntries(Object.entries(entry.detail).filter(([field]) => !shared.has(field)));
      // The key already names school, family and vintage: an entry exists only to add fields.
      // (A ":n" variant always has one: it differs from variant 1 in some field.)
      if (Object.keys(own).length > 0) sourceRefs[entry.key] = own;
    }
  }

  // Mixed means one column puts two data years of a family side by side.
  const vintagesByFamily = new Map<Family, Set<string>>();
  let mixed = false;
  for (const column of columns) {
    const perFamily = new Map<Family, Set<string>>();
    for (const { cells } of drafts) {
      const ref = cells.get(column.key)?.ref;
      if (!ref) continue;
      if (!perFamily.has(ref.family)) perFamily.set(ref.family, new Set());
      perFamily.get(ref.family)!.add(ref.vintage);
      if (ref.family !== "directory") {
        if (!vintagesByFamily.has(ref.family)) vintagesByFamily.set(ref.family, new Set());
        vintagesByFamily.get(ref.family)!.add(ref.vintage);
      }
    }
    for (const [family, vintages] of perFamily) if (MIXABLE.has(family) && vintages.size > 1) mixed = true;
  }
  const named = FAMILY_ORDER.filter((family) => vintagesByFamily.has(family));
  const sorted = (family: Family) => [...vintagesByFamily.get(family)!].sort();
  const vintageNote = named.length
    ? `This comparison spans ${joinList(named.map((family) => FAMILY_LABELS[family](sorted(family))))}.${
        mixed ? " Within some columns, schools' values come from different years; compare like with like." : ""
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

export type CompactPayload = ReturnType<typeof buildCompactPayload>;

export type DecodedCell = {
  v: CompactCell["v"];
  d: string | null;
  flag: PublicFactQualityFlag;
  note: string | null;
  /** The ref key, or null when the cell cites no source. */
  ref: string | null;
  /** The source's fields: its family's layer, then the key's own entry. */
  source: Record<string, string> | null;
};

/** A column's caveat: its own, or (when it names none) its source layer's. */
export function columnCaveat(payload: CompactPayload, key: string): string | null {
  const column = payload.columns.find((c) => c.key === key)!;
  if ("caveat" in column) return column.caveat ?? null;
  return (column.source && payload.source_layers[column.source]?.caveat) || null;
}

/** The full cell, by exactly the rules the tool description gives a reader. */
export function decodeCompactCell(payload: CompactPayload, schoolId: string, key: string): DecodedCell {
  const column = payload.columns.find((c) => c.key === key)!;
  const row = payload.rows.find((r) => r.school_id === schoolId)!;
  const raw = row.values[key];
  const cell: CompactCell = raw !== null && typeof raw === "object" ? raw : { v: raw };
  const flag = cell.flag ?? defaultFlag(cell.v, column);
  let ref: string | null = null;
  if ("ref" in cell) ref = cell.ref ?? null;
  else if (flag !== "not_available" && column.source) {
    ref = column.vintage
      ? `${schoolId}:${column.source}:${column.vintage}`
      : (row.refs?.[column.source] ?? `${schoolId}:${column.source}:${payload.source_layers[column.source].vintage}`);
  }
  const [refSchool, family, refVintage] = ref ? (ref.split(":") as [string, Family, string]) : [];
  let source: Record<string, string> | null = null;
  if (ref && family) {
    // Link templates fill {school_id} and {vintage} from the ref key.
    const fill = (text: string) => text.replaceAll("{school_id}", refSchool!).replaceAll("{vintage}", refVintage!);
    source = Object.fromEntries(
      Object.entries({ ...payload.source_layers[family], ...(payload.source_refs[ref] ?? {}) }).map(([k, value]) => [k, fill(value)]),
    );
  }
  return {
    v: cell.v,
    d: cell.v == null ? null : (cell.d ?? defaultDisplay(cell.v, column)),
    flag,
    note: "note" in cell ? (cell.note ?? null) : (column.note ?? null),
    ref,
    source,
  };
}
