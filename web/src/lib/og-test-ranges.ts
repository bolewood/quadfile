// The SAT and ACT lines on the year page's social card. A share of 0 (C.901,
// C.902) means no range is shown (PRD 041 Amendment A §2.2).

import { fieldNumber } from "./c1-headline-totals";
import type { FieldValue } from "./types";

export function testRangeStats(values: Record<string, FieldValue>): { label: string; value: string }[] {
  return [
    { label: "SAT Composite", share: "C.901", low: "C.905", high: "C.907" },
    { label: "ACT Composite", share: "C.902", low: "C.914", high: "C.916" },
  ].flatMap(({ label, share, low, high }) => {
    const from = fieldNumber(values, low);
    const to = fieldNumber(values, high);
    return fieldNumber(values, share) !== 0 && from && to ? [{ label, value: `${from}-${to}` }] : [];
  });
}
