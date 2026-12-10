import { NextResponse } from "next/server";
import { getPositioningBands, parsePositioningBandsParams } from "@/lib/shortlist/positioning-bands";

export const revalidate = 3600;

// Zero-PII by construction: only ?schools= (and qf_/cd_ client markers) are
// accepted. Any score-, test- or GPA-shaped parameter is refused with a
// generic 400 that does not echo it. See lib/shortlist/positioning-bands.ts.
export async function GET(request: Request) {
  const url = new URL(request.url);
  const parsed = parsePositioningBandsParams(url.searchParams);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error, message: parsed.message },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }
  const payload = await getPositioningBands(parsed.schools);
  // A degraded answer (a batch read failed) must not sit in the CDN for an hour.
  const degraded = "warnings" in payload && Array.isArray(payload.warnings) && payload.warnings.length > 0;
  return NextResponse.json(payload, {
    headers: {
      "Cache-Control": degraded ? "no-store" : "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
