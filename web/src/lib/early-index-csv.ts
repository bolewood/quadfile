// PRD 042: the Quadfile Early Index as a CSV. One row per ranked school, in
// rank order. Pure, so the route test and the page share one builder.

import { csvEscape } from "./spreadsheet";
import { EARLY_INDEX_PATH, getEarlyRoundSchool, type Dec2025Status, type EarlyRoundSchool } from "./early-rounds";
import { DATA_LICENSE_NAME } from "./data-license";
import { SITE_ORIGIN } from "./site";
import type { EarlyIndexData } from "./early-index-data";

export const EARLY_INDEX_CSV_PATH = "/early-index/early-index.csv";
export const EARLY_INDEX_CSV_FILENAME = "quadfile-early-index.csv";
export const EARLY_INDEX_2025_26_CSV_PATH = "/early-index/early-index-2025-26.csv";
export const EARLY_INDEX_2025_26_CSV_FILENAME = "quadfile-early-index-2025-26.csv";

export type EarlyIndexCsvScope = "latest" | "2025-26";

/** PRD 042's compact attribution line. */
export const EARLY_INDEX_CITATION = `Quadfile Early Index, ${DATA_LICENSE_NAME}, ${SITE_ORIGIN}${EARLY_INDEX_PATH}`;

export const EARLY_INDEX_CSV_HEADER = [
  "school_id",
  "school_name",
  "plan_type",
  "early_index",
  "pp_gap",
  "odds_ratio",
  "ed_rate",
  "non_ed_rate",
  "ed_share_of_admits",
  "ed_share_of_class",
  "ed_share_of_class_basis",
  "qb_in_c21",
  "c21_cohort_status",
  "cds_year",
  "cds_source_url",
  "dec_2025_status",
  "dec_2026_status",
  "announcement_source_url",
  "footnote",
] as const;

const PUBLISHED_DEC_2025_STATUSES: ReadonlySet<Dec2025Status> = new Set([
  "Full figures",
  "Partial figures",
  "Rate only",
  "Combined rounds only",
]);

function fixed(value: number | null | undefined, digits: number): string {
  return value != null && Number.isFinite(value) ? value.toFixed(digits) : "";
}

function announcementSourceUrl(record: EarlyRoundSchool | null): string | null {
  if (!record) return null;
  if (record.dec_2026.source_url) return record.dec_2026.source_url;
  if (PUBLISHED_DEC_2025_STATUSES.has(record.dec_2025.status)) {
    return record.dec_2025.source_url ?? null;
  }
  return null;
}

export function buildEarlyIndexCsv(data: EarlyIndexData, scope: EarlyIndexCsvScope = "latest"): string {
  const rows = scope === "2025-26" ? (data.rows2025_26 ?? []) : data.rows;
  const lines = [EARLY_INDEX_CSV_HEADER.join(",")];
  for (const row of rows) {
    const record = getEarlyRoundSchool(row.schoolId);
    const footnote = [row.auditNote, record?.dec_2026.footnote].filter(Boolean).join(" ");
    const cells = [
      row.schoolId,
      row.officialName,
      row.planType,
      fixed(row.earlyIndex, 2),
      fixed(row.ppGap, 2),
      fixed(row.oddsRatio, 2),
      fixed(row.edRate, 4),
      fixed(row.nonEdRate, 4),
      fixed(row.edShare, 4),
      row.edShareOfClass ? fixed(row.edShareOfClass.share, 4) : "",
      row.edShareOfClass?.basis ?? "",
      row.qbInC21,
      row.c21CohortStatus,
      row.cdsYear,
      row.sourceUrl,
      row.dec2025Label,
      row.dec2026.label,
      announcementSourceUrl(record),
      footnote || null,
    ];
    lines.push(cells.map((cell) => csvEscape(cell)).join(","));
  }
  // BOM so Excel reads UTF-8; CRLF per RFC 4180.
  return `﻿${lines.join("\r\n")}\r\n`;
}
