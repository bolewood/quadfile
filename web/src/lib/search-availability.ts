import { isCanonicalCdsYear } from "./format";
import type { CoverageStatus } from "./types";

/**
 * Plain-language availability label for search dropdowns (`SchoolSearch` and
 * `HeaderSchoolSearch`). Replaces internal "CDS available" / "No public CDS"
 * abbreviations with family-facing language while keeping /coverage's internal
 * `COVERAGE_STATUS_LABELS` intact.
 */
export function searchAvailabilityLabel(
  status: CoverageStatus | string | null | undefined,
  latestYear: string | null | undefined,
): { badge: string; detail: string | null } {
  const year = isCanonicalCdsYear(latestYear) ? latestYear.replace("-", "–") : null;
  switch (status) {
    case "cds_available_current":
      return {
        badge: year ? `${year} report` : "Latest report",
        detail: year ? `${year} school report` : "Latest school report",
      };
    case "cds_available_stale":
      return {
        badge: year ? `${year} report` : "Older report",
        detail: year ? `Latest report: ${year}` : "Older school report",
      };
    case "latest_found_extract_failed_with_prior_available":
      return {
        badge: year ? `${year} report` : "Prior report",
        detail: year ? `Latest readable report: ${year}` : "Prior school report",
      };
    case "cds_found_processing":
      return {
        badge: "Report processing",
        detail: "Report found, numbers pending",
      };
    case "no_public_cds_found":
    case "verified_absent":
    case "source_not_automatically_accessible":
    case "extract_failed":
    case "not_checked":
    case "out_of_scope":
    default:
      return {
        badge: "Federal data only",
        detail: "No public school report on file",
      };
  }
}
