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

  try {
    const payload = await loadBrowserRowsForSchools(schools);
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: "browse_schools_failed",
        message: err instanceof Error ? err.message : "Unable to load selected schools.",
      },
      { status: 500 },
    );
  }
}
