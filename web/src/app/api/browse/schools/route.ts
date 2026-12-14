import { NextResponse } from "next/server";
import { parseSchoolsParam } from "@/lib/browse-schools";
import { loadBrowserRowsForSchools } from "@/lib/browse-schools-server";

export const revalidate = 3600;

export async function GET(request: Request) {
  const url = new URL(request.url);
  const rawSchools = url.searchParams.getAll("schools").join(",");
  const schools = parseSchoolsParam(rawSchools);

  if (schools.length === 0) {
    return NextResponse.json(
      {
        error: "missing_schools",
        message: "Pass one or more canonical school slugs with ?schools=slug1,slug2.",
      },
      { status: 400 },
    );
  }

  // Bound the whole lookup, including retries and shared cached document reads.
  const started = performance.now();
  const deadline = new AbortController();
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(), 9_000);
  let primary: number | undefined;
  const timing = () => [
    `total;dur=${Math.round(performance.now() - started)}`,
    ...(primary === undefined ? [] : [`supabase_primary;dur=${Math.round(primary)}`]),
  ].join(", ");
  try {
    signal.throwIfAborted();
    const payload = await Promise.race([
      loadBrowserRowsForSchools(schools, signal, ms => { primary = ms; }),
      new Promise<never>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    ]);
    return NextResponse.json(payload, {
      headers: {
        "Server-Timing": timing(),
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch {
    return NextResponse.json(
      {
        error: "browse_schools_failed",
        message: "Unable to load selected schools.",
      },
      {
        status: deadline.signal.aborted ? 504 : 500,
        headers: { "Cache-Control": "no-store", "Server-Timing": timing() },
      },
    );
  } finally {
    clearTimeout(timer);
  }
}
