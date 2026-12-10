// PRD 046: school-authored and curated free text is untrusted data that can
// reach an LLM through /api/compare and MCP compare_schools. Strip anything
// that could carry hidden instructions or markup, then cap the length.

export const MAX_EXTERNAL_TEXT_LENGTH = 240;

// ASCII control characters (tab, newline and carriage return included: a
// one-line field never needs them) and DEL.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
// Zero-width and bidirectional-override characters.
const INVISIBLE_CHARS = /[​-‏‪-‮⁠﻿]/g;
const CODE_FENCES = /```|~~~/g;
const HTML_TAGS = /<\/?[a-z!][^>]*>/gi;
// A lone "<" left over from a broken tag.
const ANGLE_BRACKETS = /[<>]/g;

/**
 * One line of plain text, at most 240 characters. Order matters: tags and
 * fences go first so a long payload cannot hide them past the cap.
 */
export function sanitizeExternalText(value: string, max = MAX_EXTERNAL_TEXT_LENGTH): string {
  const cleaned = value
    .replace(HTML_TAGS, " ")
    .replace(CODE_FENCES, " ")
    .replace(ANGLE_BRACKETS, " ")
    .replace(INVISIBLE_CHARS, "")
    .replace(CONTROL_CHARS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

/** Null-safe form for optional fields; an empty result becomes null. */
export function sanitizeOptionalText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const cleaned = sanitizeExternalText(value);
  return cleaned ? cleaned : null;
}
