// PRD 042: the Quadfile Early Index as a CSV. One row per ranked school, in
// rank order. Pure, so the route test and the page share one builder.

import { csvEscape } from "./spreadsheet";
import { EARLY_INDEX_PATH, getEarlyRoundSchool } from "./early-rounds";
import { DATA_LICENSE_NAME } from "./data-license";
import { SITE_ORIGIN } from "./site";
import type { EarlyIndexData } from "./early-index-data";

export const EARLY_INDEX_CSV_PATH = "/early-index/early-index.csv";
export const EARLY_INDEX_CSV_FILENAME = "quadfile-early-index.csv";

/** PRD 042's compact attribution line. */
export const EARLY_INDEX_CITATION = `Quadfile Early Index, ${DATA_LICENSE_NAME}, ${SITE_ORIGIN}${EARLY_INDEX_PATH}`;

export const EARLY_INDEX_CSV_HEADER = [
  "school_id",
  "school_name",
  "early_index",
  "ed_rate",
  "non_ed_rate",
  "ed_share_of_admits",
  "cds_year",
  "cds_source_url",
  "dec_2025_status",
  "dec_2026_status",
  "announcement_source_url",
  "footnote",
] as const;

function fixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : "";
}

export function buildEarlyIndexCsv(data: EarlyIndexData): string {
  const lines = [EARLY_INDEX_CSV_HEADER.join(",")];
  for (const row of data.rows) {
    const record = getEarlyRoundSchool(row.schoolId);
    const footnote = [row.auditNote, record?.dec_2026.footnote].filter(Boolean).join(" ");
    const cells = [
      row.schoolId,
      row.officialName,
      fixed(row.earlyIndex, 2),
      fixed(row.edRate, 4),
      fixed(row.nonEdRate, 4),
      fixed(row.edShare, 4),
      row.cdsYear,
      row.sourceUrl,
      row.dec2025Label,
      row.dec2026.label,
      // This December's announcement only; last year's link would pair a 2025 source with a 2026 status.
      record?.dec_2026.source_url ?? null,
      footnote || null,
    ];
    lines.push(cells.map((cell) => csvEscape(cell)).join(","));
  }
  // BOM so Excel reads UTF-8; CRLF per RFC 4180.
  return `﻿${lines.join("\r\n")}\r\n`;
}
