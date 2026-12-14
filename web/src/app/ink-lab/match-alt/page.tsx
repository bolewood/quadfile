import type { Metadata } from "next";
import { fetchBrandColorIndex, fetchMatchBuilderSchools } from "@/lib/queries";
import { MatchAlternativePreview } from "./MatchAlternativePreview";

export const revalidate = 3600;

export const metadata: Metadata = {
  title: "Phase 5B Preview: Match Separate Signals | Quadfile",
  robots: { index: false, follow: false },
};

export default async function MatchAlternativePage() {
  const [schools, brandColors] = await Promise.all([
    fetchMatchBuilderSchools(),
    fetchBrandColorIndex(),
  ]);

  return <MatchAlternativePreview schools={schools} brandColors={brandColors} />;
}
