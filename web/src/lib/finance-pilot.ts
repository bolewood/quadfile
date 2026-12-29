import "server-only";
import type { MetadataRoute } from "next";
import { reportedYears, type Finance } from "@/components/finance-model";
import { financePath } from "./finance-copy";
import { FINANCE_PILOT_SLUGS, isFinancePilotSchool } from "./finance-pilot-enabled";
import { reviewedFinance } from "./finance-reviewed";
import { SITE_URL } from "./sitemap-static";

export function financePilot(slug: string): Finance | null {
  return isFinancePilotSchool(slug) ? reviewedFinance(slug) : null;
}

/** Finance pages open to search: none while the pilot is off, and no school without a verified file and a reported figure. */
export function financeSitemap(): MetadataRoute.Sitemap {
  return [...FINANCE_PILOT_SLUGS]
    .filter((slug) => {
      const finance = financePilot(slug);
      return finance && reportedYears(finance).length > 0;
    })
    .map((slug) => ({ url: `${SITE_URL}${financePath(slug)}`, changeFrequency: "monthly", priority: 0.6 }));
}
