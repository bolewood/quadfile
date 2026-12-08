import Link from "next/link";

export type YearTrendLink = { href: string; label: string };

/**
 * Builds the year page's links to the school's multi-year stat pages, in a
 * fixed order. A null href means that page is not served for the school.
 */
export function yearTrendLinks(hrefs: {
  acceptanceRate: string | null;
  earlyDecision: string | null;
  /** PRD 042: the school's own plan, e.g. "Restrictive early action". */
  earlyDecisionLabel?: string;
  gpa: string | null;
}): YearTrendLink[] {
  const links: Array<YearTrendLink | null> = [
    hrefs.acceptanceRate ? { href: hrefs.acceptanceRate, label: "Acceptance rate" } : null,
    hrefs.earlyDecision ? { href: hrefs.earlyDecision, label: hrefs.earlyDecisionLabel ?? "Early decision" } : null,
    hrefs.gpa ? { href: hrefs.gpa, label: "Entering GPA" } : null,
  ];
  return links.filter((link): link is YearTrendLink => link != null);
}

/**
 * SEO audit Move 1: every year page links to the school's served trend
 * pages. Renders nothing when none is served.
 */
export function YearTrendLinks({ links }: { links: YearTrendLink[] }) {
  if (links.length === 0) return null;
  return (
    <nav
      aria-label="Multi-year trends"
      data-testid="year-page-trend-links"
      className="mono"
      style={{ fontSize: 13, marginTop: 16 }}
    >
      <span className="meta">Multi-year trends:</span>{" "}
      {links.map((link, index) => (
        <span key={link.href}>
          {index > 0 ? " · " : null}
          <Link href={link.href}>{link.label}</Link>
        </span>
      ))}
    </nav>
  );
}
