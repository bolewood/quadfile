// The newest CDS year each school page lists, selected the way
// fetchSchoolDocuments selects the page's documents: the school's own slug plus
// its live aliases, public rows only, alias rows merged by year and variant
// (never across IPEDS ids), then hidden-quality files dropped.

import { aliasContext, canonicalId, type Crosswalk } from "../trends/trend-builder.ts";
import { latestValidReport } from "../../web/src/lib/latest-report.ts";
import { isCanonicalCdsYear } from "../../web/src/lib/format.ts";
import { excludeHiddenQualityDocuments, PUBLIC_EXCLUDED_STATUSES } from "../../web/src/lib/public-documents.ts";
import { mergeAliasDocuments } from "../../web/src/lib/school-alias.ts";

export type ListedManifestRow = {
  document_id: string | null;
  school_id: string;
  ipeds_id: string | null;
  canonical_year: string | null;
  sub_institutional: string | null;
  extraction_status: string | null;
  participation_status: string | null;
  data_quality_flag: string | null;
};

export function newestListedYears(manifest: readonly ListedManifestRow[], crosswalk: Crosswalk) {
  const bySlug = new Map<string, ListedManifestRow[]>();
  for (const row of manifest) {
    if (PUBLIC_EXCLUDED_STATUSES.includes(row.participation_status ?? "")) continue;
    bySlug.set(row.school_id, [...(bySlug.get(row.school_id) ?? []), row]);
  }
  const schools = new Set([...bySlug.keys()].flatMap((slug) => canonicalId(crosswalk, slug) ?? []));
  const newest = new Map<string, string>();
  const undated = new Set<string>();
  for (const school of schools) {
    const { aliases, ipedsId } = aliasContext(crosswalk, school);
    const rows = [school, ...aliases].flatMap((slug) => bySlug.get(slug) ?? []);
    const listed = excludeHiddenQualityDocuments(mergeAliasDocuments(school, rows, ipedsId));
    if (listed.some((d) => !isCanonicalCdsYear(d.canonical_year))) undated.add(school);
    const year = latestValidReport(listed)?.canonical_year;
    if (year) newest.set(school, year);
  }
  return { newest, undated };
}
