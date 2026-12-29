import type { NextFetchEvent, NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { buildApiUsageEvent, recordApiUsageEvent } from "@/lib/api-usage";
import { isAcceptanceRateGone } from "@/lib/acceptance-pilot";
import { isEarlyDecisionGone } from "@/lib/early-decision-pilot";
import { isFinancePilotPath } from "@/lib/finance-pilot-enabled";
import { financePreviewEnabled } from "@/lib/finance-preview-enabled";
import { isGpaGone } from "@/lib/gpa-pilot";
import { oldApiHostAction } from "@/lib/old-api-host";

// No finance response is stored: pages, refusals and Flight responses alike.
const FINANCE_HEADERS = {
  "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate",
  "CDN-Cache-Control": "no-store",
  "Vercel-CDN-Cache-Control": "no-store",
};
// Search engines may index the reviewed pages, never a refusal.
const FINANCE_REFUSAL_HEADERS = { ...FINANCE_HEADERS, "X-Robots-Tag": "noindex, nofollow" };

const NON_PRINTABLE_ASCII = /[^\x21-\x7E]/;

/**
 * True when a /schools path has a character no school slug can have, such as
 * a look-alike Cyrillic letter. Next adds the request path to the
 * `x-next-cache-tags` response header by itself, and a non-ASCII value there
 * fails the whole response with a 500, so these are answered here, before
 * any rendering.
 */
export function isUnroutableSchoolPath(pathname: string): boolean {
  if (NON_PRINTABLE_ASCII.test(pathname)) return true;
  try {
    return NON_PRINTABLE_ASCII.test(decodeURIComponent(pathname));
  } catch {
    return true; // malformed percent-encoding
  }
}

export function proxy(request: NextRequest, event: NextFetchEvent) {
  const { pathname, search } = request.nextUrl;
  // Rename prep: the old API host is answered here, before the site's own
  // logic and before API usage is recorded.
  const oldApi = oldApiHostAction(request.headers.get("host"), request.method, pathname, search);
  if (oldApi?.kind === "redirect") {
    return new NextResponse(null, { status: 308, headers: { Location: oldApi.location, ...oldApi.headers } });
  }
  if (oldApi?.kind === "proxy") {
    const headers = new Headers(request.headers);
    headers.set("x-quadfile-proxied", "1");
    // The origin must see its own host, not the old API host the caller used.
    headers.delete("host");
    headers.delete("x-forwarded-host");
    return NextResponse.rewrite(oldApi.url, { request: { headers } });
  }
  const schoolPage = pathname === "/schools" || pathname.startsWith("/schools/");
  if (schoolPage && isUnroutableSchoolPath(pathname)) {
    // A malformed school slug must not prevent recognizing the final segment.
    const segment = pathname.split(/\/|%2f/i).filter(Boolean).pop();
    let headers;
    try {
      if (segment && decodeURIComponent(segment) === "finances") headers = FINANCE_REFUSAL_HEADERS;
    } catch {
      // Malformed final segment.
    }
    return new NextResponse("Not found", { status: 404, headers });
  }
  // The shared school layout resolves aliases and colors before the page runs.
  // Match the decoded path so no encoding slips by; serve only the exact one.
  if (schoolPage && !financePreviewEnabled() && /^\/schools\/.+\/finances\/?$/.test(decodeURIComponent(pathname))) {
    return isFinancePilotPath(pathname)
      ? NextResponse.next({ headers: FINANCE_HEADERS })
      : new NextResponse("Not found", { status: 404, headers: FINANCE_REFUSAL_HEADERS });
  }
  if (pathname.endsWith("/acceptance-rate")) {
    // PRD 031: a submitted stat URL retired after a human decision answers
    // 410, never a silent 404. Everything else renders normally.
    return isAcceptanceRateGone(pathname)
      ? new NextResponse(null, { status: 410 })
      : NextResponse.next();
  }
  if (pathname.endsWith("/early-decision") || pathname.endsWith("/early-action")) {
    return isEarlyDecisionGone(pathname)
      ? new NextResponse(null, { status: 410 })
      : NextResponse.next();
  }
  if (pathname.endsWith("/gpa")) {
    return isGpaGone(pathname)
      ? new NextResponse(null, { status: 410 })
      : NextResponse.next();
  }
  // School pages pass through here only for the checks above; API usage is
  // recorded for the API routes alone.
  if (schoolPage) return NextResponse.next();
  event.waitUntil(recordApiUsageEvent(buildApiUsageEvent(request)));
  return NextResponse.next();
}

export const config = {
  matcher: [
    "/api/compare",
    "/api/fields",
    "/api/facts/:path*",
    "/api/schools/:path*",
    "/api/shortlist/:path*",
    "/api/snapshots",
    "/schools/:path*",
    // Rename prep: every path on the old API hosts. Next anchors the host
    // value as ^...$, so the alternation needs its group.
    {
      source: "/:path*",
      has: [{ type: "host", value: "(api\\.collegedata\\.fyi|api-test\\.quadfile\\.org)" }],
    },
  ],
};
