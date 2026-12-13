import type { Metadata } from "next";
import type { ConceptInfo, DiscoveryManifest } from "@/lib/discovery-types";
import manifestJson from "../../../../public/data/discovery/v1/manifest.json";
import "@/app/browse/discovery.css";
import "../browse-explore/explore.css";
import { LiveExplorationPreview } from "./LiveExplorationPreview";

export const metadata: Metadata = {
  title: "Phase 4B Preview B: Live Exploration | Quadfile",
  robots: { index: false, follow: false },
};

const DATA_BASE = "/data/discovery/v1";

export default function BrowseAlternativeBPage() {
  const manifest = manifestJson as unknown as DiscoveryManifest;
  const concepts: ConceptInfo[] = manifest.concepts.map(({ id, label, caveat }) =>
    caveat ? { id, label, caveat } : { id, label },
  );

  return (
    <LiveExplorationPreview
      coreUrl={`${DATA_BASE}/${manifest.files.core.file}`}
      extendedUrl={`${DATA_BASE}/${manifest.files.extended.file}`}
      concepts={concepts}
      coreCount={manifest.counts.core}
    />
  );
}
