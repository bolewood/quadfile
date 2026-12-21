// Change only this switch to roll back the school and annual presentation.
// Editorial decisions, specialist routes and downloads are independent.
// Exact canonical IDs only: aliases and former slugs redirect before this check.
export const almanacSchools: ReadonlySet<string> = new Set([
  "bates",
  "brown",
  "colby",
  "providence-college",
  "uf",
  "vanderbilt",
  "case-western-reserve-university",
  "wesleyan-university",
  "unc",
  "nyu",
  "santa-clara-university",
  "rice",
  "washington-university-in-st-louis",
  "harvard",
  "middlebury-college",
  "stanford",
  "duke",
  "georgia-tech",
  "georgetown",
  "upenn",
  "ut-austin",
  "boston-university",
  "university-of-notre-dame",
  "pomona-college",
  "cornell",
  "carnegie-mellon",
]);

export function showAlmanac(canonicalSchoolId: string) {
  return almanacSchools.has(canonicalSchoolId);
}
