import { NextResponse } from "next/server";
import { CompareRequestError, compareSchools, compareSchoolsCompact } from "@/lib/public-data";
import { parseCompactParam, parseCompareView } from "@/lib/compare/request";
import { parseCompareFactCategories } from "@/lib/public-fact-category";

export const revalidate = 3600;

function badRequest(error: string, message: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, message, ...extra }, { status: 400 });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const schools =
    url.searchParams
      .get("schools")
      ?.split(",")
      .map((school) => school.trim())
      .filter(Boolean) ?? [];
  const rawCategories = url.searchParams.get("categories");
  const { categories, unsupported } = parseCompareFactCategories(rawCategories);
  const fields =
    url.searchParams
      .get("fields")
      ?.split(",")
      .map((field) => field.trim())
      .filter(Boolean) ?? undefined;

  if (schools.length === 0) {
    return badRequest("missing_schools", "Pass one or more canonical school IDs with ?schools=.");
  }

  if (rawCategories !== null && categories?.length === 0) {
    return badRequest("invalid_categories", "Pass at least one recognized public fact category.");
  }

  if (unsupported.length > 0) {
    return badRequest(
      "unsupported_categories",
      "Finance facts are available from the per-school facts endpoint, not the fixed-schema compare endpoint.",
      { categories: unsupported },
    );
  }

  try {
    const view = parseCompareView(url.searchParams.get("view"));
    const compact = parseCompactParam(url.searchParams.get("compact"));
    const options = { categories, fields, view };
    const payload = compact ? await compareSchoolsCompact(schools, options) : await compareSchools(schools, options);
    // A degraded answer (a batch read failed) must not sit in the CDN for an hour.
    const degraded = "warnings" in payload && Array.isArray(payload.warnings) && payload.warnings.length > 0;
    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": degraded ? "no-store" : "public, s-maxage=3600, stale-while-revalidate=86400",
      },
    });
  } catch (error) {
    if (error instanceof CompareRequestError) return badRequest(error.code, error.message);
    throw error;
  }
}
