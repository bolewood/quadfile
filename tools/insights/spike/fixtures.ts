// Synthetic, offline fixtures for the tests. Numbers are invented and only
// exercise the code; none of them appear in the spike report.

import type { FieldValue } from "../../../web/src/lib/types.ts";
import type { GatedC1Year, IpedsRow } from "./c1.ts";
import { buildFactSheet, type CdsYear, type FactSheet, type PeerSchool, type SchoolInput } from "./factsheet.ts";

export const vals = (o: Record<string, number | string>): Record<string, FieldValue> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { value: String(v) }]));

export function c1Year(yearStart: number, applied: number, admitted: number, enrolled: number | null, status: GatedC1Year["status"] = "shown", reason = "unchanged"): GatedC1Year {
  const shown = status === "shown";
  return {
    year: `${yearStart}-${String((yearStart + 1) % 100).padStart(2, "0")}`, yearStart, documentId: `doc-${yearStart}`,
    applied: shown ? applied : null, admitted: shown ? admitted : null, enrolled: shown ? enrolled : null,
    status, reason, historySource: "2024-25", ipedsYearUsed: yearStart,
  };
}

export function cdsYear(yearStart: number, values: Record<string, number | string>, schemaVersion = "2024-25"): CdsYear {
  return { year: `${yearStart}-${String((yearStart + 1) % 100).padStart(2, "0")}`, yearStart, documentId: `doc-${yearStart}`, schemaVersion, producer: "tier4_docling", values: vals(values) };
}

/** Example College: private, admit rate 31% → 24%, one suppressed year, H.211 and C9 present. */
export function exampleInput(overrides: Partial<SchoolInput> = {}): SchoolInput {
  return {
    schoolId: "example-college",
    name: "Example College",
    ipedsId: "999001",
    control: "private",
    carnegie: 21,
    c1: [
      c1Year(2025, 13400, 3216, 965),
      c1Year(2024, 12100, 0, null, "suppressed_by_gate", "ipeds_suppress"),
      c1Year(2023, 11000, 2970, 900),
      c1Year(2022, 10000, 3100, 930),
      c1Year(2021, 9000, 3300, 990),
    ],
    cds: [
      cdsYear(2022, { "C.901": 40, "C.902": "0.2", "B.2201": 88, "H.211": 40000, "C.905": 1300, "C.907": 1480 }, "2023-24"),
      cdsYear(2023, { "C.901": 38, "C.902": 19, "B.2201": 89, "H.211": 42000 }, "2023-24"),
      cdsYear(2024, { "C.901": 36, "C.902": 18, "B.2201": 90, "H.211": 43500 }),
      cdsYear(2025, { "C.901": 35, "C.902": 20, "B.2201": 712, "B.2202": 641, "B.2203": "0.9", "H.211": 45000, "C.905": 1310, "C.907": 1490, "C.914": 28, "C.916": 33 }, "2025-26"),
    ],
    ipeds: {
      retention: [{ yearStart: 2022, value: 87 }, { yearStart: 2023, value: 88 }, { yearStart: 2024, value: 90 }],
      priceIn: [{ yearStart: 2022, value: 71200 }, { yearStart: 2023, value: 75000 }, { yearStart: 2024, value: 79800 }],
      priceOut: [{ yearStart: 2022, value: 71200 }, { yearStart: 2023, value: 75000 }, { yearStart: 2024, value: 79800 }],
    },
    scorecard: { release: "2022–23", avgNetPrice: 31500, earnings10: 61000 },
    combinedFilingNote: null,
    ...overrides,
  };
}

export const exampleSheet = (overrides: Partial<SchoolInput> = {}): FactSheet => buildFactSheet(exampleInput(overrides));

/** n peers in bucket private/21/band with admit-rate changes spread around zero. */
export function peerSet(n: number, band: string | null = "15-49%", carnegie = 21): PeerSchool[] {
  return Array.from({ length: n }, (_, i) => {
    const r24 = 0.3 + (i % 5) * 0.01;
    const r25 = r24 + ((i % 3) - 1) * 0.01;
    return {
      ipedsId: `p${carnegie}-${band}-${i}`, control: "private", carnegie, band,
      series: { "cds:admit_rate": { 2024: r24, 2025: r25 } },
      levels: { net_price: 25000 + i * 500 },
    };
  });
}

export function ipedsRows(ipedsId: string, rows: [string, number, number | null, string | null][]): IpedsRow[] {
  return rows.map(([field_key, data_year, value_numeric, value_label]) => ({ ipeds_id: ipedsId, field_key, data_year, value_numeric, value_label }));
}
