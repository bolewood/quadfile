// One definition of a "student score" parameter or field name, shared by the
// positioning-bands refusal (route + MCP) and Sentry scrubbing, so what the API
// refuses and what telemetry filters can never drift apart. No imports: Sentry
// config loads this on every runtime.

/** sat, act, gpa, psat, score(s), hs_gpa / hsgpa, optionally student_-prefixed and _-suffixed. */
export const STUDENT_SCORE_PARAM = /^(?:student[_-]?)?(?:sat|act|gpa|psat|score|scores|hs[_-]?gpa)(?:[_-].*)?$/i;

export function isStudentScoreKey(key: string): boolean {
  return STUDENT_SCORE_PARAM.test(key);
}

const QUERY_PAIR_RE = /(^|[?&;])([^=&#?;\s"'<>)]+)=([^&#;\s"'<>)]*)/g;

/** Replaces the value of every score-shaped query parameter in a URL or query string. */
export function filterStudentScoreQuery(value: string, replacement: string): string {
  return value.replace(QUERY_PAIR_RE, (match, sep: string, key: string) => {
    let decoded = key;
    try {
      decoded = decodeURIComponent(key);
    } catch {
      // keep the raw key
    }
    return isStudentScoreKey(decoded) ? `${sep}${key}=${replacement}` : match;
  });
}
