import { isVisitorBrowser } from "./visitor-performance";
import { isPrivateFeedback, communityBreadcrumb, SENSITIVE_PARAMS } from "./community-privacy";
import {
  filterQueryValues,
  isStudentScoreKey,
  POSITIONING_BANDS_PARAMS,
  POSITIONING_BANDS_PATH,
} from "./student-score-keys";
/**
 * Single source of truth for Sentry project identity and runtime options.
 *
 * Keep the project slug here (or override with SENTRY_PROJECT) so a rename
 * does not require hunting through init files and next.config.
 *
 * Client bundles only see env vars that Next.js can statically replace.
 * Always read `process.env.NEXT_PUBLIC_*` and `process.env.NODE_ENV` as
 * member expressions — `env.NEXT_PUBLIC_VERCEL_ENV` via a passed object
 * stays undefined in the browser and used to tag production as development.
 */

export const SENTRY_DSN =
  process.env.NEXT_PUBLIC_SENTRY_DSN ??
  "https://d46ac96e29069711756ecf044a8e04b8@o4510665526673408.ingest.us.sentry.io/4512221498441728";

export const SENTRY_ORG = process.env.SENTRY_ORG ?? "bolewood";

export const SENTRY_PROJECT = process.env.SENTRY_PROJECT ?? "collegedata-fyi";

/** Production/preview sample rate for a low-traffic site. Dev always uses 1.0. */
export const SENTRY_PRODUCTION_TRACES_SAMPLE_RATE = 0.2;

/**
 * Safari reports this from injected SEO/schema scrapers that walk JSON-LD
 * and call `obj["@context"].toLowerCase()`. Our pages emit `@context` as
 * inert `application/ld+json` data and never execute that access.
 */
export const SENTRY_JSONLD_CONTEXT_NOISE = /\["@context"\]\.toLowerCase/;

/** Headless “reader.self” bots (Sentry FYI-E / FYI-A). */
export const SENTRY_READER_SELF_NOISE = /reader\.self/;

export const SENTRY_IGNORE_ERRORS = [
  SENTRY_JSONLD_CONTEXT_NOISE,
  SENTRY_READER_SELF_NOISE,
  "Object Not Found Matching Id",
];

export const SENTRY_DENY_URLS = [
  /\/49d0ab2abf43d524\/script\.js/,
  /\/_vercel\/insights\//,
];

type EnvLookup = Record<string, string | undefined>;

export function sentryEnvironment(override?: EnvLookup): string {
  if (override) {
    return (
      override.NEXT_PUBLIC_VERCEL_ENV ??
      override.VERCEL_ENV ??
      override.NODE_ENV ??
      "development"
    );
  }
  return (
    process.env.NEXT_PUBLIC_VERCEL_ENV ??
    process.env.VERCEL_ENV ??
    process.env.NODE_ENV ??
    "development"
  );
}

export function sentryRelease(override?: EnvLookup): string | undefined {
  if (override) {
    return override.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? override.VERCEL_GIT_COMMIT_SHA;
  }
  return (
    process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA ?? process.env.VERCEL_GIT_COMMIT_SHA
  );
}

export function sentryTracesSampleRate(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): number {
  return nodeEnv === "development" ? 1.0 : SENTRY_PRODUCTION_TRACES_SAMPLE_RATE;
}

export function sentrySourceMapsEnabled(
  authToken: string | undefined = process.env.SENTRY_AUTH_TOKEN,
): boolean {
  return Boolean(authToken);
}

export function isSentryVerifyAllowed(
  vercelEnv: string | undefined = process.env.VERCEL_ENV,
): boolean {
  return vercelEnv !== "production";
}

export function isJsonLdContextExtensionNoise(
  message: string | undefined,
): boolean {
  return Boolean(message && SENTRY_JSONLD_CONTEXT_NOISE.test(message));
}

export function sentryEnabled(override?: EnvLookup): boolean {
  const ci = override ? override.CI : process.env.CI;
  return !ci && sentryEnvironment(override) !== "ci";
}

type SentryEventLike = {
  message?: string;
  request?: { url?: string };
  exception?: {
    values?: Array<{
      value?: string;
      stacktrace?: { frames?: Array<{ function?: string; filename?: string; abs_path?: string }> };
    }>;
  };
};

export function isHeadlessReaderNoise(event: SentryEventLike): boolean {
  const message = event.exception?.values?.[0]?.value ?? event.message;
  if (typeof message === "string" && SENTRY_READER_SELF_NOISE.test(message)) return true;
  return (event.exception?.values ?? []).some((value) =>
    (value.stacktrace?.frames ?? []).some(
      (frame) =>
        frame.function === "magicRPC" ||
        frame.filename?.includes("reader.self") ||
        frame.abs_path?.includes("reader.self"),
    ),
  );
}

const FILTERED = "[Filtered]";

/** Share codes, search text, shortlists, and anything score-shaped (PRD 046). */
function isSensitiveQueryKey(key: string): boolean {
  return SENSITIVE_PARAMS.has(key.toLowerCase()) || isStudentScoreKey(key);
}

/** On the positioning-bands route every parameter outside its exact allowlist is filtered too. */
function isUnlistedBandsKey(key: string): boolean {
  return !POSITIONING_BANDS_PARAMS.has(key.toLowerCase());
}

const BANDS_URL_RE = /\/+api\/shortlist\/positioning-bands\/?\?[^#\s"'<>]*/gi;

// A fragment on something URL-shaped:
// - an absolute URL;
// - a path that starts the string or follows whitespace, a quote, "(" or "=";
// - a hash-only URL that starts the string or follows a quote or "="
//   (`#groups=black`, `a[href="#groups=black"]`).
// "Error #5" (after a space) and CSS selectors such as `div#app` (after a
// letter) are left alone. No lookbehind: Safari before 16.4 cannot parse one.
const URL_FRAGMENT_RE =
  /(https?:\/\/[^\s#"'<>()]*|(?:^|[\s"'(=])\/[^\s#"'<>()]*|(?:^|["'=]))#[^\s"'<>)]+/g;

/**
 * Replace the values of sensitive query params (`code` share codes, `q`
 * search text, `schools` shortlists) and any URL fragment.
 */
export function scrubSensitiveUrl(value: string): string {
  // Values keep balanced parentheses (`sat=(1420)` is one value) and give
  // back an unbalanced ")" closing a stack frame around the URL. A refused
  // /api/shortlist/positioning-bands?sat=1420 would otherwise leave the
  // score in a sampled transaction's URL.
  return filterQueryValues(value, FILTERED, isSensitiveQueryKey)
    .replace(BANDS_URL_RE, (url) => filterQueryValues(url, FILTERED, isUnlistedBandsKey))
    .replace(URL_FRAGMENT_RE, (_m, base: string) => `${base}#${FILTERED}`);
}

/** URL-string scrub only. Never filters by key name, so error codes survive. */
function scrubDeep(value: unknown, depth = 0): unknown {
  if (depth > 8) return value;
  if (typeof value === "string") return scrubSensitiveUrl(value);
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = scrubDeep(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Key-name filtering, used only for containers that are URL query params:
 * a query string, [[key, value]] pairs, or a { key: value } params object.
 */
function scrubQueryContainer(value: unknown, sensitive: (key: string) => boolean = isSensitiveQueryKey): unknown {
  if (typeof value === "string") {
    const scrubbed = scrubSensitiveUrl(value);
    return sensitive === isSensitiveQueryKey ? scrubbed : filterQueryValues(scrubbed, FILTERED, sensitive);
  }
  if (Array.isArray(value)) {
    return value.map((pair) =>
      Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && sensitive(pair[0])
        ? [pair[0], FILTERED]
        : pair,
    );
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sensitive(k) ? FILTERED : v;
    }
    return out;
  }
  return value;
}

/**
 * Keys that could hold a student's test score or GPA. No public route takes
 * one (positioning bands send rules out instead), so anything under these
 * names in developer-attached context is dropped, defence in depth (PRD 046).
 */
export { isStudentScoreKey };

/** Fails closed: anything nested deeper than it can inspect is filtered, never passed through. */
function dropStudentScoreKeys(value: unknown, depth = 0): unknown {
  if (depth > 8) return FILTERED;
  if (Array.isArray(value)) return value.map((v) => dropStudentScoreKeys(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isStudentScoreKey(k)) continue;
      out[k] = dropStudentScoreKeys(v, depth + 1);
    }
    return out;
  }
  return value;
}

/**
 * Every path an event names: request.url, the transaction ("POST /api/mcp"),
 * and the trace's url.path / url.full / http.target. All are checked, since
 * one can read "/" while another names the API route.
 */
function eventPathnames(e: Record<string, any>): string[] {
  const data = e?.contexts?.trace?.data ?? {};
  const candidates = [e?.request?.url, e?.transaction, data["url.path"], data["url.full"], data["http.target"], data["http.route"]];
  const out: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "string" || !candidate) continue;
    // Transactions read "GET /api/compare"; urls may be absolute.
    const raw = candidate.trim().replace(/^[A-Za-z]+\s+/, "");
    // "//api/mcp" is a doubled slash, not a protocol-relative host.
    const forms = /^\/{2,}/.test(raw) ? [raw.replace(/^\/+/, "/"), raw] : [raw];
    for (const form of forms) {
      try {
        out.push(new URL(form, "https://placeholder.invalid").pathname.replace(/^\/+/, "/").toLowerCase());
      } catch {
        // not a URL
      }
    }
  }
  return out;
}

function isApiPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/");
}

export function isApiEvent(event: unknown): boolean {
  return eventPathnames(event as Record<string, any>).some(isApiPath);
}

function isPositioningBandsEvent(e: Record<string, any>): boolean {
  return eventPathnames(e).some((path) => path.replace(/\/+$/, "") === POSITIONING_BANDS_PATH);
}

function breadcrumbList(e: Record<string, any>): any[] {
  if (Array.isArray(e.breadcrumbs)) return e.breadcrumbs;
  if (Array.isArray(e.breadcrumbs?.values)) return e.breadcrumbs.values;
  return [];
}

/** API routes: drop bodies and cookies wholesale; no API route needs them in an error report. */
function stripApiRequest(e: Record<string, any>): void {
  const request = e.request;
  if (!request || typeof request !== "object") return;
  delete request.data;
  delete request.cookies;
  const headers = request.headers;
  if (headers && typeof headers === "object") {
    for (const name of Object.keys(headers)) {
      if (name.toLowerCase() === "cookie" || name.toLowerCase() === "set-cookie") delete headers[name];
    }
  }
}

/** Remove share codes and search text from URLs on an error or transaction event. */
export function scrubSentryEvent<E>(event: E): E {
  const e = event as Record<string, any>;
  if (isApiEvent(e)) stripApiRequest(e);
  for (const key of ["extra", "contexts", "tags"]) {
    if (e[key] !== undefined) e[key] = dropStudentScoreKeys(e[key]);
  }
  for (const crumb of breadcrumbList(e)) {
    if (crumb && typeof crumb === "object" && crumb.data !== undefined) crumb.data = dropStudentScoreKeys(crumb.data);
  }
  // message / exception / logentry / culprit carry thrown error text and
  // stack frames, which can quote window.location.href.
  for (const key of [
    "request",
    "breadcrumbs",
    "transaction",
    "spans",
    "contexts",
    "extra",
    "tags",
    "message",
    "exception",
    "logentry",
    "culprit",
  ]) {
    if (e[key] !== undefined) e[key] = scrubDeep(e[key]);
  }
  if (e.request && e.request.query_string !== undefined) {
    e.request.query_string = scrubQueryContainer(e.request.query_string);
  }
  // Positioning bands: only the route's own parameters survive, so a name the
  // score predicate misses (my_exam=1420) still never reaches Sentry.
  if (isPositioningBandsEvent(e)) {
    if (e.request && e.request.query_string !== undefined) {
      e.request.query_string = scrubQueryContainer(e.request.query_string, isUnlistedBandsKey);
    }
    const traceData = e.contexts?.trace?.data;
    if (traceData && typeof traceData === "object") {
      for (const key of ["http.query", "url.query"]) {
        if (typeof traceData[key] === "string") {
          traceData[key] = filterQueryValues(traceData[key], FILTERED, isUnlistedBandsKey);
        }
      }
    }
  }
  for (const crumb of breadcrumbList(e)) scrubBreadcrumbParams(crumb);
  return event;
}

function scrubBreadcrumbParams(crumb: any): void {
  const data = crumb?.data;
  if (!data || typeof data !== "object") return;
  for (const key of ["params", "query"]) {
    if (data[key] !== undefined) data[key] = scrubQueryContainer(data[key]);
  }
}

/** Same scrub for a single breadcrumb (url, to, from, message, data). */
export function scrubSentryBreadcrumb<B>(breadcrumb: B): B {
  const b = breadcrumb as Record<string, unknown>;
  if (b.data !== undefined) b.data = dropStudentScoreKeys(b.data);
  for (const key of ["message", "data"]) {
    if (b[key] !== undefined) b[key] = scrubDeep(b[key]);
  }
  scrubBreadcrumbParams(b);
  return breadcrumb;
}

export function sentryBeforeSend<E extends SentryEventLike>(event: E): E | null {
  if (isPrivateFeedback(event)) return null;
  if (typeof event.request?.url === "string" && event.request.url.startsWith("http://localhost")) {
    return null;
  }
  return isHeadlessReaderNoise(event) ? null : scrubSentryEvent(event);
}

export function sentryBeforeSendTransaction<T>(event: T): T | null {
  return isPrivateFeedback(event) ? null : scrubSentryEvent(event);
}

export function sentryBeforeBreadcrumb<B>(breadcrumb: B): B | null {
  const kept = communityBreadcrumb(breadcrumb);
  return kept === null ? null : scrubSentryBreadcrumb(kept);
}

export function sentryInitOptions(override?: EnvLookup) {
  const release = sentryRelease(override);
  const environment = sentryEnvironment(override);
  const skipBrowserTrace = environment === "production" &&
    typeof window !== "undefined" &&
    !isVisitorBrowser(window.location.origin, window.navigator.webdriver);
  return {
    dsn: override?.NEXT_PUBLIC_SENTRY_DSN ?? SENTRY_DSN,
    environment,
    enabled: sentryEnabled(override),
    tracesSampleRate: sentryTracesSampleRate(override?.NODE_ENV),
    // SDK 11 defaults to streamed spans, which ignore beforeSendTransaction.
    // Static traces let the same private-route filter drop the entire trace.
    traceLifecycle: "static" as const,
    tracesSampler: (context: { inheritOrSampleWith: (rate: number) => number }) =>
      skipBrowserTrace || isPrivateFeedback(context)
        ? 0
        : context.inheritOrSampleWith(sentryTracesSampleRate(override?.NODE_ENV)),
    ignoreErrors: SENTRY_IGNORE_ERRORS,
    denyUrls: SENTRY_DENY_URLS,
    beforeSend: sentryBeforeSend,
    beforeBreadcrumb: sentryBeforeBreadcrumb,
    beforeSendTransaction: sentryBeforeSendTransaction,
    sendDefaultPii: false,
    ...(release ? { release } : {}),
    debug: (override?.SENTRY_DEBUG ?? process.env.SENTRY_DEBUG) === "true",
  };
}
