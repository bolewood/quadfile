import { describe, expect, it } from "vitest";
import {
  DISCOVERY_CSV_COLUMNS,
  DISCOVERY_CSV_LICENSE_NOTE,
  buildDiscoveryCsv,
  confidenceTier,
  medicalShareLabel,
} from "../discovery-csv";
import type { DiscoverySchool } from "../discovery-types";
import { makeSchool } from "./discovery-test-school";

const BOM = "\uFEFF";

/** Minimal RFC 4180 reader: quoted fields, doubled quotes, commas and CRLF inside quotes. */
function parseRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else field += ch;
  }
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

function parse(csv: string): Record<string, string>[] {
  expect(csv.charCodeAt(0)).toBe(0xfeff);
  const [keys, ...rows] = parseRows(csv.slice(1));
  for (const r of rows) expect(r).toHaveLength(keys.length);
  return rows.map((r) => Object.fromEntries(r.map((v, i) => [keys[i], v])));
}

const withPell = (id: number, gap: number, n = 500): DiscoverySchool =>
  makeSchool(id, {
    grad: {
      ...makeSchool(0).grad,
      pell: { n, rate: n < 30 ? null : 61.2, years: 3, rest_n: 900, gap: n < 30 ? null : gap, gap_status: n < 30 ? "too_few" : "reportable" },
    },
  });

describe("discovery CSV", () => {
  it("starts with a BOM and a clean header row, uses CRLF, and has no score column", () => {
    const csv = buildDiscoveryCsv([makeSchool(1)]);
    expect(csv[0]).toBe(BOM);
    expect(csv.indexOf(BOM, 1)).toBe(-1);
    expect(csv.slice(1).startsWith("school_id,school_name,ipeds_id,")).toBe(true);
    expect(csv.endsWith("\r\n")).toBe(true);
    expect(csv).not.toMatch(/^#/m);
    expect(DISCOVERY_CSV_COLUMNS.map((c) => c.key).join(",")).not.toMatch(/score|rank|grade/);
  });

  it("keeps signed negative numbers numeric and neutralizes formulas", () => {
    const base = withPell(1, -3.5);
    const evil: DiscoverySchool = {
      ...base,
      name: "=SUM(A1)",
      city: "+cmd",
      state: "-cmd",
      cost: { ...base.cost, net_price: { ...base.cost.net_price, avg: -1336 } },
    };
    const atSign = { ...makeSchool(2), name: "@SUM(A1)", city: "-1+2" };
    const csv = buildDiscoveryCsv([evil, atSign]);
    const [row, row2] = parse(csv);
    expect(row.pell_gap_pts).toBe("-3.5");
    expect(row.net_price_avg_usd).toBe("-1336");
    expect(csv).not.toContain("'-3.5");
    expect(csv).not.toContain("'-1336");
    expect(row.school_name).toBe("'=SUM(A1)");
    expect(row.city).toBe("'+cmd");
    expect(row.state).toBe("'-cmd");
    expect(row2.school_name).toBe("'@SUM(A1)");
    expect(row2.city).toBe("'-1+2");
  });

  it("quotes commas and quotes inside a cell so columns stay aligned", () => {
    const s = { ...makeSchool(3), name: 'Washington and Lee University, "W&L"', city: "Lexington, VA" };
    const csv = buildDiscoveryCsv([s]);
    expect(csv).toContain('"Washington and Lee University, ""W&L"""');
    const [row] = parse(csv);
    expect(row.school_name).toBe('Washington and Lee University, "W&L"');
    expect(row.city).toBe("Lexington, VA");
    expect(row.ipeds_id).toBe("3");
  });

  it("keeps n_3yr and confidence_tier, and leaves suppressed cells blank", () => {
    const [big, small] = parse(buildDiscoveryCsv([withPell(1, 2.1), withPell(2, 0, 21)]));
    expect(big).toMatchObject({ pell_n_3yr: "500", pell_confidence_tier: "standard", pell_6yr_grad_pct: "61.2" });
    expect(small).toMatchObject({ pell_n_3yr: "21", pell_confidence_tier: "too_few", pell_6yr_grad_pct: "", pell_gap_pts: "" });
    expect([confidenceTier(null), confidenceTier(29), confidenceTier(30), confidenceTier(89), confidenceTier(90)]).toEqual([
      "none",
      "too_few",
      "small_group",
      "small_group",
      "standard",
    ]);
  });

  it("states how many entering classes a pooled rate covers", () => {
    const partial = makeSchool(1, { grad: { ...makeSchool(0).grad, overall: { n: 400, rate: 55, years: 2 } } });
    const [row] = parse(buildDiscoveryCsv([partial]));
    expect(row.overall_years_in_window).toBe("2");
  });

  it("keeps rows in the order given", () => {
    const ids = parse(buildDiscoveryCsv([makeSchool(9), makeSchool(3), makeSchool(7)])).map((r) => r.ipeds_id);
    expect(ids).toEqual(["9", "3", "7"]);
  });

  it("writes a readable medical-school label, never an internal token", () => {
    const fac = (medical: "none" | "bundled" | "separate_campus", share: number | null) =>
      makeSchool(1, { faculty: { total: 900, black_pct: 4, hispanic_pct: 5, asian_pct: 10, intl_pct: 2, medical, medical_share_pct: share } });
    expect(medicalShareLabel(fac("separate_campus", null))).toBe("0% (separate medical campus)");
    expect(medicalShareLabel(fac("bundled", 42.6))).toBe("42.6%");
    expect(medicalShareLabel(fac("none", null))).toBe("no medical school");
    expect(buildDiscoveryCsv([fac("separate_campus", null)])).not.toContain("this_unitid");
  });

  it("leaves the medical share blank when there is no faculty record", () => {
    const none = makeSchool(1, { faculty: null });
    expect(medicalShareLabel(none)).toBe("");
    const [row] = parse(buildDiscoveryCsv([none]));
    expect(row.medical_school_faculty_share).toBe("");
    expect(row.faculty_asian_pct).toBe("");
  });

  it("carries all four faculty shares", () => {
    const s = makeSchool(1, { faculty: { total: 900, black_pct: 4, hispanic_pct: 5, asian_pct: 10.5, intl_pct: 2, medical: "none", medical_share_pct: null } });
    const [row] = parse(buildDiscoveryCsv([s]));
    expect([row.faculty_black_pct, row.faculty_hispanic_pct, row.faculty_asian_pct, row.faculty_intl_pct]).toEqual(["4", "5", "10.5", "2"]);
  });

  it("marks open admission instead of leaving the admit rate silently blank", () => {
    const open = makeSchool(1, { admit: { rate_pct: null, source: null, open_admission: true } });
    const [row, row2] = parse(buildDiscoveryCsv([open, makeSchool(2)]));
    expect(row).toMatchObject({ admit_rate_pct: "", open_admission: "yes" });
    expect(row2).toMatchObject({ admit_rate_pct: "50", admit_rate_source: "IPEDS Fall 2024", open_admission: "no" });
  });

  it("labels every column's source and names both licenses in the note", () => {
    const sources = ["quadfile", "federal", "cds", "federal_or_cds"];
    expect(DISCOVERY_CSV_COLUMNS.every((c) => sources.includes(c.source))).toBe(true);
    expect(DISCOVERY_CSV_COLUMNS.find((c) => c.key === "admit_rate_pct")?.source).toBe("federal_or_cds");
    expect(DISCOVERY_CSV_LICENSE_NOTE).toMatch(/admit_rate_source/);
    expect(DISCOVERY_CSV_COLUMNS.filter((c) => c.key.startsWith("cds_")).every((c) => c.source === "cds")).toBe(true);
    expect(DISCOVERY_CSV_LICENSE_NOTE).toMatch(/federal/);
    expect(DISCOVERY_CSV_LICENSE_NOTE).toMatch(/CC BY 4\.0/);
  });
});
