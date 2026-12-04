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
// most of its sentences share a skeleton or the trigram overlap is high. It
// is a review flag (blocks steady-state auto-publish), never a hard failure:
// Writer A's fallback is templated by design and is always reviewed anyway.

import { splitSentences, stripTags } from "./checks.ts";

export const MAX_SHARED_SKELETON_SHARE = 0.5;
export const MAX_TRIGRAM_JACCARD = 0.6;

export type ExistingParagraph = { school_id: string; school_name: string; text: string };

export type DistinctnessResult = {
  distinct: boolean;
  compared: number;
  nearest_school_id: string | null;
  max_trigram_jaccard: number;
  max_shared_skeleton_share: number;
};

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

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export function checkDistinctness(draft: string, schoolName: string, existing: readonly ExistingParagraph[], selfSchoolId?: string): DistinctnessResult {
  const mine = splitSentences(draft).map((s) => skeleton(s, schoolName)).filter(Boolean);
  const mineGrams = trigrams(mine.join(" "));
  // Track the nearest school for each metric, so nearest_school_id names the school that failed the draft.
  const byJac = { id: null as string | null, value: 0 };
  const byShare = { id: null as string | null, value: 0 };
  let compared = 0;
  for (const other of existing) {
    if (other.school_id === selfSchoolId || !other.text?.trim()) continue;
    compared++;
    const theirs = splitSentences(other.text).map((s) => skeleton(s, other.school_name)).filter(Boolean);
    const set = new Set(theirs);
    const share = mine.length ? mine.filter((s) => set.has(s)).length / mine.length : 0;
    const jac = jaccard(mineGrams, trigrams(theirs.join(" ")));
    if (jac > byJac.value) Object.assign(byJac, { id: other.school_id, value: jac });
    if (share > byShare.value) Object.assign(byShare, { id: other.school_id, value: share });
  }
  const jac = Number(byJac.value.toFixed(3)), share = Number(byShare.value.toFixed(3));
  const jacFails = jac > MAX_TRIGRAM_JACCARD, shareFails = share > MAX_SHARED_SKELETON_SHARE;
  return {
    distinct: !jacFails && !shareFails,
    compared,
    nearest_school_id: shareFails && !jacFails ? byShare.id : (byJac.id ?? byShare.id),
    max_trigram_jaccard: jac,
    max_shared_skeleton_share: share,
  };
}
