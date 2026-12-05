// JSON-LD for the school hub (/schools/[school_id]). Pulled out of page.tsx so
// it can be tested. PRD 041: `dateModified` goes on the DataCatalog node only;
// schema.org has no dateModified on CollegeOrUniversity, and the hub adds no
// separate top-level Dataset block.
//
// License (ADR 0009, #622): each per-year Dataset inside the catalog is
// Quadfile's structured extract of that year's Common Data Set, which we
// license CC BY 4.0, so it carries `license`. Only years with an extracted
// document get one (as on the year page): a year we hold only as the school's
// file has no extract of ours to license. The DataCatalog itself does not:
// the hub also shows the schools' own documents and federal IPEDS and
// Scorecard figures, which our license does not cover.

import { DATA_LICENSE_URL } from "./data-license";
import { SITE_NAME, SITE_ORIGIN } from "./site";
import { yearRange } from "./format";

type DatedDocument = {
  extracted_at?: string | null;
  discovered_at?: string | null;
  source_modification_date?: string | null;
};

/** Parse an ISO timestamp, refusing junk and anything after `now`. */
function validDate(value: string | null | undefined, now: Date): Date | null {
  if (!value) return null;
  const date = new Date(value);
  const time = date.getTime();
  if (!Number.isFinite(time) || time > now.getTime() || date.getUTCFullYear() < 1990) return null;
  return date;
}

/**
 * The newest date any document on the hub changed: when it was read from the
 * school's file, found, or (from the PDF's own metadata) last modified.
 * `YYYY-MM-DD`, or null when no usable date exists. PDF metadata can be junk
 * or in the future, so invalid and future dates are dropped.
 */
export function hubDateModified(docs: readonly DatedDocument[], now: Date = new Date()): string | null {
  let newest: Date | null = null;
  for (const doc of docs) {
    for (const value of [doc.extracted_at, doc.discovered_at, doc.source_modification_date]) {
      const date = validDate(value, now);
      if (date && (!newest || date > newest)) newest = date;
    }
  }
  return newest ? newest.toISOString().slice(0, 10) : null;
}

export function hubJsonLd({
  schoolId,
  name,
  alternateNames,
  documentCount,
  years,
  extractedYears,
  city,
  state,
  dateModified,
}: {
  schoolId: string;
  name: string;
  alternateNames: string[];
  documentCount: number;
  /** Canonical CDS years, sorted ascending; may repeat. */
  years: string[];
  /** Canonical years with an extracted document; only these get a licensed Dataset node. */
  extractedYears: string[];
  city?: string | null;
  state?: string | null;
  dateModified: string | null;
}): Record<string, unknown>[] {
  const schoolUrl = `${SITE_ORIGIN}/schools/${schoolId}`;
  const datasetYears = Array.from(new Set(extractedYears)).sort();
  return [
    {
      "@context": "https://schema.org",
      "@type": "CollegeOrUniversity",
      name,
      ...(alternateNames.length > 0 ? { alternateName: alternateNames } : {}),
      url: schoolUrl,
      description: `${documentCount} Common Data Set report${documentCount !== 1 ? "s" : ""} for ${name}${years.length > 0 ? `, ${yearRange(years[0], years[years.length - 1])}` : ""}.`,
      ...(city || state
        ? {
            address: {
              "@type": "PostalAddress",
              addressLocality: city ?? undefined,
              addressRegion: state ?? undefined,
            },
          }
        : {}),
    },
    {
      "@context": "https://schema.org",
      "@type": "BreadcrumbList",
      itemListElement: [
        { "@type": "ListItem", position: 1, name: "Schools", item: `${SITE_ORIGIN}/schools` },
        { "@type": "ListItem", position: 2, name, item: schoolUrl },
      ],
    },
    {
      "@context": "https://schema.org",
      "@type": "DataCatalog",
      name: `${name} Common Data Set`,
      url: schoolUrl,
      description: `Every Common Data Set year we have for ${name}, as the school published it.`,
      creator: { "@type": "Organization", name, url: schoolUrl },
      provider: { "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN },
      isAccessibleForFree: true,
      ...(dateModified ? { dateModified } : {}),
      ...(datasetYears.length > 0
        ? {
            dataset: datasetYears.map((year) => ({
              "@type": "Dataset",
              name: `${name} Common Data Set ${year} structured extract`,
              description: `Structured Common Data Set ${year} extract for ${name} derived by ${SITE_NAME} from the school's published report.`,
              url: `${SITE_ORIGIN}/schools/${schoolId}/${year}`,
              creator: { "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN },
              provider: { "@type": "Organization", name: SITE_NAME, url: SITE_ORIGIN },
              license: DATA_LICENSE_URL,
              temporalCoverage: year,
              isAccessibleForFree: true,
            })),
          }
        : {}),
    },
  ];
}
