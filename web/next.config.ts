import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import retiredSchoolAliases from "./src/data/school-redirects.json";
import { isDataQualityLaunched } from "./src/lib/data-quality";
import { APEX_TO_WWW_REDIRECTS } from "./src/lib/apex-redirect";
import { OLD_SITE_REDIRECTS } from "./src/lib/old-site-redirect";
import { PIPELINE_OBSERVATION_REDIRECTS } from "./src/lib/pipeline-redirect";
import { buildRetiredSchoolRedirects } from "./src/lib/school-alias";
import { buildSecurityHeaders } from "./src/lib/security-headers";
import {
  SENTRY_ORG,
  SENTRY_PROJECT,
  sentryRelease,
  sentrySourceMapsEnabled,
} from "./src/lib/sentry";

export const nextConfig: NextConfig = {
  trailingSlash: false,
  // PRD 040 launch gate: decided once per build (see data-quality.ts) and
  // inlined into the server and client bundles.
  env: {
    DATA_QUALITY_LAUNCHED: isDataQualityLaunched(new Date()) ? "1" : "0",
  },
  // PRD 040: the Data quality snapshots are read with node:fs at build and on
  // the coverage page's ISR re-render, so make sure the files ship with them.
  // The snapshots are the top-level files; the reports file (reports/<date>.json,
  // about 320 KB) is read only by the Data quality page and its reports route, so
  // /coverage does not carry it (see the excludes below).
  outputFileTracingIncludes: {
    "/schools/\\[school_id\\]/finances": ["./src/data/finance/*.json"],
    // The sitemap re-renders on the server and lists only the finance files it can read.
    "/sitemap.xml": ["./src/data/finance/*.json"],
    "/coverage": ["./src/data/data-quality/*.json"],
    "/data-quality": ["./src/data/data-quality/**/*.json"],
    "/data-quality/reports/[date]": ["./src/data/data-quality/**/*.json"],
    // PRD 046 / PRD 049 Phase 2: compare and facts read the Discovery dataset
    // with node:fs (lib/discovery-server.ts). Files under public/ are served
    // by the CDN, not bundled, so list them for the routes that read them.
    "/api/compare": ["./public/data/discovery/v1/*.json"],
    "/api/mcp": ["./public/data/discovery/v1/*.json"],
    "/api/shortlist/positioning-bands": ["./public/data/discovery/v1/*.json"],
    "/api/schools/[school_id]/facts": ["./public/data/discovery/v1/*.json"],
  },
  // Next traces the whole data-quality directory for any route that reads it, so /coverage would still carry the reports
  // file; leave it out there (the include above is not enough on its own, measured with `npm run build`).
  outputFileTracingExcludes: {
    "/coverage": ["./src/data/data-quality/reports/**"],
  },
  async redirects() {
    return [
      // Old hosts first: nothing else may answer a request for them.
      ...OLD_SITE_REDIRECTS,
      ...APEX_TO_WWW_REDIRECTS,
      ...PIPELINE_OBSERVATION_REDIRECTS,
      ...buildRetiredSchoolRedirects(retiredSchoolAliases),
    ];
  },
  // Rewrite the pretty URL `/design-system` and `/design-system/` to the
  // static file under `public/design-system/index.html`. Next's default
  // static handler only serves the full path; rewrites give us the
  // conventional directory URL without adding a React route.
  async rewrites() {
    return [
      { source: "/design-system", destination: "/design-system/index.html" },
      { source: "/design-system/", destination: "/design-system/index.html" },
    ];
  },
  async headers() {
    const securityHeaders = buildSecurityHeaders({
      isDev: process.env.NODE_ENV === "development",
      upgradeInsecureRequests: process.env.VERCEL === "1",
    });
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        // Versioned discovery artifacts (evidence-v1.json, …): the filename
        // IS the version, so the content behind a given path never changes —
        // cache immutably instead of revalidating a ~460KB payload per visit.
        source: "/discovery/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // PRD 049 Discovery datasets: the content hash is in the filename, so
        // a given path never changes. The manifest itself is not matched.
        source: "/data/discovery/v1/:file(schools-[a-z]+\\.[0-9a-f]{12}\\.json)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Operator clocks. ISR + SWR served the build-time seed as STALE.
        source: "/pipeline-observation",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-store, no-cache, max-age=0, must-revalidate",
          },
        ],
      },
      {
        source: "/pipeline-observation.json",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-store, no-cache, max-age=0, must-revalidate",
          },
        ],
      },
    ];
  },
};

const sentryAuthToken = process.env.SENTRY_AUTH_TOKEN;
const uploadSourceMaps = sentrySourceMapsEnabled(sentryAuthToken);

export default withSentryConfig(nextConfig, {
  org: SENTRY_ORG,
  project: SENTRY_PROJECT,
  authToken: sentryAuthToken,
  silent: !process.env.CI,
  widenClientFileUpload: uploadSourceMaps,
  sourcemaps: {
    disable: !uploadSourceMaps,
  },
  release: {
    name: sentryRelease(),
    create: uploadSourceMaps,
    finalize: uploadSourceMaps,
  },
  tunnelRoute: "/sentry-tunnel",
  errorHandler(error) {
    console.warn("[sentry] build step skipped:", error.message);
  },
});
