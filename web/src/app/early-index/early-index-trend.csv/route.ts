import { DATA_LICENSE_LINK_HEADER } from "@/lib/data-license";
import { loadEarlyIndex, loadEarlyIndexTrend } from "@/lib/early-index-data";
import { buildEarlyIndexTrendCsv, TREND_CSV_FILENAME } from "@/lib/early-index-trend";

export const revalidate = 3600;

export async function GET() {
  const data = await loadEarlyIndex();
  const trend = await loadEarlyIndexTrend(data);
  if (!trend) {
    // Don't let a CDN hold an empty file for an hour.
    return new Response("The Early Index trend is temporarily unavailable. Try again in a few minutes.\n", {
      status: 503,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "Retry-After": "300",
      },
    });
  }
  const names = new Map(data.rows2025_26.map((row) => [row.schoolId, row.officialName]));
  return new Response(buildEarlyIndexTrendCsv(trend, names), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${TREND_CSV_FILENAME}"`,
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      Link: DATA_LICENSE_LINK_HEADER,
    },
  });
}
