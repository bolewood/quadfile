// PRD 041 Amendment A: how many schools each note in the caution library fires
// for today. Read-only, and throttled for the small production database: one
// paged read each of passed trend rows, the public summaries' tagged text, the
// slug crosswalk, the manifest (the school page's source for the old-report
// note) and coverage (printed only to show where it disagrees). Uses the
// site's own rules (web/src/lib/cautions.ts).
//
//   set -a; . web/.env.local; set +a
//   node --import ./tools/trends/register-ts.mjs tools/insights/caution_counts.ts

import { canonicalId, loadCrosswalk, makeRest, sleep, type Rest } from "../trends/trend-builder.ts";
import { oldReportNote, schoolCautions } from "../../web/src/lib/cautions.ts";
import { isCanonicalCdsYear } from "../../web/src/lib/format.ts";
import { isPubliclyListedDocument, PUBLIC_EXCLUDED_STATUSES } from "../../web/src/lib/public-documents.ts";
import type { SchoolTrendYearRow } from "../../web/src/lib/trend-years.ts";

const PAGE = 1000;
const PAUSE_MS = 1000;

async function readAll<T>(rest: Rest, path: string): Promise<T[]> {
  const out: T[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = (await rest.get(`${path}&limit=${PAGE}&offset=${offset}`)) as T[];
    out.push(...page);
    await sleep(PAUSE_MS);
    if (page.length < PAGE) return out;
  }
}

const baseUrl = (process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
// The anon key on purpose: it sees only what the site shows.
const key = process.env.SUPABASE_ANON_KEY ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
if (!baseUrl || !key) throw new Error("set SUPABASE_URL and SUPABASE_ANON_KEY (web/.env.local has both)");
const rest = makeRest(baseUrl, key);

const summaries = await readAll<{ school_id: string; tagged_text: string }>(
  rest,
  "school_insights?select=school_id,tagged_text&public_visible=eq.true&order=school_id",
);
const rows = await readAll<SchoolTrendYearRow>(
  rest,
  "school_trend_years?select=school_id,metric_key,year_start,value_numeric,source,gate_status" +
    "&gate_status=eq.passed&source=eq.cds&metric_key=in.(applicants,admitted,enrolled,ed_applicants,ed_admitted)" +
    "&order=school_id,metric_key,year_start",
);
const crosswalk = await loadCrosswalk(rest);
const manifest = await readAll<{
  school_id: string;
  canonical_year: string | null;
  participation_status: string | null;
  data_quality_flag: string | null;
}>(
  rest,
  "cds_manifest?select=school_id,canonical_year,participation_status,data_quality_flag&removed_at=is.null&order=document_id",
);
const coverage = await readAll<{ school_id: string; latest_available_cds_year: string }>(
  rest,
  "institution_cds_coverage?select=school_id,latest_available_cds_year&latest_available_cds_year=not.is.null&order=school_id",
);

const rowsBySchool = new Map<string, SchoolTrendYearRow[]>();
for (const row of rows) {
  const list = rowsBySchool.get(row.school_id) ?? [];
  list.push({ ...row, value_numeric: Number(row.value_numeric) });
  rowsBySchool.set(row.school_id, list);
}

const fired: Record<string, string[]> = { early_decision_gap: [], small_class: [] };
const both: string[] = [];
for (const { school_id, tagged_text } of summaries) {
  const cautions = schoolCautions({ schoolName: school_id, rows: rowsBySchool.get(school_id) ?? [], taggedText: tagged_text });
  for (const c of cautions) fired[c.id].push(`${school_id} (${c.severity})`);
  if (cautions.length > 1) both.push(school_id);
}
// The newest year each school page lists, as the page computes it.
const newest = new Map<string, string>();
const undated = new Set<string>();
for (const doc of manifest) {
  if (PUBLIC_EXCLUDED_STATUSES.includes(doc.participation_status ?? "") || !isPubliclyListedDocument(doc)) continue;
  const school = canonicalId(crosswalk, doc.school_id);
  if (!school) continue;
  if (!isCanonicalCdsYear(doc.canonical_year)) undated.add(school);
  else if (doc.canonical_year > (newest.get(school) ?? "")) newest.set(school, doc.canonical_year);
}
const old = [...newest].filter(([school, year]) => oldReportNote(school, year)).map(([school]) => school).sort();
const byCoverage = coverage.filter((c) => oldReportNote(c.school_id, c.latest_available_cds_year)).map((c) => c.school_id);
const summarised = new Set(summaries.map((s) => s.school_id));
const newestOf = (school: string) => newest.get(school) ?? "none";

console.log(`published summaries: ${summaries.length}`);
for (const [id, list] of Object.entries(fired)) console.log(`${id}: ${list.length}\n  ${list.join("\n  ")}`);
console.log(`both: ${both.length} ${both.join(", ")}`);
console.log(`old_report: ${old.length} of ${newest.size} schools with a dated Common Data Set listed`);
console.log(`old_report schools with a published summary: ${old.filter((id) => summarised.has(id)).length}`);
console.log(`old_report schools that also list an undated file: ${old.filter((id) => undated.has(id)).join(", ") || "none"}`);
console.log(`  ${old.join(", ")}`);
console.log(`by institution_cds_coverage.latest_available_cds_year instead: ${byCoverage.length} of ${coverage.length}`);
const onlyCoverage = byCoverage.filter((id) => !old.includes(id));
const onlyPage = old.filter((id) => !byCoverage.includes(id));
console.log(`  old by coverage but not by the page (${onlyCoverage.length}): ${onlyCoverage.map((id) => `${id} lists ${newestOf(id)}`).join(", ")}`);
console.log(`  old by the page but not by coverage (${onlyPage.length}): ${onlyPage.map((id) => `${id} ${newestOf(id)}`).join(", ")}`);
