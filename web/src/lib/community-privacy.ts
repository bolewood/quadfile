/**
 * Query parameters that must never reach analytics or error reporting:
 * `code` is a Match share code (reversible student profile), `q` is search
 * text, `schools` is a /browse shortlist (PRD 049: no school_id analytics).
 * Single list, shared with sentry.ts.
 */
export const SENSITIVE_PARAMS: ReadonlySet<string> = new Set(["code", "q", "schools"]);

/**
 * Analytics URLs never carry a hash (client-side state lives there) or a
 * sensitive param; form URLs also lose their whole query.
 */
export function communityAnalyticsUrl(raw: string): string {
  try {
    const url = new URL(raw);
    url.hash = "";
    let path: string | null = null;
    try {
      path = decodeURIComponent(url.pathname);
    } catch {
      // Malformed percent-encoding: fail closed and drop the whole query.
    }
    if (path === null || /^\/(?:api\/)?feedback\/?$/.test(path)) {
      url.search = "";
    }
    for (const key of Array.from(new Set(url.searchParams.keys()))) {
      if (SENSITIVE_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key);
    }
    return url.toString();
  } catch {
    // Not an absolute URL (for example a relative path): keep only the part
    // before any query or hash, so nothing sensitive can pass through.
    return raw.split(/[?#]/)[0];
  }
}
export function isPrivateFeedback(value: unknown): boolean {
  try {
    if (
      typeof window !== "undefined" &&
      /^\/(?:api\/)?feedback\/?$/.test(
        decodeURIComponent(window.location.pathname),
      )
    )
      return true;
    return /\/(?:api\/)?feedback(?:[/?#"\s]|$)/i.test(
      decodeURIComponent(JSON.stringify(value)),
    );
  } catch {
    return true;
  }
}
export function communityBreadcrumb<T>(breadcrumb: T): T | null {
  return isPrivateFeedback(breadcrumb) ? null : breadcrumb;
}
