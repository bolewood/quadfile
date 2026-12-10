import { permanentRedirect } from "next/navigation";

// PRD 049 retired the PRD 026 soft-launch pilot: /browse is now Schools
// Discovery. The DiscoverFlow components stay in the tree for reference but
// are no longer routed.
export default function DiscoverPage(): never {
  permanentRedirect("/browse");
}
