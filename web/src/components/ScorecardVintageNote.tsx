// No year here: the stored Scorecard year describes none of its fields.
// Per-field periods return with PRD 050 step 1.
export function ScorecardVintageNote() {
  return (
    <p
      className="serif"
      style={{
        fontStyle: "italic",
        fontSize: 13,
        color: "var(--ink-3)",
        margin: 0,
        lineHeight: 1.5,
      }}
    >
      Federal data from the U.S. Department of Education's{" "}
      <a
        href="https://collegescorecard.ed.gov/"
        target="_blank"
        rel="noopener noreferrer"
      >
        College Scorecard
      </a>
      . Outcomes reflect earlier cohorts than the CDS year shown elsewhere on
      this page.
    </p>
  );
}
