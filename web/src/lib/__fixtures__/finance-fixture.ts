import type { Finance, Flow, Mode, Ratio, Year } from "@/components/finance-model";

// An invented college. Sums are small enough to check by eye.
const flow = (label: string, kind: Flow["kind"], value: number, ...codes: string[]): Flow => ({ label, kind, value, codes });
function mode(revenue: Flow[], expenses: Flow[]): Mode {
  const sum = (f: Flow[]) => f.reduce((s, x) => s + x.value, 0);
  const [r, e] = [sum(revenue), sum(expenses)];
  const left = [...revenue.filter((f) => f.value > 0), ...expenses.filter((f) => f.value < 0)];
  const right = [...expenses.filter((f) => f.value > 0), ...revenue.filter((f) => f.value < 0)];
  if (r !== e) (r < e ? left : right).push(flow("Difference", "difference", r - e));
  return { revenue: r, expenses: e, difference: r - e, width: left.reduce((s, f) => s + Math.abs(f.value), 0), left, right };
}
const ratio = (numerator: string, value: number | null, reason?: string): Ratio => ({ value, numerator, denominator: "F2H01", ...(reason && { reason }) });
export const heldRatios = (reason: string) => ({ investmentReturn: ratio("F2H03B", null, reason), distribution: ratio("F2H03C", null, reason) });
export const M = 1_000_000;
export function year(fy: number, returns: number, h: number[], extra: Partial<Year> = {}): Year {
  const tuition = flow("Tuition and fees", "revenue", 60 * M, "F2D01");
  const teaching = flow("Instruction", "expense", 70 * M, "F2E011");
  const invest = flow("Investment return" + (returns < 0 ? " (revenue reduction)" : ""), "revenue", returns, "F2D10");
  const r = 60 * M + returns;
  const values: Record<string, number> = {
    F2D01: 60 * M, F2D10: returns, F2D16: r, F2E011: 70 * M, F2E131: 70 * M,
    F2A02: 500 * M, F2A03: 200 * M, F2A04: 100 * M, F2A05: 200 * M, F2A06: 300 * M,
    F2B01: r, F2B02: 70 * M, F2B03: 0, F2B05: 300 * M - (r - 70 * M), F2B06: 0, F2B07: 300 * M,
    F2H01: h[0], F2H02: h[1], F2H03A: h[2], F2H03B: h[3], F2H03C: h[4], F2H03D: h[5],
  };
  return {
    fy, begin: `${fy - 1}-07`, end: `${fy}-06`,
    reporter: { FORM_F: "2", PRCH_F: "-2", IDX_F: "-2", PCF_F: ".", status: "standalone" },
    source: { flags: { file: "FLAGS.zip", member: "flags.csv", record: 8, sha256: "c".repeat(64), url: "https://example.org/flags.zip" }, file: `F${fy}.zip`, member: `f${fy}.csv`, sha256: "a".repeat(64), url: `https://example.org/F${fy}.zip`, dictionary: "https://example.org/dict.zip", record: 7, status: "Release status as stated" },
    items: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { label: "Line " + k, value: v, flag: "R", raw: String(v) }])),
    included: mode([tuition, invest], [teaching]), excluded: mode([tuition], [teaching]),
    position: true, bridge: true, endowment: true, reasons: {},
    ratios: { investmentReturn: ratio("F2H03B", h[3] / h[0]), distribution: ratio("F2H03C", -h[4] / h[0]) }, ...extra,
  };
}
export const loss = year(2022, -5 * M, [100 * M, 120 * M, 2 * M, -6 * M, -4 * M, 28 * M]);
export const gain = year(2023, 20 * M, [120 * M, 130 * M, 3 * M, 12 * M, -5 * M, 0]);
export const school = (...years: Year[]): Finance => ({ unitid: "999999", name: "Example College", years,
  series: { endowment: years.length === 2 ? [{ from: 2022, to: 2023, gap: 0 }] : [] },
});
