/**
 * Defensive sanitizer for institution website URLs from federal Scorecard/IPEDS
 * data before returning them in coverage feeds or rendering them as external links.
 *
 * Strips URL userinfo (`user[:pass]@`), drops consumer webmail addresses pasted
 * into INSTURL, and rejects non-http(s) schemes and control characters.
 */

const CONSUMER_EMAIL_DOMAINS = new Set([
  "aol.com",
  "att.net",
  "comcast.net",
  "gmail.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "sbcglobal.net",
  "verizon.net",
  "yahoo.com",
]);

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const HTTP_SCHEME_RE = /^https?:\/\//i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function authorityContainsAt(urlWithScheme: string): boolean {
  const afterScheme = urlWithScheme.replace(HTTP_SCHEME_RE, "");
  const authority = afterScheme.split(/[/?#]/, 1)[0] ?? "";
  return authority.includes("@");
}

export function sanitizeWebsiteUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null;

  const hasScheme = SCHEME_RE.test(trimmed);
  if (hasScheme && !HTTP_SCHEME_RE.test(trimmed)) {
    return null;
  }

  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return null;
  }
  if (!parsed.hostname || !parsed.hostname.includes(".")) {
    return null;
  }

  const hadUserinfo =
    parsed.username !== "" || parsed.password !== "" || authorityContainsAt(candidate);

  if (!hadUserinfo) {
    return trimmed;
  }

  const bareHost = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (CONSUMER_EMAIL_DOMAINS.has(bareHost)) {
    return null;
  }

  parsed.username = "";
  parsed.password = "";
  const cleaned = parsed.toString();
  if (hasScheme) return cleaned;
  // Preserve scheme-less inputs without forcing a trailing slash if none existed.
  const withoutScheme = cleaned.replace(/^https:\/\//i, "");
  const hadExplicitPath = /[/?#]/.test(trimmed);
  return hadExplicitPath ? withoutScheme : withoutScheme.replace(/\/$/, "");
}

export function toExternalWebsiteLink(
  raw: string | null | undefined,
): { href: string; label: string } | null {
  const sanitized = sanitizeWebsiteUrl(raw);
  if (!sanitized) return null;

  const href = HTTP_SCHEME_RE.test(sanitized) ? sanitized : `https://${sanitized}`;
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username !== "" || parsed.password !== "") return null;
  } catch {
    return null;
  }

  return {
    href,
    label: sanitized.replace(HTTP_SCHEME_RE, ""),
  };
}
