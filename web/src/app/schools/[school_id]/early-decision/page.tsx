import type { Metadata } from "next";
import { EarlyRoundRoute, earlyRoundMetadata } from "@/components/EarlyRoundPage";

// PRD 042: binding Early Decision schools (ED, ED I/II, ED + EA). An
// EA/REA/SCEA-only school requested here redirects to /early-action.
export const dynamic = "force-static";
// December decision season: re-render hourly, and every deploy of
// data/early-rounds/ rebuilds these pages at once.
export const revalidate = 3600;

type Params = { school_id: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  return earlyRoundMetadata("early-decision", params);
}

export default async function EarlyDecisionPage({ params }: { params: Promise<Params> }) {
  return <EarlyRoundRoute kind="early-decision" params={params} />;
}
