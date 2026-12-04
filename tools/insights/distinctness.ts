// PRD 041 "Scaled-content risk": a paragraph ships only if it is distinct
// from the ones already written, judged on sentence structure, not only on
// openings. Pure: compares a draft with the existing school_insights texts.
//
// Each sentence is reduced to a skeleton: the school's name becomes S, every
// number (tagged or not) #, every year Y, everything lowercased and stripped
// of punctuation. Two measures:
//   - shared skeletons: how many of the draft's sentence skeletons appear
//     verbatim in one existing paragraph;
//   - word-trigram Jaccard overlap between the masked paragraphs.
// A draft is "not distinct" when, against any single existing paragraph,
// most of its sentences share a skeleton or the trigram overlap is high.
//
// #634: with a model client, a draft that is not distinct is rewritten (up to
// the pipeline's retry cap), and the retry is told which trigrams and
// sentence patterns collided. A Writer A draft (offline) only carries the
// not_distinct review flag: it is templated by design and always reviewed.

import { splitSentences, stripTags } from "./checks.ts";

export const MAX_SHARED_SKELETON_SHARE = 0.5;
/** #634: 0.6 let near-identical paragraph shapes through; 0.40 is the active retry trigger. */
export const MAX_TRIGRAM_JACCARD = 0.4;
/** How many colliding trigrams and skeletons a result reports (the retry quotes them). */
export const MAX_COLLISION_EXAMPLES = 6;

export type ExistingParagraph = { school_id: string; school_name: string; text: string };

export type DistinctnessResult = {
  distinct: boolean;
  compared: number;
  nearest_school_id: string | null;
  max_trigram_jaccard: number;
  max_shared_skeleton_share: number;
  /** Masked word trigrams the draft shares with the nearest-by-trigram paragraph (S = school, Y = year, # = number). */
  shared_trigrams: string[];
  /** Masked sentence skeletons the draft shares verbatim with the nearest-by-skeleton paragraph. */
  shared_skeletons: string[];
};

/** Plain notes for a retry prompt: what to stop repeating. Empty when the draft is distinct. */
export function distinctnessNotes(r: DistinctnessResult): string[] {
  if (r.distinct) return [];
  const notes: string[] = [];
  if (r.max_trigram_jaccard > MAX_TRIGRAM_JACCARD) {
    notes.push(`word overlap ${r.max_trigram_jaccard} is above ${MAX_TRIGRAM_JACCARD}; avoid these phrases (S is the school, Y a year, # a number): ${r.shared_trigrams.map((t) => `"${t}"`).join(", ")}`);
  }
  if (r.max_shared_skeleton_share > MAX_SHARED_SKELETON_SHARE) {
    notes.push(`${Math.round(r.max_shared_skeleton_share * 100)}% of sentences repeat another paragraph's sentence pattern; rebuild these: ${r.shared_skeletons.map((t) => `"${t}"`).join(", ")}`);
  }
  notes.push('do not use stock phrasing such as "rose steadily", "fell steadily" or "per the Common Data Set for"');
  return notes;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Sentence skeleton: name → S, years → Y, numbers → #, lowercase, no punctuation. */
export function skeleton(sentence: string, schoolName: string): string {
  let s = stripTags(sentence);
  if (schoolName) s = s.replace(new RegExp(escape(schoolName), "gi"), " S ");
  return s
    .replace(/\b(?:19|20)\d{2}(?:[–-]\d{2})?\b/g, " Y ")
    .replace(/\$?\d[\d,]*(?:\.\d+)?%?/g, " # ")
    .toLowerCase()
    .replace(/[^a-z# ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trigrams(text: string): Set<string> {
  const words = text.split(" ").filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + 2 < words.length; i++) out.add(`${words[i]} ${words[i + 1]} ${words[i + 2]}`);
  return out;
}

const masks = (gram: string) => gram.split(" ").filter((w) => w === "#" || w === "y" || w === "s").length;

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/** Trigram Jaccard between two paragraphs, each masked with its own school name (compare_arms.ts corpus metrics). */
export function pairJaccard(a: string, aName: string, b: string, bName: string): number {
  const grams = (text: string, name: string) => trigrams(splitSentences(text).map((s) => skeleton(s, name)).filter(Boolean).join(" "));
  return Number(jaccard(grams(a, aName), grams(b, bName)).toFixed(3));
}

export function checkDistinctness(draft: string, schoolName: string, existing: readonly ExistingParagraph[], selfSchoolId?: string): DistinctnessResult {
  const mine = splitSentences(draft).map((s) => skeleton(s, schoolName)).filter(Boolean);
  const mineGrams = trigrams(mine.join(" "));
  // Track the nearest school for each metric, so nearest_school_id names the school that failed the draft.
  const byJac = { id: null as string | null, value: 0, shared: [] as string[] };
  const byShare = { id: null as string | null, value: 0, shared: [] as string[] };
  let compared = 0;
  for (const other of existing) {
    if (other.school_id === selfSchoolId || !other.text?.trim()) continue;
    compared++;
    const theirs = splitSentences(other.text).map((s) => skeleton(s, other.school_name)).filter(Boolean);
    const set = new Set(theirs);
    const share = mine.length ? mine.filter((s) => set.has(s)).length / mine.length : 0;
    const theirGrams = trigrams(theirs.join(" "));
    const jac = jaccard(mineGrams, theirGrams);
    if (jac > byJac.value) Object.assign(byJac, { id: other.school_id, value: jac, shared: [...mineGrams].filter((g) => theirGrams.has(g)) });
    if (share > byShare.value) Object.assign(byShare, { id: other.school_id, value: share, shared: [...new Set(mine.filter((s) => set.has(s)))] });
  }
  const jac = Number(byJac.value.toFixed(3)), share = Number(byShare.value.toFixed(3));
  const jacFails = jac > MAX_TRIGRAM_JACCARD, shareFails = share > MAX_SHARED_SKELETON_SHARE;
  return {
    distinct: !jacFails && !shareFails,
    compared,
    nearest_school_id: shareFails && !jacFails ? byShare.id : (byJac.id ?? byShare.id),
    max_trigram_jaccard: jac,
    max_shared_skeleton_share: share,
    // Wordier trigrams first: "s admitted #" tells a writer less than "the published sticker".
    shared_trigrams: [...byJac.shared].sort((x, y) => masks(x) - masks(y)).slice(0, MAX_COLLISION_EXAMPLES),
    shared_skeletons: byShare.shared.slice(0, MAX_COLLISION_EXAMPLES),
  };
}
