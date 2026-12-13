// Pure helpers for the header nav, kept out of the client component so tests
// can import them without pulling in the search box and its Supabase client.

type NavLink = { href: string; label: string; alsoActiveOn?: string[] };

// PRD 040: before the launch gate the item stays "Coverage". After it, the item
// is "Archive status" and stays lit on both tabs (/coverage and /data-quality).
// "Browse" opens the /browse Discovery studio and stays lit on the A–Z
// directory (/schools) and every school hub (/schools/[id]). The header adds a
// conditional "Shortlist (N)" after Match once a school is saved. API lives in
// More; the ⌘K catalog keeps its keyboard shortcut but has no header button.
export const PRIMARY_NAV_LINKS: NavLink[] = [
  { href: "/browse", label: "Browse", alsoActiveOn: ["/schools"] },
  { href: "/match", label: "Match" },
];

export function secondaryNavLinks(launched: boolean): NavLink[] {
  return [
    { href: "/scholarships", label: "Scholarships" },
    { href: "/early-index", label: "Early Index" },
    { href: "/schools", label: "All schools A–Z" },
    { href: "/methodology", label: "Methodology" },
    { href: "/recipes", label: "Research examples" },
    launched
      ? { href: "/coverage", label: "Archive status", alsoActiveOn: ["/data-quality"] }
      : { href: "/coverage", label: "Coverage" },
    { href: "/about", label: "About" },
    { href: "/api", label: "API" },
  ];
}

// A nav link is "active" when the user is on that section. Section pages
// (e.g. /recipes/acceptance-vs-yield) keep the parent (/recipes) lit so
// the nav reads as "you are here" instead of "you are nowhere."
export function isActive(pathname: string | null, href: string, alsoActiveOn: string[] = []): boolean {
  if (!pathname) return false;
  return [href, ...alsoActiveOn].some((h) => pathname === h || pathname.startsWith(h + "/"));
}

