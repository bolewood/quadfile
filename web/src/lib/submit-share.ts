// PRD 041 Amendment A §2.2: who a published SAT or ACT range describes. The
// share must come from the same fall as the range; the caller checks that.

export type TestName = "SAT" | "ACT";

// Exact names. These read the page's printed text, where "1" was "1%".
const TEXT_PRODUCERS: ReadonlySet<string> = new Set([
  "tier4_docling",
  "tier4_llm_fallback",
  "tier2_template_overlay",
  "tier6_html",
]);
const FRACTION_CELL_PRODUCERS: ReadonlySet<string> = new Set(["tier1_xlsx"]); // Excel stores 100% as 1

const NUMBER = /^([0-9]+(\.[0-9]*)?|\.[0-9]+)$/; // "7." is 7
// "7% First-Time," is 7%: a leading percent, with no other number after it.
const LEADING_PERCENT = /^\s*([0-9]+(?:\.[0-9]*)?|\.[0-9]+)\s*%[^0-9%]*$/;

/** `raw` as a number once `drop` is removed: "%" for a share, "," for a headcount. */
function parseCell(raw: string | number | null | undefined, drop: "%" | ","): number | null {
  if (raw == null) return null;
  // Spaces inside stay, so "7% 9%" is not read as 79.
  const text = String(raw).replaceAll(drop, "").trim();
  return NUMBER.test(text) ? Number(text) : null;
}

/** A share cell's number: "7%", "7.", or a leading "7% First-Time,". */
function parseShare(raw: string): number | null {
  const leading = LEADING_PERCENT.exec(raw)?.[1];
  return parseCell(raw, "%") ?? (leading != null ? Number(leading) : null);
}

/** A headcount above 0: an unfilled form field stores 0, and a fraction of a student is a misread cell. */
function headcount(value: number | null | undefined): number | null {
  return value != null && Number.isInteger(value) && value > 0 ? value : null;
}

/**
 * True when a share is withheld because the count submitting is more than 5%
 * over the class (5% allows for rounding): the cells contradict each other and
 * nothing shows which is wrong. A printed "%" keeps its value, the count being
 * the suspect cell. Callers use it to give this case its own reason.
 */
export function submitCountOverClass(
  raw: string | null | undefined,
  count: string | number | null | undefined,
  enrolled: number | null | undefined,
): boolean {
  if (raw == null || raw.includes("%")) return false;
  const value = parseShare(raw);
  const submitted = headcount(parseCell(count, ","));
  const size = headcount(enrolled);
  return value != null && value <= 100 && submitted != null && size != null && submitted * 100 > size * 105;
}

/**
 * A C9 submit share (C.901 SAT, C.902 ACT) as a percent on [0, 100], issue #736.
 *
 * A share with no "%" beside a count over the class is null: see
 * submitCountOverClass. A cell holding "1" can mean 1% or 100%, so the
 * count submitting (C.903/C.904) over the first-year class says which. A bare 1 the counts do not settle is
 * 100 from XLSX, 1 from a text reader, and null from any other producer
 * (AcroForm, unknown or none). NaN when present but unreadable or above 100. The Python copy is
 * tools/browser_backend/submit_share.py; both run
 * fixtures/submit_share_cases.json.
 */
export function readSubmitPercent(
  raw: string | null | undefined,
  count: string | number | null | undefined,
  enrolled: number | null | undefined,
  producer: string | null,
): number | null {
  if (raw == null || raw.trim() === "") return null;
  const value = parseShare(raw);
  if (value == null || value > 100) return Number.NaN;
  if (raw.includes("%")) return value;
  if (submitCountOverClass(raw, count, enrolled)) return null;
  if (value > 1) return value;
  if (value === 0) return 0;

  const submitted = headcount(parseCell(count, ","));
  if (submitted != null && enrolled != null && enrolled > 0) {
    const share = submitted / enrolled;
    const fraction = Math.abs(share - value) <= Math.max(0.03, 0.15 * value);
    const percent = Math.abs(share - value / 100) <= Math.max(0.006, (0.3 * value) / 100);
    if (fraction !== percent) return fraction ? value * 100 : value;
  }

  if (value !== 1) return value * 100;
  if (producer != null && FRACTION_CELL_PRODUCERS.has(producer)) return 100;
  return producer != null && TEXT_PRODUCERS.has(producer) ? 1 : null;
}

/** "35%", or "under 1%" for a share above zero and below 0.01. `share` is on [0, 1]. */
export function formatSubmitShare(share: number): string {
  return share > 0 && share < 0.01 ? "under 1%" : `${Math.round(share * 100)}%`;
}

/** The fall a CDS year's C1 and C9 figures describe: "2025-26" → 2025. */
export function fallOfCdsYear(cdsYear: string): string {
  return cdsYear.slice(0, 4);
}

/**
 * The approved caption, or null when there is no share to state. A share of 0
 * has no caption because the caller shows no range at all.
 */
export function submitShareCaption({
  test,
  school,
  share,
  fall,
}: {
  test: TestName;
  school: string;
  share: number | null | undefined;
  fall: number | string;
}): string | null {
  if (share == null || !(share > 0 && share <= 1)) return null;
  const shown = formatSubmitShare(share);
  const lead = shown === "under 1%" ? "Under 1%" : Math.round(share * 100) < 50 ? `Only ${shown}` : shown;
  return `${lead} of ${school}'s incoming students submitted ${test} scores in fall ${fall}. The published range describes those students.`;
}

type ScoreRow = {
  sat_submit_rate: number | null;
  act_submit_rate: number | null;
  sat_composite_p25: number | null;
  sat_composite_p50: number | null;
  sat_composite_p75: number | null;
  act_composite_p25: number | null;
  act_composite_p50: number | null;
  act_composite_p75: number | null;
  sat_ebrw_p25?: number | null;
  sat_ebrw_p50?: number | null;
  sat_ebrw_p75?: number | null;
  sat_math_p25?: number | null;
  sat_math_p50?: number | null;
  sat_math_p75?: number | null;
};

/** PostgREST can return a numeric as a string, so "0.0000" counts too. */
function isZero(rate: number | null): boolean {
  return rate != null && String(rate) !== "" && Number(rate) === 0;
}

/** For Browse, Compare and Match: a row whose share is 0 has no scores for that test. */
export function withoutZeroSubmitScores<T extends ScoreRow>(row: T): T {
  let out = row;
  if (isZero(row.sat_submit_rate)) {
    out = {
      ...out,
      sat_composite_p25: null,
      sat_composite_p50: null,
      sat_composite_p75: null,
      sat_ebrw_p25: null,
      sat_ebrw_p50: null,
      sat_ebrw_p75: null,
      sat_math_p25: null,
      sat_math_p50: null,
      sat_math_p75: null,
    };
  }
  if (isZero(row.act_submit_rate)) {
    out = { ...out, act_composite_p25: null, act_composite_p50: null, act_composite_p75: null };
  }
  return out;
}
