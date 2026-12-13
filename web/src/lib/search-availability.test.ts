import { describe, expect, it } from "vitest";
import { searchAvailabilityLabel } from "./search-availability";

describe("searchAvailabilityLabel", () => {
  it("uses plain-language report availability without CDS abbreviations", () => {
    expect(searchAvailabilityLabel("cds_available_current", "2025-26")).toEqual({
      badge: "2025–26 report",
      detail: "2025–26 school report",
    });
    expect(searchAvailabilityLabel("cds_available_stale", "2023-24")).toEqual({
      badge: "2023–24 report",
      detail: "Latest report: 2023–24",
    });
    expect(searchAvailabilityLabel("cds_found_processing", null)).toEqual({
      badge: "Report processing",
      detail: "Report found, numbers pending",
    });
    expect(searchAvailabilityLabel("no_public_cds_found", null)).toEqual({
      badge: "Federal data only",
      detail: "No public school report on file",
    });
  });

  it("never exposes raw CDS shorthand in user-facing search labels", () => {
    for (const status of [
      "cds_available_current",
      "cds_available_stale",
      "cds_found_processing",
      "latest_found_extract_failed_with_prior_available",
      "no_public_cds_found",
      "verified_absent",
      "not_checked",
    ]) {
      const out = searchAvailabilityLabel(status, "2025-26");
      expect(out.badge).not.toMatch(/\bCDS\b/);
      if (out.detail) expect(out.detail).not.toMatch(/\bCDS\b/);
    }
  });
});
