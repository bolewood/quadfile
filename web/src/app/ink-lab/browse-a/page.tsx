import type { Metadata } from "next";
import type { ConceptInfo, DiscoveryManifest } from "@/lib/discovery-types";
import manifestJson from "../../../../public/data/discovery/v1/manifest.json";
import "@/app/browse/discovery.css";
import "../browse-explore/explore.css";
import { GuidedDiscoveryPreview } from "./GuidedDiscoveryPreview";

export const metadata: Metadata = {
  title: "Phase 4B Preview A: Guided Discovery | Quadfile",
  robots: { index: false, follow: false },
};

const DATA_BASE = "/data/discovery/v1";

export default function BrowseAlternativeAPage() {
  const manifest = manifestJson as unknown as DiscoveryManifest;
  const concepts: ConceptInfo[] = manifest.concepts.map(({ id, label, caveat }) =>
    caveat ? { id, label, caveat } : { id, label },
  );

  return (
    <GuidedDiscoveryPreview
      coreUrl={`${DATA_BASE}/${manifest.files.core.file}`}
      extendedUrl={`${DATA_BASE}/${manifest.files.extended.file}`}
      concepts={concepts}
      coreCount={manifest.counts.core}
    />
  );
}
