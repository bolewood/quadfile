import type { Metadata } from "next";
import { EarlyRoundRoute, earlyRoundMetadata } from "@/components/EarlyRoundPage";

// PRD 042: Early Action, Restrictive Early Action and Single-Choice Early
// Action schools. Same page component as /early-decision; a binding-ED school
// requested here redirects there.
export const dynamic = "force-static";
export const revalidate = 3600;

type Params = { school_id: string };

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  return earlyRoundMetadata("early-action", params);
}

export default async function EarlyActionPage({ params }: { params: Promise<Params> }) {
  return <EarlyRoundRoute kind="early-action" params={params} />;
}
