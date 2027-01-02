import { withAdmissionsScope } from "@/lib/admissions-scope";
import { cdsHistory, historyFacts } from "@/lib/cds-history";
import { fetchSchoolDocuments } from "@/lib/queries";
import { buildXlsx } from "@/lib/xlsx";

export async function GET(_request: Request, { params }: { params: Promise<{ school_id: string }> }) {
  const { school_id } = await params;
  if (!/^[a-z0-9-]+$/.test(school_id)) return new Response(null, { status: 404 });
  const rows = historyFacts(withAdmissionsScope(cdsHistory(school_id, await fetchSchoolDocuments(school_id))));
  if (!rows.length) return new Response(null, { status: 404 });
  const sheets = ["C1", "C2", "C21", "I3"].filter(topic => rows.some(r => r.topic === topic)).map(topic => {
    const years = rows.filter(row => row.topic === topic);
    const keys = [...new Set(years.flatMap(row => Object.keys(row.counts)))];
    return {
      name: topic,
      headerRows: 1,
      rows: [
        ["Report", "Period", "Share", ...keys, ...keys.map(k => k + " basis"),
          "Qualification", "Pages", "Original", "Document", years.some(r => r.locations) ? "Source SHA-256" : "PDF SHA-256", "Edition SHA-256", "Policy", "Source locations"],
        ...years.map(r => [r.report, r.period, r.share, ...keys.map(k => r.counts[k]?.value),
          ...keys.map(k => r.counts[k]?.basis), r.reason ?? r.note, r.pages.join(", "), r.source,
          r.document, r.sourceHash, r.editionHash, r.policy, r.locations?.join(" | ")]),
      ],
    };
  });
  return new Response(new Uint8Array(buildXlsx(sheets)), { headers: {
    "Cache-Control": "private, no-store",
    "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "Content-Disposition": `attachment; filename="${school_id}-history.xlsx"`,
  }});
}
