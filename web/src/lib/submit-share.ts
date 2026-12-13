// PRD 041 Amendment A §2.2: who a published SAT or ACT range describes. The
// share must come from the same fall as the range; the caller checks that.

export type TestName = "SAT" | "ACT";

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
