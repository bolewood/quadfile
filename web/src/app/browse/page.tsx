import { admissionsScope } from "@/lib/admissions-scope";
import type { Metadata } from "next";
import { DiscoveryStudio } from "@/components/discovery/DiscoveryStudio";
import { allEarlyRoundSchools } from "@/lib/early-rounds";
import type { ConceptInfo, DiscoveryManifest } from "@/lib/discovery-types";
import type { EarlyPlanInfo } from "@/lib/shortlist-observations";
import { fetchBrandColorIndex } from "@/lib/queries";
// Imported, not read with fs: public/ is not traced into the server function,
// so a runtime file read could fail on the hourly ISR re-render.
import manifestJson from "../../../public/data/discovery/v1/manifest.json";
import "./discovery.css";

export const metadata: Metadata = {
  title: "Schools Discovery",
  description:
    "Order U.S. four-year colleges by what matters to your family: graduation rates, cost, major, and campus life from federal data. Pin a shortlist and compare it side by side.",
  alternates: { canonical: "/browse" },
  openGraph: { url: "/browse" },
};

export const revalidate = 3600;

const DATA_BASE = "/data/discovery/v1";

// /browse is prerendered, so a Shortlist or ?schools= link would paint the
// Discovery hero until hydration. This runs before first paint (never reads
// browser storage): any non-empty `?schools=` or direct `?view=shortlist` (even
// when 0 colleges are saved, per P5-Q1 B) hides .dsc-studio until hydration.
const DEEP_LINK_SCRIPT = `(function(){var q=location.search;if(/[?&]schools=[^&]/.test(q)||/[?&]view=shortlist(&|$)/.test(q)){var s=document.createElement("style");s.id="dsc-deeplink-style";s.textContent=".dsc-studio{display:none}.dsc-deeplink-msg{display:block}";document.head.appendChild(s)}})()`;

export default async function BrowsePage() {
  const manifest = manifestJson as unknown as DiscoveryManifest;
  const brandColors = await fetchBrandColorIndex();
  // Only what the client needs: hashed file URLs, counts and concept labels
  // (never the CIP lists).
  const concepts: ConceptInfo[] = manifest.concepts.map(({ id, label, caveat }) => (caveat ? { id, label, caveat } : { id, label }));
  const earlyRoundPlans: Record<string, EarlyPlanInfo> = {};
  for (const school of allEarlyRoundSchools()) {
    const year = school.index_audit.verified_cds_year;
    earlyRoundPlans[school.school_id] = {
      ...(year && admissionsScope(school.school_id, year) ? { septemberEdition: year } : {}),
      kind: school.route_kind,
      label: school.plan_type ?? school.early_plan_label,
    };
  }

  return (
    <div className="mx-auto max-w-5xl browse-page-shell dsc-page">
      <script dangerouslySetInnerHTML={{ __html: DEEP_LINK_SCRIPT }} />
      <p className="dsc-deeplink-msg meta">Loading your shortlist…</p>
      <DiscoveryStudio
        coreUrl={`${DATA_BASE}/${manifest.files.core.file}`}
        extendedUrl={`${DATA_BASE}/${manifest.files.extended.file}`}
        concepts={concepts}
        coreCount={manifest.counts.core}
        brandColors={brandColors}
        earlyRoundPlans={earlyRoundPlans}
      />
    </div>
  );
}
