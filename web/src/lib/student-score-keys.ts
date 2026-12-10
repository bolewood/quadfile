// One definition of a "student score" parameter or field name, shared by the
// positioning-bands refusal (route + MCP) and Sentry scrubbing, so what the API
// refuses and what telemetry filters can never drift apart. No imports: Sentry
// config loads this on every runtime.

/** Name tokens that mark a test score or GPA. Matched whole, so saturday, action, state and satisfaction pass. */
const SCORE_TOKENS = new Set(["sat", "act", "gpa", "psat", "score", "scores", "hsgpa"]);

/** Splits on "_", "-", ".", spaces and camelCase boundaries: satScore -> [sat, score], HSGpa -> [hs, gpa]. */
export function nameTokens(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.\-[\]]+/)
    .filter(Boolean)
    .map((token) => token.toLowerCase());
}

/**
 * True for sat, satScore, act_composite, weighted_gpa, my_sat, user_gpa,
 * test_score, hs_gpa, HSGPA, psat and the like.
 */
export function isStudentScoreKey(key: string): boolean {
  return nameTokens(key).some((token) => SCORE_TOKENS.has(token));
}

/** `{ test }` so callers that held a RegExp keep working. */
export const STUDENT_SCORE_PARAM = { test: isStudentScoreKey } as const;

export const POSITIONING_BANDS_PATH = "/api/shortlist/positioning-bands";

/**
 * Every query parameter /api/shortlist/positioning-bands accepts: the
 * shortlist plus exact client-attribution markers (lib/api-usage.ts). Any
 * other name is refused by the route and filtered from telemetry.
 */
export const POSITIONING_BANDS_PARAMS: ReadonlySet<string> = new Set([
  "schools",
  "qf_client",
  "qf_client_version",
  "qf_tool",
  "qf_command",
  "cd_client",
  "cd_client_version",
  "cd_tool",
  "cd_command",
]);

function decodeKey(key: string): string {
  try {
    return decodeURIComponent(key.replace(/\+/g, " "));
  } catch {
    return key;
  }
}

// key=value after the start, a query separator, whitespace, a quote or "(".
// The value runs to the next separator; parentheses inside it are kept so
// `sat=(1420)` is one value, and trimQueryValue hands back an unbalanced
// closing parenthesis that belongs to a stack frame around the URL.
const QUERY_PAIR_RE = /(^|[?&;\s"'(<])([^=&#?;\s"'<>()]+)=([^&#;\s"'<>]*)/g;

function trimQueryValue(value: string): [string, string] {
  let end = value.length;
  let open = 0;
  let close = 0;
  for (const ch of value) {
    if (ch === "(") open += 1;
    if (ch === ")") close += 1;
  }
  while (end > 0 && value[end - 1] === ")" && close > open) {
    end -= 1;
    close -= 1;
  }
  return [value.slice(0, end), value.slice(end)];
}

/** Replaces the value of every key=value pair whose decoded key `filter` selects. */
export function filterQueryValues(value: string, replacement: string, filter: (key: string) => boolean): string {
  return value.replace(QUERY_PAIR_RE, (match, sep: string, key: string, raw: string) => {
    if (!filter(decodeKey(key))) return match;
    const [, tail] = trimQueryValue(raw);
    return `${sep}${key}=${replacement}${tail}`;
  });
}

/** Replaces the value of every score-shaped query parameter in a URL or query string. */
export function filterStudentScoreQuery(value: string, replacement: string): string {
  return filterQueryValues(value, replacement, isStudentScoreKey);
}
