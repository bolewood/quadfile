/**
 * CDS sections H2 and H2A repeat one block of questions for three student
 * groups. Shared by /api and /llms.txt; api-field-guide.test.ts checks the
 * ranges against the checked-in schemas.
 */
export const H2_COHORTS = [
  { cohort: "First-time, full-time first-years", h2: "H.201–H.213", h2a: "H.2A01–H.2A04" },
  { cohort: "All full-time undergraduates, first-years included", h2: "H.214–H.226", h2a: "H.2A05–H.2A08" },
  { cohort: "Less than full-time undergraduates", h2: "H.227–H.239", h2a: "H.2A09–H.2A12" },
] as const;
