import { DATA_LICENSE_LINK_HEADER } from "@/lib/data-license";
import { loadEarlyIndex } from "@/lib/early-index-data";
import { EARLY_INDEX_2025_26_CSV_FILENAME, buildEarlyIndexCsv } from "@/lib/early-index-csv";

export const revalidate = 3600;

export async function GET() {
  const data = await loadEarlyIndex();
  if (data.loadError) {
    // Don't let a CDN hold an empty file for an hour.
    return new Response("The Early Index is temporarily unavailable. Try again in a few minutes.\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "300" },
    });
  }
  return new Response(buildEarlyIndexCsv(data, "2025-26"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${EARLY_INDEX_2025_26_CSV_FILENAME}"`,
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
      Link: DATA_LICENSE_LINK_HEADER,
    },
  });
}
