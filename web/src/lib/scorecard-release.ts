// PRD 050 retained rows. A school the current Scorecard release dropped keeps
// its older values: release_id names the release they came from and
// is_current_release is false. Before the first load every row has a null
// release_id, which is not "retained".

export type ScorecardReleaseStamp = {
  release_id?: string | null;
  is_current_release?: boolean | null;
  /** Added at read time on retained rows only; the table has no such column. */
  current_release_id?: string | null;
};

/** The older release a retained row came from, or null for any other row. */
export function retainedReleaseId(row: ScorecardReleaseStamp | null | undefined): string | null {
  return row?.release_id && row.is_current_release === false ? row.release_id : null;
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** "2026-03-23" -> "March 2026", read from the text so no time zone can move it. */
export function releaseMonth(releaseId: string): string {
  const match = /^(\d{4})-(\d{2})-\d{2}$/.exec(releaseId);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${month} ${match[1]}` : releaseId;
}

/** The sentence shown beside a retained school's values, or null. */
export function retainedNote(row: ScorecardReleaseStamp | null | undefined): string | null {
  const old = retainedReleaseId(row);
  if (!old) return null;
  const current = row?.current_release_id;
  const newer = current ? `the ${releaseMonth(current)} release` : "the current release";
  return `From the ${releaseMonth(old)} Scorecard release; ${newer} no longer includes this school.`;
}

/** Stored trend rows of a retained school still hold Scorecard values as current. */
export function withoutRetainedScorecardTrends<T extends { source?: string | null }>(
  rows: T[],
  scorecard: ScorecardReleaseStamp | null | undefined,
): T[] {
  return retainedReleaseId(scorecard) ? rows.filter((row) => row.source !== "scorecard") : rows;
}

/**
 * The filter for counts and site stats: current rows, plus every row before the
 * first load (null release_id). PostgREST `or` syntax.
 */
export const CURRENT_SCORECARD_ROWS = "is_current_release.is.true,release_id.is.null";
