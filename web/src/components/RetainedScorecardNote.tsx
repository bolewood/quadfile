import { retainedNote, type ScorecardReleaseStamp } from "@/lib/scorecard-release";

// PRD 050: says so next to the values when a school's Scorecard row is from an
// earlier release. Renders nothing for every other school.
export function RetainedScorecardNote({ scorecard }: { scorecard?: ScorecardReleaseStamp | null }) {
  const note = retainedNote(scorecard);
  if (!note) return null;
  return (
    <p
      role="note"
      className="serif"
      style={{ margin: "12px 0 0", fontSize: 15, lineHeight: 1.5, color: "var(--ink)" }}
    >
      {note}
    </p>
  );
}
