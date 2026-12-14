import { API_ORIGIN } from "./site";

export type HeaderEntry = { key: string; value: string };

/**
 * Baseline Content-Security-Policy for Quadfile's static/ISR Next.js site.
 *
 * - Fonts are self-hosted (next/font/local), Sentry tunnels through
 *   /sentry-tunnel, Vercel Analytics loads same-origin from /_vercel/insights,
 *   and optional feedback/source-submission forms post directly to Formspree.
 * - 'unsafe-inline' stays on script-src and style-src so Next.js RSC/hydration
 *   and the returning-visitor shortlist pre-paint script work without forcing
 *   per-request dynamic nonces across cached ISR routes.
 * - upgrade-insecure-requests is enabled on Vercel deployments only so local
 *   HTTP next start / Playwright smoke runs are never broken.
 */
export function buildContentSecurityPolicy(
  options: { isDev?: boolean; upgradeInsecureRequests?: boolean } = {},
): string {
  const scriptSrc = options.isDev
    ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'"
    : "script-src 'self' 'unsafe-inline'";
  // The public Supabase client and storage links can use the custom domain.
  const dataSources = `https://*.supabase.co ${API_ORIGIN}`;
  const directives = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self' https://formspree.io",
    "frame-ancestors 'none'",
    "object-src 'none'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: ${dataSources}`,
    "font-src 'self'",
    `connect-src 'self' ${dataSources} https://vitals.vercel-insights.com https://formspree.io`,
  ];
  if (options.upgradeInsecureRequests) {
    directives.push("upgrade-insecure-requests");
  }
  return directives.join("; ");
}

export function buildSecurityHeaders(
  options: { isDev?: boolean; upgradeInsecureRequests?: boolean } = {},
): HeaderEntry[] {
  return [
    {
      key: "Strict-Transport-Security",
      value: "max-age=63072000; includeSubDomains",
    },
    {
      key: "X-Content-Type-Options",
      value: "nosniff",
    },
    {
      key: "Referrer-Policy",
      value: "strict-origin-when-cross-origin",
    },
    {
      key: "X-Frame-Options",
      value: "DENY",
    },
    {
      key: "Permissions-Policy",
      value: "camera=(), microphone=(), geolocation=(), interest-cohort=()",
    },
    {
      key: "Content-Security-Policy",
      value: buildContentSecurityPolicy(options),
    },
  ];
}
