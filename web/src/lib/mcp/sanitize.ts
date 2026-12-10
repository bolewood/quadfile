// PRD 046: school-authored and curated free text is untrusted data that can
// reach an LLM through /api/compare and MCP compare_schools. Strip anything
// that could carry hidden instructions or markup, then cap the length.
//
// The character classes are built from numeric code points, so this file
// holds no invisible characters of its own (a Trojan Source risk that no
// reviewer can see) and every range below is readable as plain hex.

export const MAX_EXTERNAL_TEXT_LENGTH = 240;

type CodeRange = readonly [number, number?];

function charClass(ranges: readonly CodeRange[]): RegExp {
  const hex = (n: number) => `\\u${n.toString(16).padStart(4, "0")}`;
  const body = ranges.map(([from, to]) => (to === undefined ? hex(from) : `${hex(from)}-${hex(to)}`)).join("");
  return new RegExp(`[${body}]`, "g");
}

/** Removed outright: they have no visible width. */
export const INVISIBLE_RANGES: readonly CodeRange[] = [
  [0x00ad], // soft hyphen
  [0x061c], // Arabic letter mark
  [0x200b, 0x200f], // zero-width space, non-joiner, joiner; left-to-right and right-to-left marks
  [0x202a, 0x202e], // bidi embeddings and overrides
  [0x2060, 0x2064], // word joiner and invisible operators
  [0x2066, 0x2069], // bidi isolates
  [0xfeff], // byte-order mark / zero-width no-break space
];

/**
 * Replaced by a space: C0 controls (tab, newline and carriage return
 * included: a one-line field never needs them), DEL, C1 controls (NEL U+0085
 * among them) and the Unicode line and paragraph separators.
 */
export const BREAKING_RANGES: readonly CodeRange[] = [
  [0x0000, 0x001f],
  [0x007f, 0x009f],
  [0x2028, 0x2029],
];

const INVISIBLE_CHARS = charClass(INVISIBLE_RANGES);
const BREAKING_CHARS = charClass(BREAKING_RANGES);
const CODE_FENCES = /```|~~~/g;
const HTML_TAGS = /<\/?[a-z!][^>]*>/gi;
// A lone "<" or ">" left over from a broken tag.
const ANGLE_BRACKETS = /[<>]/g;

/**
 * One line of plain text, at most `max` characters. Invisible characters go
 * first, so they cannot split a tag past the tag filter; tags and fences go
 * before the cap, so a long payload cannot hide them past it.
 */
export function sanitizeExternalText(value: string, max = MAX_EXTERNAL_TEXT_LENGTH): string {
  const cleaned = value
    .replace(INVISIBLE_CHARS, "")
    .replace(BREAKING_CHARS, " ")
    .replace(HTML_TAGS, " ")
    .replace(CODE_FENCES, " ")
    .replace(ANGLE_BRACKETS, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, max - 1).trimEnd()}…`;
}

/** Null-safe form for optional fields; an empty result becomes null. */
export function sanitizeOptionalText(value: string | null | undefined, max = MAX_EXTERNAL_TEXT_LENGTH): string | null {
  if (value == null) return null;
  const cleaned = sanitizeExternalText(value, max);
  return cleaned ? cleaned : null;
}

/**
 * An external link as an absolute http(s) URL, or null. Invisible and control
 * characters are removed (never replaced: a space would break the URL), then
 * the WHATWG parser normalizes it; any other scheme (javascript:, data:) is
 * dropped. No length cap: truncating a URL would make it point elsewhere.
 */
export function sanitizeUrl(value: string | null | undefined): string | null {
  if (value == null) return null;
  const stripped = value.replace(INVISIBLE_CHARS, "").replace(BREAKING_CHARS, "").trim();
  if (!stripped) return null;
  try {
    const url = new URL(stripped);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // user:pass@host is either a leaked credential or a spoof ("trusted.edu@evil.example").
    if (url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Over this length a link is a signed one-time token, not an address. */
const MAX_CITABLE_URL_LENGTH = 1024;

/**
 * A link a reader can still open later, or null. Box's signed download links
 * (public.boxcloud.com/d/1/...) expire within hours and run to 1,600+
 * characters; the fact's archive_url (Quadfile's mirror) is the durable copy.
 */
export function citableUrl(value: string | null | undefined): string | null {
  const url = sanitizeUrl(value);
  if (!url || url.length > MAX_CITABLE_URL_LENGTH) return null;
  // "boxcloud.com." (a fully-qualified trailing dot) is the same host.
  const host = new URL(url).hostname.replace(/\.+$/, "");
  return host === "boxcloud.com" || host.endsWith(".boxcloud.com") ? null : url;
}
